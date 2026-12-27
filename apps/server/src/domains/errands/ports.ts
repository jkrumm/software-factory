import type { ErrandCard } from '@software-factory/contract'
import { MEMBER_NAMES, memberActor, type MemberActor, type ThreadActor } from '../../kernel/events.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import type { Result } from '../../kernel/result.ts'
import type { RunStatus, ScreenWait } from '../../kernel/run.ts'
import type { ScreenState } from './desk.ts'
import type { ErrandId } from './errand.ts'
import type { Need, MacbookVerb } from './need.ts'
import type { CheckRun, Host } from './request.ts'

export interface ErrandRecord {
  id: ErrandId
  key: Key
  /** null for a standalone Errand: a request nobody's Issue raised (`request.ts`) */
  issueId: IssueId | null
  attempt: number | null
  summary: string
  detail: string | null
  raisedAt: Date
  doneAt: Date | null
  doneNote: string | null
  /** when the screen let it through to the owner; null while held, and for good once turned away */
  reachedOwnerAt: Date | null
  /** failed screen calls so far, and when the next is due */
  screenTries: number
  screenRetryAt: Date | null
  screenBy: 'rule' | 'judge' | 'failed' | null
  screenNote: string | null
  turnedAwayAt: Date | null
  /** a standalone Errand: who asked, the command to run, the check that exits 0 while it is needed, where the hands must be, its expiry, its request key */
  source: string | null
  command: string | null
  checkCommand: string | null
  /** exits 0 when the step is done; decides over `checkCommand` */
  doneWhen: string | null
  host: Host | null
  expiresAt: Date | null
  requestKey: string | null
  /** how it ended, and who ended it; null while open and for Errands closed before these were kept */
  closedKind: ClosedKind | null
  closedBy: ClosedBy | null
  /** the owner answered it instead of doing it: `closedKind` is `not_needed`, `doneNote` his words; absent otherwise */
  answered?: boolean
  /** the last run of the check, what it said, and the runs in a row that could not answer */
  checkAt: Date | null
  checkNote: string | null
  checkFails: number
  /** the first time the check exited 0: only from then on does a non-zero exit close the Errand; null until it has */
  checkNeededAt: Date | null
  /** the last look of the still-needed workflow */
  neededAt: Date | null
  /** the last pushed run that came back unsuccessful, and how many have (`run.ts`); the output as its first and last lines */
  runAttempts: number
  runStatus: RunStatus | null
  runExit: number | null
  runAt: Date | null
  runHead: string | null
  runTail: string | null
  /** the last time the desk pass pushed its command to the MacBook */
  pushedAt: Date | null
  /** its last push met a screen it could not use, and what the MacBook said then; null when it does not wait for the screen */
  screenWait: ScreenWait | null
  /** what it needs from the owner, set when it reached him; null for an Errand that reached him before `need` existed */
  need: Need | null
  /** when the owner pressed Approve: the server ran (or is running) its command on the mini */
  approvedAt: Date | null
  /** set when the orchestrator gave that Approve on his word; absent or null for his own */
  approvalRelayedBy?: 'orchestrator' | 'away' | null
  /** what makes it the same need as another (`domains/errands/match.ts`); null for an Errand raised before it existed */
  matchKey: string | null
  /** the words of its `--about` (`aboutKeyOf`); null when it was raised without */
  about: string | null
  /** the one thing it is about, as `<kind>:<id>` (`--thing`, or its Issue's alert); null when none is named */
  thing: string | null
  /** what he reads before he stands up (`card.ts`); null or absent while nothing is known */
  card?: ErrandCard | null
  /** when the screen answered with the card (the screen call or the words call); absent until then */
  cardAskedAt?: Date | null
  /** failed words calls so far */
  cardTries?: number
  /** the closed Errand this one returns (`return.ts`); absent or null for any other */
  returns?: ErrandId | null
  /** what was said on the way here, oldest first, at most six (`return.ts`) */
  exchange?: ExchangeLine[] | null
  /** a return that records no wait on its Issue: the desk pass keeps it open */
  unwaited?: boolean
}

/** One thing said about a matter that went back and forth: who said it, when, and the words. */
export interface ExchangeLine {
  who: string
  at: string
  words: string
}

/** What a return changes of the row it copies; every other column comes along as it was. */
export interface ReturnPatch {
  id: ErrandId
  key: Key
  issueId: IssueId | null
  attempt: number | null
  raisedAt: Date
  exchange: ExchangeLine[]
  unwaited: boolean
  requestKey: string | null
  expiresAt: Date | null
  summary: string
  detail: string | null
  command: string | null
  host: Host | null
  doneWhen: string | null
  checkCommand: string | null
  need: Need
  matchKey: string | null
  /** the old card no longer fits what is asked: it goes, and the screen writes a new one */
  newCard: boolean
}

/** An open Errand that reached the owner and whose card the screen has not answered, with its Issue's words. */
export interface CardlessErrand {
  errand: ErrandRecord
  issue: { id: string; repo: string; title: string; kind: string } | null
}

/** An Issue that waits on an Errand another Issue (or a request) raised first: its command, check, need key or ask was the same. */
export interface ErrandJoin {
  errandId: ErrandId
  issueId: IssueId
  attempt: number
  joinedAt: Date
  /** the key of the raise that joined: a repeat of that call finds this join */
  key: Key
}

export type ClosedKind = 'done' | 'not_needed' | 'expired' | 'superseded' | 'turned_away' | 'turned_back'
export type ClosedBy =
  | 'owner'
  | 'orchestrator'
  | 'owner:hermes'
  | 'lead'
  | 'check'
  | 'judge'
  | 'loop'
  | 'request'
  | MemberActor
  | ThreadActor

/** Whose turn-back declines a need, so the same need raised again soon is held: the owner, his delegate and the members. */
export const DECLINERS: readonly ClosedBy[] = [
  'owner',
  'orchestrator',
  'owner:hermes',
  ...MEMBER_NAMES.map(memberActor),
]

/**
 * The errands domain's tables, inside one transaction. A database failure throws and aborts the transaction; the unit of
 * work turns it into a `PortError`. Every insert answers false when its key is stored already.
 */
export interface ErrandStore {
  /** of these Issues, those of a plan that is being built: not paused, closed or in phase later */
  inBuildingPlan(issues: readonly IssueId[]): Promise<IssueId[]>
  insertErrand(errand: ErrandRecord): Promise<boolean>
  /** stores the closed Errand `from` again, open and on his list, with the patch's columns (`return.ts`); false when the key is stored already */
  returnErrand(from: ErrandId, patch: ReturnPatch): Promise<boolean>
  /** the Errands closed under this note: `joinedNote(into)` names those joined into another */
  closedUnder(note: string): Promise<ErrandId[]>
  /** the Errand that returns `from`, if any */
  returnOf(from: ErrandId): Promise<ErrandRecord | null>
  /** the open Errand that holds this request key, if any */
  openByRequestKey(requestKey: string): Promise<ErrandRecord | null>
  /** writes what was said on an open Errand; false when it is done already */
  recordExchange(id: ErrandId, exchange: ExchangeLine[], unwaited?: boolean): Promise<boolean>
  /**
   * stores what a request says it is about on a request no Issue raised, where it holds no name the factory knows; answers whether the Errand
   * belongs to a product by now (an Issue's, a joined one's or a name it holds) and whether the factory knows each name given
   */
  attributeErrand(
    id: ErrandId,
    about: { repo: string | null; plan: string | null },
  ): Promise<{ repo: string | null; attributed: boolean; knownRepo: boolean; knownPlan: boolean }>
  errand(id: ErrandId): Promise<ErrandRecord | null>
  errandByKey(key: Key): Promise<ErrandRecord | null>
  errands(filter: { issueId?: IssueId; open?: boolean; limit: number }): Promise<ErrandRecord[]>
  /** false when it is done already; `how` defaults to the owner's hands */
  finishErrand(
    id: ErrandId,
    at: Date,
    note: string | null,
    how?: { kind: ClosedKind; by: ClosedBy; answered?: boolean },
  ): Promise<boolean>
  /** closes the open Errands that hold this request key as superseded; their ids */
  supersedeRequests(requestKey: string, by: ErrandId, at: Date): Promise<ErrandId[]>
  /** the standalone Errands that are open or were closed at `closedSince` or later, oldest first */
  requests(input: { closedSince: Date; limit: number }): Promise<ErrandRecord[]>
  /**
   * a run of the Errand's command that left it open, and what it came to (`done`: it exited 0 and the check still says it is needed;
   * only the unsuccessful ones count in `runAttempts`); false when it is done already
   */
  recordRun(
    id: ErrandId,
    run: { at: Date; status: RunStatus; exit: number | null; head: string; tail: string },
  ): Promise<boolean>
  /** an approved run that succeeded but left the Errand open (its check still says it is needed): the `running` mark goes */
  clearRun(id: ErrandId): Promise<boolean>
  /**
   * what the last run of an Errand's check came to: `fails` is the runs in a row that could not answer, `needed` that it
   * exited 0 (the first such time is kept, `checkNeededAt`)
   */
  recordCheck(id: ErrandId, run: { at: Date; note: string; fails: number; needed?: boolean }): Promise<boolean>
  /** the still-needed workflow looked and kept it */
  recordNeeded(id: ErrandId, run: { at: Date; note: string }): Promise<boolean>
  /** the desk pass pushed the Errand's command to the MacBook; false when it is done already */
  recordPush(id: ErrandId, at: Date): Promise<boolean>
  /**
   * what the Errand waits for now: set by a push that met a screen it could not use (and when that screen changes), null once
   * a push came to something else or a newer outcome was written (`recordRun` clears it too); false when it is done already
   */
  recordScreenWait(id: ErrandId, wait: ScreenWait | null): Promise<boolean>
  /** every open Errand, an Issue's and a request, oldest first */
  openErrands(limit: number): Promise<ErrandRecord[]>
  /** the open Errands the screen has not let through, oldest first, whose retry is due */
  unscreenedErrands(now: Date, limit: number): Promise<ErrandRecord[]>
  lockErrand(id: ErrandId): Promise<ErrandRecord | null>
  /** the open Errands that reached the owner, with no answer of the card yet and tries left, fewest tries then oldest first */
  cardlessErrands(input: { limit: number; tries: number }): Promise<CardlessErrand[]>
  /** stores the card and that the screen answered; false when the Errand is done already */
  recordCard(id: ErrandId, card: ErrandCard, at: Date): Promise<boolean>
  /** a words call that came to nothing: one try more */
  failCard(id: ErrandId): Promise<void>
  /** each of these is false when the Errand is done already */
  failErrandScreen(id: ErrandId, failed: { tries: number; retryAt: Date; note: string }): Promise<boolean>
  reachOwner(
    id: ErrandId,
    reached: { at: Date; by: 'rule' | 'judge' | 'failed'; note: string; tries: number; need: Need },
  ): Promise<boolean>
  /** the open Errands that reached the owner before `need` existed (or were stored without one), oldest first */
  needlessErrands(limit: number): Promise<ErrandRecord[]>
  /** stores what an Errand that has none needs; false when it has one or is done */
  setNeed(id: ErrandId, need: Need): Promise<boolean>
  /** the open Errand that has this command, this `doneWhen`, this check, this match key, this key without its repo (`anyRepoKeyOf`) or, with no command of its own, one of these URLs in its detail, oldest first (a `null` matches nothing); one that was turned away, or whose raising Issue is closed, is not open */
  openMatching(input: {
    command: string | null
    check: string | null
    /** matched against `doneWhen` only: it means the opposite of `check` */
    doneWhen?: string | null
    matchKey: string | null
    anyRepoKey: string | null
    /** the repo of the Issue that would join; null for a request. An open repo joins an open repo's Errand only, whatever the match */
    joinerRepo: string | null
    /** the new one's thing: an Errand that names another is not matched, except by the same command */
    thing: string | null
    /** the step URLs of the detail of a new Errand that has no command (`stepUrlsOf`): an open Errand with no command that has one of them in its detail is the same step; none for a request or an Errand with a command */
    urls?: string[]
  }): Promise<ErrandRecord | null>
  /**
   * the Errands a new one may be the same need as, newest first: the open ones (an Issue's closed with it is not open; one turned away is not) and the ones
   * marked done or answered at `since` or later. Visible to the joiner as `openMatching` has it (`joinerRepo`: null for a request)
   */
  similarNeeds(input: { joinerRepo: string | null; since: Date }): Promise<ErrandRecord[]>
  /**
   * the latest turn-back, by the owner or the orchestrator, of an Errand with this match key at or after `since`: when, and his
   * note (the same need is not raised again for a while). `readable`: whether `joinerRepo` may read that Errand (as `openMatching`
   * has it); a joiner that may not is held the same, without the note
   */
  declinedMatch(
    matchKey: string,
    since: Date,
    thing: string | null,
    joinerRepo: string | null,
  ): Promise<{ id: ErrandId; at: Date; note: string; readable: boolean } | null>
  /**
   * the latest Errand with this match key the owner answered at or after `since` (the same need is not raised again for a
   * while), visible to the joiner as `openMatching` has it (`joinerRepo`: null for a request)
   */
  answeredMatch(input: {
    matchKey: string
    since: Date
    joinerRepo: string | null
    thing: string | null
  }): Promise<ErrandRecord | null>
  /** the Errand an earlier raise under this key joined, open or closed */
  joinedErrand(key: Key): Promise<ErrandRecord | null>
  /** an Issue waits on this Errand too; false when it does already */
  joinErrand(join: ErrandJoin): Promise<boolean>
  /** the Issues that joined it, oldest first */
  joinsOf(id: ErrandId): Promise<ErrandJoin[]>
  /** the owner approved: its command is running on the mini now (status `running`, attempts unchanged); false when it is done, or another run is going (one that began within `staleBefore` or later), or `away` starts one that was approved before: his signature runs a command once */
  startApprovedRun(id: ErrandId, at: Date, staleBefore: Date, relayedBy?: 'orchestrator' | 'away'): Promise<boolean>
  turnAwayErrand(id: ErrandId, away: { at: Date; by: 'rule' | 'judge'; reason: string }): Promise<boolean>
  /** an Errand a rule refused when it was raised or requested: only counted (the part `errands_refused_by_rule_share` of the Errand KPI) */
  insertErrandRefusal(refusal: { at: Date; rule: string; source: string | null; word: string | null }): Promise<void>
}

/** Runs an Errand's `check` command: one shell, a timeout, the output cut. Never throws; a command that could not run says so in the run. */
export interface CheckRunner {
  run(command: string): Promise<CheckRun>
}

/** Pushes a request's command to the MacBook as a dialog the owner answers (`ask-human.sh push <errand>`): one call, never inside a transaction. The answer closes the Errand on its own. */
export interface PushPort {
  push(errand: ErrandId): Promise<Result<{ exit: number }>>
  /** whether the MacBook answers the ask-human ssh probe: one call, never inside a transaction */
  probe(): Promise<boolean>
  /**
   * what the MacBook's `in-use` verb says of its screen; `silent` when it did not say, null when there is no MacBook to ask
   * (no ssh alias). One call, never inside a transaction
   */
  inUse(): Promise<ScreenState | 'silent' | null>
}

/**
 * The MacBook's dotfiles sync verb over the dedicated ssh key (no arguments, nothing typed): fast-forwards its dotfiles from
 * the public repo and runs the make targets the pulled range touched. Exit 0 level or converged, 1 refused (dirty tree, not
 * master, diverged) or a target failed, 126 the MacBook's gate predates the verb, 255 unreachable.
 */
export interface SyncPort {
  sync(): Promise<Result<{ exit: number; output: string }>>
}

/**
 * A fixed verb of the MacBook's gate over the dedicated ssh key (`<verb> [<name>]` as its forced command reads it, `need.ts`): `dotfiles-sync`,
 * `report <name>` (one read-only command of the MacBook's registry, exit 0 when it ran, whatever it said) and `repo-pull <name>`
 * (`git pull --ff-only` of one checkout under `~/SourceRoot`). Exit 126: the gate refuses the verb (unknown, or an older gate),
 * 255: the MacBook is unreachable. `options.timeoutMs` is the hang guard on the ssh call (default 10 minutes); a call it kills
 * answers exit -1. One call, never inside a transaction.
 */
export interface MacbookVerbPort {
  run(verb: MacbookVerb, options?: { timeoutMs?: number }): Promise<Result<{ exit: number; output: string }>>
}

/** The desk pass's own record: when it last ran, when the owner last came back, and whether the MacBook last answered. */
export interface DeskStore {
  lastPassAt(): Promise<Date | null>
  recordPass(at: Date): Promise<void>
  /** the latest sign of his return: a Console read after a long absence, or the MacBook answering after it was down */
  returnedAt(): Promise<Date | null>
  /** his last Console visit mark; null before the first */
  seenAt(): Promise<Date | null>
  /** whether the MacBook answered last; null before the first push or probe */
  macbookUp(): Promise<boolean | null>
  /** `backAt`: the MacBook answered after it was unreachable, which counts as his return */
  setMacbook(up: boolean, backAt: Date | null): Promise<void>
}
