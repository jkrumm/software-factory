/**
 * What a queued Issue waits for, kept as intervals (`factory.queue_intervals`): the rules that turn one admission look into
 * the changes to the stored intervals. Pure: the stored open intervals and the look are passed in.
 */

import { PLACES_MARK } from '../../kernel/places.ts'

/** The interval an Issue has open. */
export interface OpenWait {
  id: number
  issue: string
  kind: string
  message: string
}

/** One queued Issue of the look, with the reason it stays queued. */
export interface SeenWait {
  issue: string
  /** the project name its repo is stored as */
  project: string
  kind: string
  message: string
}

export interface WaitPlan {
  /** the open intervals that end at the look: the Issue left the queue, or its reason changed (`sameWait`) */
  close: number[]
  /** the intervals that begin at the look: a newly queued Issue, or one whose reason changed */
  start: SeenWait[]
}

/**
 * The same wait: the same kind, and for a claim the same cause, the repo's places count or its file's `leads:` (only the
 * latter is the owner's setting, which the retro reports).
 */
const sameWait = (open: OpenWait, seen: SeenWait | undefined): boolean =>
  seen?.kind === open.kind && seen.message.includes(PLACES_MARK) === open.message.includes(PLACES_MARK)

/** An Issue's interval ends when it is no longer queued for a reason, and a new one begins only when the wait changes. */
export function planWaits(open: readonly OpenWait[], seen: readonly SeenWait[]): WaitPlan {
  const byIssue = new Map(seen.map((s) => [s.issue, s]))
  const openByIssue = new Map(open.map((o) => [o.issue, o]))
  return {
    close: open.filter((o) => !sameWait(o, byIssue.get(o.issue))).map((o) => o.id),
    start: seen.filter((s) => {
      const before = openByIssue.get(s.issue)
      return before === undefined || !sameWait(before, s)
    }),
  }
}
