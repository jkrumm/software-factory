import type { Place, Stored } from './place.ts'
import type { PlacedDocument, Placement, PlanHow, PlanOfFacts } from './plan-of.ts'
import type { PermissionStore } from './permission.ts'
import type { Filer, ImageAnchor, SpecSource } from '@software-factory/contract'
import type { SpecOrigin } from './spec-path.ts'
import { AT_ONCE_SOURCE } from '../../kernel/at-once.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { ArtifactId, ArtifactKind, CollectionId, Disposition, Format, Verdict } from './artifact.ts'
import type { ChangeFact, OpenedMark, SeenMark } from './seen.ts'
import type { DecisionForm, DecisionId, Answerer, StepName } from './decision.ts'
import type { AskKind, Question } from './ask.ts'
import type { Message, Page } from './page.ts'
import type { Recheck, RecheckCandidate, ReviewWait } from './recheck.ts'

/**
 * A step on a Decision's way to an answer. `open`: it reached the owner. `passed`, `rejected`, `failed` and `back` are the
 * stored outcomes of the Judge's step, which no longer runs.
 */
export const STEP_OUTCOMES = ['answered', 'passed', 'rejected', 'failed', 'open', 'back'] as const
export type StepOutcome = (typeof STEP_OUTCOMES)[number]

export interface Step {
  step: StepName
  /** null on a stored step whose call never ended */
  outcome: StepOutcome | null
  at: Date | null
  detail: string | null
  /** the calls a stored step of the Judge made; 1 for a step with no call */
  tries: number
}

/** A Decision as stored: the form, and what became of it. Its status is derived from these facts. */
export interface DecisionRecord {
  id: DecisionId
  key: Key
  issueId: IssueId
  repo: string
  attempt: number
  form: DecisionForm
  askedAt: Date
  askedBy: 'lead' | 'steward'
  /** the artifact under review when the lead raised it during that review; null otherwise */
  artifactId: ArtifactId | null
  answer: string | null
  settledBy: Answerer | null
  /** what backs the answer: the default, "the owner" (a stored answer of the Judge: its source) */
  source: string | null
  answeredAt: Date | null
  /** set when the Issue no longer waits for it (closed, cancelled): it leaves every list of open work */
  withdrawnAt: Date | null
  withdrawnReason: string | null
  /** why the lead held the work for this answer (`issue ask --hold`); null when it did not say so */
  hold: string | null
  /** the option that holds since the owner changed or confirmed the answer; null while he has not. The answer stays */
  changedTo: string | null
  changedAt: Date | null
  changedNote: string | null
  changedBy: ChangedBy | null
  /** the real changes, confirmations not counted: the `<n>` of `decision-change:<id>:<n>` */
  changes: number
  /** the option the lead or the filed Issue was last told */
  changeTold: string | null
  /** the Issue last filed to undo a closed Issue's work */
  changeIssue: IssueId | null
  steps: Step[]
}

export type ChangedBy = 'owner' | 'orchestrator' | 'owner:hermes'

/** The option that holds now; null while nothing was answered. */
/** Answered at once and untouched since: the answer is the lead's recommendation, not his choice. */
export const notHisChoiceYet = (d: Pick<DecisionRecord, 'source' | 'changedAt'>): boolean =>
  d.source === AT_ONCE_SOURCE && d.changedAt === null

export const holdingOf = (decision: Pick<DecisionRecord, 'answer' | 'changedTo'>): string | null =>
  decision.changedTo ?? decision.answer

export type DecisionStatus = 'open' | 'answered' | 'withdrawn'

export const statusOf = (decision: Pick<DecisionRecord, 'answeredAt' | 'withdrawnAt'>): DecisionStatus =>
  decision.answeredAt ? 'answered' : decision.withdrawnAt ? 'withdrawn' : 'open'

export interface DecisionFilter {
  issueId?: IssueId
  status?: DecisionStatus
  limit: number
}

/** A document whose newest revision or title has no stored text yet. */
export interface ArtifactTextDue {
  artifactId: ArtifactId
  title: string
  format: Format
  revision: number
  blob: string
}

export interface ArtifactText {
  artifactId: ArtifactId
  revision: number
  title: string
  body: string
  /** why the text could not be read or indexed; null when it was */
  failed: string | null
  /** the first paragraph (`sentenceOf`) and the number of words, stored so that a list reads no file */
  sentence: string
  words: number
}

/** The owner's comment that a search hit, with the answer to it. */
export interface CommentHit {
  id: string
  revision: number
  quote: string
  path: string | null
  author: 'owner' | 'lead'
  comment: string
  at: Date
  disposition: Disposition | null
  answer: string | null
}

export interface SearchRow {
  id: ArtifactId
  title: string
  kind: ArtifactKind
  issueId: IssueId | null
  repo: string | null
  createdAt: Date
  retired: boolean
  /** the newest text; empty when none is stored */
  body: string
  /** whether the document's title or text matched, not only a comment */
  textHit: boolean
  comment: CommentHit | null
}

export interface ArtifactRecord {
  id: ArtifactId
  key: Key
  /** null for a standalone artifact (`factory artifact new`): no Issue owns it */
  issueId: IssueId | null
  /** the project of a standalone artifact; null when an Issue owns it */
  repo?: string | null
  kind: ArtifactKind
  title: string
  format: Format
  author: 'lead' | 'factory'
  createdAt: Date
  /** a Report that asks for the owner's comments: from when its author may take its defaults; null when it asks nothing */
  commentsBy?: Date | null
  /** when it was retired (hidden from the list, still readable); null while it is shown */
  retiredAt?: Date | null
  /** the collection it belongs to (at most one); null while it stands alone */
  collectionId?: CollectionId | null
  /** whether the owner has a comment on it, answered or not; read by `artifacts()`, `artifact()` and `artifactByKey()` */
  ownerCommented?: boolean
  /** read by `artifacts()` only: whether the owning Issue is closed; null for a standalone artifact, absent from every other read */
  issueClosed?: boolean | null
  /** the owning Issue's repo, read by `artifacts()` and `artifact()`; null for a standalone artifact */
  issueRepo?: string | null
  /** when the owner last opened its page, read by `artifacts()` and `artifact()` */
  openedAt?: Date | null
  /** the plans it belongs to, read by `artifacts()` and `artifact()`, oldest first */
  plans?: readonly ArtifactPlanRecord[]
  /** the product of its repo, set by the plan rules on a document with no plan */
  product?: string | null
}

export interface ArtifactPlanRecord {
  /** `<project>/<plan>` */
  plan: string
  how: PlanHow
}

/** A named set of artifacts with one lead page; pinned, it leads the Artifacts screen. */
export interface CollectionRecord {
  id: CollectionId
  key: Key
  title: string
  /** the project it concerns, stored as a project name */
  repo: string
  /** the overview: one of its members; null until one is named */
  leadArtifactId: ArtifactId | null
  /** when the owner pinned it; null while it is not */
  pinnedAt: Date | null
  createdAt: Date
}

/** What the artifact list shows besides the artifact: its revisions and the comments waiting for the lead. */
export interface ArtifactStats {
  revisionCount: number
  latestRevisionAt: Date | null
  openComments: number
}

/** What a collection's card shows, read off its members. */
export interface CollectionStats {
  members: ArtifactId[]
  /** the newest of a member's creation, revision, comment, verdict; null with no member */
  lastChange: Date | null
  /** the owner's comments on its members that the lead has not answered */
  openComments: number
  /** the revisions of all its pages together, and the newest one's time; null with none */
  revisionCount: number
  latestRevisionAt: Date | null
  /** what the address rule needs of each page (`addressedToOwner`); a retired page is not listed */
  addresses: { issueId: string | null; kind: string; retiredAt: null; asks: boolean }[]
  /** the owner's mark on the collection itself; null while he has not looked */
  seen: SeenMark | null
  /** what is newer than that mark: pages added, members revised, replies to his comments */
  changes: ChangeFact[]
}

export interface RevisionRecord {
  artifactId: ArtifactId
  n: number
  /** where the blob is, as the blob store gave it back */
  blob: string
  sha256: string
  bytes: number
  note: string | null
  createdAt: Date
  /** the session and folder that wrote it; null or absent when the factory did or the call said none */
  filer?: Filer | null
}

export interface AnnotationRecord {
  id: string
  key: Key
  artifactId: ArtifactId
  /** the revision the annotation was made on */
  revision: number
  quote: string
  path: string | null
  /** which occurrence of the quote in the text (0-based) and the text around it; null when the comment was made without them */
  occurrence: number | null
  prefix: string | null
  suffix: string | null
  /** the picture it hangs on (its quote is then derived from it); null for a comment on text */
  image: ImageAnchor | null
  comment: string
  author: 'owner' | 'lead'
  at: Date
  /** when the owner last changed the comment; null while it is as first written */
  editedAt: Date | null
  /** the lead's answer: null until it gives one (the reply is replaced by a later one) */
  disposition: Disposition | null
  dispositionNote: string | null
  disposedAt: Date | null
  /** where it stands since the revision it was found in; null while none was found or looked for */
  place: Stored | null
}

export interface VerdictRecord {
  artifactId: ArtifactId
  revision: number
  verdict: Verdict
  note: string | null
  at: Date
  /** who gave it: the owner, the factory for him (the default after the wait, a settle by rule, a withdrawal), or his delegate */
  by: 'owner' | 'factory' | 'orchestrator'
  /** set on an owner's verdict his delegate recorded on his word; absent or null for every other */
  relayedBy?: 'orchestrator' | null
}

/** Where one Spec revision went (`spec-path.ts`); `outcome` null while a failed read of its content waits for its retry. */
export interface SpecPathRecord {
  artifactId: ArtifactId
  revision: number
  outcome: 'passed' | 'settled' | null
  by: 'rule' | 'judge' | 'failed' | null
  source: SpecSource
  note: string | null
  tries: number
  retryAt: Date | null
  at: Date
}

/** A Spec revision as the rules read it: the artifact, the revision and where it came from. */
export interface UndecidedSpec {
  artifact: ArtifactRecord
  revision: RevisionRecord
  origin: SpecOrigin
  /** a verdict on this revision already: its path has nothing left to decide */
  answered: boolean
  /** the path row of this revision; null before one is written */
  recorded: SpecPathRecord | null
}

/** `failing`: unsent after the attempts a healthy line needs; it is still tried, and the error says why. */
export type PageStatus = 'pending' | 'sent' | 'failing' | 'cancelled'

export interface PageRecord extends Page {
  plannedAt: Date
  attempts: number
  sentAt: Date | null
  error: string | null
  status: PageStatus
}

export type PageRun = { at: Date; ok: true; ntfy: boolean } | { at: Date; ok: false; error: PortError; retryAt: Date }

/**
 * The checkpoints domain's tables, inside one transaction. A database failure throws and aborts the transaction; the
 * unit of work turns it into a `PortError`. Every insert answers false when its key is stored already.
 */
export interface CheckpointStore {
  /** the standing words (`permission.ts`) */
  permissions: PermissionStore
  insertDecision(
    decision: Omit<
      DecisionRecord,
      | 'steps'
      | 'answer'
      | 'settledBy'
      | 'source'
      | 'answeredAt'
      | 'withdrawnAt'
      | 'withdrawnReason'
      | 'changedTo'
      | 'changedAt'
      | 'changedNote'
      | 'changedBy'
      | 'changes'
      | 'changeTold'
      | 'changeIssue'
    >,
  ): Promise<boolean>
  /** a new form for an open Decision (id, key and askedAt stay): its step rows are cleared so it is answered afresh, and its artifact's title follows. False when it is answered or withdrawn. */
  amendDecision(id: DecisionId, form: DecisionForm, hold: string | null): Promise<boolean>
  decision(id: DecisionId): Promise<DecisionRecord | null>
  /** the Decision with its row locked until the transaction ends: whoever answers it or plans its page reads it this way, so the two cannot pass each other */
  lockDecision(id: DecisionId): Promise<DecisionRecord | null>
  decisionByKey(key: Key): Promise<DecisionRecord | null>
  /** false when it is answered or withdrawn already */
  answerDecision(id: DecisionId, answer: { text: string; by: Answerer; source: string; at: Date }): Promise<boolean>
  withdrawDecision(id: DecisionId, reason: string, at: Date): Promise<boolean>
  /** stores what holds now; false for a Decision that was never answered */
  changeDecision(
    id: DecisionId,
    change: { to: string; at: Date; note: string | null; by: ChangedBy; changes: number; told: string | null },
  ): Promise<boolean>
  /** the change the filed Issue carried: what the pass no longer owes */
  markChangeFiled(id: DecisionId, filed: { told: string; issue: IssueId }): Promise<void>
  /** answered Decisions of closed Issues whose changed answer no Issue carries yet, oldest change first */
  unfiledChanges(limit: number): Promise<DecisionRecord[]>
  decisions(filter: DecisionFilter): Promise<DecisionRecord[]>
  /** the open Decisions, oldest first */
  openDecisions(limit: number): Promise<DecisionRecord[]>
  /** a step with no call: true when this is the first time it is recorded */
  recordStep(
    id: DecisionId,
    step: StepName,
    done: { outcome: Exclude<Step['outcome'], null>; detail: string | null; at: Date },
  ): Promise<boolean>

  insertArtifact(artifact: ArtifactRecord): Promise<boolean>
  artifact(id: ArtifactId): Promise<ArtifactRecord | null>
  artifactByKey(key: Key): Promise<ArtifactRecord | null>
  /** newest first; a retired artifact is left out unless `retired` is set */
  artifacts(filter: {
    issueId?: IssueId
    kind?: ArtifactKind
    format?: Format
    /** exact title */
    title?: string
    /** only the documents of this `<project>/<plan>` */
    plan?: string
    /**
     * Only the documents of this chat: those its agent filed or revised, those of its plans and those a message of it
     * names by id. `open` are the projects that are no work repo; a document of any other is left out.
     */
    chat?: { thread: number; open: readonly { name: string; repo: string }[] }
    retired?: boolean
    /** order by when the owner last opened each, never-opened ones last */
    byOpened?: boolean
    /** only what comes after this artifact in that order: the next page */
    before?: ArtifactId
    limit: number
  }): Promise<ArtifactRecord[]>
  /**
   * The owner's look at an artifact: the revision he saw (the latest when null) and when. The mark only moves forward in
   * revisions; false when the artifact is unknown. With `opened` it also records that its page was opened, at most once
   * in ten minutes.
   */
  markArtifactSeen(
    artifact: ArtifactId,
    revision: number | null,
    at: Date,
    relayedBy?: 'orchestrator',
    opened?: boolean,
  ): Promise<boolean>
  /** what the owner had open on the document's page; null when he never opened it */
  openedMark(artifact: ArtifactId): Promise<OpenedMark | null>
  /** "mark as new": his seen mark counts as absent until he reads it again; false when there is no such artifact */
  markArtifactUnread(artifact: ArtifactId, at: Date): Promise<boolean>
  /** its Undo: the mark he had stands again, unmoved */
  unmarkArtifactUnread(artifact: ArtifactId): Promise<boolean>
  /** per artifact: its revisions, the newest one's time, and the owner's comments the lead has not answered */
  artifactStats(ids: readonly ArtifactId[]): Promise<Map<ArtifactId, ArtifactStats>>
  /** the owner's marks on these artifacts; one he has not looked at has none */
  seenMarks(ids: readonly ArtifactId[]): Promise<Map<ArtifactId, SeenMark>>
  /** per marked artifact, what is newer than its mark: revisions past the one he saw, replies to his comments since, oldest first */
  artifactChanges(ids: readonly ArtifactId[]): Promise<Map<ArtifactId, ChangeFact[]>>
  /** false when it was retired already */
  retireArtifact(artifact: ArtifactId, at: Date): Promise<boolean>
  /** false when it was not retired */
  restoreArtifact(artifact: ArtifactId): Promise<boolean>
  /** the Issue an artifact also concerns; false when it was linked already */
  linkArtifact(artifact: ArtifactId, issue: IssueId, at: Date): Promise<boolean>
  /** the Issues each artifact is linked to, oldest link first (an artifact with none has an empty list) */
  artifactLinks(ids: readonly ArtifactId[]): Promise<Map<ArtifactId, IssueId[]>>
  insertRevision(revision: RevisionRecord & { key: Key }): Promise<boolean>
  /** documents whose stored text is missing or older than their newest revision or title, newest first */
  artifactTextsDue(limit: number): Promise<ArtifactTextDue[]>
  /** stores the text, replacing the one before; Postgres throws on a text it cannot index */
  saveArtifactText(text: ArtifactText): Promise<void>
  /**
   * Documents and comments that match `query` (websearch syntax): title hits first, then by rank, a document the owner
   * opened counting double.
   */
  searchArtifacts(input: { query: string; retired: boolean; limit: number }): Promise<SearchRow[]>
  /** a plan already kept under the same `how` stays as it was */
  addArtifactPlans(artifact: ArtifactId, plans: readonly ArtifactPlanRecord[], at: Date): Promise<void>
  /** the documents the plan rules have to read: never read, or changed (or a plan changed) since; never read ones first */
  documentsToPlace(limit: number): Promise<PlacedDocument[]>
  /** these documents as the plan rules read them; a Decision is no document */
  documents(ids: readonly ArtifactId[]): Promise<PlacedDocument[]>
  /** what the plan rules read besides the documents */
  planFacts(documents: readonly PlacedDocument[]): Promise<PlanOfFacts>
  /** replaces every plan found by a rule (a stated one is never replaced); `checked` null leaves it for the next pass */
  /** the plans given, as stated, in place of every plan the artifact had */
  restateArtifactPlans(artifact: ArtifactId, plans: readonly string[], at: Date): Promise<void>
  placeArtifact(artifact: ArtifactId, placement: Placement, at: Date, checked: Date | null): Promise<void>
  /** the Issue of the lead that runs this session, by the factory's name of it or Claude's own id; null: no lead's */
  leadIssueOfSession(session: string): Promise<IssueId | null>
  revisions(id: ArtifactId): Promise<RevisionRecord[]>
  insertAnnotation(annotation: AnnotationRecord): Promise<boolean>
  annotationByKey(key: Key): Promise<AnnotationRecord | null>
  annotation(id: string): Promise<AnnotationRecord | null>
  /** true when the comment changed; the same comment again changes nothing. New words clear the lead's answer to the old ones. */
  editAnnotation(id: string, comment: string, key: Key, at: Date): Promise<boolean>
  /** true when a row was removed */
  deleteAnnotation(id: string): Promise<boolean>
  annotations(id: ArtifactId): Promise<AnnotationRecord[]>
  /** the lead's answer to an annotation, kept in place of an earlier one; true when it changed the row */
  disposeAnnotation(id: string, disposition: Disposition, note: string, at: Date): Promise<boolean>
  /** what a look at `revision` found (null: nothing); true when it changed the row */
  placeAnnotation(id: string, revision: number, place: Place | null): Promise<boolean>
  /** as `placeAnnotation`, for the pass: only on a comment never placed, so a reply stored meanwhile stands */
  placeUnplaced(id: string, revision: number, place: Place | null): Promise<void>
  /** the owner's comments on a passage or a picture whose document was revised since and that were never placed, oldest first */
  unplacedAnnotations(limit: number): Promise<AnnotationRecord[]>
  insertVerdict(verdict: VerdictRecord & { key: Key }): Promise<boolean>
  verdictByKey(key: Key): Promise<VerdictRecord | null>
  /** the owner's verdict in place of his delegate's or a relayed one on a revision; null when the revision has neither */
  replaceDelegatedVerdict(verdict: VerdictRecord): Promise<VerdictRecord | null>
  verdicts(id: ArtifactId): Promise<VerdictRecord[]>

  /** the Spec revisions whose path is not decided, oldest first: the latest revision, no verdict, a retry that is due */
  undecidedSpecs(now: Date, limit: number): Promise<{ artifact: ArtifactId; revision: number }[]>
  /** one Spec revision with what the rules read, its row locked (`lock: false` for a read that writes nothing); null when it is not the latest Spec revision */
  lockSpecRevision(id: ArtifactId, revision: number, options?: { lock: boolean }): Promise<UndecidedSpec | null>
  specPath(id: ArtifactId, revision: number): Promise<SpecPathRecord | null>
  /** writes the revision's path; false when it was decided already */
  recordSpecPath(path: SpecPathRecord): Promise<boolean>

  /**
   * The checkpoints at the owner since `reachedBefore` or earlier: open Decisions whose `owner` step is `open`, open Errands
   * that reached him, oldest first, each with its last recheck; one rechecked since `reachedBefore` is left out.
   */
  recheckCandidates(input: { reachedBefore: Date; limit: number }): Promise<RecheckCandidate[]>
  /**
   * Concepts and Specs whose latest revision was handed over at `before` or earlier, with no verdict and no look at that
   * revision yet, oldest first.
   */
  staleReviews(input: { before: Date; limit: number }): Promise<ReviewWait[]>
  /** false when the checkpoint has a recheck at that version already */
  insertRecheck(recheck: Recheck): Promise<boolean>

  /** false when the page's key is stored already */
  planPage(page: Page, at: Date): Promise<boolean>
  /** a checkpoint settled: its unsent pages are never sent */
  cancelPages(checkpoint: string, at: Date): Promise<void>
  /**
   * The unsent pages planned in [from, to) that are no incident's are never sent: the window an away record held them in has
   * ended. Answers how many.
   */
  cancelPagesPlannedIn(input: { from: Date; to: Date; at: Date }): Promise<number>
  /** takes the due pages for a send; `incidentsOnly` leaves every page of an Issue that is no incident where it is, the away letter excepted */
  claimPages(input: {
    now: Date
    until: Date
    limit: number
    incidentsOnly: boolean
    /** checkpoints of matters the owner put off: their pages wait */
    resting?: readonly string[]
  }): Promise<(Page & { attempts: number; plannedAt: Date })[]>
  recordPage(key: Key, run: PageRun): Promise<void>
  /**
   * The checkpoints that are no longer open and have a page the ntfy line took and has not cleared, oldest page first;
   * the sitting notice never, its next one replaces it.
   */
  pagesToClear(limit: number): Promise<string[]>
  markCleared(checkpoint: string, at: Date): Promise<void>
  /**
   * Boot only: gives back every claim on a page neither sent nor cancelled, and answers how many; the process lock makes
   * each a dead process's.
   */
  releaseDeadClaims(): Promise<{ pages: number }>
  pages(limit: number): Promise<PageRecord[]>
  /** whether one of these checkpoints has a page that was sent or still waits to be */
  pagedAmong(checkpoints: readonly string[]): Promise<boolean>
  /** what a page of these checkpoints that was not sent yet says and which Issue it is filed under */
  refilePage(checkpoints: readonly string[], page: Page): Promise<void>
  /** when the sitting's last notice was planned (`SITTING_NOTICE`); null before the first */
  lastSittingNotice(): Promise<Date | null>
  /** the page stored under `key`, whatever its status; null when none */
  pageOf(key: Key): Promise<PageRecord | null>

  /** false when the ask's key is stored already */
  insertAsk(ask: NewAsk): Promise<boolean>
  /** every ask of a checkpoint, whatever its state, oldest first */
  asksOf(checkpoint: string): Promise<AskRecord[]>
  /** the asks Iris still holds open, oldest first */
  openAsks(): Promise<AskRecord[]>
  /** the answered asks whose answer is not yet recorded in the factory or not yet reported back, oldest first */
  unsettledAsks(): Promise<AskRecord[]>
  /** false when the ask is not in the state the change expects (`from`): another pass moved it */
  updateAsk(key: string, change: AskChange): Promise<boolean>
}

/** The collections of artifacts, inside one transaction (`CheckpointStore` holds the artifacts themselves). */
export interface CollectionStore {
  insertCollection(collection: CollectionRecord): Promise<boolean>
  collection(id: CollectionId): Promise<CollectionRecord | null>
  collectionByKey(key: Key): Promise<CollectionRecord | null>
  /** pinned first, then newest */
  collections(): Promise<CollectionRecord[]>
  updateCollection(id: CollectionId, change: { title?: string; leadArtifactId?: ArtifactId | null }): Promise<void>
  /** false when the pin was as asked already */
  setCollectionPin(id: CollectionId, at: Date | null): Promise<boolean>
  /** put an artifact in a collection, or take it out (null); only a free artifact, or one already there, is taken: false when it is in another */
  setArtifactCollection(
    artifact: ArtifactId,
    collection: CollectionId | null,
    from: CollectionId | null,
  ): Promise<boolean>
  collectionStats(ids: readonly CollectionId[]): Promise<Map<CollectionId, CollectionStats>>
  /** the owner's look at a collection: it and every page in it are seen as they stand at `at` (each at its latest revision) */
  markCollectionSeen(id: CollectionId, at: Date): Promise<void>
  /** the collection and its pages count as not seen; `unmarkCollectionUnread` takes that back */
  markCollectionUnread(id: CollectionId, at: Date): Promise<void>
  unmarkCollectionUnread(id: CollectionId): Promise<void>
}

/** Where artifact revisions live: files under the factory's data directory, never in git. A blob is named by its content. */
/** The factory's copies of the pictures artifacts link from listed hosts (`adapters/blobs/picture-copies.ts`). */
export interface PictureCopies {
  /** the hosts a picture is copied from */
  hosts: readonly string[]
  /** the stored name of the copy of the picture at `src`, or null */
  held(src: string): Promise<string | null>
  /** fetches the picture at `src` and keeps it, unless it is held already; its stored name */
  keep(src: string): Promise<Result<string>>
  read(name: string): Promise<Result<Uint8Array>>
}

export interface BlobStore {
  put(content: string): Promise<Result<{ path: string; sha256: string; bytes: number }>>
  get(path: string): Promise<Result<string>>
}

/** The owner's line. One call, never inside a transaction. */
export interface Notifier {
  send(page: Page): Promise<Result<void>>
  /** marks what was published in this sequence as read and dismisses it; it stays in the history */
  clear(sequence: string): Promise<Result<void>>
}

/** The same line for any message, the daily letter among them: every `Line` is a `Notifier`. */
export interface Line {
  send(message: Message): Promise<Result<void>>
}

/**
 * The asks put to the owner on his phone. `open`: Iris holds it; `answered`: Iris has his answer; `withdrawn`: the factory
 * settled it first; `lapsed`: its time ran out in Iris; `refused`: Iris would not take it, so the page goes by ntfy.
 */
export type AskState = 'open' | 'answered' | 'withdrawn' | 'lapsed' | 'refused'

export interface AskRecord {
  key: string
  kind: AskKind
  checkpoint: string
  form: string
  issueId: string
  state: AskState
  /** Iris's id; null on a refused ask */
  irisId: string | null
  readings: Record<string, string>
  placedAt: Date
  closedAt: Date | null
  /** his answer as Iris reported it */
  answer: { option: string | null; text: string | null } | null
  /** when his answer was recorded in the factory, and what came of it (one sentence) */
  appliedAt: Date | null
  applied: string | null
  /** when that sentence was reported to Iris */
  reportedAt: Date | null
}

export type NewAsk = Pick<AskRecord, 'key' | 'kind' | 'checkpoint' | 'form' | 'issueId' | 'readings' | 'placedAt'> & {
  state: 'open' | 'refused'
  irisId: string | null
}

export interface AskChange {
  from: AskState
  state?: AskState
  closedAt?: Date
  answer?: { option: string | null; text: string | null }
  appliedAt?: Date
  applied?: string
  reportedAt?: Date
}

/** What the phone's side of the owner's line does: put a question, hold for the answer, take it back, say what came of it. */
export interface QuestionPort {
  /** `refused`: Iris will not take this question (the line is then ntfy's); `gone` and `timeout`: it did not answer */
  place(question: Question): Promise<Result<{ id: string }>>
  /** the ask as it stands; held up to `waitSeconds` while it is open */
  read(id: string, waitSeconds: number): Promise<Result<IrisAsk>>
  /** a picture at its link, as Iris holds it: the `ref` a markdown image in an ask's context names; refused for a link that does not load or a file Iris will not take */
  upload(link: string): Promise<Result<{ ref: string }, PortError>>
  /** the factory settled it first: a missing or already closed ask is no failure */
  withdraw(id: string): Promise<Result<{ answered: boolean }>>
  /** one sentence on the closed card */
  report(id: string, outcome: { text: string; tone: 'success' | 'warning' }): Promise<Result<void>>
}

/** A card on the phone under a key: its title, the line under it, its tone and its content (a show spec or a document). */
export interface PinBody {
  title: string
  from: string
  summary?: string
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
  content: unknown
  /** seconds without a PUT after which the card reads stale */
  staleAfter?: number
}

/** The phone's pins: a PUT replaces the card under the key. */
export interface PinPort {
  put(key: string, pin: PinBody): Promise<Result<void, PortError>>
}

export interface IrisAsk {
  state: 'open' | 'answered' | 'lapsed' | 'withdrawn'
  answer: { option: string | null; text: string | null } | null
}
