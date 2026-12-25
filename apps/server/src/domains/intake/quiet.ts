/** What the rules read of an Issue (the work domain's `Issue` fits it). */
export interface QuietIssue {
  state: string
  outcome: string | null
  /** how many times it shipped */
  watch: number
  closedAt: Date | null
}

/**
 * An alert whose Issue closed without a change stays quiet for a day (`docs/architecture.md` §Signals and triage). The
 * rules are here and no model is asked.
 */
export const QUIET_MS = 24 * 60 * 60_000
/** A subject that opened this many Issues without a ship inside the window files the next one as a retune. */
export const RETUNE_AFTER = 3
export const RETUNE_WINDOW_MS = 7 * 24 * 60 * 60_000
/** The `when` of a pending row that holds a quiet firing until the quiet ends; no project rule has this name. */
export const QUIET_RULE = 'quiet'

const neverShipped = (issue: QuietIssue): boolean => issue.state === 'closed' && issue.watch === 0

/** Dropped, or done without a ship: its lead found nothing to change. */
export const closedWithoutChange = (issue: QuietIssue): boolean =>
  issue.state === 'closed' && (issue.outcome === 'dropped' || (issue.outcome === 'done' && neverShipped(issue)))

/** Until when the alert of this Issue is quiet; null when it is not, or no longer. */
export function quietUntil(issue: QuietIssue, now: Date): Date | null {
  if (!closedWithoutChange(issue) || !issue.closedAt) return null
  const until = new Date(issue.closedAt.getTime() + QUIET_MS)
  return now < until ? until : null
}

/** How many of a subject's Issues closed without a ship, whatever else their outcome says. */
export const unshipped = (issues: readonly QuietIssue[]): number => issues.filter(neverShipped).length

/** The subject already changed repo once: its last two Issues lie in different ones. */
export const movedBetween = (lastTwo: readonly { repo: string }[]): boolean =>
  lastTwo.length === 2 && lastTwo[0]?.repo !== lastTwo[1]?.repo

export const retuneTitle = (subject: string): string => `Fix or retune the alert: ${subject}`

const CAUSE_OWNER = /\b(?:cause owner|owner of the cause)\s*(?::|is)\s*[`"']?([A-Za-z0-9._-]*[A-Za-z0-9_-])/i

/** The repo a closing note names as owner of the cause: `cause owner: <repo>`. */
export const causeOwnerIn = (note: string): string | null => CAUSE_OWNER.exec(note)?.[1] ?? null
