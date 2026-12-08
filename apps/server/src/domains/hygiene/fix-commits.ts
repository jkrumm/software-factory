// Fix commits. A commit whose subject is `fix(<scope>): …` is a fix.

/** Commits older than this are not read: far past fix-follow's 7 days, so a late pass or a backlog of blames loses none. */
export const FIX_WINDOW_DAYS = 35

/** A fix commit as read from git. */
export interface FixCommit {
  sha: string
  committedAt: Date
  subject: string
  scope: string | null
  /** a revert: blamed like a fix (`fix-follow.ts`), but not one of the stored fix commits */
  revert: boolean
}

/** A fix commit as stored (`migrations/0997_fix_commits.sql`, less the columns 1133 dropped). */
export type FixCommitRow = Omit<FixCommit, 'revert'> & { repo: string }

const SUBJECT = /^fix(?:\(([^)]*)\))?!?:\s*\S.*$/

/** The scope of a conventional `fix` subject; null for any other subject. */
export function parseFixSubject(subject: string): { scope: string | null } | null {
  const match = SUBJECT.exec(subject.trim())
  if (!match) return null
  return { scope: match[1]?.trim() || null }
}
