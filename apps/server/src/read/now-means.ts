export interface NowBucket {
  from: number
  to: number
  running: boolean
}

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** The days the usual day is taken over. */
export const USUAL_DAYS = 7

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

/**
 * The usual day beside each bucket: the median of the ships and of the agents at work in the same whole hour on each of
 * the seven days before.
 */
export function usualOf(
  buckets: readonly NowBucket[],
  working: readonly { from: Date; to: Date | null }[],
  shippedAt: readonly number[],
): { shipped: number; atWork: number }[] {
  return buckets.map((bucket) => {
    const hour = Math.floor(bucket.from / HOUR_MS) * HOUR_MS
    const past = Array.from({ length: USUAL_DAYS }, (_, day) => ({
      from: hour - (day + 1) * DAY_MS,
      to: hour - (day + 1) * DAY_MS + HOUR_MS,
      running: false,
    }))
    return {
      shipped: median(past.map((one) => shippedAt.filter((at) => at >= one.from && at < one.to).length)),
      atWork: median(meansOf(past, working)),
    }
  })
}

/** The mean number of intervals open at once in each bucket. */
export function meansOf(
  buckets: readonly NowBucket[],
  intervals: readonly { from: Date; to: Date | null }[],
): number[] {
  const open = buckets.map(() => 0)
  for (const interval of intervals) {
    const from = interval.from.getTime()
    const to = interval.to?.getTime() ?? Infinity
    buckets.forEach((bucket, i) => {
      const covered = Math.min(to, bucket.to) - Math.max(from, bucket.from)
      if (covered > 0) open[i] = (open[i] ?? 0) + covered
    })
  }
  return buckets.map((bucket, i) => Math.round(((open[i] ?? 0) / (bucket.to - bucket.from)) * 100) / 100)
}
