import { isSharedMemoryProgram } from '../../kernel/throughput-limits.ts'
import { type WorktreeRef, worktreeOwners } from './leadcost.ts'

/** Who a process works for (`migrations/1022_host_classes.sql`). */
const PROCESS_CLASSES = ['lead', 'step', 'tenant', 'factory', 'system', 'owner', 'other'] as const
/** The busy CPU no class holds: no process has it, so it is only ever a class row (`unseenRow`). */
const UNSEEN_CLASS = 'unseen'
export type ProcessClass = (typeof PROCESS_CLASSES)[number]

/** One process of the minute's `top`, with what `ps`, `lsof` and `launchctl` said about it. */
export interface SnapshotProc {
  pid: number
  ppid: number
  /** top's MEM: the physical footprint */
  footprintKib: number
  /** the CPU time it has used since it started; null when top did not say */
  cpuMs: number | null
  /** the CPU time of its ended and reaped children since it started; null when unreadable (another user's process) */
  childCpuMs: number | null
  /** the program's name (no arguments) */
  name: string
  /** the owning user; null when ps did not list the process */
  user: string | null
  /** the executable's path as the command line starts (a bundle path with its spaces); null when unknown */
  exe: string | null
  /** the launchd label of a job launchd started (in the user's domain); null otherwise */
  label: string | null
  /** `FACTORY_SESSION` of the process's environment (`lead-<issue>-<attempt>`) */
  session: string | null
  /** set on a `factory slot run` holder: its `--name` */
  slot: string | null
  /** `FACTORY_SLOT_ACTIVE=1` in its environment: it runs inside a held slot */
  slotActive: boolean
  /** the Lima (Colima) instance its command line or open files name */
  vm: string | null
  /** the working directory; null when lsof did not say */
  cwd: string | null
  /** of a make: the first target on its command line; null otherwise */
  target: string | null
}

export interface ClassedProc {
  pid: number
  ppid: number
  name: string
  footprintKib: number
  /** the CPU time used since the last snapshot; null when there was none */
  cpuMs: number | null
  class: ProcessClass
  repo: string | null
  tenant: string | null
  issue: number | null
  step: string | null
}

export interface ClassInput {
  procs: readonly SnapshotProc[]
  /** the attempts' worktrees, live or recently ended */
  worktrees: readonly WorktreeRef[]
  /** the server's own pid: its launchd job is the factory */
  selfPid: number
  /** directories whose processes, and their jobs, are the factory's (its release) */
  factoryDirs: readonly string[]
  /** the CPU each pid used since the last snapshot */
  cpuSince: ReadonlyMap<number, number | null>
}

const SESSION = /^lead-(\d+)-(\d+)$/
const SYSTEM_PATH = /^\/(System|usr\/libexec|usr\/sbin|usr\/bin|sbin|bin)\//
const APP_BUNDLE = /^\/(?!System\/).*?\.app\/Contents\//
const LEAD_PREFIX = /^factory-\d+-\d+ /

const inside = (cwd: string, dir: string): boolean => cwd === dir || cwd.startsWith(`${dir.replace(/\/+$/, '')}/`)

/** A slot run's name as the step costs read it: a lead's `factory-<issue>-<attempt> ` prefix is dropped. */
export const stepName = (slot: string): string => slot.replace(LEAD_PREFIX, '')

/**
 * What runs under a slot run: each `factory slot run` holder's tree (pid to the step's name), and a process inside a held
 * slot whose holder is not seen (name null). The class `step` is exactly these, and the lead cost leaves them out.
 */
export function stepNames(procs: readonly SnapshotProc[]): Map<number, string | null> {
  const children = new Map<number, number[]>()
  for (const proc of procs) {
    if (proc.pid !== proc.ppid) children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc.pid])
  }
  const steps = new Map<number, string | null>()
  for (const proc of procs) {
    if (proc.slot === null) continue
    const name = stepName(proc.slot) || null
    const stack = [proc.pid]
    const seen = new Set<number>()
    while (stack.length > 0) {
      const pid = stack.pop() as number
      if (seen.has(pid)) continue
      seen.add(pid)
      if (!steps.has(pid)) steps.set(pid, name)
      stack.push(...(children.get(pid) ?? []))
    }
  }
  for (const proc of procs) if (proc.slotActive && !steps.has(proc.pid)) steps.set(proc.pid, null)
  return steps
}

/** the lead's own program: Claude Code also runs under its bare version number */
const AGENT = /^(?:claude|opencode(?:\.exe)?|\d+\.\d+\.\d+)$/
const LEAD_PROGRAMS = new Set(['git', 'gh', 'bun', 'node', 'rg', 'factory', 'agw', 'jq', 'python3'])

/**
 * What a lead's process outside a test slot is doing, the `step` of its row: `make <target>` of the nearest make above
 * it or itself, else `agent` for the agent's own program, a listed program's name, or `other`. Never an argument.
 */
function leadStep(proc: SnapshotProc, byPid: ReadonlyMap<number, SnapshotProc>): string {
  const seen = new Set<number>()
  for (let at: SnapshotProc | undefined = proc; at && !seen.has(at.pid); at = byPid.get(at.ppid)) {
    seen.add(at.pid)
    if (at.name === 'make' || at.name === 'gmake' || at.name === 'gnumake') {
      if (at.target !== null) return `make ${at.target}`
      break
    }
  }
  if (AGENT.test(proc.name)) return 'agent'
  return LEAD_PROGRAMS.has(proc.name) ? proc.name : 'other'
}

const isSystemUser = (user: string | null): boolean => user === 'root' || (user?.startsWith('_') ?? false)

/**
 * Gives every process of a snapshot its class, first rule that holds:
 *
 * 1. `step`: a `factory slot run` holder, everything under it, and any process with `FACTORY_SLOT_ACTIVE=1`; its repo and
 *    Issue are the lead's it runs under.
 * 2. `lead`: the tree of an attempt's worktree (`worktreeOwners`, the lead cost's rule), or a process whose
 *    `FACTORY_SESSION` names an attempt (a browser reparented to launchd), with everything under it; its step is
 *    `leadStep`'s name.
 * 3. `factory`: the launchd job the server runs in, and every job with a process working in the factory's directories.
 * 4. By the launchd job (the ancestor launchd started): a Lima VM, its helpers and anything naming its instance are the
 *    tenant `vm:<instance>`; pid 0 and 1, root and `_` users, and jobs whose program is under `/System`, `/usr`, `/bin`
 *    or `/sbin` or labelled `com.apple.` are `system`; an application (labelled `application.`, or an unlabelled app
 *    bundle outside `/System`: Chrome, Obsidian, the owner's terminals in Herdr) is the `owner`'s; any other labelled job
 *    (a LaunchAgent) is the tenant of its label.
 * 5. `other`: what is left (an orphan with no label).
 */
export function assignClasses(input: ClassInput): ClassedProc[] {
  const byPid = new Map(input.procs.map((proc) => [proc.pid, proc]))
  const children = new Map<number, number[]>()
  for (const proc of input.procs) {
    if (proc.pid !== proc.ppid) children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc.pid])
  }
  const descendants = (roots: Iterable<number>): Set<number> => {
    const seen = new Set<number>()
    const stack = [...roots]
    while (stack.length > 0) {
      const pid = stack.pop() as number
      if (seen.has(pid)) continue
      seen.add(pid)
      stack.push(...(children.get(pid) ?? []))
    }
    return seen
  }
  /** the launchd job a process belongs to: its last ancestor below pid 1 (itself when launchd is its parent or unknown) */
  const jobOf = (pid: number): number => {
    let current = pid
    for (let hops = 0; hops < 256; hops += 1) {
      const proc = byPid.get(current)
      if (!proc || proc.ppid <= 1 || !byPid.has(proc.ppid)) return current
      current = proc.ppid
    }
    return current
  }

  // leads: the worktree trees, then the session roots
  const owners = worktreeOwners(input.procs, input.worktrees)
  const attempts = new Map(input.worktrees.map((w, index) => [`${w.issue}-${w.attempt}`, index]))
  const sessionLead = new Map<number, { index: number | null; issue: number }>()
  for (const proc of input.procs) {
    const match = proc.session === null ? null : SESSION.exec(proc.session)
    if (!match || owners.has(proc.pid)) continue
    const index = attempts.get(`${match[1]}-${match[2]}`) ?? null
    for (const pid of descendants([proc.pid])) {
      if (!owners.has(pid) && !sessionLead.has(pid)) sessionLead.set(pid, { index, issue: Number(match[1]) })
    }
  }
  const leadOf = (pid: number): { repo: string | null; issue: number | null } | null => {
    const index = owners.get(pid)
    if (index !== undefined) {
      const worktree = input.worktrees[index]
      return worktree ? { repo: worktree.repo, issue: worktree.issue } : null
    }
    const session = sessionLead.get(pid)
    if (!session) return null
    const worktree = session.index === null ? undefined : input.worktrees[session.index]
    return { repo: worktree?.repo ?? null, issue: worktree?.issue ?? session.issue }
  }

  const steps = stepNames(input.procs)

  // the factory's jobs
  const factoryJobs = new Set<number>([jobOf(input.selfPid)])
  for (const proc of input.procs) {
    if (proc.cwd !== null && input.factoryDirs.some((dir) => inside(proc.cwd as string, dir))) {
      factoryJobs.add(jobOf(proc.pid))
    }
  }

  const byJob = (proc: SnapshotProc, job: SnapshotProc | undefined): Pick<ClassedProc, 'class' | 'tenant'> => {
    const vm = proc.vm ?? job?.vm ?? null
    if (vm !== null) return { class: 'tenant', tenant: `vm:${vm}` }
    if (proc.pid <= 1 || isSystemUser(proc.user)) return { class: 'system', tenant: null }
    if (!job) return { class: 'other', tenant: null }
    if (job.pid <= 1 || isSystemUser(job.user)) return { class: 'system', tenant: null }
    const label = job.label
    const app = job.exe !== null && APP_BUNDLE.test(job.exe)
    if (label?.startsWith('application.') || (app && !label)) return { class: 'owner', tenant: null }
    if (label?.startsWith('com.apple.') || (job.exe !== null && SYSTEM_PATH.test(job.exe))) {
      return { class: 'system', tenant: null }
    }
    return label ? { class: 'tenant', tenant: label } : { class: 'other', tenant: null }
  }

  return input.procs.map((proc) => {
    const base = {
      pid: proc.pid,
      ppid: proc.ppid,
      name: proc.name,
      footprintKib: proc.footprintKib,
      cpuMs: input.cpuSince.get(proc.pid) ?? null,
    }
    const lead = leadOf(proc.pid)
    if (steps.has(proc.pid)) {
      return {
        ...base,
        class: 'step',
        repo: lead?.repo ?? null,
        tenant: null,
        issue: lead?.issue ?? null,
        step: steps.get(proc.pid) ?? null,
      }
    }
    if (lead) {
      const step = leadStep(proc, byPid)
      return { ...base, class: 'lead', repo: lead.repo, tenant: null, issue: lead.issue, step }
    }
    const job = jobOf(proc.pid)
    if (factoryJobs.has(job)) return { ...base, class: 'factory', repo: null, tenant: null, issue: null, step: null }
    return { ...base, ...byJob(proc, byPid.get(job)), repo: null, issue: null, step: null }
  })
}

/** One row of `host_class_samples`: a class, repo, tenant, Issue and step summed over a minute. */
export interface ClassRow {
  class: ProcessClass | typeof UNSEEN_CLASS
  repo: string | null
  tenant: string | null
  issue: number | null
  step: string | null
  footprintMib: number
  /** null when no process of the row had a CPU figure */
  cpuMs: number | null
  procs: number
}

/**
 * The memory a minute's processes add up to. The processes of a shared-memory program (`isSharedMemoryProgram`: a
 * database cluster's postmaster, io workers, checkpointer and writer) each count the pages of one mapping they touched, so
 * summing them counts it once per process (2026-11-14: 5.3 GiB for a 2.5 GiB cluster). A cluster is a process and its
 * same-named children; it counts its largest process whole, and each other process at the size of the cluster's smallest
 * (the postmaster, which touches no shared page) or its own size when that is less: the private rest.
 */
function countedKib(procs: readonly ClassedProc[]): Map<number, number> {
  const counted = new Map(procs.map((proc) => [proc.pid, proc.footprintKib]))
  const shared = procs.filter((proc) => isSharedMemoryProgram(proc.name))
  const byPid = new Map(shared.map((proc) => [proc.pid, proc]))
  const clusters = new Map<number, ClassedProc[]>()
  for (const proc of shared) {
    const root = byPid.has(proc.ppid) ? proc.ppid : proc.pid
    clusters.set(root, [...(clusters.get(root) ?? []), proc])
  }
  for (const members of clusters.values()) {
    const largest = members.reduce((a, b) => (b.footprintKib > a.footprintKib ? b : a))
    const privateKib = Math.min(...members.map((proc) => proc.footprintKib))
    for (const proc of members) {
      if (proc !== largest) counted.set(proc.pid, Math.min(proc.footprintKib, privateKib))
    }
  }
  return counted
}

/** The processes with their classes summed per class, repo, tenant, Issue and step, largest first. */
export function classRows(procs: readonly ClassedProc[]): ClassRow[] {
  const rows = new Map<string, ClassRow & { kib: number }>()
  const counted = countedKib(procs)
  for (const proc of procs) {
    const key = JSON.stringify([proc.class, proc.repo, proc.tenant, proc.issue, proc.step])
    const row = rows.get(key) ?? {
      class: proc.class,
      repo: proc.repo,
      tenant: proc.tenant,
      issue: proc.issue,
      step: proc.step,
      footprintMib: 0,
      cpuMs: null,
      procs: 0,
      kib: 0,
    }
    row.kib += counted.get(proc.pid) ?? proc.footprintKib
    row.procs += 1
    if (proc.cpuMs !== null) row.cpuMs = (row.cpuMs ?? 0) + proc.cpuMs
    rows.set(key, row)
  }
  return [...rows.values()]
    .map(({ kib, ...row }) => ({ ...row, footprintMib: Math.round(kib / 1024) }))
    .sort((a, b) => b.footprintMib - a.footprintMib || b.procs - a.procs)
}

/** A process as the last snapshot saw it, for what its parent inherits when it ends. */
export interface SeenProc {
  ppid: number
  cpuMs: number | null
  /** the CPU of its ended and reaped children, its total since it started; null when unreadable */
  childCpuMs: number | null
  /** it ended while that snapshot was read, so its parent's total was already netted against it */
  ended: boolean
}

/** The host's counters of one snapshot; null where unreadable. */
export interface HostCounters {
  /** the CPU all cores have been busy since the boot, ms */
  busyMs: number | null
  /** the newest pid handed out */
  newestPid: number | null
}

/**
 * What the collector remembers between snapshots: the host counters, each process's CPU times and parent, and its
 * footprints of the last ten minutes.
 */
export interface SnapshotMemory extends HostCounters {
  at: number | null
  procs: ReadonlyMap<number, SeenProc>
  sizes: ReadonlyMap<number, readonly { at: number; kib: number }[]>
}

export const emptySnapshotMemory = (): SnapshotMemory => ({
  at: null,
  busyMs: null,
  newestPid: null,
  procs: new Map(),
  sizes: new Map(),
})

/** A pid whose CPU time went down is a new process. */
const reused = (now: number | null, before: SeenProc | undefined): boolean => now !== null && (before?.cpuMs ?? 0) > now

/**
 * `top` listed it, but its total could not be read a moment later though it could a snapshot ago: it ended in between,
 * and its parent's ended-children total already holds it. A process never read is taken as living: another user's cannot
 * be read at all.
 */
const endedSince = (proc: SnapshotProc, before: SeenProc | undefined): boolean =>
  proc.childCpuMs === null && typeof before?.childCpuMs === 'number' && !reused(proc.cpuMs, before)

/**
 * The CPU of the children that ended since the last snapshot, per living parent: the growth of its ended-children total,
 * less what was already counted while those children lived (their last seen times, handed up to the first ancestor that
 * is still there). This is what a once-a-minute sample sees of a test run's short-lived processes.
 */
function childCredit(procs: readonly SnapshotProc[], memory: SnapshotMemory): Map<number, number> {
  const credit = new Map<number, number>()
  if (memory.at === null) return credit
  const listed = new Map(procs.map((proc) => [proc.pid, proc]))
  const alive = new Set<number>()
  const gone = new Map<number, { ppid: number; ms: number }>()
  for (const proc of procs) {
    const before = memory.procs.get(proc.pid)
    if (!endedSince(proc, before)) alive.add(proc.pid)
    else gone.set(proc.pid, { ppid: proc.ppid, ms: (proc.cpuMs ?? 0) + (before?.childCpuMs ?? 0) })
  }
  /** the processes of the last snapshot whose pid a new one has taken since */
  const replaced: { ppid: number; ms: number }[] = []
  for (const [pid, seen] of memory.procs) {
    if (seen.ended || gone.has(pid)) continue
    const past = { ppid: seen.ppid, ms: (seen.cpuMs ?? 0) + (seen.childCpuMs ?? 0) }
    if (!alive.has(pid)) gone.set(pid, past)
    else if (reused(listed.get(pid)?.cpuMs ?? null, seen)) replaced.push(past)
  }
  const counted = new Map<number, number>()
  for (const { ppid, ms } of [...gone.values(), ...replaced]) {
    let heir = ppid
    for (let hops = 0; hops < 256 && !alive.has(heir); hops += 1) {
      const next = gone.get(heir) ?? memory.procs.get(heir)
      if (!next) break
      heir = next.ppid
    }
    counted.set(heir, (counted.get(heir) ?? 0) + ms)
  }
  for (const proc of procs) {
    if (proc.childCpuMs === null) continue
    const before = memory.procs.get(proc.pid)
    // a process not seen before started since then: its whole total is new
    const total = before === undefined || reused(proc.cpuMs, before) ? 0 : before.childCpuMs
    if (total === null) continue
    const ms = proc.childCpuMs - total - (counted.get(proc.pid) ?? 0)
    if (ms > 0) credit.set(proc.pid, ms)
  }
  return credit
}

/**
 * The CPU each process used since the last snapshot: the difference of its cumulative time (a pid not seen before, or
 * reused, counts its whole time), plus that of its children that ended since (`childCredit`). Null for every process at
 * the first snapshot.
 */
export function cpuSince(procs: readonly SnapshotProc[], memory: SnapshotMemory): Map<number, number | null> {
  const used = new Map<number, number | null>()
  const credit = childCredit(procs, memory)
  for (const proc of procs) {
    if (memory.at === null || proc.cpuMs === null) {
      used.set(proc.pid, null)
      continue
    }
    const before = memory.procs.get(proc.pid)?.cpuMs
    const own = before === undefined || before === null || before > proc.cpuMs ? proc.cpuMs : proc.cpuMs - before
    used.set(proc.pid, own + (credit.get(proc.pid) ?? 0))
  }
  return used
}

/** The busy CPU since the last snapshot, ms; null when either reading is missing or the host rebooted between. */
export function busySince(busyMs: number | null, memory: SnapshotMemory): number | null {
  return busyMs === null || memory.busyMs === null || busyMs < memory.busyMs ? null : busyMs - memory.busyMs
}

/** macOS hands pids out in order and starts over below this one. */
const PID_MAX = 99_999

/**
 * Processes started per second since the last snapshot, from how far the pid counter moved (one wrap at most: over a
 * thousand a second for a whole minute would be needed for more). Null when either reading is missing.
 */
export function startsPerSecond(newestPid: number | null, memory: SnapshotMemory, at: number): number | null {
  if (newestPid === null || memory.newestPid === null || memory.at === null || at <= memory.at) return null
  const started = (newestPid - memory.newestPid + PID_MAX) % PID_MAX
  return Math.round((started / ((at - memory.at) / 1000)) * 10) / 10
}

/** The busy CPU the class rows do not hold, as its own row: what ran and ended unseen, and the kernel's own time. */
export function unseenRow(rows: readonly ClassRow[], busyMs: number): ClassRow {
  const held = rows.reduce((sum, row) => sum + (row.cpuMs ?? 0), 0)
  return {
    class: UNSEEN_CLASS,
    repo: null,
    tenant: null,
    issue: null,
    step: null,
    footprintMib: 0,
    cpuMs: Math.max(0, Math.round(busyMs - held)),
    procs: 0,
  }
}

const NOTABLE_TOP = 15
const LARGE_KIB = 1024 * 1024
const GROWTH_KIB = 200 * 1024
const GROWTH_WINDOW_MS = 10 * 60_000

export interface NotableProc extends ClassedProc {
  why: 'top' | 'large' | 'growth'
  /** growth over the last ten minutes, MiB; null unless `why` is growth */
  grownMib: number | null
}

/** The processes worth keeping by name: the 15 largest, any over 1 GiB, any grown by 200 MiB within ten minutes. */
export function notableProcs(procs: readonly ClassedProc[], memory: SnapshotMemory, at: number): NotableProc[] {
  const largest = new Set(
    [...procs]
      .sort((a, b) => b.footprintKib - a.footprintKib || a.pid - b.pid)
      .slice(0, NOTABLE_TOP)
      .map((proc) => proc.pid),
  )
  const notable: NotableProc[] = []
  for (const proc of procs) {
    const earliest = (memory.sizes.get(proc.pid) ?? []).find((size) => at - size.at <= GROWTH_WINDOW_MS)
    const grown = earliest === undefined ? 0 : proc.footprintKib - earliest.kib
    if (grown >= GROWTH_KIB) notable.push({ ...proc, why: 'growth', grownMib: Math.round(grown / 1024) })
    else if (proc.footprintKib >= LARGE_KIB) notable.push({ ...proc, why: 'large', grownMib: null })
    else if (largest.has(proc.pid)) notable.push({ ...proc, why: 'top', grownMib: null })
  }
  return notable.sort((a, b) => b.footprintKib - a.footprintKib || a.pid - b.pid)
}

/** The memory after a snapshot: every pid's CPU time and its footprints within the growth window. */
export function remember(
  procs: readonly SnapshotProc[],
  memory: SnapshotMemory,
  at: number,
  counters: HostCounters,
): SnapshotMemory {
  const seen = new Map<number, SeenProc>()
  const sizes = new Map<number, { at: number; kib: number }[]>()
  for (const proc of procs) {
    const last = memory.procs.get(proc.pid)
    seen.set(proc.pid, {
      ppid: proc.ppid,
      cpuMs: proc.cpuMs,
      childCpuMs: proc.childCpuMs,
      ended: endedSince(proc, last),
    })
    const before = (memory.sizes.get(proc.pid) ?? []).filter((size) => at - size.at < GROWTH_WINDOW_MS)
    // a reused pid's old sizes are someone else's
    const fresh = reused(proc.cpuMs, memory.procs.get(proc.pid))
    sizes.set(proc.pid, [...(fresh ? [] : before), { at, kib: proc.footprintKib }])
  }
  return { at, ...counters, procs: seen, sizes }
}
