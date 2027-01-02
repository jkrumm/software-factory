import type { ProjectLine } from './limit-now.ts'
import type { StepHostSample } from '../../kernel/host-lines.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type {
  CapacityMinute,
  ClassCpuWindow,
  FailingStart,
  HostMinute,
  PsRow,
  QueueReasonCount,
  SelfwatchChange,
  SelfwatchRow,
  SlotMinute,
  WaitFact,
} from './selfwatch-model.ts'
import type { DigestIssue } from '../../kernel/digest-scope.ts'
import type { LoopName } from '@software-factory/contract'
import type { ClosedFinding, Judged, LedgerLoop } from './ledger.ts'
import type { UnfiguredFinding } from './retro.ts'
import type { FindingRow, LedgerChange } from './throughput.ts'
import type { FinderIssue, FindingLoop } from './finders.ts'
import type { EndedWatch } from './telemetry-review.ts'

/** One friction pass (a day or 200 closed Issues) as recorded (`migrations/0950_friction.sql`). */
export interface FrictionPassRecord {
  id: string
  at: Date
  windowFrom: Date
  windowTo: Date
  issues: number
  filed: { key: string; count: number; title: string }[]
  /** left out by the cap or by a muted finder */
  overBudget: { key: string; count: number }[]
  failed: { key: string; reason: string }[]
}

/** What the capacity layer holds at one minute (all null when it could not be read). */
export interface CapacityFacts {
  /** the leads running: claims held */
  leads: number | null
  /** the Issues queued */
  queued: number | null
  /** the load ceiling in force */
  loadCeiling: number | null
}

/** One reading of the host (`migrations/1002_host_samples.sql`); a figure that could not be read is null. */
export interface HostReading {
  load: number | null
  swapoutMbPer300s: number | null
  /** memory and swap as amounts, in bytes (`migrations/1044_host_bytes.sql`): the RAM, the memory in use, the swap in use and its size */
  ramBytes: number | null
  memoryUsedBytes: number | null
  swapUsedBytes: number | null
  swapTotalBytes: number | null
}

/** One window of GitHub's core rate limit as seen: when it resets, the most any answer said was used, and the limit. */
export interface GithubWindow {
  resetAt: Date
  used: number
  limit: number
  /** the requests spent in this window since the last pass, by caller: the server's own and what `gh` noted */
  calls: Record<string, GithubCalls>
}

/** One caller's requests: those that counted against the budget, those answered unchanged, and those refused for a rate limit. */
export interface GithubCalls {
  counted: number
  free: number
  refused: number
}

/** The budget windows seen since the last pass (`migrations/1097_github_budget.sql`). */
export interface GithubSpend {
  windows: GithubWindow[]
}

/** The host signals the class snapshot reads beside the processes (`migrations/1022_host_classes.sql`); null when not read. */
export interface HostSignals {
  /** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical */
  pressureLevel: number | null
  /** `kern.memorystatus_level`: the share of RAM the kernel counts as available, percent; null when unread */
  kernelFreePct: number | null
  compressorMib: number | null
  processes: number | null
  cpuIdlePct: number | null
  /** the header's user and system CPU shares, percent of all cores */
  cpuUserPct: number | null
  cpuSysPct: number | null
  vmFreeGib: number | null
  /** the CPU the host loop's helper processes took since the last snapshot */
  collectorCpuMs: number | null
  /** the busy core seconds since the last class snapshot (`migrations/1156_host_unseen.sql`) */
  cpuBusySeconds: number | null
  /** processes started per second since the last class snapshot */
  processStartsPerS: number | null
}

/** One minute as stored: the reading, the capacity facts (`migrations/1010_lead_samples.sql`) and the host signals. */
export type HostSampleRecord = HostReading & CapacityFacts & HostSignals

/** One row of `host_class_samples`: a class, repo, tenant, Issue and step summed over the minute. */
export interface ClassSampleRow {
  class: string
  repo: string | null
  tenant: string | null
  issue: number | null
  step: string | null
  footprintMib: number
  cpuMs: number | null
  procs: number
}

/** One notable process of the minute (`host_process_samples`): its program name only, never its command line. */
export interface ProcessSampleRow {
  pid: number
  ppid: number
  name: string
  class: string
  repo: string | null
  tenant: string | null
  issue: number | null
  footprintMib: number
  cpuMs: number | null
  why: 'top' | 'large' | 'growth'
  grownMib: number | null
}

/** What one lead's process tree cost at a sample, by its worktree. */
export interface LeadSampleRow {
  worktree: string
  repo: string
  issue: number | null
  attempt: number | null
  rssMib: number
  /** the physical footprint; null when `top` could not be read (`migrations/1021_lead_footprint.sql`) */
  footprintMib: number | null
  procs: number
}

/** One worktree's measured size (the checkout with its build output). */
export interface WorktreeSizeRow {
  worktree: string
  repo: string
  issue: number | null
  attempt: number | null
  mib: number
}

/** An attempt's worktree, from `lead_attempts`. */
export interface AttemptWorktree {
  path: string
  repo: string
  issue: number | null
  attempt: number | null
}

/** Reads the host. It never fails: a figure it cannot read is null in the record. */
export interface HostSampler {
  sample(): Promise<HostReading>
}

/** What the host itself says for an overload incident's evidence (called outside any transaction; every call has a process timeout). */
export interface OverloadHost {
  /** every process with its scheduling priority, read from `ps -axo pid=,pri=,pcpu=,rss=,command=` */
  processes(): Promise<Result<PsRow[], PortError>>
  /** the last `count` lines of `deploys.log`; a log that is not there has none, one that cannot be read is an error */
  deployLines(count: number): Promise<Result<string[], PortError>>
}

/** One finished CI run: how long it took, where it ran, how it ended and whether it passed only on a rerun. */
export interface CiRunTime {
  kind: 'default' | 'pr'
  minutes: number
  conclusion: 'success' | 'failure'
  /** passed on a rerun: a run attempt above 1 that ended green */
  flaky: boolean
}

/** The finished workflow runs of a repo created since a date (called outside any transaction); an error names why GitHub could not be read. */
export type CiTimes = (
  repo: string,
  since: Date,
) => Promise<Result<{ runs: CiRunTime[]; truncated: boolean }, PortError>>

/** One finished workflow run as the CI ledger keeps it (`factory.ci_runs`): queued at, started at and finished at. */
export interface CiLedgerRun {
  runId: number
  workflow: string
  /** the workflow file the run ran (`ci.yml`); null when the read gave none */
  workflowFile: string | null
  event: string
  headBranch: string | null
  headSha: string
  /** the commit it tested: a started run is filed under the branch's tip and tests the commit its title names */
  testedSha: string
  runAttempt: number
  queuedAt: Date
  startedAt: Date
  finishedAt: Date
  conclusion: string
}

/** How `githubReader` ends its refusal of a repo whose origin is not github.com, for a caller that tells it apart. */
export const NO_GITHUB_ORIGIN = 'has no github.com origin'

/** The finished workflow runs of a repo created since a date, whatever their conclusion (called outside any transaction). */
export type CiLedgerRuns = (repo: string, since: Date) => Promise<Result<CiLedgerRun[], PortError>>

/** One earlier attempt of a run (called outside any transaction); null when GitHub shows it with no end. */
export type CiLedgerAttempt = (
  repo: string,
  runId: number,
  attempt: number,
) => Promise<Result<CiLedgerRun | null, PortError>>

/** What one run's jobs say: how many ran, for how long, and how long the slowest waited for a runner. */
export interface CiJobStats {
  /** jobs that ran: a skipped job, or one cancelled before a runner took it, is not counted */
  jobs: number
  /** the minutes of those jobs, started to completed, in sum */
  jobMinutes: number
  firstStartedAt: Date | null
  /** when each of those jobs ran: started and completed, marked when it ran on a hosted macOS runner */
  spans: ([Date, Date] | [Date, Date, 'macos'])[]
  /** the longest wait of one job from created to started; null when no job ran */
  longestWaitSeconds: number | null
  /** a job ran on a self-hosted runner */
  selfHosted: boolean
  /** the only job that ran is the stand-in `proven` */
  stoodIn: boolean
  /** each job that ran, by its name */
  jobTimes: { name: string; minutes: number }[]
  /** the job that ran longest; null when no job ran */
  slowestJob: { name: string; minutes: number } | null
  /** its deploy steps, or deploy jobs, were skipped and none succeeded: a deploy workflow's run that released nothing */
  deployedNothing: boolean
}

/** The jobs of one workflow run, read once (called outside any transaction). A `refused` answer is a run GitHub no longer shows. */
export type CiJobs = (repo: string, runId: number) => Promise<Result<CiJobStats, PortError>>

/** The GitHub releases of a repo, by when each was published; `from`: the list reaches back to then, null: it is all of them. */
export interface CiPublishedReleases {
  at: readonly Date[]
  from: Date | null
}

/** The releases of a repo published since a date (called outside any transaction). */
export type CiPublished = (repo: string, since: Date) => Promise<Result<CiPublishedReleases, PortError>>

/** A successful run attempt of a release workflow not yet judged for whether it published a release. */
export interface CiReleaseRun {
  runId: number
  attempt: number
  startedAt: Date
  finishedAt: Date
}

/** A finished run attempt that ended red and whose logs were never read. */
export interface CiRedRun {
  repo: string
  runId: number
  attempt: number
}

/** A test one job of a red run failed on: its file and full name as the job's log writes them. */
export interface CiFailedTest {
  job: string
  file: string
  name: string
}

/**
 * Which tests a red run failed on, from the logs of its failed jobs (called outside any transaction). A `gone` answer is
 * what GitHub no longer has (404, 410) and is final; any other may be asked again.
 */
export interface CiReds {
  /** the jobs of one attempt with conclusion `failure`; a cancelled or skipped one is not among them */
  failedJobs(
    repo: string,
    runId: number,
    attempt: number,
  ): Promise<Result<readonly { id: number; name: string }[], PortError>>
  /** the tests the log of one job says failed; empty when it names none */
  failedTests(repo: string, jobId: number): Promise<Result<readonly { file: string; name: string }[], PortError>>
}

/** Whether a branch has a workflow run that is queued or in progress (called outside any transaction). */
export interface CiLive {
  running(repo: string, branch: string): Promise<Result<boolean, PortError>>
}

/** Whether a call started in a worktree waits in a project's merge line or holds its window (called outside any transaction). */
export interface MergeLine {
  waiting(worktree: string): Promise<Result<boolean, PortError>>
}

/** Whether a call started in one of these worktrees holds a project's merge window now (called outside any transaction). */
export interface MergeWindowHolder {
  holding(worktrees: readonly string[]): Promise<Result<boolean, PortError>>
}

/** Every project's merge line as it stands: who holds the window, how many wait and since when (called outside any transaction). */
export interface MergeLines {
  lines(): Promise<Result<readonly ProjectLine[], PortError>>
}

/** Since when a call in the worktree waits in a project's merge line and holds its window, null where it does not (called outside any transaction). */
export interface MergeStanding {
  standing(worktree: string): Promise<Result<{ askedAt: Date | null; heldSince: Date | null }, PortError>>
}

/**
 * Where the calls of each worktree stand: its merge line and window as `standing` says, since when one holds a project's
 * deploy lock and since when a land waits for CI.
 */
export interface MergeStandings {
  /** a mark of the locks held now, merge and deploy: it differs once a call takes or drops one; cheap, asked at every poll */
  lockMarks?: () => string
  standings(
    worktrees: readonly string[],
  ): Promise<
    Result<
      ReadonlyMap<
        string,
        { askedAt: Date | null; heldSince: Date | null; deployingSince: Date | null; ciSince: Date | null }
      >,
      PortError
    >
  >
}

/** The projects whose merge window a live call holds now (called outside any transaction). */
export interface MergeWindowProjects {
  heldProjects(): Promise<Result<ReadonlySet<string>, PortError>>
}

/** One row of `factory.way_time`: seconds per span kind and per lost cause. */
export interface WayTimeRecord {
  issue: string
  project: string
  closedAt: Date
  seconds: Readonly<Record<string, number>>
  /** the same up to when it was first seen live; null or left out where it never was */
  secondsToLive?: Readonly<Record<string, number>> | null
  /** the seconds of each visit, by station (`kernel/visits.ts`); absent: not told */
  visits?: Readonly<Record<string, readonly number[]>> | null
  lost: Readonly<Record<string, number>>
}

/** The tables of the loops that watch the factory itself, inside one transaction: host samples, the CI ledger, friction passes, loop passes and the findings ledger. */
export interface ImproveStore {
  /** one sample at `at` with the lead rows of that minute; a second one at the same instant is ignored */
  recordHostSample(at: Date, sample: HostSampleRecord, leads: readonly LeadSampleRow[]): Promise<void>
  /** keeps one row per step host: an idle one keeps the start of its idle spell, a silent one the last reasons it gave */
  recordStepHosts(at: Date, hosts: readonly StepHostSample[]): Promise<void>
  /** drops the samples older than `before`; how many */
  pruneHostSamples(before: Date): Promise<number>
  /** one row per window of the reading at `at`, the calls on the newest one only */
  recordGithubSpend(at: Date, spend: GithubSpend): Promise<void>
  /** one row per closed Issue of where its time went and what was lost; a later close replaces it */
  recordWayTime(row: WayTimeRecord): Promise<void>
  /** drops the budget readings older than `before`; how many */
  pruneGithubBudget(before: Date): Promise<number>
  /** drops the lead samples older than `before`; how many */
  pruneLeadSamples(before: Date): Promise<number>
  /** stores each worktree's size, keeping the largest it ever measured (`migrations/1055_worktree_sizes.sql`) */
  recordWorktreeSizes(at: Date, sizes: readonly WorktreeSizeRow[]): Promise<void>
  pruneWorktreeSizes(before: Date): Promise<number>
  /** drops the test results older than `before` and the cases none of the kept ones names; how many rows */
  pruneTestResults(before: Date): Promise<number>
  /** the class rows and the notable processes of the minute at `at`; a process already stored at `at` is ignored */
  recordClassSnapshot(
    at: Date,
    classes: readonly ClassSampleRow[],
    processes: readonly ProcessSampleRow[],
  ): Promise<void>
  /** rolls every complete hour before `now`'s hour that has no rollup yet into `host_class_hours`; how many rows */
  rollUpClassHours(now: Date): Promise<number>
  /** drops the class and process rows older than `before`; how many */
  pruneClassSamples(before: Date): Promise<number>
  /** drops the hourly rollups older than `before`; how many */
  pruneClassHours(before: Date): Promise<number>
  /** when the newest run of the repo in the ledger that keeps its workflow file finished, null for a repo with none */
  newestCiRun(repo: string): Promise<Date | null>
  /**
   * stores the runs, one row per attempt (the primary key is repo, run id and attempt); an attempt already stored is
   * overwritten when a column differs and left unwritten when none does. How many runs were given
   */
  recordCiRuns(repo: string, runs: readonly CiLedgerRun[]): Promise<number>
  /**
   * the earlier attempts (below each run's own) of the given runs that are not stored, at most `limit`
   */
  ciAttemptsToRead(
    repo: string,
    runs: readonly CiLedgerRun[],
    limit: number,
  ): Promise<{ runId: number; attempt: number }[]>
  /** drops the runs that finished before `before`; how many */
  pruneCiRuns(before: Date): Promise<number>
  /** the ids of up to `limit` stored runs whose newest attempt's jobs were never read, newest first */
  ciRunsWithoutJobs(repo: string, limit: number): Promise<number[]>
  /** marks a run's jobs as read at `at` and stores their figures; a null (GitHub refused the read) stores none and keeps what an earlier read stored */
  recordCiJobs(repo: string, runId: number, stats: CiJobStats | null, at: Date): Promise<void>
  /** successful runs of a release workflow with no judgement yet, newest first */
  ciReleasesToJudge(repo: string, limit: number): Promise<CiReleaseRun[]>
  recordCiReleased(repo: string, judged: readonly (CiReleaseRun & { released: boolean })[]): Promise<void>
  /** up to `limit` finished attempts of the repos that ended in `failure` and whose logs were never read, newest first */
  ciRedsToRead(repos: readonly string[], limit: number): Promise<CiRedRun[]>
  /** stores the tests a red attempt failed on and marks its logs as read at `at`; `unread` is why a log gave no answer */
  recordCiReds(run: CiRedRun, tests: readonly CiFailedTest[], unread: string | null, at: Date): Promise<void>
  /** the worktrees of the attempts that are live or ended since `since` */
  attemptWorktrees(since: Date): Promise<AttemptWorktree[]>
  /** when the newest friction pass ran; null before the first */
  lastFrictionPassAt(): Promise<Date | null>
  recordFrictionPass(pass: FrictionPassRecord): Promise<void>
  /** when each loop's pass last ended (`migrations/1000_loop_passes.sql`) */
  passes(): Promise<Map<LoopName, Date>>
  /** never moves a loop's time backwards */
  recordPass(name: LoopName, at: Date, worked: boolean): Promise<void>
  /** the Issue a loop's finding opened, with the figure it was filed against (`migrations/0993_finding_classes.sql`, `1061_loop_ledger.sql`); a repeat is a no-op */
  recordFinding(row: {
    issue: string
    loop: LedgerLoop
    repo: string
    class: string
    key: string
    signal: string | null
    filedAt: Date
    figure: number | null
    /** where the figure should go; absent: down */
    direction?: 'up' | 'down'
    /** the finding names an advisory: it starts in a paused project too */
    security?: boolean
  }): Promise<void>
  /** says whether the key's findings in the repo name an advisory now (the dependency finding of an Issue already filed) */
  setFindingSecurity(repo: string, key: string, security: boolean): Promise<void>
  /** the verdicts of closed findings: the figure read again and what it did; an Issue that has one is left */
  recordVerdicts(rows: readonly Judged[], at: Date): Promise<void>
  /** every subject the self-watch loop remembers: its newest row of `loop_findings` */
  selfwatchRows(): Promise<SelfwatchRow[]>
  /** the pass's changes in one transaction: filed rows upserted whole, seen rows touched, absent rows cleared */
  applySelfwatch(change: SelfwatchChange): Promise<void>
  /** the throughput loop's findings, oldest first (`loop_findings`, `migrations/1061_loop_ledger.sql`) */
  throughputFindings(): Promise<FindingRow[]>
  recordThroughputFinding(row: FindingRow): Promise<void>
  /** the Issues the self-watch loop filed for a project's peak budget: a ship of one is a fix of its step peaks */
  peakBreachIssues(): Promise<{ project: string; issueId: string }[]>
  applyThroughputLedger(changes: readonly LedgerChange[]): Promise<void>
}

/** Read-only SQL on other domains' tables for the loops that watch the factory itself (`docs/architecture.md`: cross-domain SQL lives in `read/`). */
export interface ImproveReads {
  /** every Issue not closed and every one closed at or after `since`, with its open `after` edges (the project reads and the done counts) */
  digestIssues(since: Date): Promise<DigestIssue[]>
  /** the Issues each finder of one loop filed (in every repo), with their closure and outcome, by finder */
  classIssues(loop: FindingLoop): Promise<Record<string, FinderIssue[]>>
  /** the paused projects, each by every text a finding names it with (its name and its repo) */
  pausedRepos(): Promise<string[]>
  /** the Issues each loop's class filed, the throughput loop's included */
  allClassIssues(): Promise<{ loop: FindingLoop; class: string; issues: FinderIssue[] }[]>
  /** the loop's findings whose Issue closed that have no verdict yet, and the newest closed one of each key; `repo` narrows to one repo */
  closedFindings(loop: LedgerLoop, repo?: string): Promise<ClosedFinding[]>
  /** the loop's findings filed at or after `since` with no figure, open ones too, newest first */
  unfiguredFindings(loop: LedgerLoop, since: Date): Promise<UnfiguredFinding[]>
  /** the timer and dependency waits of the repo's Issues, with the times their exit is judged from (self-watch) */
  openWaits(repo: string): Promise<WaitFact[]>
  /** every waiting Issue of the repo with its wait and when that began, which `isAsleep` judges (telemetry review) */
  waitingSince(repo: string): Promise<{ issue: string; reason: string; since: Date }[]>
  /** the attempts of open Issues in every repo whose lead is not started and whose start's newest run failed (self-watch) */
  failingStarts(): Promise<FailingStart[]>
  /** the host's minute samples since `since`, oldest first (self-watch: swap growth, the process count) */
  hostMinutes(since: Date): Promise<HostMinute[]>
  /** the host's minute samples with their capacity facts since `since`, oldest first (self-watch: load, gates passed) */
  capacityMinutes(since: Date): Promise<CapacityMinute[]>
  /** the leads admitted since `since` (an Issue's applied `admitted` events), oldest first (self-watch: gates passed) */
  admissions(since: Date): Promise<
    {
      at: Date
      issue: string
      load: number | null
      memory: { swapoutMbPer300s: number; swapUsedPct: number } | null
      exempt: 'lead_host' | 'landing' | null
    }[]
  >
  /** the test slots' minutes since `since`, oldest first (self-watch: the slot line) */
  slotMinutes(since: Date): Promise<SlotMinute[]>
  /** the queued Issues by the reason they stay queued, from the open queue intervals (the incident's evidence) */
  queueReasons(): Promise<QueueReasonCount[]>
  /** the CPU each class and repo took in the host minutes since `since` (the incident's evidence: whose work the load is) */
  classCpu(since: Date): Promise<ClassCpuWindow>
  /** the watches that ended passed or regressed in `[from, to]`, newest first, each with its ship's commit (the telemetry probe) */
  endedWatches(span: { from: Date; to: Date }, limit: number): Promise<EndedWatch[]>
  /** the Issues `actor` filed into `plan` since `since` (the weekly budget of an upkeep plan) */
  filedIntoPlan(plan: string, actor: string, since: Date): Promise<number>
  /** the open rows of a project's plans but `exceptPlan`: the paths each names, and its `what` and `change` words */
  openRowTexts(project: string, exceptPlan: string): Promise<{ paths: string[]; what: string }[]>
}
