/**
 * A backoff: the steward's "wait for it" about a stall. The factory turns it into a timed wait instead of waking the lead,
 * who would only find the same cause and stall again. Each backoff of the same attempt takes the next rung of `LADDER_MS`;
 * past the last (`BACKOFF_RUNGS`), with the cause unchanged, a backoff is a drop. Events from before the steward stopped
 * asking carry one under the payload key `hold`.
 */
/** The rungs of the ladder: one hour, which a red run that clears by itself needs, then six and twelve. */
const HOUR_MS = 60 * 60_000
const LADDER_MS = [HOUR_MS, 6 * HOUR_MS, 12 * HOUR_MS] as const
export const BACKOFF_RUNGS = LADDER_MS.length

/** How long the next backoff waits, given the backoffs this attempt already had. */
const backoffFor = (prior: number): number => LADDER_MS[Math.min(Math.max(0, prior), BACKOFF_RUNGS - 1)] ?? 12 * HOUR_MS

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

/** A backoff on an Issue's log: a Decision answered as one, or a stall the steward deferred. Both are timed waits. */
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
