import type {
  Effort,
  IssueKind,
  IssueOrigin,
  IssueOutcome,
  IssueSize,
  IssueState,
  ReleaseUrgency,
  Tier,
  WaitKind,
} from '@software-factory/contract'
import type { ThreadActor } from '../../kernel/events.ts'
import type { IssueId } from '../../kernel/ids.ts'

/** What a person must act on to end a wait: a Decision, an artifact under review, an Errand. */
export interface Checkpoint {
  id: string
  /** one line: the question, the artifact's title, what the owner's hands must do */
  summary: string
}

/**
 * Why a `waiting` Issue waits, and how the wait ends. A wait has a named exit; a stall is a wait with a machine cause,
 * the steward's to end. `exit: 'machine'` ends without a person; `exit: 'person'` needs one and names what it holds.
 */
export const WAITS = {
  timer: {
    exit: 'machine',
    stall: false,
    ends: 'woken by the clock at the time the lead deferred to, or the end of a backoff the factory gave it',
  },
  dependency: {
    exit: 'machine',
    stall: false,
    ends: 'woken by the chain once every Issue it is after has closed and every gate it names has passed',
  },
  wall: { exit: 'machine', stall: true, ends: "woken when the account's window opens again" },
  unreported: {
    exit: 'machine',
    stall: true,
    ends: "woken by the lead's next turn or the steward; one whose context fills up again in a fresh session too is left waiting",
  },
  blocked: { exit: 'machine', stall: true, ends: 'woken by the steward after it re-checks the cause' },
  lead_gone: { exit: 'machine', stall: true, ends: 'woken by the steward: a new attempt' },
  regressed: { exit: 'machine', stall: true, ends: 'woken, backed off or dropped by the steward' },
  decision: { exit: 'person', stall: false, ends: 'answered by a default or the owner' },
  review: {
    exit: 'person',
    stall: false,
    ends: 'verdict given on the Concept or Spec by the owner, and every Decision the lead raised about it answered',
  },
  errand: {
    exit: 'person',
    stall: false,
    ends: "errand done by the owner's hands (or the orchestrator's, with evidence), closed not_needed with a note by its Issue's lead or by a chat on his message, answered by the owner, or turned back with a note",
  },
  external: {
    exit: 'machine',
    stall: false,
    ends: "woken by the review poll when the pull request is approved, gets changes requested or a new review comment, merges or closes, or by the owner's note",
  },
  paused: {
    exit: 'person',
    stall: false,
    ends: "the owner's word (a note with wake), or the time it was paused until; the steward never ends it",
  },
  release: {
    exit: 'machine',
    stall: false,
    ends: 'released by the release loop once the live version holds the landed commit, or woken by it when that release is red',
  },
} as const satisfies Record<WaitKind, { exit: 'machine' | 'person'; stall: boolean; ends: string }>

export type WaitReason = keyof typeof WAITS
export const WAIT_REASONS = Object.keys(WAITS) as WaitReason[]
export type StallCause = { [R in WaitReason]: (typeof WAITS)[R]['stall'] extends true ? R : never }[WaitReason]
export type PersonReason = { [R in WaitReason]: (typeof WAITS)[R]['exit'] extends 'person' ? R : never }[WaitReason]

/** A wait as a cell asks for it. A person's wait always holds its checkpoint. */
export type WaitSpec =
  /** `detail`: why the lead waits, when it said (`issue defer --reason`); `asked`: the later time its `until` was cut from */
  | { reason: 'timer'; until: string; detail?: string; asked?: string; dated?: true }
  /** `watching`: the steward deferred a shipped Issue, so the wake goes back to the watch, not to the lead's work */
  /** `own`: the lead's own `defer` set it, so its `ship` or `close` withdraws it */
  | { reason: 'dependency'; after: IssueId[]; gates?: string[]; watching?: true; own?: true }
  | { reason: StallCause; detail: string }
  | { reason: Exclude<PersonReason, 'review' | 'paused'>; holds: Checkpoint }
  /**
   * paused (`issue pause`): it ends with the owner's word, or at `until` when one was given. `by`: the chat's agent that
   * paused it, which may end its own pause unless `detail` starts `message <n>: ` (the owner ordered it). `stops`: the
   * lead's turn was to be cut off, so nothing is typed into it until the pause ends
   */
  | { reason: 'paused'; detail: string; until?: string; by?: ThreadActor; stops?: true }
  /** a pull request waits on a review by someone else: `holds.id` names it (a URL or `#<number>`), the poll wakes the wait */
  | { reason: 'external'; holds: Checkpoint; own?: true }
  /**
   * landed in a project with a `deploy.cadence`, live with its next release: `commit` is what the live version must hold,
   * `urgent` why that release leaves at once, `repo` the name of the project that releases it. `tests`: it waits for the
   * one full test run of its plan instead (`release: together`), and nothing of it is left to release
   */
  | { reason: 'release'; commit: string; urgent?: ReleaseUrgency; repo: string; tests?: true }
  /**
   * `holds` is the artifact. The lead may raise Decisions about it while it is reviewed: `decisions` are the ones still
   * open, `verdictGiven` is set once the verdict came first. The wait ends when the verdict is given and none is open.
   */
  | { reason: 'review'; holds: Checkpoint; decisions?: Checkpoint[]; verdictGiven?: true }

/**
 * A wait as the Issue has it. `since` is the version that began it, which a wake must name. `told` is the last version
 * the lead heard: its own verb that began the wait, the version before it when the factory began it, or, when a lead
 * verb from a timed wait began this one, what the timed wait had. What ends the wait tells the lead everything after.
 */
export type Wait = WaitSpec & { since: number; told: number }

/** Whether a review wait still has Decisions raised about its artifact open. */
export const outstandingDecisions = (wait: Wait): boolean =>
  wait.reason === 'review' && (wait.decisions?.length ?? 0) > 0

/**
 * The Issue as its events made it. The row `factory.issues` holds every field but `ranOn`, `movedUp`, `movedTo`,
 * `restarts` and `regressions`, written from this value in the event's transaction; the replay check proves the row is
 * the fold (`adapters/postgres/issue-rows.ts`).
 */
export interface Issue {
  id: IssueId
  /** rises by one with every applied event; the write path's guard */
  version: number
  state: IssueState
  /** set exactly when `waiting` */
  wait: Wait | null
  /** set exactly when `closed` */
  outcome: IssueOutcome | null
  repo: string
  title: string
  /** the short name its filer or `issue name` gave; absent: a read makes one from the title */
  name?: string
  kind: IssueKind
  origin: IssueOrigin
  /** the plan it was filed from, as `<project>/<plan>`; absent for an Issue filed outside a plan */
  plan?: string
  /** the seat asked for at filing, resolved; absent: the lead row of the role table */
  seat?: { tier: Tier; effort: Effort; role?: string; moveUp?: true; why?: string }
  /** `spec`: the lead owes a one-page Spec before it builds, and cannot ship without one; `gate`: the same, and only the owner's own verdict ends the wait */
  checkpoint?: 'spec' | 'gate'
  /** triage's size, when it judged one */
  size?: IssueSize
  /** the seat the current attempt's lead started on; absent before its `lead_started` (and on old events) */
  ranOn?: { tier: Tier; effort: Effort; role?: string; program?: string; rule?: string; moveUp?: true }
  /** times a light lead was moved up: the next lead starts on the lead row, a filed seat that asked for the move-up included */
  movedUp: number
  /** the role table's row the next lead starts on after a move-up that did not go to the lead row (`strong`); absent: the lead row */
  movedTo?: string
  /**
   * set once `factory land` handed the landing to a light session: `from` is the seat that built the change, `back` that the
   * light session gave it back to that seat, `spent` that the lead it came back to was moved up since, so the move-up names
   * the next seat again. A set value is never set again (the handover happens once per Issue).
   */
  landing?: { from: NonNullable<Issue['ranOn']>; back?: true; spent?: true }
  /** the lead number: 0 until admitted, one more with every admission */
  attempt: number
  /** how many times it shipped; the current watch is this number */
  watch: number
  /** attempts restarted because their lead was gone */
  restarts: number
  /** `mini`: every later lead starts on the mini, because a lead asked for it or hosts were lost too often */
  pinned?: 'mini'
  /** the attempt that ended for a drain while its Issue waited: what ends the wait queues the Issue for a new lead */
  leftAttempt?: number
  /** attempts ended because their host was lost */
  hostLosses: number
  /** regressions the lead was sent back for */
  regressions: number
  closedAt: Date | null
  /** the time of its `filed` event */
  filedAt: Date
  /** the time of its newest applied event */
  updatedAt: Date
}

/** A lead that is gone starts the next attempt this many times; the next time is a stall. */
export const MAX_RESTARTS = 2
/** This many moves for a lost host pin the Issue to the mini. */
export const HOST_LOSSES_PIN = 3
/** A regression goes back to the lead this many times; the next is a stall. */
export const MAX_REGRESSIONS = 2
/** Whether the lead of the current attempt may be moved up: the light rule seated it, or its filed seat asked for the move-up. */
export const movable = (issue: Pick<Issue, 'ranOn'>): boolean => Boolean(issue.ranOn?.rule || issue.ranOn?.moveUp)

/** A closed Issue reopens within this long; after it, file a new one. */
export const REOPEN_WINDOW_MS = 30 * 24 * 60 * 60_000
