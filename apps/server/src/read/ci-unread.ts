/** What a `ci` check said before it carried the `unread` mark when it had seen no CI. Stored rows are never rewritten. */
const UNMARKED = /^(CI was not read: |no CI run found for )/

/** Whether a stored check saw no CI: its `unread` mark, or, on a row older than the mark, what it said. */
export const isCiUnread = (check: { name?: unknown; ok?: unknown; detail?: unknown; unread?: unknown }): boolean =>
  check.unread === true ||
  (check.name === 'ci' && check.ok === true && typeof check.detail === 'string' && UNMARKED.test(check.detail))
