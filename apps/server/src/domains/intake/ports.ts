import type { Signal } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { Firings } from './evidence.ts'
import type { ClosedIssue, HealRule, OpenIssue, Received, RepoSignals, Triaged } from './model.ts'
import type { Topology } from './rules.ts'

export type SignalState = 'held' | 'filed' | 'amended' | 'incident' | 'promoted' | 'dismissed'

/** Why, by whom and when a signal was turned away: set exactly when its state is `dismissed`. */
export interface Dismissal {
  reason: string
  by: 'owner' | 'orchestrator' | 'owner:hermes' | 'triage' | 'screen' | 'judge' | 'probe'
  at: Date
}

/** What the Judge's screening made of a quarantined signal (`factory-screen`). */
export interface Screening {
  /** the Judge's advice or reason for what it decided; null before it was screened */
  note: string | null
  /** when the Judge decided it; null while it is not decided (a failed call keeps it null) */
  at: Date | null
  /** failed calls so far */
  attempts: number
  /** the next try of a failed call is due then */
  retryAt: Date | null
}

/** A stored signal: the envelope and its alert detail, and what became of it. */
export interface SignalRow {
  id: string
  /** deterministic for a source's own events; absent for a person's, whose replay is the fingerprint match (a drill's is its open same-case Issue) */
  key: string | null
  received: Received
  receivedAt: Date
  state: SignalState
  issueId: IssueId | null
  dismissal: Dismissal | null
  screening: Screening
}

/** One filed Issue seen from the source's side: an episode of a subject, or a stateless match by fingerprint. */
export interface SubjectRow {
  id: number
  source: string
  subject: string
  fingerprint: string | null
  issueId: IssueId
  /** the host or dependency the alert sat on, or the workflow of a failing check (`workflowGroupOf`) */
  groupKey: string | null
  filedAt: Date
  lastSeen: Date
  repeats: number
  /** the last `up` of this subject; null while it is down */
  upAt: Date | null
  /** when its last repeat note was written; null before the first */
  notedAt: Date | null
  /** a GitHub issue to answer when its Issue closes */
  writeback: boolean
  /** `label` or `author`, for GitHub */
  admitted: string | null
}

export interface IncidentRow {
  issueId: IssueId
  groupKey: string
  openedAt: Date
  lastAlertAt: Date
}

/** A `down` waiting out its grace before it files, with the runbook's results so far. */
export interface PendingRow {
  source: string
  subject: string
  repo: string
  received: Received
  rule: HealRule
  openedAt: Date
  dueAt: Date
  attempts: number
  results: unknown[]
}

export interface DoorRouteRow {
  source: string
  monitor: string
  repo: string
  /** `owner`, or `lead:<issue id>` */
  setBy: string
  /** how long a `down` waits for its `up` before it files; 0 files at once */
  graceMs: number
  quiet: number
  lastQuietAt: Date | null
  lastEvent: string | null
}

/** The owner was told of this outage of a monitor with no route: the Errand that tells him and the signal it stands for. */
export interface MonitorNotice {
  source: string
  monitor: string
  errandId: string
  signalId: string
  downSince: Date
}

export interface UnroutedRow {
  source: string
  monitor: string
  count: number
  lastSeen: Date
  lastTitle: string
  lastEvent: string
  lastGroup: string | null
  /** what the source says the monitor does (`http`, `push`); null: it says nothing */
  monitorType: string | null
  status: 'down' | 'up' | null
  downSince: Date | null
  group: boolean
  filedAt: Date | null
  filedIssue: IssueId | null
}

export interface DoorSourceRow {
  source: string
  firstSeen: Date
  lastAccepted: Date | null
  refused: number
  refusedSince: Date | null
  lastRefused: Date | null
}

export interface WritebackRow {
  issueId: IssueId
  source: string
  subject: string
  admitted: string | null
}

/**
 * Intake's tables, inside one transaction (`docs/architecture.md`: each domain owns its tables). A database failure
 * throws and aborts the transaction; the unit of work turns it into a `PortError`.
 */
export interface IntakeStore {
  /** serializes work on one name for the rest of the transaction */
  lock(name: string): Promise<void>
  seen(key: string): Promise<boolean>
  remember(keys: readonly string[], now: Date): Promise<void>

  /** false when the key is stored already */
  insertSignal(row: SignalRow): Promise<boolean>
  signal(id: string): Promise<SignalRow | null>
  signalByKey(key: string): Promise<SignalRow | null>
  setSignal(
    id: string,
    patch: { state: SignalState; issueId: IssueId | null; repo?: string | null; dismissal?: Dismissal },
  ): Promise<void>
  /** `total` counts every signal of that state, past `limit` too */
  signals(state: SignalState | null, limit: number): Promise<{ rows: SignalRow[]; total: number }>
  /** quarantined signals an agent sent that are no alert, oldest first: a lead's findings, whichever repo they name */
  heldFromAgents(limit: number): Promise<SignalRow[]>
  /** quarantined signals whose retry is due, oldest first; every screening decides, and a failed call is tried again with no end */
  screenable(now: Date, limit: number): Promise<SignalRow[]>
  /** records a screening on a signal that is still held; false when it is not */
  setScreening(id: string, screening: Screening): Promise<boolean>

  latestSubject(source: string, subject: string): Promise<SubjectRow | null>
  /** the newest subject of the source with this fingerprint */
  latestByFingerprint(source: string, fingerprint: string): Promise<SubjectRow | null>
  subjectsOfIssue(issueId: IssueId): Promise<SubjectRow[]>
  /** the alert facts of the newest stored `down` of each subject an alert filed or joined this Issue with (a loop's finding is none) */
  alertFacts(issueId: IssueId): Promise<{ subject: string; facts: unknown }[]>
  /** the newest `limit` rows of the source with this group key, newest first */
  latestOfGroup(source: string, groupKey: string, limit: number): Promise<SubjectRow[]>
  /**
   * The subject's `down` and `up` events: the newest `limit`, newest first, and the `down`s of the day and the week
   * before `now`. A stored signal is an event, and so is the `up` of an episode that stored none.
   */
  firings(source: string, subject: string, now: Date, limit: number): Promise<Firings>
  /** the Issues this subject opened (not merely joined) since `since` */
  openedBy(source: string, subject: string, since: Date): Promise<IssueId[]>
  /** the Issues of the repo whose state is `watching`, in id order: read in the transaction that files a new alert */
  watchedIn(repo: string): Promise<IssueId[]>
  /** the newest row of every subject of the source whose name starts with `prefix` */
  latestSubjects(source: string, prefix: string): Promise<SubjectRow[]>
  insertSubject(row: Omit<SubjectRow, 'id' | 'notedAt'>): Promise<void>
  touchSubject(id: number, patch: { at: Date; upAt: Date | null; repeat?: boolean; notedAt?: Date }): Promise<void>

  latestIncident(groupKey: string): Promise<IncidentRow | null>
  insertIncident(row: IncidentRow): Promise<void>
  touchIncident(issueId: IssueId, at: Date): Promise<void>

  pendingOf(source: string, subject: string): Promise<PendingRow | null>
  pendingSubjects(source: string, prefix: string): Promise<{ subject: string; openedAt: Date }[]>
  insertPending(row: PendingRow): Promise<void>
  deletePending(source: string, subject: string): Promise<PendingRow | null>
  /** the subjects whose grace is due, oldest first */
  duePending(now: Date, limit: number): Promise<{ source: string; subject: string }[]>
  /** the row, locked for this transaction and skipped when another holds it, only if it is due */
  claimPending(source: string, subject: string, now: Date): Promise<PendingRow | null>
  leasePending(source: string, subject: string, patch: { attempts: number; dueAt: Date }): Promise<void>
  recordPendingRun(source: string, subject: string, entry: unknown, dueAt: Date): Promise<void>

  routeFor(source: string, monitor: string): Promise<DoorRouteRow | null>
  routes(): Promise<DoorRouteRow[]>
  setRoute(source: string, monitor: string, repo: string, setBy: string, graceMs?: number): Promise<DoorRouteRow>
  removeRoute(source: string, monitor: string): Promise<DoorRouteRow | null>
  countQuiet(source: string, monitor: string, event: string, now: Date): Promise<boolean>

  noteUnrouted(row: {
    source: string
    monitor: string
    title: string
    event: string
    status: 'down' | 'up'
    group: boolean
    /** the group a grouped alert fired for */
    subjectGroup: string | null
    monitorType: string | null
    now: Date
  }): Promise<void>
  unrouted(limit: number): Promise<UnroutedRow[]>
  unroutedOne(source: string, monitor: string): Promise<UnroutedRow | null>
  dueUnrouted(now: Date, graceMs: number, limit: number): Promise<UnroutedRow[]>
  markUnroutedFiled(source: string, monitor: string, event: string, issueId: IssueId, now: Date): Promise<void>
  /** Every notice to the owner about a monitor still down. */
  notices(): Promise<MonitorNotice[]>
  putNotice(notice: MonitorNotice): Promise<void>
  removeNotice(source: string, monitor: string): Promise<void>
  /** Held for the owner instead of filed: `filedAt` set, no Issue. */
  markUnroutedHeld(source: string, monitor: string, event: string, now: Date): Promise<void>

  doorSources(): Promise<DoorSourceRow[]>
  doorStarted(sources: readonly string[], now: Date): Promise<void>
  doorRefused(source: string, now: Date): Promise<void>
  doorAccepted(source: string, now: Date): Promise<void>

  /** GitHub subjects whose Issue the source has not answered yet */
  unwrittenBack(limit: number): Promise<WritebackRow[]>
  recordWriteback(issueId: IssueId, result: string, now: Date): Promise<void>
}

/** Which repos are projects and what each hears; each `project.yaml`, read by the package that owns projects. */
export interface ProjectSignals {
  find(repo: string): Promise<Result<RepoSignals | null>>
  /** every project with automatic sources to poll, not paused */
  polled(): Promise<Result<RepoSignals[]>>
  /** the names of the projects that are not work repos, sorted */
  names(): Promise<Result<string[]>>
}

/** What files a project's main checkout has. */
export interface RepoFiles {
  /** whether the checkout has a file at any of these repo-relative paths; null when there is no checkout to look in */
  holdsAny(project: RepoSignals, paths: readonly string[]): Promise<boolean | null>
}

/** Which host each repo's alerts sit on: the projects' `signals:` and `config/infra.json`'s hosts. */
export interface IntakeTopology {
  load(): Promise<Result<Topology>>
}

/** The Issues of a repo that are not closed, to match a person's signal against. Reads another domain's tables. */
export interface OpenIssues {
  inRepo(repo: string): Promise<Result<OpenIssue[]>>
  /** Issues of the repo whose closing was applied at or after `since`, newest first; a cancelled one never did the work, so it is left out. */
  closedSince(repo: string, since: Date, limit: number): Promise<Result<ClosedIssue[]>>
}

/** What holding a release's bump reads (`app/bump-hold.ts`). */
export interface BumpHistory {
  /** the repo's Issues that shipped at or after `since`, newest ship first */
  shippedSince(repo: string, since: Date): Promise<Result<{ title: string; at: Date }[]>>
  /** whether one of these open Issues cannot wait, because another open Issue waits for it */
  pressing(ids: readonly IssueId[]): Promise<Result<boolean>>
}

/** What the triage workflow decides when the deterministic match is unsure: amend one of the candidates, or file anew. */
export interface TriageWorkflow {
  amendOrNew(input: {
    signal: Signal
    candidates: readonly OpenIssue[]
    settled: readonly ClosedIssue[]
  }): Promise<Result<{ amend: IssueId | null; settled?: IssueId | null; reason?: string }>>
}

export type RunbookRun = { ran: false; reason: string } | { ran: true; exit: number; tail: string }

/** A heal rule's runbook, run outside any transaction: `make restart` in the project's repo. */
export interface Runbook {
  run(input: { repo: string; runbook: 'make restart' }): Promise<Result<RunbookRun>>
}

/** What a poller needs from the server: hand over a signal, ask which of its subjects are open. */
export interface IntakeSink {
  receive(received: Received): Promise<Result<Triaged, PortError>>
  /**
   * Every subject of `source` whose name starts with `prefix` that intake has filed or holds pending: whether its Issue
   * is still open (a `down` waiting to settle is open, and so is one quiet after a close without a change) and when its
   * Issue was filed.
   */
  subjects(source: string, prefix: string): Promise<Result<SubjectState[], PortError>>
  /** GitHub Issues that closed and were not answered yet */
  pendingWritebacks(limit: number): Promise<Result<Writeback[], PortError>>
  wroteBack(issueId: IssueId, result: string): Promise<Result<void, PortError>>
  /**
   * A red default branch was filed as `red.issue` and the open pull requests are `red.pulls`: every other Issue of the
   * project whose lead works or watches on one of those branches is noted once. Returns how many were noted.
   */
  noteRedBranch(red: RedBranch): Promise<Result<number, PortError>>
  /**
   * The verdict of a red batch run, noted once on the open Issue of each of its red checks (the incident is theirs, never
   * a second one). Returns how many were noted.
   */
  noteCause(cause: {
    slug: string
    sha: string
    jobs: readonly string[]
    words: string
  }): Promise<Result<number, PortError>>
  /**
   * Asks one lead to take a change back: the one that landed it while it is at work, else the first open Issue of the
   * red checks. Returns how many Issues hold the sentence, 0 or 1.
   */
  noteTakeBack(ask: TakeBack): Promise<Result<number, PortError>>
}

export interface TakeBack {
  slug: string
  /** the named change */
  sha: string
  /** the red checks of the run that names it */
  jobs: readonly string[]
  /** the Issue whose lead landed the change */
  issue: number | null
  words: string
}

export interface RedBranch {
  /** the Issue that was filed for the failing check */
  issue: IssueId
  /** the project's repo */
  repo: string
  branch: string
  check: string
  link: string | null
  /** the head branch of every open pull request of the repo */
  pulls: string[]
}

export interface SubjectState {
  subject: string
  open: boolean
  /** when the newest Issue of the subject was filed; the pending `down`'s opening when nothing was filed yet */
  since: Date
  /** the commit the newest `down` of the subject names, where its facts carry one (the `checks` source) */
  downSha?: string
}

export interface Writeback {
  issueId: IssueId
  /** `<owner>/<repo>#<n>` */
  subject: string
  outcome: string
  admitted: string | null
  /** the first line of the close reason, if the lead gave one */
  summary: string | null
}
