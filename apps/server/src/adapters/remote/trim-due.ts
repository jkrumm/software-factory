/**
 * A MacBook is trimmed only while no step runs on it, and a busy one has no such moment (7 of 8 trims put off, 31 Dec
 * 2026). Once its last whole trim is `TRIM_OVERDUE_MS` old it takes no new step, its running ones end, and the trim runs.
 */

/** Under a day, so the drain and the trim still end within one. */
export const TRIM_OVERDUE_MS = 22 * 3_600_000
/** The longest a host takes no step for its trim: a step that never ends, or a trim that fails, costs no more. */
export const DRAIN_MAX_MS = 30 * 60_000
/** After a drain that brought no whole trim, the next one waits this long. */
const DRAIN_AGAIN_MS = 3 * 3_600_000

export function trimDrain() {
  let since: number | null = null
  let gaveUpAt = Number.NEGATIVE_INFINITY
  return {
    /** Since when the host is being emptied for its trim, by the stamp of its last whole one; null: it is not. */
    since(trimmed: number | 'never' | undefined, at: number): number | null {
      if (trimmed === undefined) return since
      if (trimmed !== 'never' && at - trimmed < TRIM_OVERDUE_MS) since = null
      else if (since !== null && at - since >= DRAIN_MAX_MS) {
        since = null
        gaveUpAt = at
      } else if (at - gaveUpAt >= DRAIN_AGAIN_MS) since ??= at
      return since
    },
  }
}
