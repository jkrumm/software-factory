import {
  freeMibOf,
  growthMib,
  type HeldStep,
  heldNeeds,
  isParked,
  LEARNED_RUNS,
  learnedCores,
  learnedPeakMib,
  measuringPeaks,
  type PeakRun,
  learnedRunMs,
  namedProjectOf,
  SAMPLE_MAX_AGE_MS,
  stepKindOf,
  declaredMakeStep,
  looseStepName,
  stepNameOf,
  stepPrior,
} from '../domains/capacity/costs.ts'
import { heldHostWhy, type HostStartFault } from '../kernel/host-hold.ts'
import {
  DEFAULT_SWAPOUT_CEILING_MB,
  describeTrip,
  tripEases,
  LOAD_TRIP_HISTORY_SAMPLES,
  loadTrip,
} from '../domains/capacity/host.ts'
import type {
  CapacityStore,
  HostReader,
  MergeWindowRow,
  PlacementReason,
  RemoteHostProbe,
  SlotHome,
  StepCostRow,
  StepRun,
} from '../domains/capacity/ports.ts'
import type { MergeWindowProjects } from '../domains/improve/ports.ts'
import {
  bareRepoOf,
  copyDirOf,
  platformOn,
  type RemoteHolder,
  tooSmallWhy,
  decideRemote,
  heldMibOf,
  expectedMiniWaitMs,
  freeRemoteSlot,
  grantedCores,
  memoryCeilingMib,
  MINI_SHORT_WAITS,
  rankHosts,
  refusalWords,
  SLOWDOWN_MIN_STEPS,
  PREFER_WINDOW_MS,
  slowerThanMini,
  SLOWDOWN_WINDOW_MS,
} from '../domains/capacity/remote.ts'
import { type PressureBaseline, pressureThreshold } from '../kernel/remote-pressure.ts'
import {
  activeBench,
  BENCH_LOOKBACK_MS,
  hostBenchOf,
  ledgerFor,
  benchWords,
  type LedgerEvent,
  MINI_ONLY_DISAGREEMENTS,
  MINI_ONLY_WINDOW_MS,
  miniOnlyOf,
  provenOf,
  standingOf,
  redTrusted,
  TRUST_WINDOW_MS,
} from '../kernel/remote-bench.ts'
import {
  DEFAULT_SLOWDOWN,
  hostLabel,
  isStepHost,
  LEGACY_HOST,
  MINI,
  type StepHostConfig,
  admits,
  stayReason,
  stepRuleOf,
  isAppleStep,
  typedTargets,
  stepRootOf,
  isNativeStep,
  NATIVE_DIR,
  WAITED_FOR_HOST,
} from '../kernel/step-hosts.ts'
import { isWork } from '../domains/planning/signals.ts'
import { quietStepRefusal } from '../domains/capacity/quiet-window.ts'
import { SWAP_WINDOW, swapGrowing } from '../domains/capacity/slot-aim.ts'
import {
  DEFAULT_PASS_AFTER_MS,
  DEFAULT_STEP_CORES,
  releaseSlot,
  SLOT_LEASE_MS,
  isLeadRow,
  liveAwayHolders,
  rowAlive,
  type SlotRow,
  type SlotView,
  type PeakFrom,
  type StepHost,
  exclusiveStepOf,
  FRESH_STEP_MS,
  grantedWithin,
  loadGateOver,
  isShortStep,
  SHORT_STEP_WINDOW_MS,
  shortPlaceFree,
  pacedWithin,
  seenAgain,
  newWaiter,
  touchSlots,
  yieldedIds,
  TRIPPED_STEP_MS,
  windowStepOf,
  type Waited,
  WAITER_TTL_MS,
} from '../domains/capacity/slots.ts'
import {
  type GreenStep,
  type GreenStepBody,
  type MakeCall,
  type StepStart,
  type RemoteGrant,
  type SlotHomeView,
  STEP_PLATFORMS,
  TRUST_AGREEMENTS,
  whenWords,
} from '@software-factory/contract'
import { DEFAULT_SLOT_RUN_MS, durationMs, type ProjectFile, sizeMib } from '@software-factory/contract/project'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { PlanningDeps } from './planning-deps.ts'
import { scrub } from '../kernel/scrub.ts'

/** The project a step counts under: the one its name names (`namedProjectOf`), else the one holding the caller. */
function stepOwnerIn<P extends { repo: string }>(
  projects: readonly P[],
  name: string,
  cwd: string | null | undefined,
): P | undefined {
  const held = ownerIn(projects, cwd ?? undefined)
  return namedProjectOf(projects, name, cwd, held) ?? held
}

/**
 * The steps a label may be read for: those of the project holding the caller's directory, none where the label names another
 * project's own directory (`namedProjectOf`).
 */
function declaredFor(
  projects: readonly { repo: string; project: ProjectFile }[],
  name: string,
  cwd: string | null | undefined,
): ProjectFile['steps'] {
  const held = ownerIn(projects, cwd ?? undefined)
  return namedProjectOf(projects, name, cwd, held) ? {} : (held?.project.steps ?? {})
}

/** A `make <target>` call of a declared step goes by that step's name from here on, whatever its label (`declaredMakeStep`). */
export function namedByMake<T extends { name: string; cwd?: string | undefined; make?: MakeCall | undefined }>(
  projects: readonly { repo: string; name: string; project: ProjectFile }[],
  input: T,
): T {
  const owner = ownerIn(projects, input.cwd)
  const declared = declaredFor(projects, input.name, input.cwd)
  const step = declaredMakeStep(input.name, input.cwd, owner?.name, declared, input.make)
  return step === undefined ? input : { ...input, name: step }
}

/** The call with its directory as the project lookup reads it (`kernel/lent-trees.ts`). */
const placed = <T extends { cwd?: string | undefined }>(deps: PlanningDeps, input: T): T =>
  input.cwd === undefined || !deps.trees ? input : { ...input, cwd: deps.trees.place(input.cwd) }

export async function projectsOf(deps: PlanningDeps) {
  const found = await deps.uow.run(async ({ planning }) => ok(await planning.projects()))
  return found.ok ? found.value : []
}

/** The project whose repo is `cwd` or contains it (the longest repo wins, so a worktree matches). */
export function ownerIn<P extends { repo: string }>(projects: readonly P[], cwd: string | undefined): P | undefined {
  if (cwd === undefined) return undefined
  return projects
    .filter((p) => cwd === p.repo || cwd.startsWith(`${p.repo}/`))
    .sort((a, b) => b.repo.length - a.repo.length)[0]
}

/** How long a run answers for the same command on the same tree. */
const RUN_ANSWERS_MS = 24 * 3_600_000

/** From here on an exit code says the step did not run to its end: a run limit, no program, a signal, the memory ceiling. */
const FIRST_NO_VERDICT_EXIT = 124
/** No slot (`EX_TEMPFAIL`): the command judged nothing. */
const NO_SLOT_EXIT = 75
/** The failed tests an answered red names. */
const ANSWERED_TESTS_NAMED = 10

/** A red that judged the code: its command ran to its end, and on the mini or where a red is the answer. */
const isVerdictRed = (run: { exitCode: number | null; host: StepHost | null; redTrusted: boolean }): boolean =>
  run.exitCode !== null &&
  run.exitCode > 0 &&
  run.exitCode < FIRST_NO_VERDICT_EXIT &&
  run.exitCode !== NO_SLOT_EXIT &&
  (run.host === null || run.host === 'mini' || run.redTrusted)

/** What a step reads that no tree holds: a run of it says nothing about the next one. */
const OUTSIDE_THE_TREE: readonly string[] = ['mac', 'apple', 'secrets', 'services', 'network', 'git']

/**
 * The run that already answers this call: the newest of that step from that directory within a day, on the same command and
 * tree, green, or red with failed tests stored (a red with none, a lint or a missing install, says nothing to read, and runs
 * again). Neither for a step that reads more than the tree (a need above, a git-ignored path it carries).
 */
export async function greenStep(deps: PlanningDeps, input: GreenStepBody): Promise<Result<GreenStep, PortError>> {
  const projects = await projectsOf(deps)
  const { cwd, name: label } = namedByMake(projects, placed(deps, input))
  const owner = stepOwnerIn(projects, label, cwd)
  const name = stepNameOf(label, cwd, owner?.name, declaredFor(projects, label, cwd))
  const rule =
    owner && stepRuleOf(owner.name, owner.project.steps, name.replace(/ quick$/, ''), false, owner.project.stepDefaults)
  const none: GreenStep = { green: null, red: null }
  if (cwd === undefined || isAppleStep(name) || rule?.needs.some((need) => OUTSIDE_THE_TREE.includes(need)))
    return ok(none)
  if (rule?.carry.length) return ok(none)
  const returns = rule?.returns ?? []
  return deps.uow.run(async ({ capacity }) => {
    const since = new Date(deps.clock.now().getTime() - RUN_ANSWERS_MS)
    const run = await capacity.latestRun({ name, cwd, since })
    // only the newest run answers: any later one (another tree, another command) may have rewritten what it left
    if (run === null || run.tree !== input.tree || run.commandKey !== input.commandKey) return ok(none)
    const found = { run: run.id, at: run.at.toISOString(), host: run.host }
    if (run.exitCode === 0) return ok<GreenStep>({ green: { ...found, returns }, red: null })
    if (run.exitCode === null || !isVerdictRed(run)) return ok(none)
    const tests = await capacity.failedTests(run.id, ANSWERED_TESTS_NAMED)
    if (tests.failures === 0) return ok(none)
    return ok<GreenStep>({ green: null, red: { ...found, exitCode: run.exitCode, ...tests } })
  })
}

/** Counts a call answered instead of run. */
export async function recordStepAnswer(deps: PlanningDeps, run: number): Promise<Result<boolean, PortError>> {
  return deps.uow.run(async ({ capacity }) => ok(await capacity.recordStepAnswer(run, deps.clock.now())))
}

/** Only the runs of the last two weeks size a step that has none of its own. */
const PRIOR_WINDOW_MS = 14 * 86_400_000

/** The run limit of a grant: the caller's own, else the `slots.run` of the project that owns the caller's directory, else the default. */
/** How long every host that may take a step is silent before it runs on the mini although the switch is set. */
const SILENT_HOSTS_MS = 10 * 60_000
const HOSTS_SILENT = `test steps are off the mini, but no step host answered for ${SILENT_HOSTS_MS / 60_000} minutes`

export function runLimitMs(
  projects: readonly { repo: string; project: Pick<ProjectFile, 'slots'> }[],
  input: { cwd?: string | undefined; limitMs?: number | undefined },
): number {
  if (input.limitMs !== undefined) return input.limitMs
  const run = ownerIn(projects, input.cwd)?.project.slots.run
  return (run ? durationMs(run) : undefined) ?? DEFAULT_SLOT_RUN_MS
}

export interface SlotDeps extends PlanningDeps {
  /** `FACTORY_SLOTS`: how many commands run their tests at once on this host */
  slots: number
  /** `FACTORY_SLOTS_MAX`: the most steps a serving step host could run that the mini runs at once; absent: no limit */
  slotsMax?: number | undefined
  host: HostReader
  /** who holds a merge window now (NL85); absent: nobody can tell */
  mergeWindows?: MergeWindowProjects | undefined
  /**
   * The slot aim (1 or more, `slot-aim.ts`) is the cap, the base stays `slots` (lowered to the aim when that is
   * less), and a slot beyond the base keeps its learned-peak fit, fits the learned cores of the running steps and its own
   * into the host's cores, and is held back by the load tripwire (`loadTrip`) and by the load now with the fresh grants
   * (`slots.ts`); the line is ordered by the learned runs (`lineOrder`). These are the cores the steps beyond the base share.
   */
  cores: number
  /** the lead admission's load ceiling: under the aim, the tripwire for a slot beyond the base is set at it */
  loadCeiling: number
  /** The slot-pass window in ms: how long a waiter may be passed by smaller steps before its memory is reserved for it */
  slotPassMs?: number
  /** the swapout rate above which a finished run's peak is not learned from */
  swapoutCeilingMb?: number
  /**
   * The hosts that run declared steps off the mini (`FACTORY_STEP_HOSTS`), each with its probe; one entry may stand
   * without a list. Null, absent or empty: every step runs on the mini.
   */
  remote?: StepHostDep | readonly StepHostDep[] | null
  /** the projects whose steps off the mini run in the worktree's warm box (`FACTORY_STEP_BOX_PROJECTS`) */
  boxProjects?: readonly string[] | undefined
  /** the switch that keeps test steps off the mini (`factory slot home`); absent: never set */
  slotHome?: (() => Promise<SlotHome>) | undefined
}

/** A step host with its probe. Without a name it is `vps`; the figures left out take their defaults. */
export type StepHostDep = Pick<StepHostConfig, 'target' | 'projects'> &
  Partial<Pick<StepHostConfig, 'name' | 'platforms' | 'slowdown' | 'docker' | 'kind'>> & { probe: RemoteHostProbe }

export const hostsOf = (remote: SlotDeps['remote']): readonly StepHostDep[] =>
  remote == null ? [] : Array.isArray(remote) ? remote : [remote as StepHostDep]

export const nameOf = (host: StepHostDep): string => host.name ?? LEGACY_HOST

const rootOf = (host: StepHostDep): string => stepRootOf(host.kind ?? 'server')

/** How many parts the caller's step may run in (`steps.<name>.split`), as a field of its grant; nothing for a step run whole. */
function splitOf(
  projects: readonly { repo: string; name: string; project: ProjectFile }[],
  input: { name: string; cwd?: string | undefined },
): { split?: number } {
  const owner = stepOwnerIn(projects, input.name, input.cwd)
  if (!owner) return {}
  const declared = declaredFor(projects, input.name, input.cwd)
  const key = stepNameOf(input.name, input.cwd, owner.name, declared)
  const loose = looseStepName(input.name, input.cwd, owner.name, declared)
  const split = stepRuleOf(owner.name, owner.project.steps, key, loose, owner.project.stepDefaults)?.split
  return split === undefined ? {} : { split }
}

/** What a step has shown on every host, as its project's steps are judged (`ledgerFor`). */
export async function stepLedger(
  capacity: CapacityStore,
  deps: Pick<SlotDeps, 'boxProjects'>,
  step: { key: string; owner: { name: string; source: string; project: ProjectFile } | undefined },
  now: Date,
): Promise<LedgerEvent[]> {
  return ledgerFor(
    await capacity.ledgerEvents(step.key, new Date(now.getTime() - BENCH_LOOKBACK_MS)),
    inBox(deps.boxProjects, step.owner),
  )
}

/** The bench that keeps a step off a host now (`hostBenchOf`), null where none does. */
export function stepBenchOn(events: readonly LedgerEvent[], at: Parameters<typeof hostBenchOf>[1]) {
  const hold = hostBenchOf(events, at)
  const benched = activeBench(hold, at.now)
  return benched === null ? null : { ...benched, branch: hold.branch }
}

/** A grant, and how to run it when it is off the mini. */
export type SlotGrant = SlotView & { remote: RemoteGrant | null; split?: number; relay?: true }

// Per host, keyed on its entry (one object for the server's life).

/** The slot ids that held a slot on the host at the last call: the probe removes a step container of any other. */
export const liveOn = new WeakMap<object, Set<string>>()

/** The newest probe reading stored as a baseline sample. */
const sampledAt = new WeakMap<object, number>()

/** The baseline a host's pressure lines come from, read at most this often (it is a day of samples). */
const BASELINE_REREAD_MS = 5 * 60_000
/** The load waits of the last ten minutes are the load gate's current estimate. */
const LOAD_WAIT_WINDOW_MS = 10 * 60_000
const baselines = new WeakMap<object, { at: number; value: PressureBaseline | null }>()

/**
 * The size of a step: what it is learned to peak at, else a prior from its project (`stepPrior`). A worktree's step is its
 * project's (`stepNameOf`); old rows under the worktree names count only toward its prior (`projectPeaks`).
 * `runMs` is the mini's learned run (the line's order), `awayRunMs` each step host's; peak and cores are learned across hosts.
 */
interface Size {
  key: string
  /** the name was found among the words of the caller's label (`looseStepName`) */
  loose: boolean
  /** off the mini it runs natively on a MacBook (`isNativeStep`) */
  native: boolean
  mib: number
  /** the largest peak its learned runs showed; 0: none measured */
  maxMib: number
  from: PeakFrom
  cores: number
  runMs: number | null
  awayRunMs: ReadonlyMap<string, number | null>
  /** the runs of the last `PREFER_WINDOW_MS`: the mini's median, and each host's count and median */
  week: { miniRunMs: number | null; away: ReadonlyMap<string, { runs: number; runMs: number | null }> }
}

/**
 * The store's reads that size a step, kept for a minute for the server's life. Every waiter asks once a second and each
 * ask sizes the whole line behind the capacity lock: read from the ledger each time, twelve waiters held the lock for more
 * than a second each second (22 December 2026). Keyed on the unit of work, which every deps of the server shares (the slot
 * calls and the cost writes are two objects over one). A run recorded through this server drops its entries at once
 * (`dropStepReads`, from `recordStepCost`).
 */
const READS_KEPT_MS = 60_000
interface KeptReads {
  /** a step's runs, by step name */
  runs: Map<string, { at: number; runs: StepRun[] }>
  /** a repo's peaks, by repo */
  peaks: Map<string, { at: number; peaks: Map<string, PeakRun[]> }>
  /** whether a step is learned to be short, by step name */
  short: Map<string, { at: number; short: boolean }>
}
const keptReads = new WeakMap<object, KeptReads>()
const readsOf = (uow: object): KeptReads => {
  const kept = keptReads.get(uow) ?? { runs: new Map(), peaks: new Map(), short: new Map() }
  keptReads.set(uow, kept)
  return kept
}
/** a read is kept while its age is under the minute; a clock that went back reads it again */
const fresh = (at: number, now: Date): boolean => {
  const age = now.getTime() - at
  return age >= 0 && age < READS_KEPT_MS
}
/** Drops what a run stored under `name` in `repo` changes: that step's runs and the repo's peaks. */
function dropStepReads(uow: object, name: string, repo: string | null): void {
  const kept = keptReads.get(uow)
  if (kept === undefined) return
  kept.runs.delete(name)
  kept.short.delete(name)
  if (repo !== null) kept.peaks.delete(repo)
}
/** Forgets every kept read of the unit of work (a test that resets its ledger). */
export function forgetStepReads(uow: object): void {
  keptReads.delete(uow)
}

/** The slowdown each host learned from its runs, read at most as often. Keyed on the first host: one read serves all. */
const slowdowns = new WeakMap<object, { at: number; value: ReadonlyMap<string, number> }>()

/**
 * Why no step host took a waiting step at its last look, by slot id: the mini's grant says it (`no_room`, `not_sooner`),
 * and a trial step leaves alone the hosts a proven one `wants` (worth it, no room). Lost with a restart, then a step granted on the mini reads `free`; entries older than an hour are dropped.
 */
const refusedAway = new Map<string, { reason: PlacementReason; why: string; wants: readonly string[]; at: number }>()
const REFUSAL_KEPT_MS = 3_600_000

const away = (row: SlotRow): boolean => isStepHost(row.host)

/** The size of each step this pass asks about, each read once (`Size`). */
export function stepSizer(input: {
  deps: SlotDeps
  capacity: CapacityStore
  projects: Awaited<ReturnType<typeof projectsOf>>
  hosts: readonly StepHostDep[]
  now: Date
}) {
  const { deps, capacity, projects, hosts, now } = input
  const ceiling = deps.swapoutCeilingMb ?? DEFAULT_SWAPOUT_CEILING_MB
  const sized = new Map<string, Size>()
  const reads = readsOf(deps.uow)
  const runsOf = async (step: string): Promise<StepRun[]> => {
    const hit = reads.runs.get(step)
    if (hit && fresh(hit.at, now)) return hit.runs
    const runs = await capacity.recentRuns(step, LEARNED_RUNS, ceiling)
    reads.runs.set(step, { at: now.getTime(), runs })
    return runs
  }
  const peaksOf = async (repo: string, project: string) => {
    const hit = reads.peaks.get(repo)
    if (hit && fresh(hit.at, now)) return hit.peaks
    const since = new Date(now.getTime() - PRIOR_WINDOW_MS)
    const peaks = await capacity.projectPeaks(repo, project, since, LEARNED_RUNS, ceiling)
    reads.peaks.set(repo, { at: now.getTime(), peaks })
    return peaks
  }
  const projectSteps = new Map<string, Map<string, number | null>>()
  const sizeOf = async (name: string, cwd: string | null | undefined) => {
    // the owner the cost ledger stores the run under (`recordStepCost`), so the key read is the key written
    const owner = stepOwnerIn(projects, name, cwd)
    const declared = declaredFor(projects, name, cwd)
    const key = stepNameOf(name, cwd, owner?.name, declared)
    const loose = looseStepName(name, cwd, owner?.name, declared)
    // on the MacBook such a step runs on macOS itself, outside its VM
    const rule = owner && stepRuleOf(owner.name, owner.project.steps, key, loose, owner.project.stepDefaults)
    const native = rule !== undefined && isNativeStep(rule)
    const cacheKey = `${owner?.repo ?? ''}\n${key}\n${loose}`
    const cached = sized.get(cacheKey)
    if (cached) return cached
    const runs = await runsOf(key)
    const peaks = measuringPeaks(runs)
    const learnedMib = learnedPeakMib(peaks)
    const maxMib = Math.max(0, ...peaks.map((peak) => peak ?? 0))
    const weekRuns = runs.filter((run) => run.at.getTime() >= now.getTime() - PREFER_WINDOW_MS)
    const measured = {
      maxMib,
      week: {
        miniRunMs: learnedRunMs(weekRuns.filter((run) => run.host === MINI)),
        away: new Map(
          hosts.map((host) => {
            const there = weekRuns.filter((run) => run.host === nameOf(host))
            return [nameOf(host), { runs: there.length, runMs: learnedRunMs(there) }]
          }),
        ),
      },
      cores: learnedCores(runs) ?? DEFAULT_STEP_CORES,
      runMs: learnedRunMs(runs.filter((run) => run.host === MINI)),
      awayRunMs: new Map(
        hosts.map((host) => [nameOf(host), learnedRunMs(runs.filter((run) => run.host === nameOf(host)))]),
      ),
    }
    let result: Size
    if (learnedMib !== null) result = { key, loose, native, mib: learnedMib, from: 'learned', ...measured }
    else {
      let steps = owner ? projectSteps.get(owner.repo) : undefined
      if (owner && !steps) {
        const peaks = await peaksOf(owner.repo, owner.name)
        steps = new Map([...peaks].map(([step, list]) => [step, learnedPeakMib(measuringPeaks(list))]))
        projectSteps.set(owner.repo, steps)
      }
      const prior = stepPrior(key, steps ?? new Map())
      result = { key, loose, native, mib: prior.mib, from: prior.from, ...measured }
    }
    sized.set(cacheKey, result)
    return result
  }
  return sizeOf
}

/**
 * What the fit counts for each step that runs on a host: its learned peak and cores, and what it holds already. A step
 * container and a warm box are read from the host; a remote lead's step runs inside its lead's container, so what its
 * command reports is what it holds.
 */
export async function hostHolders(
  rows: readonly SlotRow[],
  probed: Parameters<typeof heldMibOf>[1],
  sizeOf: ReturnType<typeof stepSizer>,
): Promise<RemoteHolder[]> {
  const sizes = await Promise.all(rows.map((row) => sizeOf(row.name, row.cwd)))
  const heldNow = heldMibOf(rows, probed)
  return rows.map((row, i) => {
    const reported = isLeadRow(row) && row.rssMib !== null ? row.rssMib : undefined
    const heldMib = heldNow.get(row.id) ?? reported
    const { mib = 0, cores = 0, native = false } = sizes[i] ?? {}
    // a native step's memory is outside the VM the reading is of: a warm box of its worktree is not what it holds
    if (native) return { peakMib: mib, cores, grantedAt: row.grantedAt, native }
    return { peakMib: mib, cores, grantedAt: row.grantedAt, ...(heldMib === undefined ? {} : { heldMib }) }
  })
}

/** The line a host's production pressure is held against, its baseline read at most as often as `BASELINE_REREAD_MS`. */
export async function pressureLine(capacity: CapacityStore, host: StepHostDep, now: Date) {
  let baseline = baselines.get(host) ?? null
  if (baseline === null || now.getTime() - baseline.at >= BASELINE_REREAD_MS) {
    baseline = { at: now.getTime(), value: await capacity.pressureBaseline(now, nameOf(host)) }
    baselines.set(host, baseline)
  }
  return pressureThreshold(baseline.value)
}

/**
 * One call of `factory slot run`: a request for a slot and the renewal of the one it has. The first call makes the
 * caller a waiter, a waiter first in line with a slot free gets it, a holder's call renews the lease. Everything runs
 * behind the capacity lock.
 *
 * The mini and the step hosts (issue 1793): the mini's line is over the rows that are on no step host. A caller that can
 * run off the mini (`remote`), whose project a host admits and whose step the project declares remote, is granted a slot on
 * the host that ends it soonest among those with room now (`decideRemote`), when the move is worth it (`rankHosts`): the
 * mini would make it wait, its learned run there is shorter than on the mini even with a mini slot free (issue 2668),
 * queued Issues wait for the mini's load, memory or lead aim, or its load gate would hold the step now, and the host is not
 * much slower (issues 3608 and 6186; the gate's recent load waits count as the mini's wait), or the step is
 * declared remote (or proven off the mini) and its own runs of the week do not show the host more than a fifth slower
 * (3 times while queued Issues wait for the mini; issues 6128 and 6162: the mini's slots go to the leads).
 * A caller a host failed (`notOn`) goes back to the line at its old place, and any other host may take it. One whose step
 * was red on a host (`confirms`) is granted another that has room now, worth it or not, trial or not: its run stands in for
 * the mini's.
 */
export async function touchSlot(
  deps: SlotDeps,
  request: {
    id: string
    name: string
    make?: MakeCall | undefined
    cwd?: string | undefined
    limitMs?: number | undefined
    rssMib?: number | undefined
    peakRssMib?: number | undefined
    holding?: boolean | undefined
    remote?: boolean | undefined
    /** the caller can run a native grant */
    native?: boolean | undefined
    stays?: string | undefined
    installs?: boolean | undefined
    hostTool?: boolean | undefined
    browser?: boolean | undefined
    repoBun?: string | null | undefined
    pin?: StepHost | undefined
    notOn?: readonly StepHost[] | undefined
    /** `slot run --off-mini`: a step host or nothing, never a place in the mini's line */
    offMini?: boolean | undefined
    /** another host may confirm a red off the mini: one with room takes the step, else the mini does */
    confirms?: boolean | undefined
    runningOn?: { host: StepHost; slot: number } | undefined
    branch?: string | undefined
    /** the caller says it runs inside its landing's merge window */
    landing?: 'window' | undefined
    /** the row of the slot run whose command made this call */
    under?: string | undefined
  },
): Promise<Result<SlotGrant, PortError>> {
  const projects = await projectsOf(deps)
  const input = namedByMake(projects, placed(deps, request))
  const runMs = runLimitMs(projects, input)
  const [ram, load] = await Promise.all([deps.host.ramMib(), deps.host.load()])
  const ramMib = ram.ok ? ram.value : null
  const hosts = hostsOf(deps.remote)
  // read before the transaction; null: nobody can tell who holds a window
  const windows = input.landing === 'window' ? await deps.mergeWindows?.heldProjects() : undefined
  const heldWindows = windows?.ok === true ? windows.value : null
  const home = await deps.slotHome?.()
  const switchedUntil = home && 'until' in home ? home.until : null
  // the holders of the last call: none read yet after a start is not "no holders", so nothing is reaped until then
  const probes = new Map(hosts.map((host) => [nameOf(host), host.probe.latest(liveOn.get(host) ?? null)]))
  return deps.uow.run(async ({ capacity }): Promise<Result<SlotGrant, PortError>> => {
    await capacity.lock()
    const now = deps.clock.now()
    const stored = await capacity.slots()
    const alive = (row: SlotRow): boolean => rowAlive(row, now)
    // A holder its host failed goes back to the mini's line at its old place; one that renews keeps its slot.
    const failed = (row: SlotRow): boolean => isStepHost(row.host) && input.notOn?.includes(row.host) === true
    const all = stored.map((row) =>
      row.id === input.id && failed(row)
        ? // its wait was recorded with the grant off the mini: the mini's grant records only the wait from here
          {
            ...row,
            host: null,
            slot: null,
            leasedUntil: null,
            grantedAt: null,
            runMs: null,
            seenAt: now,
            waitSplit: {},
          }
        : row,
    )
    const awayRows = all.filter((row) => away(row) && alive(row))
    const awayHolders = liveAwayHolders(all, now)
    const holdersOn = (host: string): SlotRow[] => awayHolders.filter((row) => row.host === host)
    // A lease that lapsed while the step ran (the server was away) is taken back on its host, as the mini's rule does:
    // from its stored row, or, once another caller's save dropped that row, from the slot the caller says it runs in.
    // Never on the mini, where the step does not run.
    const stillStored = all.find((row) => row.id === input.id && away(row) && (alive(row) || input.holding === true))
    const running = input.holding === true && isStepHost(input.runningOn?.host) ? input.runningOn : undefined
    const mineAway =
      stillStored ??
      (running === undefined
        ? undefined
        : {
            ...newWaiter(input, now),
            slot: running.slot,
            host: running.host,
            grantedAt: now,
            runMs,
          })
    for (const host of hosts) {
      const ids = new Set(holdersOn(nameOf(host)).map((row) => row.id))
      if (mineAway?.slot != null && mineAway.host === nameOf(host)) ids.add(input.id)
      liveOn.set(host, ids)
    }
    if (mineAway?.slot != null) {
      const renewed: SlotRow = {
        ...mineAway,
        seenAt: now,
        leasedUntil: new Date(now.getTime() + SLOT_LEASE_MS),
      }
      await capacity.saveSlots(
        [...all.filter((row) => !away(row)), ...awayRows.filter((r) => r.id !== input.id), renewed],
        now,
      )
      return ok({ ...grantView(renewed, runMs), remote: null })
    }
    const rows = all.filter((row) => !away(row))
    const holders = rows.filter((row) => row.slot !== null && (row.leasedUntil?.getTime() ?? 0) >= now.getTime())
    const waiting = rows.filter((row) => row.slot === null && row.seenAt.getTime() >= now.getTime() - WAITER_TTL_MS)
    // The step hosts' pressure, one sample per probe reading. The slot calls are its only writer, so a renewal writes it too.
    const recordSamples = async (): Promise<void> => {
      for (const host of hosts) {
        const name = nameOf(host)
        const probed = probes.get(name)
        // production's pressure at each reading, with how many step containers ran: the samples with none are the baseline
        // a MacBook that does not serve has no reading of its load to sample
        if (!probed || probed.offer?.serving === false) continue
        if ((sampledAt.get(host) ?? 0) >= probed.reading.at.getTime()) continue
        sampledAt.set(host, probed.reading.at.getTime())
        await capacity.recordRemoteSample({
          host: name,
          at: probed.reading.at,
          memoryPressure: probed.reading.memoryPressure,
          ioPressure: probed.reading.ioPressure,
          stepsRunning: probed.steps.length,
        })
      }
    }
    // A live holder that renews keeps the grant it has, so nothing is decided and no step is sized. One whose lease lapsed
    // takes the whole pass, which takes its slot back.
    const mineHere = input.holding === true ? holders.find((row) => row.id === input.id) : undefined
    if (mineHere !== undefined) {
      const renewed = seenAgain(mineHere, input, now)
      await recordSamples()
      await capacity.saveSlots([...all.filter((row) => row.id !== input.id && alive(row)), renewed], now)
      return ok({ ...grantView(renewed, runMs), remote: null, ...splitOf(projects, input) })
    }
    const owner = ownerIn(projects, input.cwd)
    const window =
      input.landing === 'window' &&
      windowStepOf({
        id: input.id,
        project: owner?.name,
        // `factory land` names the lock from project.yaml's `name`, which may differ from the stored name
        held: heldWindows?.has(owner?.project.name ?? '') ? new Set([...heldWindows, owner?.name ?? '']) : heldWindows,
        rows: all.filter(alive),
        projectOf: (row) => ownerIn(projects, row.cwd ?? undefined)?.name,
      })
    // A quiet window: no new step is granted and none joins the line (a held waiter would stand in front of the window
    // project's own). A step that runs keeps its slot, and the step of a held merge window goes on (NL85).
    const quiet =
      input.holding === true || window
        ? null
        : quietStepRefusal((await capacity.queueStates(now)).quiet, now, ownerIn(projects, input.cwd)?.name)
    if (quiet !== null) {
      await capacity.saveSlots(
        all.filter((row) => row.id !== input.id && alive(row)),
        now,
      )
      return ok({ ...grantView(newWaiter(input, now), runMs), why: quiet, remote: null })
    }
    const reads = readsOf(deps.uow)
    const sizeOf = stepSizer({ deps, capacity, projects, hosts, now })
    const mine = await sizeOf(input.name, input.cwd)
    const learnedShort = async (): Promise<boolean> => {
      const hit = reads.short.get(mine.key)
      if (hit && fresh(hit.at, now)) return hit.short
      const since = new Date(now.getTime() - SHORT_STEP_WINDOW_MS)
      const short = isShortStep(mine.key, await capacity.miniRunSizes(mine.key, since))
      reads.short.set(mine.key, { at: now.getTime(), short })
      return short
    }
    const short = await learnedShort()
    const learned = new Map<string, number | null>()
    for (const holder of holders)
      learned.set((await sizeOf(holder.name, holder.cwd)).key, (await sizeOf(holder.name, holder.cwd)).mib)
    const heldPeakById = new Map<string, number | null>()
    const heldRunMsById = new Map<string, number | null>()
    for (const holder of holders) {
      const size = await sizeOf(holder.name, holder.cwd)
      heldRunMsById.set(holder.id, size.runMs)
    }
    const peakById = new Map<string, number | null>()
    const peakFromById = new Map<string, PeakFrom>()
    const coresById = new Map<string, number>()
    const runMsById = new Map<string, number | null>()
    for (const waiter of [...waiting, { id: input.id, name: input.name, cwd: input.cwd ?? null }]) {
      const size = await sizeOf(waiter.name, waiter.cwd)
      peakById.set(waiter.id, size.mib)
      peakFromById.set(waiter.id, size.from)
      coresById.set(waiter.id, size.cores)
      runMsById.set(waiter.id, size.runMs)
    }
    const sizedHolders: HeldStep[] = []
    for (const holder of holders) {
      const { key: name, cores } = await sizeOf(holder.name, holder.cwd)
      const growing = growthMib([{ name, rssMib: holder.rssMib }], learned)
      sizedHolders.push({ id: holder.id, cores, growthMib: growing, parked: isParked(holder, now) })
    }
    const held = heldNeeds(sizedHolders)
    const heldCores = held.reduce((sum, step) => sum + step.cores, 0)
    const growth = held.reduce((sum, step) => sum + step.growthMib, 0)
    const parkedSteps = held.filter((step) => step.parked).length
    // every rule that reads a holder's growth takes it from here, so a parked step weighs the same in all of them
    for (const [at, holder] of holders.entries())
      heldPeakById.set(holder.id, (holder.rssMib ?? 0) + (held[at]?.growthMib ?? 0))
    const hostSamples = await capacity.recentHostSamples(Math.max(SWAP_WINDOW, LOAD_TRIP_HISTORY_SAMPLES))
    const newestSample = hostSamples[0]
    const freeMib = freeMibOf(newestSample ?? null, ramMib, now)
    const swapRising =
      newestSample !== undefined &&
      now.getTime() - newestSample.at.getTime() <= SAMPLE_MAX_AGE_MS &&
      swapGrowing(hostSamples)
    const loadNow = load.ok ? load.value : null
    // The tripwire (minutes on end over the load ceiling) holds even a base slot; an unknown trip (too few samples) reads
    // the instant against the ceiling. A slot beyond the base reads the instant too, with the fresh grants (`slots.ts`).
    const trip = loadTrip(hostSamples, deps.loadCeiling, now, loadNow)
    const aimed = Math.max(1, (await capacity.slotAim())?.target ?? deps.slots)
    // a holder whose command stands on a slot call of its own takes no place (`yieldedIds`)
    const yielded = yieldedIds(all, now)
    // The base slots are for steps that work: those parked on a lock take one of them together, as they do in `heldNeeds`.
    const parkedPlaces = held.filter((step) => step.parked && !yielded.has(step.id)).length
    const baseSlots = Math.min(deps.slots, aimed) + Math.max(0, parkedPlaces - 1)
    // The mini's load gate as a step asking now would meet it. A free slot whose load gate holds the step is not free: the
    // placement counts the mini short and its wait as the gate's current estimate (the load waits of the last minutes).
    const loadOk = trip === null ? loadNow !== null && loadNow <= deps.loadCeiling : !trip.tripped
    const easing = tripEases(trip, loadNow, deps.loadCeiling)
    const miniHolders = holders.filter((row) => row.id !== input.id)
    // the slots as the gate counts them: a short or yielded holder takes none
    const slotHolders = miniHolders.filter((row) => row.short !== true && !yielded.has(row.id))
    const freshOnMini = grantedWithin(miniHolders, FRESH_STEP_MS, now)
    // the mini's gate never holds the merge window's step (NL85)
    const loadGated =
      !window &&
      !(short && shortPlaceFree(miniHolders)) &&
      loadGateOver({
        holders: slotHolders.length,
        base: baseSlots,
        tripped: trip?.tripped === true,
        easing,
        loadOk,
        // the reading `decide` compares: rounded to a tenth
        load: loadNow === null ? null : Math.round(loadNow * 10) / 10,
        ceiling: deps.loadCeiling,
        fresh: freshOnMini,
        recent: pacedWithin(miniHolders, TRIPPED_STEP_MS, now),
      })
    const loadGateWhy = !loadGated
      ? null
      : trip?.tripped
        ? `the mini's load gate holds a step: ${describeTrip(trip, deps.loadCeiling)}`
        : `the mini's load gate holds a step: the load now ${loadNow === null ? 'is unread' : Math.round(loadNow * 10) / 10}${freshOnMini === 0 ? '' : ` plus ${freshOnMini} steps started in the last minute`} is over ${deps.loadCeiling}`
    // Per host: how its step runs there, or why this one stays off it. None at all when the caller cannot leave the mini.
    // `trial`: the project did not declare the step remote and it has not yet shown two green runs off the mini
    // `spare`: the host runs the step as one of its `sparePlatforms`
    type Option = {
      host: StepHostDep
      name: string
      step: RemoteStepSpec
      minMib: number | null
      trial: boolean
      spare: boolean
    }
    const options: Option[] = []
    const stays: { name: string; why: string }[] = []
    // what the step has shown on every host, read once and only for a step its project did not declare remote
    let shown: LedgerEvent[] | undefined
    const ledgerOf = async (key: string = mine.key): Promise<LedgerEvent[]> => {
      const read = () => stepLedger(capacity, deps, { key, owner }, now)
      return key === mine.key ? (shown ??= await read()) : read()
    }
    // the hosts that would take the step if it were not benched on them
    let eligible = false
    let benchedOn = 0
    const drained = new Set(hosts.length ? (await capacity.drains()).map((drain) => drain.host) : [])
    // While the switch is set, a step of an own project waits for a step host that may take it. A step already running
    // on the mini keeps it.
    const switched = switchedUntil !== null && input.holding !== true && owner !== undefined && !isWork(owner)
    for (const host of hosts) {
      const name = nameOf(host)
      // a drained host takes no new step; the runs on it finish
      if (drained.has(name)) {
        stays.push({ name, why: `${hostLabel(name)} is drained` })
        continue
      }
      const box = inBox(deps.boxProjects, owner) && host.kind !== 'rented'
      const stated = declaredRemoteStep({ owner, key: mine.key, typed: mine.loose, host, input, box })
      if (stated === null) continue
      if (typeof stated === 'string') {
        stays.push({ name, why: stated })
        continue
      }
      const probed = probes.get(name)
      // a MacBook that does not serve reports no swap, and takes no step anyway
      const small = probed && probed.offer?.serving !== false ? tooSmallWhy(probed.reading, stated.minMib, name) : null
      if (small !== null) {
        stays.push({ name, why: small })
        continue
      }
      eligible = true
      // A step the project left undeclared is learned: held on the mini after three disagreements in a week, on trial until
      // it has shown two green runs off the mini. A pin to this host overrides both.
      let trial = false
      if (stated.learned && input.holding !== true && input.pin !== name && !switched) {
        const events = await ledgerOf()
        const standing = standingOf({ declared: false, events, now, branch: input.branch })
        if (standing.state === 'mini-only') {
          benchedOn++
          stays.push({ name, why: standing.why })
          continue
        }
        trial = !provenOf(events)
      }
      // red there and green on the mini: the step stays off that host. One branch's red holds that branch for an hour;
      // the step's own (`hostBenchOf`) holds all of them on a bench that doubles with each repeat within a week and
      // halves after a green run off the mini
      const benched =
        input.holding === true || switched
          ? null
          : stepBenchOn(await ledgerOf(), { host: name, branch: input.branch, now })
      if (benched === null)
        options.push({ host, name, step: stated.step, minMib: stated.minMib, trial, spare: stated.spare })
      else {
        benchedOn++
        stays.push({
          name,
          why: `it was red on ${hostLabel(name)} and green on the mini${benched.branch === undefined ? '' : ` (branch ${benched.branch} only)`}; it stays on the mini for ${benchWords(benched.benchMs)}, until ${whenWords(benched.until)}`,
        })
      }
    }
    const allBenched = eligible && options.length === 0 && benchedOn > 0
    for (const [id, refusal] of refusedAway) if (now.getTime() - refusal.at > REFUSAL_KEPT_MS) refusedAway.delete(id)
    await recordSamples()
    const lines = new Map<string, Awaited<ReturnType<typeof pressureLine>>>()
    for (const host of hosts) lines.set(nameOf(host), await pressureLine(capacity, host, now))
    // How many times slower than the mini a host is: what its own runs show, else its prior.
    const slowdownOf = async (host: StepHostDep): Promise<number> => {
      const first = hosts[0] ?? host
      let learnt = slowdowns.get(first)
      if (learnt === undefined || now.getTime() - learnt.at >= BASELINE_REREAD_MS) {
        const since = new Date(now.getTime() - SLOWDOWN_WINDOW_MS)
        learnt = { at: now.getTime(), value: await capacity.hostSlowdowns(since, SLOWDOWN_MIN_STEPS) }
        slowdowns.set(first, learnt)
      }
      return learnt.value.get(nameOf(host)) ?? host.slowdown ?? DEFAULT_SLOWDOWN
    }
    const project = owner?.name ?? ''
    let faults: HostStartFault[] | undefined
    /**
     * Why a host held after runs that never started takes no step now: none until the hold ends, then one at a time. A
     * caller that holds its slot or is pinned to the host is not held.
     */
    const heldWhy = async (name: string): Promise<string | undefined> => {
      if (input.holding === true || input.pin === name) return undefined
      faults ??= await capacity.hostStartFaults()
      // the hold is about containers sent there, so a remote lead's step is none of them
      return heldHostWhy(faults, { host: name, holding: holdersOn(name).filter((row) => !isLeadRow(row)).length, now })
    }
    const lookAt = async (option: Option) => {
      const { host, name } = option
      const holding = holdersOn(name)
      // a remote lead's step uses no copy of the project here, so its number stays free
      const projectSlots = new Set(
        holding.flatMap((row) =>
          !isLeadRow(row) && ownerIn(projects, row.cwd ?? undefined)?.name === project && row.slot !== null
            ? [row.slot]
            : [],
        ),
      )
      const slot = freeRemoteSlot(projectSlots)
      const dir = copyDirOf(project, slot, option.step.root ?? rootOf(host))
      const probed = probes.get(name) ?? null
      const holds = await hostHolders(holding, probed, sizeOf)
      const room = decideRemote({
        host: name,
        pressure: lines.get(name) ?? pressureThreshold(null),
        reading: probed?.reading ?? null,
        now,
        holders: holds,
        step: { peakMib: mine.mib, cores: mine.cores, ...(option.step.native ? { native: true } : {}) },
        copyExists: probed?.copies.includes(dir) ?? false,
        offer: probed?.offer,
        heldWhy: await heldWhy(name),
      })
      return { ...option, room, slot, dir, probed, holders: holds, slowdown: await slowdownOf(host) }
    }
    let lookedOnce: Awaited<ReturnType<typeof lookAt>>[] | undefined
    const lookedHosts = async () => {
      if (lookedOnce) return lookedOnce
      const looked: Awaited<ReturnType<typeof lookAt>>[] = []
      for (const option of options) looked.push(await lookAt(option))
      lookedOnce = looked
      return looked
    }
    // A caller pinned to a step host (with a step that can run there) stays out of the mini's line, as a waiter of it.
    const pinned = options.find((option) => option.name === input.pin)
    const keep = all.filter((row) => away(row) && alive(row) && row.id !== input.id)
    // Where every such host has been silent too long, the step runs here again and its grant says so.
    const allSilent =
      switched &&
      options.length > 0 &&
      options.every(({ host }) => {
        const since = host.probe.silentSince?.()
        return since != null && now.getTime() - since.getTime() >= SILENT_HOSTS_MS
      })
    const leaves = switched && options.length > 0 && !allSilent
    // `--off-mini`: the mini's line is not joined either; where no host would ever take the step, the caller is told so
    const offMini = input.offMini === true || leaves ? (pinned ?? options[0]) : undefined
    if (input.offMini === true && offMini === undefined) {
      const why = staysWords(stays) ?? neverWhy({ input, hosts: hosts.length, stay: undefined, key: mine.key }).why
      return ok({ ...grantView(newWaiter(input, now), runMs), why, never: true, remote: null })
    }
    const outOfLine = pinned ?? offMini
    // How long the caller has waited in the line. After a lost host only the time back in it counts: its wait split, which
    // the loss emptied.
    const lostHost = input.notOn?.some(isStepHost) === true
    const waitedFor = (row: SlotRow | undefined): number => {
      if (row === undefined) return 0
      return lostHost
        ? Object.values(row.waitSplit).reduce((sum, ms) => sum + ms, 0)
        : Math.max(0, now.getTime() - row.requestedAt.getTime())
    }
    // While a step host serves it, a step that may leave takes no place on the mini until it has waited for one as long
    // as it is expected to run there: the mini's places are for the steps only it can run. A short step takes none, a
    // merge window's step holds its repo's whole line (NL85).
    const askable = options.length > 0 && outOfLine === undefined && input.holding !== true && !window && !short
    const hostRunsMs = askable
      ? (await lookedHosts())
          .filter((l) => l.room.grant || FULL_REFUSALS.includes(l.room.kind))
          .map((l) => mine.awayRunMs.get(l.name) ?? (mine.runMs ?? DEFAULT_SLOT_RUN_ESTIMATE_MS) * l.slowdown)
      : []
    const awaitsHost =
      hostRunsMs.length > 0 && waitedFor(all.find((row) => row.id === input.id)) < Math.min(...hostRunsMs)
    const touched = outOfLine
      ? null
      : touchSlots(
          rows,
          {
            id: input.id,
            name: input.name,
            slots: baseSlots,
            runMs,
            cwd: input.cwd,
            rssMib: input.rssMib,
            peakRssMib: input.peakRssMib,
            holding: input.holding,
            window,
            short,
            awaitsHost,
            under: input.under,
            away: awayRows,
            mayLeave: input.holding === true ? undefined : hostRunsMs.length > 0,
            slotsMax: deps.slotsMax,
            passAfterMs: deps.slotPassMs ?? DEFAULT_PASS_AFTER_MS,
            fit: {
              peakMib: mine.mib,
              peakFrom: mine.from,
              peakById,
              peakFromById,
              heldPeakById,
              heldRunMsById,
              stepRunMs: mine.runMs,
              freeMib,
              growthMib: growth,
              max: aimed,
              loadOk,
              ...(trip?.tripped
                ? { loadTripped: true, loadEasing: easing, loadWhy: describeTrip(trip, deps.loadCeiling) }
                : {}),
              // the pressure level is the margin: the fit refuses a step only when its peak and the growth of the running ones exceed the free memory
              headroomMib: 0,
              swapGrowing: swapRising,
              load: loadNow === null ? null : Math.round(loadNow * 10) / 10,
              extraLoad: deps.loadCeiling,
              extraLoadFrom: 'the load ceiling, too few minute samples for the tripwire',
              cores: deps.cores,
              stepCores: mine.cores,
              coresById,
              heldCores,
              parkedSteps,
              runMsById,
            },
          },
          now,
        )
    const record = async (waited: Waited | undefined, host: StepHost) => {
      if (waited)
        await capacity.recordSlotWait({
          at: now,
          name: input.name,
          repo: stepOwnerIn(projects, input.name, input.cwd)?.repo ?? null,
          cwd: input.cwd ?? null,
          outcome: 'granted',
          waitMs: waited.ms,
          split: waited.split,
          host,
        })
    }
    // The step hosts' side of the placement, read once and only when a branch needs it: the hosts by expected finish, each
    // with room now (`decideRemote`) and whether the step is worth sending there (`rankHosts`). The mini's wait is zero when
    // its slot is free now, so a step a host runs in less time than the mini does (its learned runs on each) goes there
    // even with a mini slot free; while queued Issues wait for the mini's load, memory or lead aim, one not much slower
    // goes too.
    let outlook: (Awaited<ReturnType<typeof lookAt>> & { worth: boolean; trialHeld: boolean })[] | undefined
    const rankedHosts = async () => {
      if (outlook) return outlook
      const looked = await lookedHosts()
      const median = medianOf([...runMsById.values()]) ?? DEFAULT_SLOT_RUN_ESTIMATE_MS
      const remaining = await Promise.all(
        holders.map(async (row) => {
          const ran = now.getTime() - (row.grantedAt?.getTime() ?? now.getTime())
          return Math.max(0, ((await sizeOf(row.name, row.cwd)).runMs ?? median) - ran)
        }),
      )
      const waitedMs = waitedFor(
        touched?.rows.find((row) => row.id === input.id) ?? all.find((row) => row.id === input.id),
      )
      const miniShort = loadGated || (await capacity.openWaits()).some((wait) => MINI_SHORT_WAITS.includes(wait.kind))
      const loadWaitMs = loadGated ? await capacity.miniLoadWaitMs(new Date(now.getTime() - LOAD_WAIT_WINDOW_MS)) : 0
      const ranked = rankHosts({
        miniRunMs: mine.runMs,
        hosts: looked.map((l) => {
          const week = mine.week.away.get(l.name)
          return {
            name: l.name,
            runMs: mine.awayRunMs.get(l.name) ?? null,
            slowdown: l.slowdown,
            // a step declared remote, or proven off the mini, goes to a free host unless its own runs show the host slower
            // (by a wider margin while the mini is short)
            prefer: !l.trial,
            spare: l.spare,
            slower: slowerThanMini({
              hostRuns: week?.runs ?? 0,
              hostRunMs: week?.runMs ?? null,
              miniRunMs: mine.week.miniRunMs,
              miniShort,
            }),
          }
        }),
        miniShort,
        // the line's estimate and the load gate's are waits for the same slot: the longer one counts
        expectedWaitMs: Math.max(
          touched?.view.granted
            ? 0
            : expectedMiniWaitMs({
                remainingMs: remaining,
                ahead: touched?.view.ahead ?? 0,
                medianRunMs: median,
                waitedMs,
              }),
          loadWaitMs,
        ),
      })
      // A step on trial goes only while the mini makes it wait, to a host with nothing running, and never to one a proven
      // step in the mini's line waits for. A waiter that cannot leave the mini, or that no host would finish sooner, holds
      // none back (Issue 12447).
      const wanted = new Set(
        waiting.flatMap((row) => (row.id === input.id ? [] : (refusedAway.get(row.id)?.wants ?? []))),
      )
      const trialMayGo = (l: (typeof looked)[number]) =>
        !l.trial ||
        outOfLine?.name === l.name ||
        offMini !== undefined ||
        input.confirms === true ||
        (touched?.view.granted !== true && holdersOn(l.name).length === 0 && !wanted.has(l.name))
      // a second-choice host stands back while any other host has room, worth it or not
      const firstChoiceRoom = looked.some((l) => !l.spare && l.room.grant)
      outlook = ranked.flatMap(({ name, worth }) =>
        looked
          .filter((l) => l.name === name)
          // an `--off-mini` step takes any host with room: there is no mini run to compare with
          .map((l) => ({
            ...l,
            worth: pinned
              ? l.name === pinned.name
              : offMini !== undefined ||
                (l.spare ? (awaitsHost || worth) && !firstChoiceRoom : input.confirms === true || awaitsHost || worth),
            trialHeld: !trialMayGo(l),
          })),
      )
      return outlook
    }
    /** The soonest host that has room and is worth it. */
    const takerOf = (ranked: NonNullable<typeof outlook>) => ranked.find((h) => h.worth && h.room.grant && !h.trialHeld)
    const remoteAllowed = options.length > 0
    // a waiter that no longer has a host to go to wants none; its stored reason still words its grant
    const refused = refusedAway.get(input.id)
    if (!remoteAllowed && refused) refusedAway.set(input.id, { ...refused, wants: [] })
    // why a step stays off the mini's alternatives, as the wait line says it
    const [stay] = stays
    const staysWhy = remoteAllowed || stay === undefined ? null : notOnWords(stays)
    // the mini has a slot free now: a step worth sending still goes off it when a host has room (an unlearned run there is
    // the mini's times the host's slowdown, so with the mini to spare a step never run there goes only when the mini makes
    // it wait, or the host is the faster one)
    const freeOnMini = touched?.view.granted === true && input.holding !== true && remoteAllowed
    const beatsFreeSlot = freeOnMini ? await rankedHosts() : null
    const takesFreeSlot = beatsFreeSlot !== null && takerOf(beatsFreeSlot) !== undefined
    const silentWhy = allSilent ? HOSTS_SILENT : null
    if (touched && ((touched.view.granted && !takesFreeSlot) || !remoteAllowed)) {
      await capacity.saveSlots([...touched.rows, ...keep], now)
      await record(touched.waited, MINI)
      // every run granted on the mini says once, at the grant, why it did not leave it
      if (touched.view.granted && input.holding !== true) {
        // a red off the mini that no other host took is back on the mini, whatever the hosts would have said
        const kept =
          eligible && input.confirms !== true
            ? keptWhy({ allBenched, stays, refused: refusedAway.get(input.id), freeSlot: beatsFreeSlot })
            : neverWhy({ input, hosts: hosts.length, stay: staysWords(stays), key: mine.key })
        // waited for a host as long as it would have run there, then took the mini
        const placed = touched.waited?.split.host ? { ...kept, why: `${WAITED_FOR_HOST}: ${kept.why}` } : kept
        const said = silentWhy === null ? placed : { reason: 'stays' as const, why: silentWhy }
        await capacity.recordPlacement({ at: now, name: mine.key, host: MINI, ...said })
        refusedAway.delete(input.id)
      }
      // a pinned call granted here says why the pin did not go: the CLI prints it on the grant
      const pinnedWhy =
        touched.view.granted && input.pin !== undefined && input.pin !== MINI
          ? pinnedAwayWhy(input.pin, input, stay?.why)
          : null
      const why =
        pinnedWhy ??
        (touched.view.granted ? silentWhy : null) ??
        (!touched.view.granted && staysWhy !== null && touched.view.why !== null
          ? `${touched.view.why}; ${staysWhy}`
          : touched.view.why)
      return ok({ ...touched.view, why, remote: null, ...(touched.view.granted ? splitOf(projects, input) : {}) })
    }
    // The mini makes it wait (or it is pinned to a host, or the free slot loses to one): the soonest host with room takes
    // it if it is worth sending.
    const ranked = await rankedHosts()
    const miniRows = touched?.rows ?? rows.filter((row) => row.id !== input.id && alive(row))
    const taker = takerOf(ranked)
    if (taker === undefined) {
      // the stable words, not the figures (`refusalWords`): the CLI prints a line whenever the reason changes
      const refusals = ranked
        .filter((h) => pinned === undefined || h.name === pinned.name)
        .map((h) =>
          h.room.grant
            ? h.trialHeld
              ? `${hostLabel(h.name)} is kept for proven steps until this one has shown two green runs off the mini`
              : `${hostLabel(h.name)} would not finish it sooner than the mini`
            : `not on ${hostLabel(h.name)}: ${h.room.kind === 'held' ? h.room.why : refusalWords(h.room.kind, h.name)}`,
        )
        // by words, not by rank: a rank that moves would print the line again
        .sort()
        .join('; ')
      const why =
        leaves && switchedUntil !== null
          ? `test steps are off the mini until ${whenWords(switchedUntil)}; ${refusals}`
          : refusals
      if (eligible)
        refusedAway.set(input.id, {
          reason: allBenched
            ? 'held'
            : ranked.some((h) => h.worth && !h.room.grant) || ranked.every((h) => !h.room.grant)
              ? 'no_room'
              : 'not_sooner',
          why: [why, stays.length > 0 ? notOnWords(stays) : ''].filter(Boolean).join('; '),
          wants: ranked.filter((h) => !h.trial && h.worth && !h.room.grant).map((h) => h.name),
          at: now.getTime(),
        })
      else refusedAway.delete(input.id)
      if (touched) {
        const waitWhy = `${touched.view.why ?? 'waiting'}; ${why}`
        await capacity.saveSlots([...touched.rows, ...keep], now)
        // the hosts' reasons are part of the kind: one that changes is said again
        const waitKind = touched.view.kind && `${touched.view.kind}; ${why}`
        return ok({ ...touched.view, why: waitWhy, ...(waitKind ? { kind: waitKind } : {}), remote: null })
      }
      // pinned to a host: it waits there alone, its own reason given
      const prior = all.find((row) => row.id === input.id)
      const waiter: SlotRow = {
        ...(prior ?? newWaiter(input, now)),
        window,
        seenAt: now,
        why,
        whyKind: 'slots',
        host: outOfLine?.name ?? null,
      }
      await capacity.saveSlots([...miniRows, ...keep, waiter], now)
      return ok({ ...grantView(waiter, runMs), why, remote: null })
    }
    // the caller's row as this call left it in the mini's line (its wait split brought up to now), else as stored
    const prior = all.find((row) => row.id === input.id)
    const base = touched?.rows.find((row) => row.id === input.id) ?? prior ?? newWaiter(input, now)
    const granted: SlotRow = {
      ...base,
      window,
      // a place on a step host is no short grant of the mini
      short: false,
      seenAt: now,
      slot: taker.slot,
      host: taker.name,
      leasedUntil: new Date(now.getTime() + SLOT_LEASE_MS),
      grantedAt: now,
      runMs,
      why: null,
      whyKind: null,
    }
    await capacity.saveSlots([...miniRows.filter((row) => row.id !== input.id), ...keep, granted], now)
    await record(prior ? { ms: waitedFor(base), split: base.waitSplit } : undefined, taker.name)
    await capacity.recordPlacement({
      at: now,
      name: mine.key,
      host: taker.name,
      reason: taker.name,
      ...(loadGateWhy === null ? {} : { why: loadGateWhy }),
    })
    refusedAway.delete(input.id)
    const trusted = redTrusted(
      await capacity.redRecord({
        name: mine.key,
        host: taker.name,
        since: new Date(now.getTime() - TRUST_WINDOW_MS),
        limit: TRUST_AGREEMENTS,
      }),
    )
    return ok({
      ...grantView(granted, runMs),
      ...splitOf(projects, input),
      remote: {
        ...(trusted ? { redCounts: true } : {}),
        ...taker.step,
        ...(inBox(deps.boxProjects, owner) && !taker.step.native && taker.host.kind !== 'rented' ? { box: true } : {}),
        repo: bareRepoOf(project, taker.step.root ?? rootOf(taker.host)),
        dir: taker.dir,
        ...(taker.probed?.docker && !taker.step.native ? { docker: taker.probed.docker } : {}),
        memoryMib: memoryCeilingMib(mine.mib, mine.maxMib, taker.minMib),
        cores: taker.probed ? grantedCores({ reading: taker.probed.reading, holders: taker.holders, now }) : 1,
      },
    })
  })
}

/** A host's refusals that say it serves and has no room now; one that does not serve is nothing to wait for. */
const FULL_REFUSALS: readonly string[] = ['offered', 'memory', 'cores', 'pressure']

/** Why a step a host could take was granted on the mini: held off by its record, the last refusal, or a free slot. */
function keptWhy(input: {
  allBenched: boolean
  stays: readonly Stay[]
  refused: { reason: PlacementReason; why: string } | undefined
  freeSlot: readonly { name: string; worth: boolean; room: ReturnType<typeof decideRemote> }[] | null
}): { reason: PlacementReason; why: string } {
  if (input.allBenched) return { reason: 'held', why: staysWords(input.stays) ?? 'held off every host' }
  if (input.refused) return { reason: input.refused.reason, why: input.refused.why }
  const full = (input.freeSlot ?? []).flatMap((h) =>
    h.worth && !h.room.grant ? [h.room.kind === 'held' ? h.room.why : refusalWords(h.room.kind, h.name)] : [],
  )
  const others = input.stays.length > 0 ? [notOnWords(input.stays)] : []
  return full.length > 0
    ? { reason: 'no_room', why: [...full, ...others].join('; ') }
    : { reason: 'free', why: ['the mini had a slot free and no host would finish it sooner', ...others].join('; ') }
}

/** Why one host was asked and this step stays off it. */
type Stay = { name: string; why: string }

const notOnWords = (stays: readonly Stay[]): string =>
  stays.map((stay) => `not on ${hostLabel(stay.name)}: ${stay.why}`).join('; ')

/** Every host that was asked, in one reason: the words alone where they are the step's own and so the same for each. */
function staysWords(stays: readonly Stay[]): string | undefined {
  if (stays.length === 0) return undefined
  return new Set(stays.map((stay) => stay.why)).size === 1 ? stays[0]?.why : notOnWords(stays)
}

/** Why a run granted on the mini was never weighed for a host. */
function neverWhy(input: {
  input: {
    remote?: boolean | undefined
    stays?: string | undefined
    pin?: StepHost | undefined
    notOn?: readonly StepHost[] | undefined
  }
  hosts: number
  /** what every host asked said on why the step stays off it */
  stay: string | undefined
  key: string
}): { reason: PlacementReason; why: string } {
  const { remote, stays, pin, notOn } = input.input
  // over what the caller saw (a path outside the worktree): without that, the step would stay all the same
  if (exclusiveStepOf(input.key) === 'apple') return { reason: 'stays', why: APPLE_STAYS }
  if ((notOn?.length ?? 0) > 0) return { reason: 'back', why: stays ?? 'back on the mini after a run off it' }
  const why =
    remote !== true
      ? (stays ?? 'the caller did not offer to run it off the mini')
      : input.hosts === 0
        ? 'no step host is configured'
        : pin !== undefined
          ? pin === MINI
            ? 'pinned to the mini (FACTORY_SLOT_HOST)'
            : (input.stay ?? `pinned to ${hostLabel(pin)}, which cannot take it`)
          : (input.stay ?? 'no step host can take it')
  return { reason: 'stays', why }
}

const APPLE_STAYS = 'an apple step runs on the mini only'

/** A run estimate when no step in the line has one learned: five minutes. */
const DEFAULT_SLOT_RUN_ESTIMATE_MS = 5 * 60_000

const medianOf = (values: readonly (number | null)[]): number | null => {
  const known = values.filter((v): v is number => typeof v === 'number').sort((a, b) => a - b)
  return known.length === 0 ? null : (known[Math.floor((known.length - 1) / 2)] ?? null)
}

/** The view of a row the caller holds or waits in on a step host. */
export const grantView = (row: SlotRow, runMs: number): SlotView => ({
  id: row.id,
  name: row.name,
  granted: row.slot !== null,
  slot: row.slot,
  leaseMs: SLOT_LEASE_MS,
  ahead: 0,
  runMs: row.runMs ?? runMs,
  why: row.why,
  host: row.slot !== null && isStepHost(row.host) ? row.host : MINI,
})

/** How a step runs on one host: the grant's fields that the host and the declared step settle. */
type RemoteStepSpec = Pick<
  RemoteGrant,
  | 'target'
  | 'bun'
  | 'dockerfile'
  | 'carry'
  | 'vars'
  | 'returns'
  | 'network'
  | 'platform'
  | 'docker'
  | 'root'
  | 'volumes'
  | 'learned'
  | 'native'
>

/**
 * Whether a project's steps off the mini run in its warm box: its name is on `FACTORY_STEP_BOX_PROJECTS`, or the list takes
 * `*` and it is an own project (`admits`, as a step host's list is read).
 */
export const inBox = (
  listed: readonly string[] | undefined,
  owner: { name: string; source: string; project: ProjectFile } | undefined,
): boolean => owner !== undefined && admits(listed ?? [], owner)

/**
 * The caller's step as one host may run it: the target, its image and what it carries; null when the caller cannot go
 * there at all (an older CLI, pinned elsewhere, that host failed it), else a string saying why this step stays off it.
 * Pinned to the host (`FACTORY_SLOT_HOST=<name>`), a declared step goes whatever its `remote` says, never one that needs
 * what only the mini has.
 */
export function declaredRemoteStep(input: {
  owner: { name: string; source: string; project: ProjectFile } | undefined
  key: string
  /** the step was found among the words of a typed label (`looseStepName`) */
  typed: boolean
  host: StepHostDep
  /** the project's steps run in a warm box */
  box: boolean
  input: {
    remote?: boolean | undefined
    installs?: boolean | undefined
    hostTool?: boolean | undefined
    browser?: boolean | undefined
    repoBun?: string | null | undefined
    native?: boolean | undefined
    pin?: StepHost | undefined
    notOn?: readonly StepHost[] | undefined
  }
}): { step: RemoteStepSpec; minMib: number | null; learned: boolean; spare: boolean } | string | null {
  const { owner, key, host } = input
  const name = nameOf(host)
  const { remote, pin, notOn } = input.input
  if (remote !== true || (pin !== undefined && pin !== name) || notOn?.includes(name)) return null
  // an Apple step is the mini's (its simulators and signing keychain), whatever a file says. It is said before anything
  // that could change: an admission would not move it, and the throughput loop counts "not admitted" as time to win
  if (exclusiveStepOf(key) === 'apple') return APPLE_STAYS
  if (!owner) return 'the step belongs to no project'
  if (!admits(host.projects, owner)) return `${owner.name} is not admitted to ${hostLabel(name)} (FACTORY_STEP_HOSTS)`
  const kind = stepKindOf(key)
  // a step the project does not name is learned like one that says nothing about `remote` (`unnamedStep` has its needs)
  const step = stepRuleOf(owner.name, owner.project.steps, key, input.typed, owner.project.stepDefaults)
  // only another project's directory step (`stepOwnerIn`) has a key without the caller's project in front: it runs
  // elsewhere than the tree that would travel
  if (!step) return `the step "${key}" runs in another project's directory, not in the caller's tree`
  const { browser } = input.input
  const stays = stayReason({ key, kind, step, pinnedHere: pin === name, hostKind: host.kind ?? 'server', browser })
  if (stays !== null) return stays
  if (isNativeStep(step)) {
    if (input.input.native === false)
      return "this tree's project.yaml declares no native step (older branch: rebase it)"
    if (input.input.native !== true) return 'this CLI cannot run a step natively'
    if (input.input.installs === true)
      return 'an install writes node_modules into its tree, and a native step keeps none'
    // a typed line of make targets may write files its steps do not name: the run is then taken back to the mini
    const typed = input.typed || typedTargets(owner.name, key) !== null
    return {
      learned: false,
      spare: false,
      minMib: sizeMib(step.minMemory),
      step: {
        target: host.target,
        bun: step.bun ?? input.input.repoBun ?? null,
        dockerfile: null,
        carry: [...step.carry],
        ...(step.vars?.length ? { vars: [...step.vars] } : {}),
        ...(step.returns?.length ? { returns: [...step.returns] } : {}),
        network: step.needs.includes('network'),
        ...(typed && pin !== name ? { learned: true } : {}),
        native: true,
        root: `${rootOf(host)}/${NATIVE_DIR}`,
      },
    }
  }
  if (input.input.installs === true && !input.box)
    return 'an install writes node_modules into its tree, and only a warm box keeps them (FACTORY_STEP_BOX_PROJECTS)'
  // `$(MAKE)` is how a Makefile wraps its own targets, one that writes files a later step reads among them, and nothing
  // comes back from a host: only the project's own word sends such a step
  if (input.input.hostTool === true && step.remote !== true && pin !== name)
    return `the step "${kind}" calls make by its path on this host and is not declared remote: true`
  // the factory's own image builds for every platform; a repo's Dockerfile for amd64 unless its step names more
  const builds = step.platforms ?? (step.dockerfile === undefined ? STEP_PLATFORMS : ['linux/amd64'])
  const platform = platformOn(host.platforms ?? [], builds)
  if (platform === null)
    return `the step "${kind}" builds for ${builds.join(' and ')} only (project.yaml steps.${kind}.platforms)`
  // The host's image needs a bun: the step's own, else the repo's `packageManager`, which only the caller sees. Its
  // absence (null) would fail the step on the host as the host's fault; an older CLI (absent) resolves it itself.
  if (step.bun === undefined && input.input.repoBun === null)
    return `the step "${kind}" names no bun (project.yaml steps.${kind}.bun) and package.json has no packageManager bun@`
  return {
    // a step the project did not declare remote is learned: it goes on trial (`standingOf`)
    learned: step.remote !== true,
    // a host that names no platform runs linux/amd64 (`platformOn`)
    spare: step.sparePlatforms?.includes(platform.platform ?? 'linux/amd64') === true,
    minMib: sizeMib(step.minMemory),
    step: {
      target: host.target,
      bun: step.bun ?? input.input.repoBun ?? null,
      dockerfile: step.dockerfile ?? null,
      carry: [...step.carry],
      ...(step.vars?.length ? { vars: [...step.vars] } : {}),
      ...(step.returns?.length ? { returns: [...step.returns] } : {}),
      network: step.needs.includes('network'),
      // a run that wrote files there is run again on the mini: a pin to the host is the caller's own word
      ...(step.remote !== true && pin !== name ? { learned: true } : {}),
      ...(platform.platform ? { platform: platform.platform } : {}),
      ...(host.docker ? { docker: host.docker } : {}),
      ...(host.kind === 'runner-mode' ? { root: rootOf(host), volumes: true } : {}),
    },
  }
}

/**
 * Why a call pinned to a host runs on the mini: the step's own stay reason, else why that host took no part in this call.
 */
function pinnedAwayWhy(
  pin: StepHost,
  input: { remote?: boolean | undefined; notOn?: readonly StepHost[] | undefined },
  stay: string | undefined,
): string {
  const label = hostLabel(pin)
  const why =
    stay ??
    (input.notOn?.includes(pin)
      ? `${label} failed this step`
      : input.remote === true
        ? `${label} is not a step host of this server`
        : 'the call did not ask to leave the mini')
  return `pinned to ${label}, it runs on the mini: ${why}`
}

/** The signal a test that disagreed twice is filed with: a request to the repo that owns the test. */
export type DisagreementSignal = {
  from: string
  kind: 'request'
  title: string
  text: string
  repo: string
  probe: false
}

/** Files a signal; its fingerprint (repo and title) makes a repeat one Issue. Late-bound: intake is composed after planning. */
export type SignalFiler = (body: DisagreementSignal) => Promise<{ ok: boolean }>

/** A signal to the repo that owns what disagreed. */
const disagreementSignal = (project: string, title: string, paragraphs: readonly string[]): DisagreementSignal => ({
  from: 'agent:software-factory',
  kind: 'request',
  title,
  text: paragraphs.join('\n\n'),
  repo: project,
  probe: false,
})

/** Failing tests one signal lists before it says how many more there are. */
const LISTED_TESTS = 20

/** A failing test under this long on a host is read as the host lacking something, not as speed. */
const ENVIRONMENT_MS = 1000

const secondsOf = (ms: number): string => `${Math.round(ms / 100) / 10} s`

/**
 * The one signal a step's red off the mini files, per step and host: its failing tests (or the test files it failed under)
 * and a reading. When every failing test ran under a second, or none was named, the step ended early on the host: the
 * host's first error line says what it lacked. Otherwise the slowest failing test and the timeout its output names.
 * The title names only the step and the host, so a later red of the same step and host is a repeat: intake adds it to the
 * open Issue.
 */
function stepSignal(input: {
  project: string
  step: string
  host: string
  red: NonNullable<StepCostRow['disagreement']>
}): DisagreementSignal {
  const { project, step, host, red } = input
  const label = hostLabel(host)
  const names = red.tests.map((test) => `"${test.name}"`)
  const more = names.length > LISTED_TESTS ? ` and ${names.length - LISTED_TESTS} more` : ''
  const failing =
    names.length === 0
      ? `no failing test named, a failure under ${(red.files ?? []).join(', ') || 'no test file'}`
      : `${names.length} failing ${names.length === 1 ? 'test' : 'tests'}: ${names.slice(0, LISTED_TESTS).join(', ')}${more}`
  const slowest = red.tests.reduce<(typeof red.tests)[number] | null>(
    (most, test) => (most === null || test.durationMs > most.durationMs ? test : most),
    null,
  )
  const early = slowest === null || slowest.durationMs < ENVIRONMENT_MS
  const timing =
    slowest === null
      ? 'No failing test named a duration.'
      : `The slowest failing test ran ${secondsOf(slowest.durationMs)} there.`
  const reading = early
    ? `${timing} That is an environment difference, not speed: ${red.firstError === undefined ? "the host's output named no error line" : `the host's first error line is \`${red.firstError}\``}.`
    : `${timing} Its timeout: ${slowest?.timeoutMs == null ? 'not named in the output' : secondsOf(slowest.timeoutMs)}.`
  return disagreementSignal(project, `Step "${stepKindOf(step)}" fails on ${label} and passes on the mini`, [
    `The step \`${step}\` ran red on ${label} and green on the mini. Its newest red run had ${failing}.`,
    reading,
    early
      ? `What passes on the mini and fails on ${label} for an environment reason (a tool, a file or a setting the step image or host lacks) is the repo's to fix, or its project.yaml says \`where: mini\` with a \`why\` for the step.`
      : "A test whose timeout a slower, shared host breaks is the repo's to fix (a longer timeout, or work that does not depend on speed); until then the step is held on the mini for longer after each repeat.",
  ])
}

/** A named step's Makefile target (its `make`, else its name); null for a step the project does not name. */
const namedMake = (step: ProjectFile['steps'][string] | undefined, kind: string): string | null =>
  step === undefined ? null : (step.make ?? kind)

/** What the signal for a step held on the mini says: what failed on the step host, or the command to run there. */
function miniOnlySignal(input: {
  project: string
  step: string
  until: Date
  /** the step's Makefile target; null: the project does not name the step, so no command is known */
  make: string | null
  /** the host of the newest red */
  host: string
  red: StepCostRow['disagreement']
}): DisagreementSignal {
  const { project, step, until, red } = input
  const kind = stepKindOf(step)
  const label = hostLabel(input.host)
  const failing = [
    ...(red?.tests ?? []).map((test) => `test "${test.name}"`),
    ...((red?.tests.length ?? 0) === 0 ? (red?.files ?? []).map((file) => `test file "${file}"`) : []),
  ]
  return disagreementSignal(
    project,
    `Step "${kind}" is held on the mini for 30 days: red on a step host and green on the mini three times in a week`,
    [
      `The step \`${step}\`${input.make === null ? '' : ` (\`make ${input.make}\`)`} ran red on a step host and green on the mini on ${MINI_ONLY_DISAGREEMENTS} runs within ${MINI_ONLY_WINDOW_MS / 86_400_000} days, the newest on ${label}. Its project.yaml does not declare it remote, so the factory tried it there; it now stays on the mini until ${whenWords(until)}.`,
      failing.length > 0
        ? `The newest red run failed on ${failing.slice(0, 5).join(', ')}.`
        : `The newest red run named no failing test${input.make === null ? '' : `; the command is \`make ${input.make}\``}, and its output ended: ${red?.tail ?? 'no output kept'}`,
      `What passes on the mini and fails on ${label} (Ubuntu 24.04 in the step image, a shared host) is the repo's to fix, or its project.yaml says \`where: mini\` with a \`why\` for that step.`,
    ],
  )
}

/** A run on a step host got to its step's command, or did not: what the host's hold is read from (`host-hold.ts`). */
export async function recordStepStart(deps: PlanningDeps, input: StepStart): Promise<Result<true, PortError>> {
  const projects = await projectsOf(deps)
  // a host's install output: credentials out before it is stored or logged
  const error = scrub(input.error ?? 'no error kept')
  const project = ownerIn(projects, placed(deps, input).cwd)?.name ?? input.cwd
  const recorded = await deps.uow.run(async ({ capacity }) => {
    if (input.started === true)
      await capacity.clearHostStartFaults(input.host, new Date(deps.clock.now().getTime() - input.agoMs))
    else if (input.started === false)
      await capacity.recordHostStartFault({ host: input.host, at: deps.clock.now(), project, error })
    return ok(true as const)
  })
  // the server log keeps the fault after the hold clears: the store drops it with the next start, the log does not
  if (input.started === false)
    reportLine(
      'warn',
      `steps: ${input.host} ended a run of ${project} before its step started: ${error}`,
      'steps.start_fault',
      { ref: input.host },
    )
  return recorded
}

/**
 * Appends a finished step to the cost ledger; the repo is the project the step's name names (`namedProjectOf`), else the
 * one holding the caller's directory. A run on the mini
 * that found a red off the mini green and names a failing test (or, with none named, a test file) the ledger holds a second
 * disagreement for files one signal to the project (after the transaction: a port is never called inside one).
 */
export async function recordStepCost(
  deps: PlanningDeps,
  input: Omit<StepCostRow, 'at' | 'repo' | 'cwd'> & { cwd?: string | undefined; make?: MakeCall | undefined },
  file?: SignalFiler,
): Promise<Result<true, PortError>> {
  const projects = await projectsOf(deps)
  const { cwd, commit, branch, dirty, make: _, ...measured } = namedByMake(projects, placed(deps, input))
  const held = ownerIn(projects, cwd)
  const owner = stepOwnerIn(projects, measured.name, cwd)
  const repo = owner?.repo ?? null
  // the caller read its git state where it stands: under a project not holding it, that commit is not the step's
  const cost = held === owner ? { ...measured, commit, branch, dirty } : measured
  // a worktree's step is stored under its project's name, so every lead's run teaches the same step
  const name = stepNameOf(cost.name, cwd, owner?.name, declaredFor(projects, cost.name, cwd))
  const stored = await deps.uow.run(async ({ capacity }) => {
    const at = deps.clock.now()
    await capacity.recordStepCost({ ...cost, name, at, repo, cwd: cwd ?? null })
    // a quick run asks for no slot, so its placement row is written with its cost
    // a remote lead's quick run took the lane of its own container
    if (cost.quick === true && cost.leadContainer !== true)
      await capacity.recordPlacement({
        at,
        name,
        host: MINI,
        reason: 'stays',
        why: 'a quick run takes the quick lane, which is the mini only',
      })
    const red = cost.disagreed === true ? cost.disagreement : undefined
    const tests = []
    for (const test of red?.tests ?? [])
      if ((await capacity.disagreementsOfTest(name, test.name)) === 2) tests.push(test)
    const files = []
    for (const path of red?.files ?? []) if ((await capacity.disagreementsOfFile(name, path)) === 2) files.push(path)
    // the third disagreement within a week of a step its project left undeclared holds it on the mini for 30 days
    let heldOnMini: { until: Date } | null = null
    if (cost.disagreed === true && owner) {
      const held = miniOnlyOf(await capacity.ledgerEvents(name, new Date(at.getTime() - BENCH_LOOKBACK_MS)))
      const step = stepRuleOf(owner.name, owner.project.steps, name, false, owner.project.stepDefaults)
      // a hold that says why itself (files written off the mini, no network there) files no signal to the project
      const repeated = held !== null && held.wrote === undefined && held.offline === undefined
      // placement holds neither a declared step nor a native one: only a bench keeps those off a host
      const learns = step?.remote !== true && !(step && isNativeStep(step))
      if (held !== null && repeated && held.at.getTime() === at.getTime() && learns) heldOnMini = held
    }
    return ok({ name, tests, files, heldOnMini })
  })
  if (!stored.ok) return stored
  dropStepReads(deps.uow, stored.value.name, repo)
  if (file && owner) {
    const at = { project: owner.name, step: stored.value.name }
    const again: { what: string; signal: DisagreementSignal }[] = []
    // one signal per red run: its tests or files reached their second disagreement (the stored names are those)
    if ((stored.value.tests.length > 0 || stored.value.files.length > 0) && input.disagreement !== undefined)
      again.push({
        what: `the red of ${stored.value.name}`,
        signal: stepSignal({ ...at, host: input.disagreedWith ?? LEGACY_HOST, red: input.disagreement }),
      })
    if (stored.value.heldOnMini)
      again.push({
        what: 'hold on the mini',
        signal: miniOnlySignal({
          ...at,
          until: stored.value.heldOnMini.until,
          make:
            typedTargets(owner.name, stored.value.name)?.join(' ') ??
            namedMake(owner.project.steps[stepKindOf(stored.value.name)], stepKindOf(stored.value.name)),
          host: input.disagreedWith ?? LEGACY_HOST,
          red: input.disagreement,
        }),
      })
    for (const { what, signal } of again) {
      const filed = await file(signal).catch(() => ({ ok: false }))
      // it fires once per test or file (the second disagreement), so a refusal is said, not retried
      if (!filed.ok)
        reportLine(
          'error',
          `steps: the signal for the ${what} of ${stored.value.name} was not filed`,
          'steps.signal_not_filed',
          { ref: stored.value.name },
        )
    }
  }
  return ok(true as const)
}

/** Appends a finished `factory merge-lock` call (its wait and its hold) to the merge-window ledger. */
export async function recordMergeWindow(
  deps: PlanningDeps,
  input: Omit<MergeWindowRow, 'cwd'> & { cwd?: string | undefined },
): Promise<Result<true, PortError>> {
  const { cwd, ...window } = input
  return deps.uow.run(async ({ capacity }) => {
    await capacity.recordMergeWindow({ ...window, cwd: cwd ?? null })
    return ok(true as const)
  })
}

/** Gives the slot back (or leaves the line). True if the caller had a row. */
export async function giveSlotBack(deps: PlanningDeps, id: string): Promise<Result<boolean, PortError>> {
  const projects = await projectsOf(deps)
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    const rows = await capacity.slots()
    const released = releaseSlot(rows, id)
    if (released.had) await capacity.saveSlots(released.rows, deps.clock.now())
    // a waiter that leaves the line without a slot still waited: its split is the answer to what the line cost it
    const left = rows.find((row) => row.id === id)
    if (left?.slot === null && Object.keys(left.waitSplit).length > 0)
      await capacity.recordSlotWait({
        // a remote lead's wait was for its host's line, never the mini's
        ...(isLeadRow(left) && left.host ? { host: left.host } : {}),
        at: deps.clock.now(),
        name: left.name,
        repo: stepOwnerIn(projects, left.name, left.cwd)?.repo ?? null,
        cwd: left.cwd,
        outcome: 'gave_up',
        waitMs: Object.values(left.waitSplit).reduce((sum, v) => sum + v, 0),
        split: left.waitSplit,
      })
    return ok(released.had)
  })
}

/**
 * What the switch that keeps test steps off the mini holds now: the declared steps that run here whatever it says, each
 * with its reason, and the steps that ran here since it was set.
 */
export async function slotHomeView(deps: SlotDeps): Promise<Result<SlotHomeView, PortError>> {
  const home = (await deps.slotHome?.()) ?? null
  const projects = await projectsOf(deps)
  const hosts = hostsOf(deps.remote)
  const stays: { step: string; why: string }[] = []
  for (const owner of projects) {
    if (isWork(owner)) {
      stays.push({ step: owner.name, why: 'a work repo' })
      continue
    }
    for (const step of Object.keys(owner.project.steps)) {
      const whys: { name: string; why: string }[] = []
      let takers = 0
      for (const host of hosts) {
        const stated = declaredRemoteStep({
          owner,
          key: `${owner.name} ${step}`,
          typed: false,
          host,
          box: inBox(deps.boxProjects, owner) && host.kind !== 'rented',
          input: { remote: true, native: true },
        })
        if (typeof stated === 'string') whys.push({ name: nameOf(host), why: stated })
        else if (stated !== null) takers++
      }
      if (takers === 0)
        stays.push({ step: `${owner.name} ${step}`, why: staysWords(whys) ?? 'no step host is configured' })
    }
  }
  const set = home !== null && 'until' in home ? home : null
  const ran = set === null ? ok([]) : await deps.uow.run(async ({ capacity }) => ok(await capacity.miniRuns(set.since)))
  if (!ran.ok) return ran
  return ok({
    off: set && { until: set.until.toISOString() },
    ...(home !== null && 'unread' in home ? { unread: home.unread } : {}),
    stays,
    ran: ran.value,
  })
}
