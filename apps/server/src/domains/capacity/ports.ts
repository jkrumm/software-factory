import type { HostDrain } from './drain.ts'
import type { LendStretch, LendSwitch, PlacesOverride } from './places-override.ts'
import type { MergeFigures, Places } from './places.ts'
import type {
  AccountLines,
  AccountMode,
  AccountModeBody,
  AccountRow,
  AccountsView,
  ShortOrderBody,
  ShortOrderView,
  StepPhases,
  MacbookMode,
} from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import type { Result } from '../../kernel/result.ts'
import type { AccountReading } from './accounts.ts'
import type { Away, AwayLog } from './away.ts'
import type { Claim } from './claims.ts'
import type { HostStartFault } from '../../kernel/host-hold.ts'
import type { SnapshotProc } from './classes.ts'
import type { MemoryReading } from './host.ts'
import type { NextEnd, NextEntry } from './queue-next.ts'
import type { ProcInfo } from './leadcost.ts'
import type { QueueState, QueueStates, QueueSwitch } from './queue-state.ts'
import type { QuietWindow } from './quiet-window.ts'
import type { PeakRun } from './costs.ts'
import type { PressureBaseline } from '../../kernel/remote-pressure.ts'
import type { RemoteOffer } from '../../kernel/step-hosts.ts'
import type { RemoteReading } from './remote.ts'
import type { LedgerEvent, RedRecord } from '../../kernel/remote-bench.ts'
import type { AimState, LeadAim } from './slot-aim.ts'
import type { StepShareRow } from './runs-away.ts'
import type { SlotHold, SlotRow, StepHost, WaitKind } from './slots.ts'
import type { OpenWait, WaitPlan, SampleRow } from './waits.ts'

/** A lead's account, chosen when it was admitted. Package 4's `start_lead` reads the account of its attempt. */
export interface Assignment {
  issue: IssueId
  attempt: number
  account: string
  repo: string
  assignedAt: Date
  /** the lead host admission placed the attempt on; null or absent: the mini */
  host?: string | null
}

/**
 * The capacity tables, inside one transaction. A database failure throws and aborts the transaction; the unit of work
 * turns it into a `PortError`.
 */
export interface LeadCheck {
  host: string
  kit: string
  image: string
  ok: boolean
  /** the first red probe in one line */
  failed: string | null
  probes: readonly { name: string; ok: boolean; said: string }[]
  checkedAt: Date
}

export interface CapacityStore {
  /** serializes everything that assigns a claim or an account, to the end of the transaction */
  lock(): Promise<void>

  recordReadings(readings: readonly AccountReading[]): Promise<void>
  /** the newest reading of every account that ever had one */
  latestReadings(): Promise<AccountReading[]>

  claims(): Promise<Claim[]>
  /**
   * The claims of working leads that rest: the newest hook event of the last attempt is a `turn_ended` older than
   * `RESTING_AFTER_MS`, or the attempt's worktree is one of `landing` (`app/landing-leads.ts`), and no slot row's cwd is
   * that worktree or below it. An attempt with no worktree rests never.
   */
  restingLeads(now: Date, landing: ReadonlySet<string>): Promise<Set<IssueId>>
  /** the worktrees of the working Issues' claims, each its last attempt's */
  claimedWorktrees(): Promise<string[]>
  takeClaim(claim: Claim): Promise<void>
  /** gives these Issues' claims back; says which Issues held one */
  releaseClaims(issues: readonly IssueId[]): Promise<IssueId[]>
  /** the Issues with a note still to be delivered to their lead: a working one without a claim is a woken lead waiting for its place */
  wakingIssues(): Promise<IssueId[]>
  assign(assignment: Assignment): Promise<void>
  /**
   * Moves an attempt to another account: its assignment (stamped `at`, so the account counts as loaded until its next
   * sample) and, when it holds one, its claim. Says whether the attempt had an assignment.
   */
  reassign(issue: IssueId, attempt: number, account: string, at: Date): Promise<boolean>
  /** the newest assignments: the leads an account's latest sample may not show yet */
  recentAssignments(): Promise<Assignment[]>
  assignmentOf(issue: IssueId, attempt: number): Promise<Assignment | null>
  latestAssignment(issue: IssueId): Promise<Assignment | null>
  /** the newest assignment of each of these Issues, however old (`recentAssignments` is the newest rows only) */
  latestAssignments(issues: readonly IssueId[]): Promise<Assignment[]>

  /** the owner's away record, or null before any was set (`away.ts`) */
  away(): Promise<Away | null>
  /** replaces the record; the caller appends the log line in the same transaction */
  replaceAway(away: Away): Promise<void>
  /** the end mark of the record; says whether there was a record to mark */
  markAwayEnded(at: Date, by: Away['endedBy']): Promise<boolean>
  appendAwayLog(entry: AwayLog): Promise<void>
  /** the history, newest first */
  awayLog(): Promise<AwayLog[]>

  /** a drain whose `until` has passed at `now` reads as `run`, its switch kept and `lapsed`; nothing is written */
  queueStates(now: Date): Promise<QueueStates>
  setQueueState(project: string | null, state: QueueState, set: Omit<QueueSwitch, 'lapsed'>): Promise<void>
  /** every stored override of a project's places (`places-override.ts`), ended ones among them until a pass sweeps them */
  placeOverrides(): Promise<Map<string, PlacesOverride>>
  savePlaceOverride(project: string, override: PlacesOverride): Promise<void>
  dropPlaceOverride(project: string): Promise<void>
  /** the lending switches by project (`EVERY_PROJECT`: all) */
  lendSwitches(): Promise<Map<string, LendSwitch>>
  /** sets one scope's switch; `EVERY_PROJECT` also drops every project's own */
  setLendSwitch(project: string, set: LendSwitch): Promise<void>
  lendStretches(): Promise<LendStretch[]>
  openLendStretch(stretch: LendStretch): Promise<void>
  endLendStretch(project: string): Promise<void>
  /** sets the one quiet window, or clears it; `queueStates` reads it until it ends */
  setQuietWindow(window: QuietWindow | null): Promise<void>
  /** sets a project's priority, leaving its state as it is */
  setProjectPrio(project: string, prio: number, at: Date): Promise<void>
  /** drops a project's state and priority; the global one stays */
  removeQueueState(project: string): Promise<void>

  /** the open entries of `queue next`, oldest first (`queue-next.ts`) */
  nextEntries(): Promise<NextEntry[]>
  /** opens the Issue's entry; an earlier, ended one of it is replaced */
  openNext(entry: NextEntry): Promise<void>
  /** stores what an Issue cures (`limit_cures`); false: it said so already */
  addCure(cure: { issue: IssueId; kind: string; project: string | null; by: string; at: Date }): Promise<boolean>
  /** ends the Issue's open entry; says which entry it ended, null: none was open */
  endNext(issue: IssueId, how: NextEnd, at: Date): Promise<NextEntry | null>
  /** opens again, and returns, each entry the start of an attempt ended that has since ended in `moved_up` or `moved_host` */
  reopenMoved(): Promise<NextEntry[]>

  /** the step host the attempt's lead runs on (null: the mini) and its worktree as the mini names it; both null for no such attempt */
  leadPlace(issue: IssueId, attempt: number): Promise<{ host: string | null; worktree: string | null }>
  slots(): Promise<SlotRow[]>
  /** replaces the slots with `rows` and keeps the ledger of holds: a holder no longer in them is closed at `at`, at the latest at its lease's end */
  saveSlots(rows: readonly SlotRow[], at: Date): Promise<void>
  /** the grants whose slot was held at or after `since`, oldest grant first */
  slotHolds(since: Date): Promise<SlotHold[]>
  /** appends one finished step to the cost ledger */
  recordStepCost(cost: StepCostRow): Promise<void>
  /** the newest run of this step from this directory since `since`, whatever it ran and however it ended; null: none */
  latestRun(input: { name: string; cwd: string; since: Date }): Promise<{
    id: number
    at: Date
    exitCode: number | null
    host: StepHost | null
    tree: string | null
    commandKey: string | null
    /** a red off the mini that the grant's record makes the answer */
    redTrusted: boolean
  } | null>
  /** the tests the run `run` stored as failed: how many, and the first `limit` */
  failedTests(
    run: number,
    limit: number,
  ): Promise<{ failures: number; failed: { suite: string; name: string; file?: string | undefined }[] }>
  /** appends one call answered by the run `run` instead of running; false: no such run */
  recordStepAnswer(run: number, at: Date): Promise<boolean>
  /** appends one finished wait for a slot */
  recordSlotWait(wait: SlotWaitRow): Promise<void>
  /** appends one finished `factory merge-lock` call: its wait and its hold */
  recordMergeWindow(window: MergeWindowRow): Promise<void>
  /**
   * a step's runs, newest first (its peak, cores and run time), of the runs that did not end under host pressure (a pressure level
   * above normal or a swapout rate above `swapoutCeilingMb` in the host sample around the end).
   */
  recentRuns(name: string, limit: number, swapoutCeilingMb: number): Promise<StepRun[]>
  /** what every run of the step on the mini since `since` took, for `isShortStep`; null: not measured */
  miniRunSizes(name: string, since: Date): Promise<{ cpuSeconds: number | null; peakRssMib: number | null }[]>
  /**
   * the step's disagreements (a run on the mini that found a red off it green) and off-mini green runs since `since`, any
   * order: where each ran and, for a disagreement, on which branch
   */
  ledgerEvents(name: string, since: Date): Promise<LedgerEvent[]>
  /** the step's judged reds on `host` since `since` (a red the mini also ran), newest first, at most `limit` */
  redRecord(input: { name: string; host: string; since: Date; limit: number }): Promise<RedRecord>
  /**
   * how many times slower than the mini each step host ran the steps both ran green since `since`: the median over steps of
   * its median run over the mini's. A host with fewer than `minSteps` such steps is absent.
   */
  hostSlowdowns(since: Date, minSteps: number): Promise<ReadonlyMap<string, number>>
  /** the median load wait of the steps granted on the mini since `since` that waited for load at all; 0 when none did */
  miniLoadWaitMs(since: Date): Promise<number>
  /** how many runs of the step (by its stored name) found the named test red off the mini and green on it */
  disagreementsOfTest(name: string, test: string): Promise<number>
  /** the same for a test file, over the runs that named no failing test */
  disagreementsOfFile(name: string, file: string): Promise<number>
  /** appends one reading of a step host's pressure: how many step containers ran at the time (`remote_samples`) */
  recordRemoteSample(sample: RemoteSampleRow): Promise<void>
  /** a host's samples taken with no step running over the last `BASELINE_WINDOW_MS`; null: none. Older samples are dropped. */
  pressureBaseline(now: Date, host: string): Promise<PressureBaseline | null>
  /** the drained hosts */
  drains(): Promise<HostDrain[]>
  /** drains a host; drained already, the reason and the interrupt time are replaced and `drainedAt` stays */
  drain(drain: HostDrain): Promise<void>
  /** whether the host was drained */
  undrain(host: string): Promise<boolean>
  /** appends where a step its project declared remote was placed, and why it stayed on the mini */
  recordPlacement(placement: PlacementRow): Promise<void>
  /** the steps placed on the mini from `since` on, by step and reason, most runs first */
  miniRuns(since: Date): Promise<{ step: string; why: string; runs: number }[]>
  /** the runs each step host ended before the step started, since it last started one, oldest first */
  hostStartFaults(): Promise<HostStartFault[]>
  /** what the newest `check-room` of a host and kit found; the row of an earlier one of that kit is replaced */
  recordLeadCheck(check: LeadCheck): Promise<void>
  /** the stored check of exactly this kit and image on the host; null: never checked */
  leadCheck(host: string, kit: string, image: string): Promise<{ ok: boolean; failed: string | null } | null>

  recordHostStartFault(fault: HostStartFault): Promise<void>
  /** a run's command started on the host at `at`: the faults up to then are over */
  clearHostStartFaults(host: string, at: Date): Promise<void>
  /** the median run of every step that ended since `since`, in ms; null when none did */
  stepMedianMs(since: Date): Promise<number | null>
  /** the measured step CPU since `since`, summed per repo (its absolute path) and host; null host: the mini */
  stepShares(since: Date): Promise<StepShareRow[]>
  /** the same for every step of a repo (its absolute path): each name, the worktree names of old rows read as `project`'s, with its newest peaks, of the runs since `since` */
  projectPeaks(
    repo: string,
    project: string,
    since: Date,
    limit: number,
    swapoutCeilingMb: number,
  ): Promise<Map<string, PeakRun[]>>
  /** the newest minute samples of the host, newest first */
  recentHostSamples(limit: number): Promise<HostSampleFact[]>
  /** per repo (project name): the largest measured size of the newest twenty attempts' worktrees, newest first (what `learnedWorktreeMib` takes) */
  worktreeSizes(): Promise<WorktreeSizes[]>
  /** the open queue intervals: one per Issue that is queued for a reason as of the last recorded look */
  openWaits(alone?: boolean): Promise<OpenWait[]>
  /**
   * closes and opens queue intervals at `at` (`planWaits`), and drops the closed ones that ended before `keepSince`; with
   * `alone` (here and in `openWaits`) the stretches one rule held by itself (`factory.queue_alone`)
   */
  applyWaits(at: Date, plan: WaitPlan, keepSince: Date, alone?: boolean): Promise<void>
  /** when the newest sample of the waits was taken; null: none */
  newestWaitSample(): Promise<Date | null>
  /** one sample of the waits at `at` (`sampleRows`), and drops the rows from before `keepSince` */
  recordWaitSample(at: Date, rows: readonly SampleRow[], keepSince: Date): Promise<void>
  /** the aimed slot count and the minute since which the host has been quiet; null before the first minute */
  slotAim(): Promise<AimState | null>
  saveSlotAim(state: AimState, at: Date): Promise<void>
  /** the count of leads the host takes (the lead aim) and since when both its signals are clear (a null `since`: an open episode, the count stepped down); a null result: no count stored yet */
  leadAim(): Promise<LeadAim | null>
  saveLeadAim(state: LeadAim): Promise<void>
  /** the stored places counts, by project name (`places.ts`) */
  places(): Promise<Map<string, Places>>
  savePlaces(project: string, places: Places): Promise<void>
  /** a push project whose merge windows are no longer slow has no count */
  dropPlaces(project: string): Promise<void>
  /** marks the stored counts of these projects as wanted at `at`; a project with no row yet is left alone */
  notePlacesWanted(projects: readonly string[], at: Date): Promise<void>
  /** what the project's merged windows released at or after `since` measured */
  mergeFigures(project: string, since: Date): Promise<MergeFigures>
  /** one minute of the aim beside the live rule (shadow) */
  recordSlotShadow(row: SlotShadowRow): Promise<void>
  /** whether a minute the aim judged at or after `since` read pressure level 2 or higher (its shadow rows, written with the aim) */
  slotAimPressuredSince(since: Date): Promise<boolean>
  pruneSlotShadow(before: Date): Promise<number>
}

/** One minute of the slot aim beside the live rule: what each allowed, who held and waited, the reading the aim moved on. */
export interface SlotShadowRow {
  at: Date
  liveSlots: number
  aimSlots: number
  holders: number
  waiters: number
  /** of `waiters`, those an exclusive group holds back: they wait for the group, not for a slot */
  classWaiters: number
  pressureLevel: number | null
  swapUsedPct: number | null
  swapoutMbPer300s: number | null
  swapGrowing: boolean
  load: number | null
  /** the load tripwire was tripped that minute: a second test step is held whatever the memory */
  loadTripped: boolean
  reason: string
  /** the lead aim's count that minute and the leads running; null: not recorded */
  leadAim: number | null
  leadsRunning: number | null
}

export interface HostSampleFact {
  at: Date
  load: number | null
  memoryUsedPct: number | null
  /** the kernel's own free share (`kern.memorystatus_level`), percent; null or absent: not read, the factory's own sum stands */
  kernelFreePct?: number | null
  swapUsedPct: number | null
  /** that minute's swapouts, scaled to 300 s */
  swapoutMbPer300s: number | null
  /** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical */
  pressureLevel: number | null
}

/** What a repo's attempts' worktrees measured: the largest size of each, newest first. */
export interface WorktreeSizes {
  repo: string
  /** the attempts measured (all of them, not only the newest twenty) */
  attempts: number
  sizesMibNewestFirst: number[]
}

/** What one run of a step took, as the grant learns from it. */
export interface StepRun extends PeakRun {
  /** null: not measured */
  peakRssMib: number | null
  /** the cores it used: its CPU seconds over its run's seconds; null: not measured */
  cores: number | null
  durationMs: number
  /** where it ran: its run time is learned per host, its peak and cores across hosts */
  host: StepHost
  /** when it ended */
  at: Date
}

/** One row of the cost ledger (`factory.step_costs`). */
export interface StepCostRow {
  /** which command ran, hashed; with `tree` what a later call is answered by */
  commandKey?: string | undefined
  /** the id shared by the parts of one call of a step run in parts */
  call?: string | undefined
  /** a `--quick` run (no slot, no grant) */
  quick?: boolean | undefined
  /** a remote lead reported it from its container, which is not trusted */
  leadContainer?: boolean | undefined
  at: Date
  name: string
  repo: string | null
  peakRssMib: number | null
  cpuSeconds: number | null
  durationMs: number
  waitMs: number
  exitCode: number | null
  /** the caller's signal ended the run (`exitCode` null): no failed run, and no measure of the step */
  stopped?: boolean | undefined
  /** the directory the step ran in: a lead's steps run inside its worktree */
  cwd: string | null
  /** the commit the step ran on, and whether the tree had uncommitted changes (null: not read) */
  commit?: string | undefined
  dirty?: boolean | undefined
  /** the branch HEAD was on (absent: detached, or an older CLI) */
  branch?: string | undefined
  /** the test results the step wrote as JUnit (`adapters/postgres/test-results.ts`), stored beside the cost */
  tests?: readonly TestResultRow[] | undefined
  /** where it ran; absent: the mini */
  host?: StepHost | undefined
  /** off the mini: the git tree it ran on */
  tree?: string | undefined
  /** a run on the mini that found a red off the mini green */
  disagreed?: boolean | undefined
  /** with `disagreed`: what the red run off the mini failed on */
  disagreement?: Disagreement | undefined
  /** a red on a step host that was the answer, not run again on the mini */
  redTrusted?: boolean | undefined
  /** with `disagreed`: the step host it was red on; absent: `vps`. With `disagreed: false`: that red was red here too */
  disagreedWith?: StepHost | undefined
  /** a run on the mini after the command could not start off it */
  placementFault?: boolean | undefined
  /** off the mini: where the run's time went */
  phases?: StepPhases | undefined
}

/** What a red run off the mini failed on: the failing tests, else the last lines of its output and its failing test files. */
export interface Disagreement {
  tests: readonly { name: string; durationMs: number; timeoutMs: number | null }[]
  tail: string | null
  files?: readonly string[] | undefined
  /** the first kept output line that says an error (absent: none kept) */
  firstError?: string | undefined
  /** the factory's step image the red ran on (`STEP_IMAGE_REVISION`); absent: none recorded */
  imageRevision?: number | undefined
  /** the output line of a red for want of a network (`StepDisagreement.offline`) */
  offline?: string | undefined
}

/** One reading of a step host's production pressure (`factory.remote_samples`). */
export interface RemoteSampleRow {
  host: string
  at: Date
  memoryPressure: number | null
  ioPressure: number | null
  stepsRunning: number
}

/** Why a step its project declared remote ran where it did: the step host's name, or on the mini for `free` (a slot was free), `no_room`, `not_sooner` or `held`. */
export type PlacementReason = string

export interface PlacementRow {
  at: Date
  name: string
  host: StepHost
  reason: PlacementReason
  /** the same in words: the need, the path or the host's refusal */
  why?: string | null
}

/** One test result of a step: a suite, a test, its status and how long it took. */
export interface TestResultRow {
  suite: string
  name: string
  /** `flaky`: passed after a failed attempt of the same run */
  status: 'pass' | 'fail' | 'skip' | 'flaky'
  durationMs: number
  file?: string | undefined
  /** absent: once */
  attempts?: number | undefined
}

/** One finished wait for a test slot (`factory.slot_waits`): how long, and the split of it by what it waited for. */
export interface SlotWaitRow {
  at: Date
  name: string
  repo: string | null
  cwd: string | null
  outcome: 'granted' | 'gave_up'
  waitMs: number
  split: Readonly<Partial<Record<WaitKind, number>>>
  /** the host it was granted on; null: it gave up, or the mini before hosts were recorded */
  host?: StepHost | null | undefined
}

/** One row of the merge-window ledger (`factory.merge_windows`). */
export interface MergeWindowRow {
  project: string
  cwd: string | null
  requestedAt: Date
  /** null when the call never got the window */
  acquiredAt: Date | null
  releasedAt: Date
  exitCode: number | null
  /** the step that refused the window; null when none did, or the report did not say */
  step: string | null
  head: string | null
  allowRed: boolean | null
  noCi: boolean | null
  enteredGreen: boolean | null
  ci: 'skipped-disjoint' | 'proven-tree' | 'batch-tree' | 'step-hosts' | null
}

/** The machine the server runs on. Every reading may fail; admission then goes on without it. */
/** What a step host's newest probe said: its reading, the project copies on it and the step containers running there. */
export interface RemoteProbeAnswer {
  reading: RemoteReading
  /** `factory-steps/<project>/<slot>` directories on the host */
  copies: readonly string[]
  /** step containers: their slot id, start (epoch ms; 0 when unlabelled) and memory held (absent: not read) */
  steps: readonly { id: string; startedMs: number; heldMib?: number }[]
  /** warm boxes whose memory was read: the mini's worktree each was made for and what it holds; absent: none read */
  boxes?: readonly { worktree: string; heldMib: number }[]
  /** a host that is not always there (the MacBook's runner mode) says whether it serves and how many steps it takes; absent: always there */
  offer?: RemoteOffer
  /** the docker endpoint the host named itself (the steps VM's socket); wins over the entry's `docker` */
  docker?: string
}

/**
 * A step host that runs steps off the mini. `latest` returns the newest answer at once (null before the first) and starts a new
 * probe in the background when that one is old, so the placement never waits on the host; `live` names the slot ids that
 * hold a slot on it, and a step container of any other id is removed.
 */
/** What `runner-mode status` says of the MacBook: its mode, whether it serves, and why not. */
export interface MacbookStatus {
  /** null: a mode the factory does not know */
  mode: MacbookMode | null
  state: 'serving' | 'blocked' | 'off'
  offered: number
  reasons: readonly string[]
}

/** The MacBook's runner mode over ssh, with a process timeout on each call. */
export interface MacbookControl {
  /** null: it did not answer */
  read(): Promise<MacbookStatus | null>
  /** false: the command did not succeed */
  set(mode: MacbookMode): Promise<boolean>
}

/** The switch that keeps test steps off the mini: null not set or ended, `unread` that its file could not be read. */
export type SlotHome = { until: Date; since: Date } | { unread: string } | null

export interface RemoteHostProbe {
  /** `live` null: the slots were not read yet in this process, so no container is removed */
  latest(live: ReadonlySet<string> | null): RemoteProbeAnswer | null
  /** the newest answer, asking nothing: what a read shows */
  peek?(): RemoteProbeAnswer | null
  /** asks for the retention pass out of turn: it runs with the next probe that finds no step running */
  trim?(): void
  /**
   * The newest answer, asking the host again: for a read that holds no slot rows. It waits for that ask when the answer
   * is too old to place by and the last ask did not fail.
   */
  look?(): Promise<RemoteProbeAnswer | null>
  /** since when the host has not answered, or answered that it serves no step; null: it does. Absent: never silent */
  silentSince?(): Date | null
}

export interface HostReader {
  memory(): Promise<Result<MemoryReading>>
  /** the machine's RAM in MiB */
  ramMib(): Promise<Result<number>>
  /** the 1-minute load average */
  load(): Promise<Result<number>>
  /** how long the host has been up, in ms (`kern.boottime`); the boot grace counts from it */
  uptimeMs(): Promise<Result<number>>
  /** the free and the total disk of the volume the worktrees live on, in MiB; absent: no disk reading, and no lead is kept out for disk */
  disk?(): Promise<Result<{ freeMib: number; totalMib: number }>>
}

/** Measures what a worktree takes on disk, the checkout and its build output together. */
export interface WorktreeSizer {
  sizeMib(path: string): Promise<Result<number>>
}

/** What `packages/accounts` says of one account: `claude-account status --json` as the contract names it, before the factory adds its leads. */
export type AccountStatusRow = Omit<
  AccountRow,
  | 'leads'
  | 'account'
  | 'fiveHourUsed'
  | 'weeklyUsed'
  | 'fiveHourResetsAt'
  | 'weeklyResetsAt'
  | 'exhaustedUntil'
  | 'fresh'
  | 'rank'
  | 'rankReason'
>
export type AccountsStatus = Omit<AccountsView, 'accounts' | 'pool'> & {
  accounts: AccountStatusRow[]
  /** the package's forecast; `speaks` is the factory's to judge (`pool-speaks.ts`) */
  pool: Omit<NonNullable<AccountsView['pool']>, 'speaks'> | null
}

/**
 * The accounts' read model and its one write, in this process (`packages/accounts`): the status of every account and the
 * mode override. Nothing here keeps a rule of its own; the package decides what state an account is in.
 */
export interface AccountDesk {
  /** the status at `at`; `history` false skips the forecast and the reset ledger (what a poll that needs only the lanes asks) */
  status(at: Date, options?: { history?: boolean }): Result<AccountsStatus>
  /** every account's past and forecast by the hour (`GET /v1/accounts/lines`) */
  lines(at: Date): Result<AccountLines>
  /** sets a mode override; a request the package refuses (an unknown account, a past time) is `refused` */
  setMode(account: string, body: AccountModeBody, at: Date): Result<AccountMode>
  /** clears the override; the registry's mode applies again */
  clearMode(account: string, at: Date): Result<AccountMode>
  /** the order for short weeks on this machine (`claude-account order`); the answer is what it holds now */
  setShortOrder(change: ShortOrderBody, at: Date): Result<ShortOrderView>
  /** marks the account limit-hit until `until`: the picker leaves it out whatever its samples say (`claude-account exhausted`) */
  exhaust(account: string, until: Date): Result<void>
}

/** The accounts and their windows with the package's verdict for the bulk lane, read in-process (`packages/accounts`). */
export interface AccountSource {
  /** one poll; `at` is the poll's time, which a reading's `readAt` and `sampledAt` count from */
  read(at: Date): Promise<Result<AccountReading[]>>
}

/** The host's process table with each process's directory; null when it could not be read (never an error). */
export interface ProcessReader {
  read(): Promise<ProcInfo[] | null>
}

/** One minute's class snapshot as read: the processes and the host signals beside them (a figure not read is null). */
export interface HostSnapshotReading {
  /** null when `ps`, `launchctl` or `lsof` could not be read: the classes would be wrong, the signals still hold */
  procs: SnapshotProc[] | null
  /** the process count of `top`'s header */
  processes: number | null
  cpuIdlePct: number | null
  /** the CPU all cores have been busy since the boot, ms */
  busyMs: number | null
  /** the newest pid handed out */
  newestPid: number | null
  /** the header's user and system CPU shares, percent of all cores */
  cpuUserPct: number | null
  cpuSysPct: number | null
  /** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical */
  pressureLevel: number | null
  /** `kern.memorystatus_level`: the share of RAM the kernel counts as available, percent; null when unread */
  kernelFreePct: number | null
  compressorMib: number | null
  vmFreeGib: number | null
  /** the CPU the readings' helper processes took since the last snapshot */
  collectorCpuMs: number
}

/** Reads the class snapshot; null when `top` could not be read (never an error). */
export interface HostSnapshotReader {
  read(): Promise<HostSnapshotReading | null>
}
