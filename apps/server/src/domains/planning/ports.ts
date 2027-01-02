import type { IssueId } from '../../kernel/ids.ts'
import type { FiledText } from './plan.ts'
import type { Result } from '../../kernel/result.ts'
import type { Closure, Edge, EdgeEvent, EdgeKind, EdgeSource, PendingEdge } from './chain.ts'
import type { OpenIssue } from './queue.ts'
import type { ReplanTrigger } from './replan.ts'
import type { PlanFolderRead } from './folder.ts'
import type { RepoRead, StoredProject } from './sync.ts'
import type { CallLoop, CallOutcome, CallRow } from './calls.ts'
import type { IssueKind, TriageCandidate } from '@software-factory/contract'
import type {
  GateKind,
  InitiativeRecord,
  PlanEvent,
  PlanRecord,
  PlanRowRecord,
  GateAnswerer,
  PlanningGate,
} from './plan-tables.ts'

/** A repo the factory may read as a project. */
export interface RepoRef {
  /** the directory's name */
  directory: string
  /** the absolute path, after `realpath` */
  path: string
}

/** The repos on the machine and what their default branches say. Every call may fail; a failure leaves the row as it was. */
export interface ProjectSource {
  /** the git repos directly under the repo roots that have a `project.yaml`, as last fetched */
  discover(): Promise<Result<RepoRef[]>>
  /** the repo a repo text names (a name or a path inside a root), if it is one */
  resolve(repo: string): Promise<Result<RepoRef | null>>
  /** whether a stored repo is still a repo on disk: a directory with its own git directory, so a deleted checkout or a linked worktree is not */
  present(path: string): Promise<boolean>
  /**
   * reads both files and the plan folder from the default branch; `fetch` asks the remote first, and a folder file whose
   * blob `known` holds for its path is not read
   */
  read(repo: RepoRef, options: { fetch: boolean; known?: ReadonlyMap<string, string> }): Promise<Result<RepoRead>>
  /** a work project's plan folder as the host keeps it, by the project's name; null: it keeps none */
  stored(project: string, known?: ReadonlyMap<string, string>): Promise<Result<PlanFolderRead | null>>
}

export interface PlanLanding {
  plan: string
  key: string
  session: string
  at: Date
}

export interface PlanningStore {
  projects(): Promise<StoredProject[]>
  saveProject(project: StoredProject): Promise<void>
  /** drops a project's row; the plan rows it filed stay recorded, so the repo coming back files none twice */
  removeProject(name: string): Promise<void>
  /** a session landed a plan row (`factory plan put`); `plan` is `<project>/<plan>` */
  addPlanLanding(landing: PlanLanding): Promise<void>

  edges(): Promise<Edge[]>
  edgeEvents(issue?: IssueId): Promise<EdgeEvent[]>
  /** false when the edge exists already */
  addEdge(edge: {
    issue: IssueId
    after: IssueId
    key: string
    at: Date
    inferredBy?: string | undefined
    kind?: EdgeKind
    days?: number | null
    source?: EdgeSource
    actor?: string
    reason?: string
    /** a lead's own wait: a released edge stored before is opened again (no `days`, nobody inferred it); an open one stays whose it was */
    rearm?: boolean
  }): Promise<boolean>
  /** the edges a row file wrote to a target that has no Issue yet: those whose last event is `added` */
  pendingEdges(): Promise<PendingEdge[]>
  /**
   * Appends a pending edge's `added` (when it is not pending already) or `removed` (when it is, as its target filed);
   * false when nothing changed, so a replayed pass writes nothing twice.
   */
  recordPendingEdge(edge: PendingEdge & { op: 'added' | 'removed'; actor: string; at: Date }): Promise<boolean>
  /**
   * An open `needs` edge (broken or not) becomes `after`, keeping when it was added; an `after` edge the pair has already
   * stays as it is. False when no open `needs` edge was stored.
   */
  relaxEdge(edge: {
    issue: IssueId
    after: IssueId
    at: Date
    actor: string
    reason?: string | undefined
  }): Promise<boolean>
  /** false when no open (unsatisfied) edge was stored */
  removeEdge(edge: {
    issue: IssueId
    after: IssueId
    kind?: EdgeKind
    at: Date
    actor: string
    reason?: string | undefined
    /** absent: `verb` */
    source?: EdgeSource
  }): Promise<boolean>
  markSatisfied(
    edges: readonly { issue: IssueId; after: IssueId; kind?: EdgeKind | undefined }[],
    at: Date,
  ): Promise<void>
  /**
   * Holds a `needs` edge whose blocker closed without shipping: sets `held_at` and appends a `broken` edge event with
   * `reason`. Once: false when the edge is not open or is held already.
   */
  markBroken(
    edge: { issue: IssueId; after: IssueId; kind?: EdgeKind | undefined },
    reason: string,
    at: Date,
  ): Promise<boolean>
  /**
   * What one admission look found of the Issues their edges hold: for each unsatisfied edge of a `ready` Issue (it would
   * have been admitted without its edges) `ready_since` is set to `at` unless it is set already, and for each of a `held`
   * Issue (something else would have refused it too) it is cleared. A satisfied edge is never touched: its value is final.
   */
  noteReadiness(at: Date, look: { ready: readonly IssueId[]; held: readonly IssueId[] }): Promise<void>

  /** the owner's latest `prio` of each Issue that has one */
  prios(): Promise<Map<IssueId, number>>
  /** false when the key is stored already */
  recordPrio(prio: { key: string; issue: IssueId; value: number; actor: string; at: Date }): Promise<boolean>

  /** `project:row key` → the Issue it was filed as */
  filedRows(): Promise<Map<string, IssueId>>
  recordFiledRow(row: { project: string; key: string; issue: IssueId; at: Date; plan?: string }): Promise<void>
  /** the plan rows filed as `from` are `to`'s now (`issue refile`): what waits for the row waits for the new Issue */
  moveFiledRow(move: { from: IssueId; to: IssueId; at: Date }): Promise<void>

  plans(project?: string): Promise<PlanRecord[]>
  /** false when the stored plan has this blob already: an unchanged sync writes nothing */
  savePlan(plan: PlanRecord): Promise<boolean>
  removePlan(id: string): Promise<void>
  /** the stored initiatives by id: one home project's, or every project's */
  initiatives(project?: string): Promise<InitiativeRecord[]>
  /** false when all stored fields match, the commit and time of the read aside */
  saveInitiative(initiative: InitiativeRecord): Promise<boolean>
  removeInitiative(id: string): Promise<void>
  /** a plan's events oldest first, every plan's when `plan` is left out */
  planEvents(plan?: string): Promise<PlanEvent[]>
  /**
   * The plan of each open Issue that has one, as `plans.id`: the one it was filed into (`issue new --plan`), else its
   * filed row's, by the row's folder now (a row filed before its repo split `docs/plan.yaml`).
   */
  issuePlans(): Promise<Map<IssueId, string>>
  /** appends one event; the log is never changed */
  appendPlanEvent(event: Omit<PlanEvent, 'id'>): Promise<void>
  /** the stored rows by key: one project's (one plan's when `plan` is named), or every project's */
  planRows(project?: string, plan?: string): Promise<PlanRowRecord[]>
  /** false when the stored row has this blob already */
  savePlanRow(row: PlanRowRecord): Promise<boolean>
  removePlanRow(row: { project: string; key: string }): Promise<void>
  /** the gates of one Issue, or of every Issue */
  gates(issue?: IssueId): Promise<PlanningGate[]>
  /**
   * False when the gate is stored already; `rearm` (a lead's own wait) opens a stored one again instead. A stored owner
   * gate takes the new default, date and answers (true), and keeps any answer it was given.
   */
  saveGate(
    gate: Pick<PlanningGate, 'kind' | 'ref' | 'defaultAnswer' | 'answers' | 'due' | 'source' | 'createdAt'> & {
      issue: IssueId
      rearm?: boolean
    },
  ): Promise<boolean>
  /**
   * Records an owner gate's answer and passes it. False when it is no longer open to this caller: the owner answered it,
   * or the orchestrator did and the caller is not the owner. A default (`factory`) is open to both.
   */
  answerGate(answer: {
    id: number
    answer: string
    note: string | null
    by: Exclude<GateAnswerer, 'factory'>
    at: Date
  }): Promise<boolean>
  /** takes an open owner gate's default (`defaulted_at`, answered by `factory`); false when it passed meanwhile */
  defaultGate(gate: { id: number; at: Date }): Promise<boolean>
  /** drops one gate; false when no such gate */
  removeGate(gate: { issue: IssueId; kind: GateKind; ref: string }): Promise<boolean>
  /** sets the times it names, never clears one; false when no such gate */
  markGate(gate: {
    issue: IssueId
    kind: GateKind
    ref: string
    checkedAt?: Date
    passedAt?: Date
    defaultedAt?: Date
    /** what the passing look found (`merged`, `released 3.2.0`) */
    outcome?: string
  }): Promise<boolean>

  /** the project's Replan whose Issue is not closed, if any */
  openReplan(project: string): Promise<IssueId | null>
  recordReplan(replan: {
    issue: IssueId
    project: string
    trigger: ReplanTrigger
    ask: string | null
    at: Date
  }): Promise<void>
  /** the project an Issue is the Replan of, or null when it is not a Replan */
  replanOf(issue: IssueId): Promise<{ project: string } | null>
  /** whether the Issue's latest Spec has a `looks_good` or `with_notes` verdict on its latest revision */
  specApproved(issue: IssueId): Promise<boolean>
}

/** An open Issue before its repo is resolved to a project. */
export type OpenIssueRow = Omit<OpenIssue, 'project' | 'plan'> & {
  repo: string
  /** a light session holds its landing now: handed over, not handed back or moved up since (`landing` stays set) */
  lightLanding: boolean
  /** the resource it was filed in; null: none */
  lane: string | null
  /** when its newest applied event happened: for a lead working without a claim, the end of the wait that gave it up */
  since: Date | null
}

/** An Issue that waits on others, as its events made it. */
export interface DependencyWait {
  issue: IssueId
  /** the version that began the wait: a wake must name it */
  since: number
  after: IssueId[]
  /** the gates the wait names, as `<kind>:<ref>` */
  gates: string[]
}

/** What a lead's `defer` stored and its Issue no longer waits for: the unreleased edges and the unpassed gates. */
export interface AbandonedWaits {
  edges: { issue: IssueId; after: IssueId }[]
  gates: { issue: IssueId; kind: GateKind; ref: string }[]
}

/** An Issue that waits for a time, as its events made it: a lead's deferral, or the owner's pause that gave a time. */
export interface TimerWait {
  issue: IssueId
  /** the version that began the wait: a wake must name it */
  since: number
  /** the time it waits until, ISO */
  until: string
}

/** An Issue as the state of its plan row is derived from it. */
export interface PlanIssue {
  state: 'open' | 'closed'
  /** how it closed (`done`, `healed`, `dropped`, `cancelled` or `shipped_elsewhere`); null while it is open */
  outcome: string | null
  /** when it closed; null while it is open */
  closedAt: Date | null
}

/**
 * What planning reads of the Issues, which another domain owns: read-only, implemented under `read/` on the same
 * transaction.
 */
export interface IssueReads {
  /** the Issues self-watch filed to fix a project's red doctor (`doctor_red`): that doctor does not refuse their start */
  doctorFixIssues(): Promise<IssueId[]>
  /** the Issues whose every finding names an advisory (`loop_findings.security`): the one thing a paused project starts */
  securityFixIssues(): Promise<IssueId[]>
  /** the open Issues whose newest finalized attempt left work kept, wherever it ran: an attempt's unlanded work lies on the mini */
  keptOnMini(): Promise<IssueId[]>
  /** every Issue that is not closed, with the repo text it was filed for */
  open(): Promise<OpenIssueRow[]>
  /** of these Issues, which exist and which are closed */
  statesOf(ids: readonly IssueId[]): Promise<Map<IssueId, 'open' | 'closed'>>
  /** of these Issues, the stored state of each (an unknown Issue is absent) */
  issueStatesOf(ids: readonly IssueId[]): Promise<Map<IssueId, string>>
  /** of these Issues, what each was filed with (`FiledText`); an unknown Issue is absent */
  filedTextsOf(ids: readonly IssueId[], titles?: ReadonlyMap<IssueId, string>): Promise<Map<IssueId, FiledText>>
  /** of these Issues, the open ones whose change has landed and was shipped, with when: they wait for their tests (`tests`) or their release, or are in their watch (`watched`) */
  landedOf(ids: readonly IssueId[]): Promise<Map<IssueId, { at: Date; tests: boolean; watched: boolean }>>
  /** of these landed changes of a project, by `sha`, the Issue whose lead landed each; one no lead's landing holds is absent */
  landersOf(project: string, changes: readonly { sha: string; at: Date }[]): Promise<Map<string, IssueId>>
  /** every Issue a plan row was filed as, and the `adopted` ones, as the plan reads them (an unknown Issue is absent) */
  planIssues(adopted: readonly IssueId[]): Promise<Map<IssueId, PlanIssue>>
  /** of these Issues, how each closed, with the reason of the close and its time (an Issue that is not closed is absent) */
  closuresOf(ids: readonly IssueId[]): Promise<Map<IssueId, Closure>>
  /** of these Issues, the repo text each was filed for and whether it is open (an unknown Issue is absent) */
  repoStatesOf(ids: readonly IssueId[]): Promise<Map<IssueId, { repo: string; state: 'open' | 'closed' }>>
  /** the Issues waiting on a dependency */
  dependencyWaits(): Promise<DependencyWait[]>
  /** of the open Issues, what a `defer` stored that no current dependency wait names */
  abandonedDeferWaits(): Promise<AbandonedWaits>
  /** the Issues waiting for a time */
  timerWaits(): Promise<TimerWait[]>
}

/** An Issue that is still `settling`, with what triage needs to know of it. */
export interface SettlingRow {
  issue: IssueId
  repo: string
  title: string
  kind: IssueKind
  origin: string
  filedAt: Date
  fromAlert: boolean
  /** the filer stated its edges: triage adds none */
  statedEdges: boolean
  text: string
  /** the owner's `prio` of it, 0 when he ranked none */
  prio: number
}

/** A working or watching Issue that holds its repo's claim and waits (an open `after` edge) on Issues queued for want of one. */
export interface ClaimHolder {
  issue: IssueId
  state: 'working' | 'watching'
  /** the queued Issues of its own repo it is after */
  blockers: IssueId[]
}

/** A lead whose note is refused again and again because it waits for a claim in its repo. */
export interface ClaimRefusal {
  issue: IssueId
  repo: string
  /** the first refusal of the claim in the run of refusals the open note has met */
  since: Date
  /** how many times the note was refused for the claim */
  refusals: number
}

/** The agw calls the steward and triage loops made, inside one transaction, so none is made twice. */
export interface CallStore {
  /** the rounds of one subject of a scope (an Issue), oldest first; every subject's rounds when `subject` is left out */
  calls(loop: CallLoop, scope: string, subject?: string): Promise<CallRow[]>
  /** false when the round is claimed already (another pass came first) */
  claimCall(
    row: Pick<CallRow, 'key' | 'loop' | 'scope' | 'subject' | 'round' | 'claimedAt' | 'leaseUntil'>,
  ): Promise<boolean>
  /** takes a call whose lease lapsed back for this pass; false when another pass did first */
  retakeCall(key: string, claimedAt: Date, leaseUntil: Date): Promise<boolean>
  /** appends what a send of the call carries, before it is sent: a retake adds its own and keeps the earlier ones */
  recordSent(key: string, sent: unknown): Promise<void>
  /** what each send of the call carried, oldest first */
  sentWith(key: string): Promise<unknown[]>
  /** at boot: no call of an earlier process is still running, so every open call's lease lapses now. The count holds the calls an earlier boot lapsed that nothing has retaken yet, up to a lease ago */
  lapseOpen(now: Date): Promise<number>
  finishCall(
    key: string,
    result: { outcome: CallOutcome; answer: unknown; detail: string | null; at: Date },
  ): Promise<void>
}

/** Read-only SQL on other domains' tables for the steward and triage loops (`docs/architecture.md`: cross-domain SQL lives in `read/`). */
export interface PlanningLoopReads {
  /** open `note_lead` effects whose runs were refused for a claim (`waits for a claim in`), oldest first */
  claimRefusals(limit: number): Promise<ClaimRefusal[]>
  /**
   * a note to its lead is undelivered and the Issue holds no claim: a lead the factory holds for a place. Deliberately wider
   * than admission's `wokenLeads`, which leaves out one its repo keeps out: that one is no quiet lead either.
   */
  awaitsPlace(issue: IssueId): Promise<boolean>
  /** Issues waiting for a stall (`wall`, `unreported`, `blocked`, `lead_gone`, `regressed`), oldest first */
  stalled(limit: number): Promise<IssueId[]>
  /** Issues in `working`, oldest first: the steward reads each lead's session for one gone quiet */
  working(limit: number): Promise<IssueId[]>
  /** Issues still settling, oldest first */
  settling(limit: number): Promise<SettlingRow[]>
  /** the Issues of the repo that are not closed, other than `excluding` */
  /** the open Issues of the repo an edge may name: not one still waiting at `now` for its filed date */
  openIssues(repo: string, excluding: IssueId, limit: number, now: Date): Promise<TriageCandidate[]>
  /** working or watching Issues with an open edge to one of `queued` (still queued, same repo): the claim deadlock */
  claimHolders(queued: readonly IssueId[], limit: number): Promise<ClaimHolder[]>
}
