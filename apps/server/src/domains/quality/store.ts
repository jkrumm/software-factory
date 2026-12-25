import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import type { AcceptanceEvidence, CheckRecord, CiEvidence, CommitsEvidence, ReviewEvidence } from './evidence.ts'
import type { Outcome, Ran } from './watch.ts'

/** A ship the gate looked at. */
export interface ShipRecord {
  id: string
  issueId: IssueId
  attempt: number
  /** the key of the `shipped` event the call stands for */
  eventKey: Key
  at: Date
  result: 'accepted' | 'refused'
  /** the verb's error when refused */
  detail: string | null
  reported: readonly string[]
}

/** Who saw a ship's version live: its own proof, a watch's deployed-version check, or a green verify. */
export type LiveSeenBy = 'ship' | 'watch' | 'verify'

/** The first time a ship's version was seen live. */
export interface LiveSeen {
  /** when it was first seen, so an upper bound of when it went live */
  at: Date
  by: LiveSeenBy
  /** the deployed commit seen to hold the change; unset for `verify`, which proves health and not the commit */
  commit?: string
}

export type StoredEvidence =
  | { id: string; kind: 'commits'; payload: CommitsEvidence }
  | { id: string; kind: 'review'; payload: ReviewEvidence }
  | { id: string; kind: 'acceptance'; payload: AcceptanceEvidence }
  | { id: string; kind: 'ci'; payload: CiEvidence }

export type WatchAnswer = 'passed' | 'regressed' | 'ended'

export interface WatchRecord {
  key: Key
  issueId: IssueId
  attempt: number
  watch: number
  startedAt: Date
  windowMs: number
  answer: WatchAnswer | null
}

/** A watch a check holds, with the runs it has had. */
export interface OpenWatch extends WatchRecord {
  ran: Ran[]
}

export interface UndisposedAnnotation {
  id: string
  artifact: string
  revision: number
  quote: string
}

/** A sent mark of the owner that has no disposition. */
export interface UndisposedMark {
  id: string
  comment: string
}

export interface QualityView {
  ships: (Omit<ShipRecord, 'issueId'> & { evidence: StoredEvidence[]; live?: LiveSeen })[]
  watches: (WatchRecord & { checks: { n: number; at: Date; outcome: Outcome; checks: CheckRecord[] }[] })[]
}

/** The quality domain's tables, inside one transaction. A database failure throws; the unit of work turns it into a `PortError`. */
export interface QualityStore {
  /** whether this call's ship was accepted already: a repeat gets the first answer without asking git */
  shipAccepted(eventKey: Key): Promise<boolean>
  /** whether a Spec was submitted for the Issue (any attempt): what a flagged Issue's ship is held to */
  specSubmitted(issueId: IssueId): Promise<boolean>
  /** the owner's annotations on the Issue's Specs and Concepts that its lead has not answered with a disposition, oldest first */
  undisposedAnnotations(issueId: IssueId): Promise<UndisposedAnnotation[]>
  /** the marks the owner sent that went to this Issue and have no disposition, oldest first; no probe, none closed or lost */
  undisposedMarks(issueId: IssueId): Promise<UndisposedMark[]>
  /** whether everything a loop filed the Issue for is a library bump or a dependency update; false where no loop filed it */
  onlyUpkeepFindings(issueId: IssueId): Promise<boolean>
  /** a ship, and for an accepted one its evidence, keyed by the ship; a copy that came first is left as it is */
  recordShip(ship: ShipRecord, evidence: readonly StoredEvidence[]): Promise<void>
  /** fills what an accepted ship states of the acceptance, only while it states nothing: a stated line is never replaced */
  stateAcceptance(eventKey: Key, acceptance: AcceptanceEvidence): Promise<void>
  /** the name of the picture of the Issue's newest shipped event that carries one; null when none does */
  shippedPicture(issueId: IssueId): Promise<string | null>
  /** the picture names the shipped events since `since` carry: what the clean-up keeps */
  picturesNamedSince(since: Date): Promise<string[]>
  /** the newest accepted ship of the attempt: what its watch checks the deployed version against */
  lastShip(
    issueId: IssueId,
    attempt: number,
  ): Promise<{ eventKey: Key; at: Date; commits: CommitsEvidence | null } | null>
  /** stores when an accepted ship's version was seen live; the first write stays */
  sawLive(eventKey: Key, live: LiveSeen): Promise<void>
  /** the attempt's ships the gate or the machine refused: a light lead is moved up after two */
  refusedShips(issueId: IssueId, attempt: number): Promise<number>
  /**
   * The checks of the newest finished run (green or red, never blocked) of any other Issue's watch in the repo before
   * `before`: what verify said of the repo before this ship. Null when there was none.
   */
  baselineChecks(input: { repo: string; before: Date; exceptIssue: IssueId }): Promise<CheckRecord[] | null>
  /**
   * The checks of the last run of each other Issue's watch in the repo that ended in a regression in the last day and
   * that no later pass of that Issue has answered: a red some other lead already owns. Empty when there is none.
   */
  openRegressionChecks(input: { repo: string; exceptIssue: IssueId; now: Date }): Promise<CheckRecord[]>
  /**
   * Whether the CI ledger holds, for `branch` since `since`, a push run of a workflow of the repo that never ran on a
   * pull request; null where it holds no run of the repo at all.
   */
  pushOnlyWorkflow(input: { repo: string; branch: string; since: Date }): Promise<boolean | null>
  /** opens a watch; false when it was opened already (the same effect run again) */
  openWatch(watch: WatchRecord): Promise<boolean>
  /** open watches no check holds at `now`; the caller works out which are due */
  openWatches(now: Date): Promise<OpenWatch[]>
  /** holds the watch until `until`; false when another check holds it */
  claimWatch(key: Key, now: Date, until: Date): Promise<boolean>
  releaseWatch(key: Key): Promise<void>
  /** boot only: gives back every claim on an unanswered watch and answers how many; the process lock makes each a dead process's */
  releaseDeadClaims(): Promise<number>
  /** a run of verify, as it ended */
  recordCheck(input: {
    watch: Key
    issueId: IssueId
    attempt: number
    at: Date
    outcome: Outcome
    checks: CheckRecord[]
  }): Promise<void>
  answerWatch(key: Key, answer: WatchAnswer, at: Date): Promise<void>
  /** every sha the Issue's accepted ships name or landed (`mergedSha`): what a default-branch run's head is held against */
  landedShas(issueId: IssueId): Promise<string[]>
  view(issueId: IssueId): Promise<QualityView>
}
