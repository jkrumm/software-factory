import type { SQL } from 'bun'
import * as z from 'zod'
import {
  type FlowTrendSeries,
  OPEN_ISSUE_STATES,
  TREND_SERIES_KEYS,
  type TrendSeriesKey,
  trendSeriesOfState,
} from '@software-factory/contract'
import { readDrains } from './roadmap.ts'

const HOUR_MS = 3_600_000
/** the drains' key of the whole queue; read/ imports no domain code (scripts/boundaries.ts), so it is kept here as plan-roadmap.ts keeps it */
const WHOLE_QUEUE = ''
const BUCKET_MS = { '20m': HOUR_MS / 3, hour: HOUR_MS, '3h': 3 * HOUR_MS, day: 24 * HOUR_MS } as const
const WINDOW_MS = { '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS, '30d': 30 * 24 * HOUR_MS } as const

/** One stretch of an Issue in one state: from the applied event that put it there to the next one (null: still there). */
export interface StateInterval {
  state: string
  from: Date
  to: Date | null
  /** its project is drained now: it counts in Not started, never in what a lead may take */
  held?: boolean
}

const Row = z.object({ state: z.string(), from: z.date(), to: z.date().nullable(), repo: z.string() })
const Close = z.object({ at: z.date() })

/** The bucket starts the trend plots: the last one holds `now`, the one before it ends where it starts. On UTC multiples of the bucket. */
export function bucketStarts(
  now: Date,
  window: FlowTrendSeries['window'],
  bucket: FlowTrendSeries['bucket'],
): number[] {
  const size = BUCKET_MS[bucket]
  const count = Math.floor(WINDOW_MS[window] / size)
  const last = Math.floor(now.getTime() / size) * size
  return Array.from({ length: count }, (_, i) => last - (count - 1 - i) * size)
}

const round2 = (value: number): number => Math.round(value * 100) / 100

/**
 * The six series per bucket, and what shipped in it (`closes`: the instants Issues closed done or healed) (running, not started, checking, In work, which running and the waits make up, waiting, and with a lead) from the
 * Issues' state intervals. An instant counts an Issue once in each series its state belongs to (`trendSeriesOfState`), however many events put it there; the peak is the most at any instant of the
 * bucket, the average the mean over the part of the bucket that has passed. Pure.
 */
export function trendOf(
  intervals: readonly StateInterval[],
  options: {
    now: Date
    window: FlowTrendSeries['window']
    bucket: FlowTrendSeries['bucket']
    closes?: readonly Date[]
  },
): FlowTrendSeries {
  const { now, window, bucket } = options
  const nowMs = now.getTime()
  const starts = bucketStarts(now, window, bucket)
  const size = BUCKET_MS[bucket]
  const origin = starts[0] ?? nowMs

  // per count: the change of the count at each instant, an interval of any of its states adding one from its start to its end
  const changes: Record<TrendSeriesKey, Map<number, number>> = {
    running: new Map(),
    notStarted: new Map(),
    checking: new Map(),
    inWork: new Map(),
    waiting: new Map(),
    withLead: new Map(),
  }
  // Not started less the Issues of a drained project: what a lead may take
  const startable = new Map<number, number>()
  const step = (map: Map<number, number>, from: number, to: number) => {
    map.set(from, (map.get(from) ?? 0) + 1)
    map.set(to, (map.get(to) ?? 0) - 1)
  }
  for (const interval of intervals) {
    const from = Math.max(interval.from.getTime(), origin)
    const to = Math.min(interval.to?.getTime() ?? nowMs, nowMs)
    if (to <= from) continue
    for (const series of trendSeriesOfState(interval.state)) {
      step(changes[series], from, to)
      if (series === 'notStarted' && !interval.held) step(startable, from, to)
    }
  }

  /** Per bucket: the most at any instant, and the mean over the part of the bucket that has passed. */
  const perBucketOf = (changesOf: Map<number, number>): { peak: number; avg: number }[] => {
    const steps = [...changesOf].sort((a, b) => a[0] - b[0])
    let next = 0
    let level = 0
    const perBucket = starts.map((start) => {
      const end = Math.min(start + size, nowMs)
      // everything at or before the bucket's start is already in the level
      while (next < steps.length && (steps[next]?.[0] ?? Infinity) <= start) level += steps[next++]?.[1] ?? 0
      let peak = level
      let area = 0
      let cursor = start
      while (next < steps.length && (steps[next]?.[0] ?? Infinity) < end) {
        const [at, delta] = steps[next++] ?? [end, 0]
        area += level * (at - cursor)
        cursor = at
        level += delta
        peak = Math.max(peak, level)
      }
      area += level * (end - cursor)
      const covered = end - start
      return { peak, avg: round2(covered > 0 ? area / covered : level) }
    })
    return perBucket
  }
  const points = Object.fromEntries(TREND_SERIES_KEYS.map((count) => [count, perBucketOf(changes[count])])) as Record<
    TrendSeriesKey,
    { peak: number; avg: number }[]
  >
  const startablePoints = perBucketOf(startable)

  const shipped = starts.map(() => 0)
  for (const close of options.closes ?? []) {
    const at = close.getTime()
    if (at < origin || at > nowMs) continue
    const i = Math.min(starts.length - 1, Math.floor((at - origin) / size))
    shipped[i] = (shipped[i] ?? 0) + 1
  }

  return {
    at: now.toISOString(),
    window,
    bucket,
    buckets: starts.map((start, i) => ({
      at: new Date(start).toISOString(),
      running: points.running[i] ?? { peak: 0, avg: 0 },
      notStarted: points.notStarted[i] ?? { peak: 0, avg: 0 },
      checking: points.checking[i] ?? { peak: 0, avg: 0 },
      inWork: points.inWork[i] ?? { peak: 0, avg: 0 },
      waiting: points.waiting[i] ?? { peak: 0, avg: 0 },
      withLead: points.withLead[i] ?? { peak: 0, avg: 0 },
      startable: startablePoints[i] ?? { peak: 0, avg: 0 },
      shipped: shipped[i] ?? 0,
    })),
  }
}

/** Every stretch of an Issue in an open state that reaches into `origin` to `now`, with its repo: the trend and the now read count from it. */
export async function readStateIntervals(
  sql: SQL,
  { now, origin }: { now: Date; origin: Date },
): Promise<z.infer<typeof Row>[]> {
  // an Issue closed before the window has no open state in it, so its events are never read: per Issue, not one scan of all
  const rows: unknown[] = await sql`
    SELECT e.to_state AS state, e.at AS "from", e.next_at AS "to", i.repo
    FROM factory.issues i
    CROSS JOIN LATERAL (
      SELECT x.to_state, x.at, lead(x.at) OVER (ORDER BY x.version) AS next_at
      FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.at <= ${now}::timestamptz
    ) e
    WHERE (i.state <> 'closed' OR i.closed_at IS NULL OR i.closed_at > ${origin}::timestamptz)
      AND e.to_state = ANY(${sql.array([...OPEN_ISSUE_STATES], 'TEXT')})
      AND (e.next_at IS NULL OR e.next_at > ${origin}::timestamptz)`
  return rows.map((raw) => Row.parse(raw))
}

/**
 * The flow trend of the last `window` in `bucket`s, from the applied events of every Issue: the state an Issue was in
 * at any instant is the `to_state` of its latest applied event at or before it. Read-only SQL, counts only.
 */
export async function readFlowTrend(
  sql: SQL,
  options: { now: Date; window: FlowTrendSeries['window']; bucket: FlowTrendSeries['bucket'] },
): Promise<FlowTrendSeries> {
  const { now, window, bucket } = options
  const origin = new Date(bucketStarts(now, window, bucket)[0] ?? now.getTime())
  const [rows, closed, drains] = await Promise.all([
    readStateIntervals(sql, { now, origin }),
    // the close of every Issue that ended done or healed inside the window, as the flow read counts what shipped
    sql`
    SELECT c.at
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.at FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' AND x.to_state = 'closed'
      ORDER BY x.version DESC LIMIT 1
    ) c ON true
    WHERE i.state = 'closed' AND i.outcome IN ('done', 'healed')
      AND c.at >= ${origin}::timestamptz AND c.at <= ${now}::timestamptz` as Promise<unknown[]>,
    // the drains in force now, the whole queue's under '': the rule the runway and the roadmap read (a lapsed one holds nothing)
    readDrains(sql, now),
  ])
  const drained = (repo: string): boolean => drains.has(WHOLE_QUEUE) || drains.has(repo)
  return trendOf(
    rows.map(({ repo, ...row }) => ({ ...row, held: drained(repo) })),
    { ...options, closes: closed.map((raw) => Close.parse(raw).at) },
  )
}
