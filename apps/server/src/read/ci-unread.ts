import type { UnreadCode } from '../domains/quality/watch.ts'

/** What a `ci` check said before it carried the `unread` mark when it had seen no CI. Stored rows are never rewritten. */
const UNMARKED = /^(CI was not read: |no CI run found for )/

type Unread = { name?: unknown; ok?: unknown; detail?: unknown; unread?: unknown; unreadCode?: unknown }

/** Whether a stored check saw no CI: its `unread` mark, or, on a row older than the mark, what it said. */
export const isCiUnread = (check: Unread): boolean =>
  check.unread === true ||
  (check.name === 'ci' && check.ok === true && typeof check.detail === 'string' && UNMARKED.test(check.detail))

const CODES: readonly UnreadCode[] = ['read_error', 'no_run', 'no_token']

/**
 * Why a stored check saw no CI: its `unreadCode`, or, on a row stored before the code, what its detail said. Null for a
 * check that saw CI.
 */
export function ciUnreadCode(check: Unread): UnreadCode | null {
  if (!isCiUnread(check)) return null
  const stored = CODES.find((code) => code === check.unreadCode)
  if (stored) return stored
  const detail = typeof check.detail === 'string' ? check.detail : ''
  if (/no CI run found for /.test(detail)) return 'no_run'
  if (detail === 'CI was not read: no token') return 'no_token'
  return 'read_error'
}
