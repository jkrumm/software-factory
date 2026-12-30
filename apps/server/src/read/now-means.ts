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
  const edges = intervalEdges(working)
  return buckets.map((bucket) => {
    const hour = Math.floor(bucket.from / HOUR_MS) * HOUR_MS
    const past = Array.from({ length: USUAL_DAYS }, (_, day) => ({
      from: hour - (day + 1) * DAY_MS,
      to: hour - (day + 1) * DAY_MS + HOUR_MS,
      running: false,
    }))
    return {
      shipped: median(past.map((one) => shippedAt.filter((at) => at >= one.from && at < one.to).length)),
      atWork: median(levelsOf(past, edges).map((level) => level.mean)),
    }
  })
}

/** The starts and the ends of stretches of time in epoch milliseconds, each sorted on its own. */
export interface Edges {
  from: Float64Array
  to: Float64Array
}

// typed arrays sort natively: tens of thousands of edges are read on every answer
export function edgesOf(from: ArrayLike<number>, to: ArrayLike<number>): Edges {
  return { from: Float64Array.from(from).sort(), to: Float64Array.from(to).sort() }
}

/** An interval with no end is open. */
export function intervalEdges(intervals: readonly { from: Date; to: Date | null }[]): Edges {
  return edgesOf(
    intervals.map((interval) => interval.from.getTime()),
    intervals.map((interval) => interval.to?.getTime() ?? Number.MAX_SAFE_INTEGER),
  )
}

/** How many of the sorted instants are at or before `at`. */
function countUntil(sorted: Float64Array, at: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if ((sorted[middle] as number) <= at) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * The one sweep behind every "open at once" of the reads: the mean number of stretches open in each window, rounded to two
 * places, and the most at any instant of it. A window of no length answers what is open at its instant. One stretch that
 * ends where another starts counts once.
 */
export function levelsOf(
  windows: readonly { from: number; to: number }[],
  edges: Edges,
): { mean: number; most: number }[] {
  return windows.map(({ from, to }) => {
    // the edges at or before the window's start are its opening level
    let i = countUntil(edges.from, from)
    let j = countUntil(edges.to, from)
    let level = i - j
    let most = level
    let area = 0
    let cursor = from
    for (;;) {
      const start = edges.from[i] ?? Infinity
      const end = edges.to[j] ?? Infinity
      const next = Math.min(start, end)
      if (next >= to) break
      area += level * (next - cursor)
      cursor = next
      // at one instant the ends go first
      if (end <= start) {
        level--
        j++
      } else {
        level++
        i++
        most = Math.max(most, level)
      }
    }
    area += level * (to - cursor)
    return { mean: to > from ? Math.round((area / (to - from)) * 100) / 100 : level, most }
  })
}

/** The mean number of intervals open at once in each bucket. */
export function meansOf(
  buckets: readonly NowBucket[],
  intervals: readonly { from: Date; to: Date | null }[],
): number[] {
  return levelsOf(buckets, intervalEdges(intervals)).map((level) => level.mean)
}
