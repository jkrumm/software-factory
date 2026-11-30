/**
 * A backoff: the steward's "wait for it" about a stall. The factory turns it into a timed wait instead of waking the lead,
 * who would only find the same cause and stall again. The first backoff waits `BACKOFF_BASE_MS`; each later one of the same
 * attempt waits twice as long, up to `BACKOFF_MAX_MS`, the last rung (`BACKOFF_RUNGS`): past it, with the cause
 * unchanged, a backoff is a drop. Events from before the steward stopped asking carry one under the payload key `hold`.
 */
const BACKOFF_BASE_MS = 60 * 60_000
const BACKOFF_MAX_MS = 12 * 60 * 60_000

/** The rungs of the ladder: one, two, four, eight and twelve hours. */
export const BACKOFF_RUNGS = Math.ceil(Math.log2(BACKOFF_MAX_MS / BACKOFF_BASE_MS)) + 1

/** How long the next backoff waits, given the backoffs this attempt already had. */
const backoffFor = (prior: number): number =>
  Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(Math.max(0, prior), 16))

/** The time the next backoff ends. */
export const backoffUntil = (now: Date, prior: number): string =>
  new Date(now.getTime() + backoffFor(prior)).toISOString()

interface Recorded {
  kind: string
  payload: unknown
  actor: string
}

const has = (payload: unknown, name: string): boolean =>
  typeof payload === 'object' && payload !== null && Boolean((payload as Record<string, unknown>)[name])

/** A backoff on an Issue's log: a Decision answered as one, or a repeated stall the steward deferred. Both are timed waits. */
const isBackoffRecord = (record: Recorded): boolean =>
  (record.kind === 'answered' && has(record.payload, 'hold')) ||
  (record.kind === 'deferred' && record.actor === 'steward' && has(record.payload, 'until'))

const thisAttempt = <T extends Recorded>(records: readonly T[]): readonly T[] =>
  records.slice(records.findLastIndex((record) => record.kind === 'admitted') + 1)

/** Where the attempt's latest backoff stands in `records` (oldest first); -1 when the attempt had none. */
export const lastBackoffIn = (records: readonly Recorded[]): number => {
  const last = thisAttempt(records).findLast(isBackoffRecord)
  return last ? records.lastIndexOf(last) : -1
}

/** The backoffs an attempt had. `records` is the attempt's events, oldest first. */
export const backoffsIn = (records: readonly Recorded[]): number => thisAttempt(records).filter(isBackoffRecord).length

/**
 * The attempt's records without the blocks made after its first backoff: such a block says the awaited event has not
 * come, which is no struggle of the lead's.
 */
export function withoutAwaitedBlocks<T extends Recorded>(records: readonly T[]): T[] {
  const current = thisAttempt(records)
  const first = current.findIndex(isBackoffRecord)
  if (first < 0) return [...records]
  const awaited = new Set(
    current
      .slice(first + 1)
      .filter((record) => record.kind === 'stalled' && (record.payload as { cause?: unknown }).cause === 'blocked'),
  )
  return records.filter((record) => !awaited.has(record))
}
