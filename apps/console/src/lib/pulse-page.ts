// The Pulse screen's figures and words, as pure functions over the reads (`GET /v1/pulse`, `/v1/flow`,
// `/v1/flow/trend`). Nothing here fetches or draws.
import { type FlowModel, type FlowTrendSeries, type PulseState } from '@software-factory/contract'

// -- the four states ------------------------------------------------------------------------------------------------------

export const STATE_WORD = {
  running: 'Running',
  waiting: 'Waiting',
  ready: 'Ready',
  held: 'Held',
} as const satisfies Record<PulseState, string>

// -- ages ------------------------------------------------------------------------------------------------------------------

/** How long since, short: "12 d", "5 h", "20 min". */
export function ageShort(since: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(since))
  if (ms >= 2 * 86_400_000) return `${Math.floor(ms / 86_400_000)} d`
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)} h`
  return `${Math.floor(ms / 60_000)} min`
}

// -- the time chart ---------------------------------------------------------------------------------------------------------

export const CHART_SERIES = ['shipped', 'running', 'waiting', 'notStarted'] as const
export type ChartSeries = (typeof CHART_SERIES)[number]
export const CHART_WINDOWS = ['24h', '7d', '30d'] as const
export type ChartWindow = (typeof CHART_WINDOWS)[number]

export const SERIES_WORD = {
  shipped: 'Shipped',
  running: 'Running',
  waiting: 'Waiting',
  notStarted: 'Not started',
} as const satisfies Record<ChartSeries, string>

export const WINDOW_WORD = { '24h': '24 h', '7d': '7 d', '30d': '30 d' } as const satisfies Record<ChartWindow, string>

export interface CountPoint {
  at: number
  peak: number
  avg: number
}

/** The peak and the average per bucket of one count. */
export const countPoints = (series: FlowTrendSeries, key: Exclude<ChartSeries, 'shipped'>): CountPoint[] =>
  series.buckets.map((b) => {
    // the Pulse's Running holds the watch too: the trend's `running` is the leads in a turn alone
    const point = b[key === 'running' ? 'withLead' : key]
    return { at: Date.parse(b.at), peak: point.peak, avg: point.avg }
  })

export interface ShippedPoint {
  at: number
  shipped: number
}

const HOUR_MS = 3_600_000

/** Closed done or healed per hour (24 h, 7 d) or per day (30 d), from the flow read's rolling windows ending at its `at`. */
export function shippedPoints(flow: Pick<FlowModel, 'trend' | 'at'>, window: ChartWindow): ShippedPoint[] {
  const size = window === '30d' ? 24 * HOUR_MS : HOUR_MS
  const values =
    window === '30d'
      ? flow.trend.shippedDaily30
      : window === '24h'
        ? flow.trend.shippedHourly.slice(-24)
        : flow.trend.shippedHourly
  const end = Date.parse(flow.at)
  return values.map((shipped, i) => ({ at: end - (values.length - i) * size, shipped }))
}

// -- the activity chart -------------------------------------------------------------------------------------------------------

/** The bucket the Pulse's activity chart reads a window by: a day's shape in 20 minutes, a week by the hour, a month in 3 hours. */
export const ACTIVITY_BUCKET = { '24h': '20m', '7d': 'hour', '30d': '3h' } as const satisfies Record<
  ChartWindow,
  FlowTrendSeries['bucket']
>

/** A bucket in words, for an axis title or a tooltip: "per 20 min". */
export const BUCKET_WORD = { '20m': '20 min', hour: 'hour', '3h': '3 h', day: 'day' } as const satisfies Record<
  FlowTrendSeries['bucket'],
  string
>

export interface ActivityPoint {
  at: Date
  /** leads at work on average over the bucket, the watch included: the Pulse's Running */
  running: number
  /** Issues filed and not started, on average over the bucket */
  notStarted: number
  /** Issues closed done or healed in the bucket */
  shipped: number
}

/** One point per bucket of the trend: the two counts' averages and what shipped in it. */
export const activityPoints = (series: FlowTrendSeries): ActivityPoint[] =>
  series.buckets.map((b) => ({
    at: new Date(b.at),
    running: b.withLead.avg,
    notStarted: b.notStarted.avg,
    shipped: b.shipped,
  }))

/** Whole-number ticks from 0 to at least `most`, at most five, so a count is never read as a fraction: 0, 1 or 0, 5, 10, 15, 20. */
export function wholeTicks(most: number): number[] {
  const step = Math.max(1, Math.ceil(Math.max(1, most) / 4))
  const top = Math.max(step, Math.ceil(Math.max(1, most) / step) * step)
  return Array.from({ length: top / step + 1 }, (_, i) => i * step)
}

// -- the status strip ---------------------------------------------------------------------------------------------------------

/**
 * A figure against its base in percent, signed and rounded: "+24 %", "-8 %"; null where the base is zero. The base of
 * Shipped in 24 h is the mean of the full days before today.
 */
export function percentAgainst(value: number, base: number): string | null {
  if (base <= 0) return null
  const change = Math.round(((value - base) / base) * 100)
  return `${change > 0 ? '+' : change < 0 ? '−' : '±'}${Math.abs(change)} %`
}

/** The mean of the days before the last one, the last being today so far; 0 with no full day. */
export function meanOfFullDays(days: readonly { count: number }[]): number {
  const full = days.slice(0, -1)
  return full.length === 0 ? 0 : full.reduce((sum, day) => sum + day.count, 0) / full.length
}

// -- plan more ----------------------------------------------------------------------------------------------------------------

/** The products named before "and N more". */
const PLAN_NAMED = 3

/**
 * The line that asks him to plan: the products with nothing ready or behind other work (what runs now ends soon), the busiest in 7 days first, as they are the likeliest to
 * want the next plan, and how a plan is started. When the queue runs dry is the strip's figure and is not said again.
 */
export function planMoreWords(products: readonly { product: string; supply: number; shipped7d: number }[]): string {
  const empty = products.filter((p) => p.supply === 0).toSorted((a, b) => b.shipped7d - a.shipped7d)
  const named = empty.slice(0, PLAN_NAMED).map((p) => p.product)
  const rest = empty.length - named.length
  const list = rest > 0 ? `${named.join(', ')} and ${rest} more` : named.join(', ').replace(/, ([^,]*)$/, ' and $1')
  const what =
    named.length === 0
      ? 'The filed work lasts under a day.'
      : `Nothing is ready to start for the products ${list}, the busiest this week first.`
  return `${what} Start a planning session with /plan and the product's name.`
}
