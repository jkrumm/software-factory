/**
 * Steps off the mini (issue 1793, docs/architecture.md "Steps off the mini"). A step its project declares remote goes to
 * the step host with room for it now that ends it soonest, when that move is worth it (`rankHosts`: it ends sooner there
 * than the mini's wait plus run, or, while queued Issues wait for the mini's load, memory or lead aim, not much later).
 * There is no fixed share of a host: a step takes what its live reading shows free, and the host's own work wins by
 * priority (the container's lowest CPU weight and its first place for the OOM killer, `apps/cli/src/remote-step.ts`), so
 * the reading only has to keep the host out of swap and its disk under the infra alert's line.
 */
import { type PressureThreshold } from '../../kernel/remote-pressure.ts'
import {
  DEFAULT_SLOWDOWN,
  DISK_FULL_PCT,
  hostLabel,
  idleCores,
  LEGACY_HOST,
  type MacReading,
  macDiskWhy,
  macIdleCores,
  REMOTE_READING_MAX_AGE_MS,
  type RemoteOffer,
  STEP_LOAD_PER_CORE,
  STEP_ROOT,
  type StepHostKind,
} from '../../kernel/step-hosts.ts'
import { headroomMib } from './costs.ts'

/** What the VPS reported at its newest probe (`ssh <target>`: /proc/meminfo, /proc/loadavg, nproc, df of the home). */
export interface RemoteReading {
  at: Date
  cores: number
  /** the 1-minute load average */
  load1: number
  ramMib: number
  /** MemAvailable */
  availableMib: number
  diskSizeBytes: number
  diskUsedBytes: number
  /**
   * Production's own pressure stall (`system.slice`'s memory and io `some avg10`, percent): the steps run in their own
   * slice, so their own reclaim does not read as production being squeezed. Null: not readable.
   */
  memoryPressure: number | null
  ioPressure: number | null
  /** the share of all cores busy over one second, percent; absent: not read */
  cpuBusyPct?: number
  /**
   * The mean of the host's last served busy shares (at least three, under three minutes old): what its cores were busy
   * with over time. Absent: not enough readings.
   */
  cpuBusyMeanPct?: number
  /** a MacBook alone: the Mac's own figures; null: they could not be read; absent: any other host */
  mac?: MacReading | null
  /** a MacBook alone: the free bytes of the Mac's own data volume; null: not read; absent: any other host */
  macDiskFreeBytes?: number | null
  /** swap in use, MiB; absent: not read */
  swapUsedMib?: number
  /** the host's swap, MiB; absent: not read, counted as none */
  swapTotalMib?: number
  /** the kit and lead image a start on the host takes now; absent: it has none, or takes no lead */
  leadKit?: string
  leadImage?: string
}

/**
 * The share of the disk no step may push the VPS past: the line ClickStack's "Infra filesystem >= 85%" alert pages on for
 * the VPS and the homelab (the mini's own is 93 %). A step that would cross it would page the owner for the factory's own
 * copies.
 */
export const DISK_CEILING_PCT = 85

/**
 * What one copy of a project takes on the VPS when it is new: the tree, its `node_modules` and its share of the bun cache.
 * Measured for basalt-ui on 2026-11-17: 0.2 GiB of tree, 1.5 GiB of `node_modules`, 1.5 GiB of cache.
 */
const COPY_BYTES = 3.2 * 1024 ** 3

/**
 * What the step host keeps (issue 2035, `adapters/remote/trim.ts`). A slot copy whose slot has run no step for this many
 * days is removed (the worktree and its `.run` directory; the next step of that slot checks it out and installs again).
 */
export const COPY_IDLE_DAYS = 7

/**
 * Past either line the 7 days are too long (issue 4611, 2026-12-03: 24 GiB held with every copy used within the week). Over
 * `DISK_TRIM_PCT` percent of the host's disk used, a copy idle `PRESSURE_IDLE_DAYS` goes; and while the whole step
 * directory is over `ROOT_CAP_GIB` (the `factory-steps` row of the VPS's disk budget), copies go least recently used first.
 * The ceiling holds the cache, the bare repositories (1.6 GiB, 2026-12-11) and the copies in use: under what those take
 * every pass removes copies the next steps install again (issue 6927, at 12 GiB).
 */
export const DISK_TRIM_PCT = 75
export const PRESSURE_IDLE_DAYS = 1
export const ROOT_CAP_GIB = 20

/**
 * What the factory's step images may take on a step host, in GiB, their sizes summed as docker lists them (a shared base
 * counts in each). Past it those idle the longest go, though younger than their idle age: every repo's lockfile change
 * makes a new one, and on the VPS they took 14 GiB of a disk that stops taking leads at 78 % (issue 13816).
 */
export const STEP_IMAGES_CAP_GIB = 14

/** An image a step used within this is not removed for the ceiling: its repo is at work. */
export const STEP_IMAGE_SETTLE_MINUTES = 60

/**
 * A scratch directory `~/exp<issue>` of the VPS's home (a lead's experiment for that Issue: bench logs, bundles, a clone with
 * its `node_modules`; 13 GB at 8 of them, 2026-11-20) in which no file or directory changed for this many days is removed.
 * A lead writes into its directory every few minutes while it works, and nothing in it is the only copy of anything. The
 * directory of a closed Issue goes at any age: the host's root sweep removes it (see `trim.ts`).
 */
export const EXP_IDLE_DAYS = 2

/** A bun cache entry no install has read for this many days is removed. */
export const CACHE_IDLE_DAYS = 14

/**
 * The bun cache's ceiling in GiB: past it the idle age tightens (7, 3, 1 days) until it fits. Measured 2026-12-11: eight
 * projects' entries are 9.8 GiB, all read within a day.
 */
export const CACHE_CAP_GIB = 12

/**
 * A lead's checkout on a lead host (`factory-leads/work/<key>`) is removed once no container holds it, no file in it changed
 * for this long, and its attempt has ended (the Issue is closed, or on a later attempt); it is saved first on the host (`leadPassScript` in `trim.ts`: HEAD, uncommitted files and every ref, as `late/<key>/save.bundle`), the mini fetches that save as `refs/factory/late/<key>` (every other ref under `refs/factory/late-all/<key>/`), and a failed save or fetch keeps it; the host's copy goes with the clone. Its out repository stays:
 * what the lead pushed is the record.
 */
export const LEAD_IDLE_MINUTES = 120

/**
 * Every step pushes a snapshot nothing references later, so a step host's bare repository grows without a bound (issue
 * 10209). One over either line is packed with `git gc`, at most once in `GC_EVERY_DAYS`, one repository a trim.
 */
export const GC_PACKS = 20
export const GC_MIB = 500
export const GC_EVERY_DAYS = 1

/**
 * Over this share of a step host's docker disk the box reaper ends boxes still in use, least recently used first, until
 * the disk is back under it (issue 11761: at `DISK_TRIM_PCT` the trim leaves the disk right at its line, so every settled
 * box ended at once). Each leaves room before steps are refused: a server's ceiling is `DISK_CEILING_PCT`, where the infra
 * alert pages too, and an offering host's is `DISK_FULL_PCT`.
 */
export const BOX_DISK_PCT = { server: 82, 'runner-mode': 85, rented: 82 } as const satisfies Record<
  StepHostKind,
  number
>

/**
 * The boxes the disk line may end in a row without the reading falling below its lowest since it went over: past them
 * ending boxes frees nothing that counts (something else holds the disk), so none ends for it until it falls (issue
 * 12221: 33 boxes in 40 minutes). Three, because one box is under 1 % of the VPS's disk.
 */
export const BOX_DISK_MISSES = 3

/** A warm box in which no caller came and no run ended for this long is removed (`adapters/remote/boxes.ts`). */
export const BOX_IDLE_MINUTES = 30
/** A box this fresh is between its opening and its run: the host's lines leave it alone. */
export const BOX_SETTLE_MINUTES = 3

/** A step image of this revision no step used for this many days is removed: the next step of its bun and platform builds it again. */
export const STEP_IMAGE_IDLE_DAYS = 3

/** A repo's own step image no step used for this many days is removed. */
export const REPO_IMAGE_IDLE_DAYS = 7

/** The build cache's ceiling in GB, and the one while the disk is over `DISK_TRIM_PCT`. */
export const BUILD_CACHE_GB = 5
export const PRESSURE_BUILD_CACHE_GB = 3

/**
 * The lines of a rented host, whose data disk is 20 GiB: with the VPS's, the build cache alone filled it until no new copy
 * fit under its ceiling, and no step came whose end would have trimmed it. The images of two projects take 6.3 GiB in
 * the classic store `scripts/instabox-setup.ts` sets (issue 13917): under the ceiling, so neither is built again each hour.
 */
export const RENTED_TRIM = { diskPct: 60, buildCacheGb: 2, pressureBuildCacheGb: 1, imagesCapGib: 7 } as const

/** The soonest a trim asked for out of turn (a disk that crossed `DISK_TRIM_PCT`, a step that found it full) follows the last. */
export const TRIM_SOON_MS = 600_000

/** How often the step host is trimmed at most: the copies a busy hour makes again can put it back over its ceiling. */
export const TRIM_EVERY_MS = 3_600_000

/** While queued Issues wait for the mini, a step host may end a step this many times later than the mini would. */
const SHORT_TOLERANCE = 1.7

/**
 * A step that is declared remote (or has shown two green runs off the mini) goes to a free step host first. It stays on the
 * mini only when its own runs of the last `PREFER_WINDOW_MS` show the host slower by more than `PREFER_TOLERANCE` (the
 * median run, tree sync included, from at least `PREFER_MIN_RUNS` runs on the host and one on the mini; with fewer on the
 * host, the host is tried).
 */
export const PREFER_WINDOW_MS = 7 * 86_400_000
const PREFER_MIN_RUNS = 5
export const PREFER_TOLERANCE = 1.2

/**
 * While queued Issues wait on the mini, a preferred host stays in use up to this many times the mini's median: a slower
 * step there frees the mini's memory and CPU, which a waiting lead needs more than the step needs the minutes.
 */
const PREFER_SHORT_TOLERANCE = 3

/** The window a host's slowdown is learned over, and the steps run on both it needs before the prior gives way. */
export const SLOWDOWN_WINDOW_MS = 14 * 86_400_000
export const SLOWDOWN_MIN_STEPS = 3

/**
 * The least memory a step container gets off the mini, whatever its learned peak. With no swap a step at its ceiling
 * re-reads its files from disk for minutes before it is killed (issue 6927: a 1 GiB container, 884 023 major faults).
 */
const MIN_CEILING_MIB = 2048

/**
 * A step's memory ceiling on a step host: 1.5 times its learned peak, at least 2 GiB, and never below the largest peak
 * it has shown (`maxMib`; a step whose p80 hides one heavy run is not killed under it), nor below the step's stated
 * `minMemory` (`minMib`: peaks learned from warm runs say nothing of a cold build). A runaway stops there, not in
 * production.
 */
export const memoryCeilingMib = (peakMib: number, maxMib = 0, minMib: number | null = null): number =>
  Math.max(MIN_CEILING_MIB, Math.ceil(peakMib * 1.5), maxMib, Math.ceil(minMib ?? 0))

/** A step as the VPS's fit weighs it. */
export interface RemoteStep {
  peakMib: number
  cores: number
  /** it would run natively on the host, which takes only so many such steps at once */
  native?: boolean
}

/**
 * Why a host is too small for a step whatever runs there (project.yaml `steps.<name>.minMemory`, against RAM plus swap;
 * never the free memory: what fails is an allocation the kernel refuses on the whole host). Null: large enough, or no
 * size stated. Such a host is no option at all, so a caller pinned to it joins the mini's line.
 */
export function tooSmallWhy(reading: RemoteReading, minMib: number | null, host: string): string | null {
  const sizeAll = reading.ramMib + (reading.swapTotalMib ?? 0)
  if (minMib === null || sizeAll >= minMib) return null
  return `${hostLabel(host)} has ${gib(sizeAll)} of RAM and swap, the step needs ${gib(minMib)}`
}

/**
 * A step holding a VPS slot: its learned peak and cores, its grant time (null: not granted yet), and what its container
 * holds now (absent: not read).
 */
export interface RemoteHolder {
  peakMib: number
  cores: number
  grantedAt?: Date | null
  heldMib?: number
  /** it runs natively, beside the host's VM: its memory and cores are in no reading */
  native?: boolean
}

/** Whether `cwd` is in `worktree` itself, not in a lead's worktree nested in that checkout. */
const inWorktree = (cwd: string | null, worktree: string): boolean =>
  cwd === worktree ||
  (cwd?.startsWith(`${worktree}/`) === true && !cwd.slice(worktree.length).includes('/.claude/worktrees/'))

/**
 * What each holder's container holds now, by holder id: its own step container, else the warm box of its worktree (the
 * one holding most, each box counted for one holder). A holder is absent when nothing was read for it, or the reading is
 * older than its grant: it then counts its whole peak.
 */
export function heldMibOf(
  holders: readonly { id: string; cwd: string | null; grantedAt: Date | null }[],
  probed: {
    reading: { at: Date }
    steps: readonly { id: string; heldMib?: number }[]
    boxes?: readonly { worktree: string; heldMib: number }[]
  } | null,
): Map<string, number> {
  const held = new Map<string, number>()
  if (probed === null) return held
  const boxes = [...(probed.boxes ?? [])].sort((a, b) => b.heldMib - a.heldMib)
  for (const holder of holders) {
    if (holder.grantedAt === null || holder.grantedAt > probed.reading.at) continue
    const own = probed.steps.find((step) => step.id === holder.id)
    if (own) {
      if (own.heldMib !== undefined) held.set(holder.id, own.heldMib)
      continue
    }
    const at = boxes.findIndex((box) => inWorktree(holder.cwd, box.worktree))
    const [box] = at === -1 ? [] : boxes.splice(at, 1)
    if (box) held.set(holder.id, box.heldMib)
  }
  return held
}

const gib = (mib: number): string => `${(mib / 1024).toFixed(1)} GiB`

/** Why the VPS takes no step now. `away`: the host says it does not serve. `offered`: it serves, and every slot it offers is taken. */
export type RemoteRefusal = 'probe' | 'held' | 'away' | 'offered' | 'pressure' | 'disk' | 'memory' | 'cores'

/**
 * The refusal as a waiter's reason says it: no figures, because `factory slot run` prints a line each time the reason
 * changes, and a figure that moves every second (a probe's age, the free memory) would print one a second.
 */
export const refusalWords = (kind: RemoteRefusal, host: string): string => {
  const label = hostLabel(host)
  return {
    probe: `${label} has not answered its probe lately`,
    held: `${label} is held after runs that never started`,
    away: `${label} is not serving steps now`,
    offered: `${label} offers no free slot`,
    pressure: `production on ${label} is under pressure, or its pressure is not readable`,
    disk: `${label} disk has no room under its ceiling`,
    memory: `${label} has not enough free memory for it`,
    cores: `${label} has no idle cores for it`,
  }[kind]
}

/**
 * Why a host that answered takes no step at all now, whatever the step: held, not serving, every offered slot taken, or
 * production under pressure. Null: it takes steps. Shared by placement (`decideRemote`) and by admission (`runs-away.ts`).
 */
export function hostRefusal(input: {
  reading: RemoteReading
  /** the steps running or placed on it */
  holding: number
  pressure: PressureThreshold
  label: string
  offer?: RemoteOffer | undefined
  heldWhy?: string | undefined
}): { grant: false; why: string; kind: RemoteRefusal } | null {
  const { reading, label } = input
  if (input.heldWhy !== undefined) return { grant: false, kind: 'held', why: input.heldWhy }
  // a host that says it does not serve takes none; one that serves takes no more than it offers (steps running go on)
  if (input.offer && !input.offer.serving)
    return { grant: false, kind: 'away', why: `${label} is not serving steps: ${input.offer.why}` }
  if (input.offer && input.holding >= input.offer.offered)
    return {
      grant: false,
      kind: 'offered',
      why: `${label} offers ${input.offer.offered} slots and ${input.holding} are taken`,
    }
  // the tripwire fails closed: a host whose production pressure cannot be read takes no step
  if (reading.memoryPressure === null || reading.ioPressure === null)
    return { grant: false, kind: 'pressure', why: `${label}'s production pressure (system.slice PSI) is not readable` }
  const squeezed = (
    [
      ['memory', reading.memoryPressure, input.pressure.memory],
      ['io', reading.ioPressure, input.pressure.io],
    ] as const
  ).find(([, pct, line]) => typeof pct === 'number' && pct > line)
  if (squeezed)
    return {
      grant: false,
      kind: 'pressure',
      why: `production on ${label} is stalled on ${squeezed[0]} (${squeezed[1]} % of the last 10 s, over ${squeezed[2]} %)`,
    }
  return null
}

const coresWords = (who: string, idle: number, needs: number): string =>
  `${who} has ${Math.max(0, Math.round(idle * 10) / 10)} idle cores, the step is learned to take ${Math.round(needs * 10) / 10}`

/**
 * Whether the VPS has room for `step` now, by its reading. Memory: the step's peak fits in what is available after what
 * the running steps will still take and the headroom (the mini's rule: 2 GiB or 8 % of RAM). What a running step holds
 * is already gone from the available figure, so it counts its peak less that (its whole peak when unread). Cores: the step's learned cores fit in the idle ones (cores
 * less the load, which counts production and the running steps alike). Disk: the copy fits under `DISK_CEILING_PCT`.
 */
export function decideRemote(input: {
  reading: RemoteReading | null
  now: Date
  holders: readonly RemoteHolder[]
  step: RemoteStep
  /** a copy of this project is already on the VPS: no new copy's bytes */
  copyExists: boolean
  /** the lines above which production's pressure refuses a step (`pressureThreshold`) */
  pressure: PressureThreshold
  /** the host's name, for the words */
  host?: string
  /** the host's own word on whether it serves and how many steps it takes; absent: an always-on host */
  offer?: RemoteOffer | undefined
  /** why the host is held after runs that never started (`host-hold.ts`); absent: it is not */
  heldWhy?: string | undefined
}): { grant: true } | { grant: false; why: string; kind: RemoteRefusal } {
  const { reading, now, step } = input
  const label = hostLabel(input.host ?? LEGACY_HOST)
  if (reading === null) return { grant: false, kind: 'probe', why: `${label} has not answered its probe yet` }
  const age = now.getTime() - reading.at.getTime()
  if (age > REMOTE_READING_MAX_AGE_MS)
    return { grant: false, kind: 'probe', why: `${label} has not answered its probe for ${Math.round(age / 1000)} s` }
  const closed = hostRefusal({ ...input, reading, holding: input.holders.length, label })
  if (closed) return closed
  const natives = input.holders.filter((holder) => holder.native).length
  const atMost = input.offer?.native ?? 0
  if (step.native && natives >= atMost)
    return { grant: false, kind: 'offered', why: `${label} takes ${atMost} native steps at once and ${natives} run` }
  const copy = input.copyExists ? 0 : COPY_BYTES
  const usedPct = ((reading.diskUsedBytes + copy) / reading.diskSizeBytes) * 100
  // a host that says what it offers (the MacBook) has its docker disk to itself and no alert on it
  const ceiling = input.offer ? DISK_FULL_PCT : DISK_CEILING_PCT
  if (usedPct > ceiling)
    return {
      grant: false,
      kind: 'disk',
      why: `${label} disk would be ${Math.round(usedPct)} % full, over its ceiling of ${ceiling} %`,
    }
  const macDisk = macDiskWhy(reading)
  if (macDisk !== null) return { grant: false, kind: 'disk', why: `${label}: ${macDisk}` }
  const held = input.holders.reduce((sum, h) => sum + Math.max(0, h.peakMib - (h.heldMib ?? 0)), 0)
  const room = reading.availableMib - headroomMib(reading.ramMib)
  if (step.peakMib + held > room)
    return {
      grant: false,
      kind: 'memory',
      why: `${label} has ${gib(Math.max(0, room - held))} free for a step after its headroom and ${input.holders.length} running, the step needs ${gib(step.peakMib)}`,
    }
  // a busy mean says the cores are busy; a load over twice the cores says threads wait for real, whatever the mean
  if (
    input.holders.length > 0 &&
    reading.cpuBusyMeanPct !== undefined &&
    reading.load1 > STEP_LOAD_PER_CORE * reading.cores
  )
    return {
      grant: false,
      kind: 'cores',
      why: `${label} has a load of ${Math.round(reading.load1 * 10) / 10} on ${reading.cores} cores`,
    }
  // a MacBook's own processors also run what is no step of the factory's: not even the first step passes them
  const onMac = macIdleCores({ reading, holders: input.holders, now })
  if (onMac !== undefined && step.cores > onMac)
    return { grant: false, kind: 'cores', why: coresWords(`${label}'s Mac`, onMac, step.cores) }
  const idle = idleCores({ reading, holders: input.holders, now })
  if (input.holders.length > 0 && step.cores > idle)
    return { grant: false, kind: 'cores', why: coresWords(label, idle, step.cores) }
  return { grant: true }
}

/**
 * How long the caller would still wait on the mini: the slot that frees for it is the `ahead + 1`-th to end. Each holder
 * ends after its learned run less what it has run (unknown: the median); past the holders, the next round takes a median
 * run each. A holder past its learned run reads 0 here while it still holds its slot (the load tripwire keeps slots closed),
 * so the estimate is never below the time the caller has already waited.
 */
export function expectedMiniWaitMs(input: {
  remainingMs: readonly number[]
  ahead: number
  medianRunMs: number
  waitedMs: number
}): number {
  const remaining = [...input.remainingMs].sort((a, b) => a - b)
  const estimate =
    remaining.length === 0
      ? 0
      : (remaining[input.ahead % remaining.length] ?? 0) +
        Math.floor(input.ahead / remaining.length) * input.medianRunMs
  return Math.max(estimate, input.waitedMs)
}

/**
 * The queue waits (the interval kinds) that say the mini itself is what queued Issues wait for. Besides them the mini counts
 * short while its load gate would hold the step now (`loadGateOver`): the wait is not open yet when the step is placed.
 */
export const MINI_SHORT_WAITS: readonly string[] = ['load', 'memory', 'aim']

/**
 * Whether the step is worth sending to one step host. Its run there (learned, else the mini's run times the host's
 * `slowdown`) is held against the expected mini wait plus the mini run. With the mini to spare, the host must end it
 * sooner, and a step with no run learned anywhere goes when the mini has a wait to save. While queued Issues wait for the
 * mini's load, memory or lead aim (`miniShort`), a free slot there is not free: the step goes as long as the host ends it
 * within `SHORT_TOLERANCE` times that, and so does a step with no run learned.
 */
export function worthTheVps(input: {
  miniRunMs: number | null
  vpsRunMs: number | null
  expectedWaitMs: number
  miniShort: boolean
  slowdown?: number
}): boolean {
  const { miniRunMs, expectedWaitMs, miniShort, slowdown = DEFAULT_SLOWDOWN } = input
  if (miniRunMs === null && input.vpsRunMs === null) return miniShort || expectedWaitMs > 0
  const mini = miniRunMs ?? (input.vpsRunMs ?? 0) / slowdown
  const away = input.vpsRunMs ?? mini * slowdown
  const onMini = expectedWaitMs + mini
  // a millisecond's grace: with only the host's run learned, `mini` is that run over the slowdown, and multiplying back
  // can round just under it
  return miniShort ? away <= onMini * SHORT_TOLERANCE + 1 : away < onMini
}

/**
 * Whether a step's own figures show a host slower than the mini by more than a fifth (more than `PREFER_SHORT_TOLERANCE`
 * times while the mini is short): its medians over the preference window.
 */
export function slowerThanMini(input: {
  hostRuns: number
  hostRunMs: number | null
  miniRunMs: number | null
  miniShort: boolean
}): boolean {
  const { hostRuns, hostRunMs, miniRunMs, miniShort } = input
  if (hostRuns < PREFER_MIN_RUNS || hostRunMs === null || miniRunMs === null) return false
  return hostRunMs > miniRunMs * (miniShort ? PREFER_SHORT_TOLERANCE : PREFER_TOLERANCE)
}

/**
 * A step host as the ranking weighs it for one step: its learned run there (null: never) and its slowdown. `prefer`: the
 * step is declared remote or proven off the mini, so the host takes it unless it `slower` (`slowerThanMini`).
 */
export interface HostRun {
  name: string
  runMs: number | null
  slowdown: number
  prefer?: boolean
  slower?: boolean
  /** the step runs there as a second-choice platform (`sparePlatforms`): taken while the mini's places rule or its wait keeps the step off the mini */
  spare?: boolean
}

/**
 * The hosts by expected finish of one step, soonest first, each with whether the move is worth it. A host with room takes
 * a step at once, so its finish is its run: the learned one, else the mini's times its slowdown. With no mini run learned,
 * the mini's is read back from the hosts that learned one. Hosts with nothing to go by order by slowdown, then as listed.
 * A host that is preferred for the step (`HostRun.prefer`) is worth it too while its own figures do not show it slower than
 * the mini, even with a mini slot free.
 */
export function rankHosts(input: {
  miniRunMs: number | null
  hosts: readonly HostRun[]
  expectedWaitMs: number
  miniShort: boolean
}): { name: string; worth: boolean }[] {
  const { expectedWaitMs, miniShort } = input
  const readBack = input.hosts.flatMap((h) => (h.runMs === null ? [] : [h.runMs / h.slowdown]))
  const mini = input.miniRunMs ?? (readBack.length === 0 ? null : Math.min(...readBack))
  return input.hosts
    .map((host) => {
      const run = host.runMs ?? (mini === null ? null : mini * host.slowdown)
      return {
        name: host.name,
        run: run ?? Number.MAX_SAFE_INTEGER,
        slowdown: host.slowdown,
        // a step with a run unlearned on either side goes while the mini is short, whatever the host's slowdown says
        // a second choice ends it strictly sooner than the wait plus the mini run, with no preference or tolerance
        worth:
          host.spare === true
            ? expectedWaitMs > 0 &&
              worthTheVps({
                miniRunMs: mini,
                vpsRunMs: run,
                slowdown: host.slowdown,
                expectedWaitMs,
                miniShort: false,
              })
            : (host.prefer === true && host.slower !== true) ||
              (miniShort && (input.miniRunMs === null || host.runMs === null)) ||
              worthTheVps({ miniRunMs: mini, vpsRunMs: run, slowdown: host.slowdown, expectedWaitMs, miniShort }),
      }
    })
    .sort((a, b) => a.run - b.run || a.slowdown - b.slowdown)
    .map(({ name, worth }) => ({ name, worth }))
}

/** A host's slot numbers in use, and the lowest free one: a slot number is a copy of the project on that host. */
export const freeRemoteSlot = (taken: ReadonlySet<number>): number => {
  let n = 1
  while (taken.has(n)) n++
  return n
}

/**
 * The platform a step runs as on a host: the first of the host's list the step's image builds for, so a host lists its
 * native one first. A host that names none runs its own, taken as linux/amd64, with no platform word. Null: none in common.
 */
export function platformOn<P extends string>(
  host: readonly P[],
  step: readonly string[],
): { platform: P | undefined } | null {
  if (host.length === 0) return step.includes('linux/amd64') ? { platform: undefined } : null
  const platform = host.find((p) => step.includes(p))
  return platform === undefined ? null : { platform }
}

/** A host's worktree of a project for a slot, relative to the remote user's home. */
export const copyDirOf = (project: string, slot: number, root: string = STEP_ROOT): string =>
  `${root}/${project}/${slot}`

/** The project's bare repository on a host, which every slot's worktree shares. */
export const bareRepoOf = (project: string, root: string = STEP_ROOT): string => `${root}/${project}.git`

/**
 * The cores a step may count on: the idle ones at the grant (`idleCores`), at least 1. The step reads them as
 * `FACTORY_STEP_CORES` and may run that many processes; production still wins any core it wants back.
 */
export const grantedCores = (input: { reading: RemoteReading; holders: readonly RemoteHolder[]; now: Date }): number =>
  Math.max(1, Math.floor(idleCores(input)))
