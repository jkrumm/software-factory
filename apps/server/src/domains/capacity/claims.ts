import { MAX_LEADS } from '@software-factory/contract/project'
import { type IssueId, issueNumber } from '../../kernel/ids.ts'
import { PLACES_MARK } from '../../kernel/places.ts'

/** A lead's claim in a repo: while it holds one, it counts among its account's leads and (on the mini) the mini's, and against the repo's `leads: N` unless its Issue is watching. */
export interface Claim {
  issue: IssueId
  repo: string
  /** a fix: it may use the one place beyond `leads` */
  urgent: boolean
  account: string | null
  takenAt: Date
  /** taken on a place lent beyond `leads` (`queue lend`): it counts against no repo's places; absent: not lent */
  lent?: boolean
  /** the lead host its lead runs on; null or absent: the mini */
  host?: string | null
}

/**
 * The leads the lead aim counts: every claim but those of a resting lead (`restingLeads`: its turn has ended, or its
 * land waits for CI, the merge line or the window, and no step of it holds or asks for a slot, NL106). A lead on a lead
 * host loads the mini in none of these ways, so it is left out too. Only the aim uses `resting`: memory, load, disk,
 * accounts, pace and the repo's places keep every claim.
 */
export const countsForAim = (claims: readonly Claim[], resting: ReadonlySet<IssueId>): number =>
  claims.filter((c) => !c.host && !resting.has(c.issue)).length

/** How long ago a lead's turn has to have ended for it to rest: a turn often begins again at once. */
export const RESTING_AFTER_MS = 60_000

/** A land's mark older than this rests nobody: a call that hangs gives its lead's place back to the count. */
export const LANDING_LIMIT_MS = 2 * 60 * 60_000

/** Whether a worktree's live land, by the marks it left on the host, waits for CI, stands in the merge line or holds the window. */
export function isLanding(
  marks: { askedAt: Date | null; heldSince: Date | null; ciSince: Date | null },
  now: Date,
): boolean {
  return [marks.askedAt, marks.heldSince, marks.ciSince].some(
    (at) => at !== null && now.getTime() - at.getTime() <= LANDING_LIMIT_MS,
  )
}

export interface Claimant {
  issue: IssueId
  urgent: boolean
  /** its claim is lent: `claimRoom` counts it nowhere */
  lent?: boolean
  /** when the wait that gave the claim up ended (an owed lead); unknown sorts after every known time */
  since?: Date | null
}

const sinceMs = (c: Claimant): number => c.since?.getTime() ?? Number.POSITIVE_INFINITY

/** How soon the outbox asks again for a note held for a lead's place: the place it waits for must not idle. */
export const WAKE_RETRY_MS = 60_000

/** Urgent first, then the earliest wait end, then the older Issue (the lower number): a total order, the same on every try. */
export const claimOrder = (a: Claimant, b: Claimant): number => {
  const byUrgent = Number(b.urgent) - Number(a.urgent)
  if (byUrgent !== 0) return byUrgent
  const aSince = sinceMs(a)
  const bSince = sinceMs(b)
  if (aSince !== bSince) return aSince < bSince ? -1 : 1
  return issueNumber(a.issue) - issueNumber(b.issue)
}

export type Room = { granted: true } | { granted: false; message: string; heldBy: IssueId[] }

/**
 * Whether `candidate` takes a claim in a repo that admits `leads` leads and one more for a fix: ordinary holders are at
 * most `leads`, all holders at most `leads + 1`, so a fix never uses up an ordinary place. `owed` are Issues that
 * work in the repo without a claim (a wait that gave it up has ended): they were admitted before, so they are served
 * first, in claim order, and a new lead never takes the place a resumed one is waiting for. A resumed candidate is
 * held up only by the owed leads ahead of it in that order, never by itself or one behind it: with a place free, the
 * first owed lead always takes it.
 */
export function claimRoom(input: {
  leads: number
  holders: readonly Claimant[]
  owed: readonly Claimant[]
  candidate: Claimant
  /** `leads` is the repo's places count, below its file's `leads:` (`places.ts`): the refusal says so */
  counted?: boolean
  /** `leads` is an override (`queue places`), with who set it and until when: the refusal says so */
  override?: string
}): Room {
  const { leads, candidate } = input
  const total = leads + 1
  const counting = input.holders.filter((h) => !h.lent)
  let ordinary = counting.filter((h) => !h.urgent).length
  let all = counting.length
  const self = input.owed.find((o) => o.issue === candidate.issue)
  const ahead = input.owed
    .filter((o) => o.issue !== candidate.issue && (self === undefined || claimOrder(o, self) < 0))
    .sort(claimOrder)
  for (const claimant of [...ahead, candidate]) {
    const fits = all < total && (claimant.urgent || ordinary < leads)
    if (claimant.issue === candidate.issue) {
      if (fits) return { granted: true }
      const held = input.holders.map((h) => h.issue)
      const list = held.map((id) => `Issue ${issueNumber(id)}`).join(', ')
      const owedList = ahead.length > 0 ? `; ${ahead.length} resumed lead(s) are served first` : ''
      const source = input.counted
        ? `${leads} is ${PLACES_MARK}, which follows its merge window`
        : leads >= MAX_LEADS
          ? `${leads} is the default`
          : `${leads} is the limit in its project file (\`leads:\`)`
      const of = `${all} of ${leads}${candidate.urgent ? '+1' : ''}`
      const runs = input.override
        ? `${of} places, ${input.override} (${list || 'none'})`
        : `it runs ${of} leads (${list || 'none'})`
      // an override says itself who set the number
      const why = input.override ? '' : `; ${source}`
      return {
        granted: false,
        message: `${runs}${owedList}${why}`,
        heldBy: held,
      }
    }
    if (fits) {
      all++
      if (!claimant.urgent) ordinary++
    }
  }
  return { granted: true }
}
/**
 * A wait that needs no lead at work gives the claim back: a person's wait (a Decision, a review, an Errand), a timer and
 * a dependency, a release, and the owner's pause. A dependency matters most: a lead that waits for another Issue of the same repo must not hold the one
 * place that Issue needs. A stall (a wall, an unreported stop, a block, a regression) keeps it: the lead is alive and
 * the steward ends the stall.
 */
const CLAIM_FREEING_WAITS: ReadonlySet<string> = new Set([
  'timer',
  'dependency',
  'decision',
  'review',
  'errand',
  'external',
  'paused',
  'release',
])

/**
 * When each Issue's lead last started, as far as a claim taken (a new lead, a woken one) or an assignment (a new attempt, a
 * move to another account) says: what the pace of lead starts counts. `leftOut` are the Issues that do not count: the one
 * that asks, and those whose landing a light session holds, which works in a prepared worktree and has no start peak.
 */
export function leadStarts(
  claims: readonly Pick<Claim, 'issue' | 'takenAt'>[],
  assignments: readonly { issue: IssueId; assignedAt: Date }[],
  leftOut: ReadonlySet<IssueId>,
): Date[] {
  const last = new Map<IssueId, Date>()
  const seen = (issue: IssueId, at: Date) => {
    const before = last.get(issue)
    if (!before || at > before) last.set(issue, at)
  }
  for (const claim of claims) seen(claim.issue, claim.takenAt)
  for (const a of assignments) seen(a.issue, a.assignedAt)
  for (const issue of leftOut) last.delete(issue)
  return [...last.values()]
}

/** Whether an Issue in this state is a lead working in its repo, so it holds a claim. */
export function holdsClaim(state: string, waitReason: string | null): boolean {
  if (state === 'working' || state === 'watching') return true
  return state === 'waiting' && waitReason !== null && !CLAIM_FREEING_WAITS.has(waitReason)
}

/**
 * Whether a claim that exists stands. A lead that works holds it (`holdsClaim`). One exception inside a claim-freeing wait: the
 * note planned before a lead asked its Decision, delivered during that wait, wakes a lead whose Issue still waits, and that
 * lead takes its place before it is told (`noteLead`). Its claim is taken after the wait began, which no other path does, so it stands until the lead
 * answers the Decision itself, goes dormant again (`quiesceLeads`) or ends (finalize).
 */
export function keepsClaim(
  issue: { state: string; waitReason: string | null; since: Date | null },
  claim: { takenAt: Date },
): boolean {
  if (holdsClaim(issue.state, issue.waitReason)) return true
  return (
    issue.state === 'waiting' && issue.waitReason === 'decision' && issue.since !== null && claim.takenAt > issue.since
  )
}
