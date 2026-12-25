import type { IssueId } from '../../kernel/ids.ts'

/** How an entry of `queue next` ended (`factory.queue_next.ended_how`). */
export const NEXT_ENDS = ['started', 'undone', 'closed', 'held'] as const
export type NextEnd = (typeof NEXT_ENDS)[number]

/** One open entry of `queue next`: an Issue put before every plan rank. */
export interface NextEntry {
  issue: IssueId
  at: Date
  by: string
  why: string
  auto: boolean
}

/** From this many open entries on, one more is taken and answered with a notice that names the oldest: no cap. */
export const NEXT_NOTICE_AT = 10

/** The `machine_changes` key of an entry: the same entry again is the same change. */
export const nextChangeKey = (entry: Pick<NextEntry, 'issue' | 'at'>): string =>
  `next-${entry.issue}-${entry.at.toISOString()}`

/**
 * How an open entry has ended, or null while it stands: its Issue is closed (not among the open ones), has started, or is
 * held by a pause of its product (a security fix is not) or of its plan.
 */
export function nextEndOf(issue: { open: boolean; started: boolean; paused: boolean }): NextEnd | null {
  if (!issue.open) return 'closed'
  if (issue.started) return 'started'
  return issue.paused ? 'held' : null
}
