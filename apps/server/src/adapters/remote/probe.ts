/**
 * A step host as the step placement sees it (issue 1793): one `ssh <target>` every 30 s at most, started by the placement's
 * own read and never awaited by it, so a slow or gone host never holds a `factory slot run` call. The answer is the newest
 * reading; an unreachable host keeps the old one, which ages past `REMOTE_READING_MAX_AGE_MS` and sends no step there.
 * The same call removes a step container whose holder is gone (a `factory slot run` killed with its ssh still up).
 */
import type { RemoteHostProbe, RemoteProbeAnswer } from '../../domains/capacity/ports.ts'
import {
  DISK_TRIM_PCT,
  LEAD_IDLE_MINUTES,
  RENTED_TRIM,
  TRIM_EVERY_MS,
  TRIM_SOON_MS,
} from '../../domains/capacity/remote.ts'
import { diskPctOf, hostLabel, LEGACY_HOST, type StepHostKind, STEP_ROOT, stepRootOf } from '../../kernel/step-hosts.ts'
import { helperEnv, type RunProcess, runHelper } from '../intake/process.ts'
import {
  CGROUP_COMMAND,
  CPU_COMMAND,
  holdsLines,
  offerOf,
  parseMacDisk,
  parseMacReading,
  parseTrimmed,
  readRunnerStatus,
  type RunnerStatus,
  runnerScript,
  STATUS_COMMAND,
} from './runner-mode.ts'
import { LEAD_HOST_ROOT, newestLines } from '../../kernel/lead-layout.ts'
import { askedProbe } from './asked.ts'
import { trimDrain } from './trim-due.ts'
import { leadKeysScript, leadPassScript, parseScratch, scratchScript, sweepScript, trimScript, viaSh } from './trim.ts'

/** A lead checkout whose attempt ended: the Issue it belongs to repo-wise, for the mini to hold its save under. */
export interface LeadEnd {
  key: string
  repo: string
}

/** How often a host is asked at most. */
/** One probe's process timeout. */
const PROBE_TIMEOUT_MS = 15_000
/** A container younger than this may belong to a holder whose first renewal has not come yet. */
const REAP_AFTER_MS = 120_000
/** A step host's mean busy share: over its last this many served readings, under this old, and from this many on. */
const BUSY_SAMPLES = 4
const BUSY_MEAN_MIN = 3
const BUSY_SAMPLE_MAX_AGE_MS = 180_000
/**
 * The retention pass walks a cache of a million files and removes whole trees on a busy host: nothing waits for it, so it
 * is waited for. Past 5 minutes it used to run on unwatched and its lines were lost (issue 6927).
 */
const TRIM_TIMEOUT_MS = 1_800_000
/**
 * How many probes of a MacBook's steps VM (its status answering between them), or trims cut by a lost connection, fail in
 * a row before it is an error. A laptop that sleeps or changes network cuts a call once, which the next pass makes good
 * (issue 13481).
 */
const FAULT_AFTER = 3
/** ssh's own exit code: the connection was lost or never made. */
const SSH_LOST = 255

/**
 * The lines of a retention or sweep script that are no failure. The scripts exit 0 on what went wrong too (a copy that was
 * not removed, a sweep that did not finish), so the exit code alone does not tell.
 */
const ORDINARY_LINE = /^(trim: (removed |a step is running)|exp-sweep: )/

/** The label every step container carries: its slot id (`factory.step`) and its start in epoch seconds (`factory.started`). */
const STEP_LABEL = 'factory.step'
const STARTED_LABEL = 'factory.started'

/** What a container holds in MiB, the reclaimable file cache aside, by container id. */
function heldByContainer(lines: readonly string[]): Map<string, number> {
  return new Map(
    lines.flatMap((line): [string, number][] => {
      const match = /^mem (?:docker-)?([0-9a-f]{64})(?:\.scope)? (\d+) (.*)$/.exec(line)
      if (match === null) return []
      const [, id = '', current, stat = ''] = match
      const cache = (key: string): number => Number(new RegExp(`(?:^| )${key} (\\d+)`).exec(stat)?.[1])
      const bytes = Number(current) - cache('inactive_file') - cache('active_file')
      return Number.isFinite(bytes) ? [[id, Math.max(0, Math.round(bytes / 1024 ** 2))]] : []
    }),
  )
}

const probeScript = (root: string): string =>
  [
    'nproc',
    'cat /proc/loadavg',
    "grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo",
    CPU_COMMAND,
    'df -B1 --output=size,used "$HOME" | tail -1',
    'echo "psi-memory $(head -1 /sys/fs/cgroup/system.slice/memory.pressure 2>/dev/null)"',
    'echo "psi-io $(head -1 /sys/fs/cgroup/system.slice/io.pressure 2>/dev/null)"',
    `echo "copies $(cd "$HOME" && ls -d ${root}/*/[0-9]* 2>/dev/null | tr '\\n' ' ')"`,
    // which kit and image a lead would start in now (`lead-container.ts`), for the check that is stored per both
    `if [ -d "$HOME"/${LEAD_HOST_ROOT}/kit ]; then (cd "$HOME"/${LEAD_HOST_ROOT}\n${newestLines('leadkit', 'leadimage').join('\n')}\n); fi`,
    `docker ps --filter label=${STEP_LABEL} --format 'step {{.Label "${STEP_LABEL}"}} {{.Label "${STARTED_LABEL}"}}' || exit 1`,
    ...holdsLines(STEP_LABEL),
    CGROUP_COMMAND,
  ].join('; ')

/** The busy share between the first and the last `cpu` line of /proc/stat; idle and iowait are the free columns. */
function cpuBusyPct(lines: readonly string[]): number | null {
  const [first, last] = lines
    .filter((line) => /^cpu\s+\d/.test(line))
    // guest time is already in user: only the first eight columns add up to the whole
    .map((line) => line.split(/\s+/).slice(1, 9).map(Number))
    .filter((columns, index, all) => index === 0 || index === all.length - 1)
  if (!first || !last) return null
  const delta = last.map((value, i) => value - (first[i] ?? 0))
  const total = delta.reduce((sum, value) => sum + value, 0)
  const free = (delta[3] ?? 0) + (delta[4] ?? 0)
  return total > 0 ? Math.round(((total - free) / total) * 1000) / 10 : null
}

/** The probe's output as a reading, or null when a figure is missing. */
export function parseProbe(stdout: string, at: Date): RemoteProbeAnswer | null {
  const lines = stdout.split('\n').map((line) => line.trim())
  const cores = Number(lines[0])
  const load1 = Number(lines[1]?.split(/\s+/)[0])
  const kib = (key: string): number => Number(/(\d+)/.exec(lines.find((l) => l.startsWith(`${key}:`)) ?? '')?.[1])
  const ramMib = Math.round(kib('MemTotal') / 1024)
  const availableMib = Math.round(kib('MemAvailable') / 1024)
  const disk = lines.find((l) => /^\d+\s+\d+$/.test(l))?.split(/\s+/)
  const diskSizeBytes = Number(disk?.[0])
  const diskUsedBytes = Number(disk?.[1])
  const figures = [cores, load1, ramMib, availableMib, diskSizeBytes, diskUsedBytes]
  if (figures.some((n) => !Number.isFinite(n)) || cores <= 0 || diskSizeBytes <= 0) return null
  const copies = (
    lines
      .find((l) => l.startsWith('copies'))
      ?.slice('copies'.length)
      .trim() ?? ''
  )
    .split(/\s+/)
    .filter((dir) => dir !== '')
  const holds = heldByContainer(lines)
  const heldBySlot = new Map(
    lines.flatMap((l): [string, number][] => {
      const [word, cid = '', id = ''] = l.split(/\s+/)
      const mib = holds.get(cid)
      return word === 'cid' && mib !== undefined ? [[id, mib]] : []
    }),
  )
  const boxes = lines.flatMap((l) => {
    const match = /^box ([0-9a-f]{64}) (\/.+)$/.exec(l)
    const heldMib = holds.get(match?.[1] ?? '')
    return match?.[2] !== undefined && heldMib !== undefined ? [{ worktree: match[2], heldMib }] : []
  })
  const steps = lines
    .filter((l) => l.startsWith('step '))
    .flatMap((l) => {
      const [, id, started] = l.split(/\s+/)
      // the id becomes a container name in a shell line: only the CLI's own form (pid, dash, uuid) is taken
      if (!id || !/^[A-Za-z0-9-]{1,100}$/.test(id)) return []
      const heldMib = heldBySlot.get(id)
      return [{ id, startedMs: Number(started) * 1000 || 0, ...(heldMib === undefined ? {} : { heldMib }) }]
    })
  const named = <K extends string>(field: K, word: string): Partial<Record<K, string>> => {
    const value = lines.find((l) => l.startsWith(`${word} `))?.slice(word.length + 1)
    return value ? ({ [field]: value } as Record<K, string>) : {}
  }
  const busy = cpuBusyPct(lines)
  const swapUsedMib = Math.round((kib('SwapTotal') - kib('SwapFree')) / 1024)
  const swapTotalMib = Math.round(kib('SwapTotal') / 1024)
  const pressure = (key: string): number | null => {
    const match = /avg10=(\d+(?:\.\d+)?)/.exec(lines.find((l) => l.startsWith(`${key} `)) ?? '')
    return match ? Number(match[1]) : null
  }
  return {
    reading: {
      at,
      cores,
      load1,
      ramMib,
      availableMib,
      diskSizeBytes,
      diskUsedBytes,
      memoryPressure: pressure('psi-memory'),
      ioPressure: pressure('psi-io'),
      ...(busy === null ? {} : { cpuBusyPct: busy }),
      ...(Number.isFinite(swapUsedMib) ? { swapUsedMib } : {}),
      ...(Number.isFinite(swapTotalMib) ? { swapTotalMib } : {}),
      ...named('leadKit', 'leadkit'),
      ...named('leadImage', 'leadimage'),
    },
    copies,
    steps,
    ...(boxes.length === 0 ? {} : { boxes }),
  }
}

/** The mean of a host's last served busy shares, once enough of them are kept. */
function busyWindow() {
  let shares: { at: number; pct: number }[] = []
  return {
    clear() {
      shares = []
    },
    mean(at: number, pct: number | undefined): number | undefined {
      const kept = shares.filter((share) => at - share.at < BUSY_SAMPLE_MAX_AGE_MS)
      shares = (pct === undefined ? kept : [...kept, { at, pct }]).slice(-BUSY_SAMPLES)
      if (shares.length < BUSY_MEAN_MIN) return undefined
      const mean = shares.reduce((sum, share) => sum + share.pct, 0) / shares.length
      return Math.round(mean * 10) / 10
    },
  }
}

/** The shell line that points every docker call of a script at the host's endpoint; null: its default. */
const dockerHostLine = (docker: string | null | undefined): string => (docker ? `export DOCKER_HOST='${docker}'\n` : '')

/** The reading of a MacBook that does not serve (or whose VM is down): its figures from the status alone, never a sample of its load. */
function unservedAnswer(input: {
  status: RunnerStatus
  offer: NonNullable<RemoteProbeAnswer['offer']>
  at: Date
}): RemoteProbeAnswer {
  const { status } = input
  return {
    reading: {
      at: input.at,
      cores: status.vm.cpus,
      load1: 0,
      ramMib: Math.round(status.vm.memoryGiB * 1024),
      availableMib: 0,
      diskSizeBytes: 1,
      diskUsedBytes: 0,
      memoryPressure: null,
      ioPressure: null,
    },
    copies: [],
    steps: [],
    offer: input.offer,
  }
}

/**
 * A probe of `target` over ssh; `live` is the slot ids that hold a slot on it now, so a container of any other is removed.
 * A `runner-mode` host (the MacBook) is asked for its status first and for the steps VM's figures only while it serves; its
 * home holds no `exp<n>` directory of the factory's, so the retention leaves them alone.
 */
export function sshProbe(input: {
  target: string
  /** the host's name, for the log */
  name?: string
  /** the docker endpoint on the host */
  docker?: string | null
  kind?: StepHostKind
  /** a rented host's 20 GB disk: the retention runs on `RENTED_TRIM` in place of the VPS's lines */
  smallDisk?: boolean
  run?: RunProcess
  now?: () => Date
  log?: (line: string) => void
  /** what a retention or sweep pass that ran to its end said: no failure, so below error level */
  removed?: (line: string) => void
  /** a change between answering and not (a runner-mode host's, or a server's return): said once, below error level */
  state?: (line: string) => void
  /** of these Issue numbers, those the factory says are closed (an unknown one is absent); absent, no scratch directory is swept by Issue */
  closedOf?: (issues: readonly number[]) => Promise<readonly number[]>
  /** of these lead checkout keys (`<issue>-<attempt>`), those whose Issue the factory says is closed; absent, no lead checkout is removed */
  endedLeadsOf?: (keys: readonly string[]) => Promise<readonly LeadEnd[]>
  /**
   * The mini holds the save of this checkout: its bundle is fetched and kept under refs/factory/late before any removal.
   * Null once held, else the step that failed.
   */
  holdLeadSave?: (end: LeadEnd) => Promise<string | null>
}): RemoteHostProbe {
  const run = input.run ?? runHelper
  const kind = input.kind ?? 'server'
  const limits = input.smallDisk ? RENTED_TRIM : undefined
  const now = input.now ?? (() => new Date())
  const ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', input.target]
  const root = kind === 'server' ? STEP_ROOT : stepRootOf(kind)
  const label = hostLabel(input.name ?? LEGACY_HOST)
  // the busy shares of the host's last served readings, for the mean the placement reads (`cpuBusyMeanPct`): the
  // reading's own (a MacBook's VM) and its Mac's
  const busy = busyWindow()
  const macBusy = busyWindow()
  let trimmedAt = 0
  // when the last trim began that saw no step running
  let idleTrimAt = 0
  let trimming = false
  // the trims a MacBook's lost connection cut in a row
  let trimsCut = 0
  // the ended lead checkouts whose save the mini could not take at the last try
  const unheld = new Set<string>()
  // whether the last trim began with the disk over its line, so crossing it trims at once and staying over does not
  let trimmedOver = false
  // a step found the disk full
  let wanted = false
  // the docker endpoint of every call: the host's own word (the steps VM's socket) wins over the entry's
  const dockerOf = (from: RemoteProbeAnswer | null): string => dockerHostLine(from?.docker ?? input.docker)
  // the step host's retention (`trim.ts`), apart from the probe so a long walk never ages the reading past its limit; the
  // slot and cache parts of the script do nothing while a step container runs, save on a host with volumes over its line
  const said = (line: string): void => {
    const named = input.name === undefined ? line : `${input.name}: ${line}`
    if (ORDINARY_LINE.test(line)) (input.removed ?? input.log)?.(named)
    else input.log?.(named)
  }
  // the scratch directories of closed Issues (`exp<n>`, `agw<n>`) go by the host's own root sweep, which the VPS cannot decide alone
  const sweep = async (): Promise<void> => {
    if (!input.closedOf || kind !== 'server') return
    const listed = await run([...ssh, scratchScript()], PROBE_TIMEOUT_MS, helperEnv())
    if (listed.exit !== 0) return
    const closed = await input.closedOf(parseScratch(listed.stdout))
    if (closed.length === 0) return
    const swept = await run([...ssh, sweepScript(closed)], TRIM_TIMEOUT_MS, helperEnv())
    const lines = swept.stdout.trim().split('\n')
    const own = lines.filter((line) => /^(trim:|FAILED|exp-sweep:)/.test(line))
    if (swept.exit !== 0) {
      input.log?.(`step host sweep failed (exit ${swept.exit ?? 'timeout'}): ${own.at(-1) ?? lines.at(-1) ?? ''}`)
      return
    }
    for (const line of own) if (!line.startsWith('exp-sweep: 0 removed')) said(line)
  }
  // the lead checkouts a pass may remove: those the factory says have ended; a host or the factory that does not answer removes none
  /** The lead host: an ended checkout is saved on the host, the mini holds the save, and only then is the clone removed. */
  const leadCheckouts = async (docker: string): Promise<void> => {
    if (!input.endedLeadsOf || !input.holdLeadSave) return
    const listed = await run([...ssh, leadKeysScript(LEAD_HOST_ROOT)], PROBE_TIMEOUT_MS, helperEnv())
    if (listed.exit !== 0) {
      input.log?.(`lead checkouts not listed (exit ${listed.exit ?? 'timeout'}), none removed`)
      return
    }
    const keys = listed.stdout
      .trim()
      .split('\n')
      .filter((line) => /^\d+-\d+$/.test(line))
    let ends: readonly LeadEnd[]
    try {
      ends = await input.endedLeadsOf(keys)
    } catch (error: unknown) {
      input.log?.(`lead checkouts' ends not read, none removed: ${String(error)}`)
      return
    }
    if (ends.length === 0) return
    const save = await run(
      [
        ...ssh,
        leadPassScript(
          {
            root: LEAD_HOST_ROOT,
            minutes: LEAD_IDLE_MINUTES,
            phase: 'save',
            ended: ends.map((end) => end.key),
          },
          docker,
        ),
      ],
      TRIM_TIMEOUT_MS,
      helperEnv(),
    )
    leadLines(save)
    const saved = new Set(
      save.stdout
        .split('\n')
        .filter((line) => line.startsWith('saved '))
        .map((line) => line.slice(6).trim()),
    )
    const held: string[] = []
    for (const end of ends) {
      if (!saved.has(end.key)) continue
      const failed = await input.holdLeadSave(end).catch((error: unknown) => String(error))
      if (failed === null) {
        held.push(end.key)
        unheld.delete(end.key)
        continue
      }
      // the next pass often takes it: an error record only once the same checkout failed again
      const again = unheld.has(end.key)
      unheld.add(end.key)
      const say = again ? input.log : input.state
      say?.(`lead checkout ${end.key} has no save on the mini, kept: ${failed}`)
    }
    if (held.length === 0) return
    leadLines(
      await run(
        [
          ...ssh,
          leadPassScript({ root: LEAD_HOST_ROOT, minutes: LEAD_IDLE_MINUTES, phase: 'remove', keys: held }, docker),
        ],
        TRIM_TIMEOUT_MS,
        helperEnv(),
      ),
    )
  }
  const leadLines = (done: { exit: number | null; stdout: string }): void => {
    if (done.exit !== 0) {
      input.log?.(`lead checkouts trim failed (exit ${done.exit ?? 'timeout'})`)
      return
    }
    for (const line of done.stdout.split('\n')) if (line.startsWith('trim:')) said(line)
  }
  const trim = async (docker: string): Promise<void> => {
    // a failed sweep never holds back the idle rules below
    await sweep().catch((error: unknown) => input.log?.(`step host sweep failed: ${String(error)}`))
    if (kind === 'server') await leadCheckouts(docker)
    const script =
      docker +
      trimScript({
        stepLabel: STEP_LABEL,
        root,
        scratch: kind === 'server',
        volumes: kind === 'runner-mode',
        ...limits,
      })
    const result = await run([...ssh, kind === 'server' ? script : viaSh(script)], TRIM_TIMEOUT_MS, helperEnv())
    // stdout and stderr arrive joined: the script's own lines are the ones that start with `trim:`
    const lines = result.stdout.trim().split('\n')
    const own = lines.filter((line) => line.startsWith('trim:'))
    if (result.exit !== 0) {
      // a MacBook that left during the walk is no fault while the next pass trims
      trimsCut = kind === 'runner-mode' && result.exit === SSH_LOST ? trimsCut + 1 : 0
      const fault = `step host trim of ${label} failed (exit ${result.exit ?? 'timeout'}): ${own.at(-1) ?? lines.at(-1) ?? ''}`
      if (trimsCut === 0) input.log?.(fault)
      else if (trimsCut === FAULT_AFTER) input.log?.(`${fault}, ${FAULT_AFTER} times in a row`)
      else input.state?.(fault)
      return
    }
    trimsCut = 0
    // the summary line too when nothing was removed: it is the record of what the host holds against its ceiling
    for (const line of own) said(line)
  }
  // whether the last status of a runner-mode host failed: its change is logged, not each failed pass
  let offline = false
  const reach = (fault: string | null): void => {
    if (fault === null) {
      if (offline) input.state?.(`runner-mode status of ${label} answers again`)
      offline = false
      return
    }
    if (!offline) input.state?.(fault)
    offline = true
  }
  /** How ssh ended and the last line it said, for a failure line: the words stay in the local log. */
  const ended = (done: { exit: number | null; stdout: string }): string => {
    const last = done.stdout.trim().split('\n').at(-1)
    return `(exit ${done.exit ?? 'timeout'})${last ? `: ${last.slice(0, 300)}` : ''}`
  }
  /** The reading with the mean of the host's last busy shares beside it, once enough of them are kept. */
  const withMean = (parsed: RemoteProbeAnswer): RemoteProbeAnswer => {
    const mean = busy.mean(parsed.reading.at.getTime(), parsed.reading.cpuBusyPct)
    return mean === undefined ? parsed : { ...parsed, reading: { ...parsed.reading, cpuBusyMeanPct: mean } }
  }
  /** A MacBook's reading with its Mac's own figures, null where they were not read. */
  const withMac = (parsed: RemoteProbeAnswer, stdout: string): RemoteProbeAnswer => {
    const mac = parseMacReading(stdout)
    const mean = macBusy.mean(parsed.reading.at.getTime(), mac?.cpuBusyPct)
    return {
      ...parsed,
      reading: {
        ...parsed.reading,
        mac: mac && mean !== undefined ? { ...mac, cpuBusyMeanPct: mean } : mac,
        macDiskFreeBytes: parseMacDisk(stdout),
      },
    }
  }
  // the steps VM probes that failed in a row while the MacBook's status said it serves
  let vmFailed = 0
  const reachVm = (fault: string | null): void => {
    if (fault === null) {
      if (vmFailed > 0) input.state?.(`steps VM probe of ${label} answers again`)
      vmFailed = 0
      return
    }
    vmFailed += 1
    if (vmFailed === 1) input.state?.(fault)
    if (vmFailed === FAULT_AFTER) input.log?.(`${fault}, ${FAULT_AFTER} times in a row`)
  }
  // a MacBook whose trim is overdue takes no new step until it ran; `drainFrom` is when that began
  const drain = trimDrain()
  let drainFrom: number | null = null
  /** The newest reading of the host, or null with the failure logged (a server's once an outage). */
  const read = async (): Promise<RemoteProbeAnswer | null> => {
    if (kind === 'server') {
      const result = await run([...ssh, dockerOf(null) + probeScript(root)], PROBE_TIMEOUT_MS, helperEnv())
      const parsed = result.exit === 0 ? parseProbe(result.stdout, now()) : null
      // `failed` is still the last ask's here: an outage is one line, and its end another
      if (parsed === null) {
        if (!asked.failed()) input.log?.(`remote probe of ${label} failed ${ended(result)}`)
      } else if (asked.failed()) input.state?.(`remote probe of ${label} answers again`)
      return parsed === null ? null : withMean(parsed)
    }
    // an offline MacBook is the expected case: its status failure is a warning, not an error record
    const said = await run([...ssh, viaSh(STATUS_COMMAND)], PROBE_TIMEOUT_MS, helperEnv(), { expectedFailure: true })
    // a command that failed has no status to refuse: its exit is the word
    const status = said.exit === 0 ? readRunnerStatus(said.stdout) : null
    if (status === null || typeof status === 'string') {
      reach(`runner-mode status of ${label} failed (exit ${said.exit ?? 'timeout'})${status ? `: ${status}` : ''}`)
      return null
    }
    reach(null)
    const offer = offerOf(status)
    if (!offer.serving || status.vm.docker === null) {
      vmFailed = 0
      busy.clear()
      macBusy.clear()
      return unservedAnswer({ status, offer, at: now() })
    }
    const result = await run(
      [
        ...ssh,
        viaSh(runnerScript({ docker: status.vm.docker, root, stepLabel: STEP_LABEL, startedLabel: STARTED_LABEL })),
      ],
      PROBE_TIMEOUT_MS,
      helperEnv(),
    )
    const parsed = result.exit === 0 ? parseProbe(result.stdout, now()) : null
    if (parsed === null) {
      reachVm(`steps VM probe of ${label} failed ${ended(result)}`)
      return null
    }
    reachVm(null)
    drainFrom = drain.since(parseTrimmed(result.stdout), now().getTime())
    return {
      ...withMac(withMean(parsed), result.stdout),
      offer:
        drainFrom === null
          ? offer
          : { ...offer, offered: 0, native: 0, why: 'it takes no new step until its caches are trimmed, once a day' },
      docker: status.vm.docker,
    }
  }
  const refresh = async (
    live: ReadonlySet<string> | null,
    keep: (answer: RemoteProbeAnswer | null) => void,
  ): Promise<void> => {
    const parsed = await read()
    keep(parsed)
    if (parsed === null) return
    if (parsed.offer?.serving === false) return
    const docker = dockerOf(parsed)
    const over = diskPctOf(parsed.reading) > (limits?.diskPct ?? DISK_TRIM_PCT)
    if (!over) trimmedOver = false
    const since = now().getTime() - trimmedAt
    const soon = (wanted || (over && !trimmedOver)) && since >= TRIM_SOON_MS
    // a host emptied for its trim is trimmed as soon as its last step ended. A trim beside steps leaves no stamp, so it
    // does not count; one the script itself put off (a step began under it) is asked again after `TRIM_SOON_MS`
    const idle = parsed.steps.length === 0
    const drained =
      drainFrom !== null && idle && (idleTrimAt < drainFrom || now().getTime() - idleTrimAt >= TRIM_SOON_MS)
    // a server is trimmed beside its steps (the script leaves what they read), a host with volumes only over its line: a
    // busy day has no quiet moment, and the VPS's warm boxes never end all at once (`trim.ts`)
    const clear = kind === 'server' || parsed.steps.length === 0 || (kind === 'runner-mode' && over)
    if (!trimming && clear && (soon || since >= TRIM_EVERY_MS || drained)) {
      trimming = true
      trimmedAt = now().getTime()
      if (idle) idleTrimAt = trimmedAt
      trimmedOver = over
      wanted = false
      void trim(docker).finally(() => {
        trimming = false
      })
    }
    // no live set read from the slots yet (the first call after a start): nothing is known to be orphaned
    if (live === null) return
    const t = now().getTime()
    const orphans = parsed.steps.filter((s) => !live.has(s.id) && t - s.startedMs > REAP_AFTER_MS)
    if (orphans.length === 0) return
    const names = orphans.map((s) => `factory-step-${s.id}`)
    input.log?.(`removing ${names.length} step container(s) whose slot is gone: ${names.join(' ')}`)
    // flushed first: a container removed by force ends without its own flush (`FLUSH_ON_EXIT`)
    const remove = `${docker}sync; docker rm -f ${names.join(' ')} >/dev/null 2>&1; true`
    await run([...ssh, kind === 'server' ? remove : viaSh(remove)], PROBE_TIMEOUT_MS, helperEnv())
  }
  const asked = askedProbe({ label, now, log: input.log, refresh })
  return {
    latest: asked.latest,
    peek: asked.peek,
    silentSince: asked.silentSince,
    look: asked.look,
    trim() {
      wanted = true
    },
  }
}
