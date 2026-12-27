export interface NowBucket {
  from: number
  to: number
  running: boolean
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
