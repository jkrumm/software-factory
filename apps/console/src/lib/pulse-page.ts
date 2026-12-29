// The Pulse screen's figures and words, as pure functions over the reads (`GET /v1/pulse`, `/v1/flow`,
// `/v1/flow/trend`). Nothing here fetches or draws.
import { type FlowModel, type FlowTrendSeries, type PulseState, STATE_LABELS } from '@software-factory/contract'

// -- the four states ------------------------------------------------------------------------------------------------------

export const STATE_WORD = {
  running: STATE_LABELS.atWork,
  proving: STATE_LABELS.proving,
  waiting: 'Waiting',
  ready: STATE_LABELS.canStart,
  held: STATE_LABELS.cannotYet,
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
  notStarted: STATE_LABELS.queued,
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
    const point = b[key]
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

// -- the runway's figures -----------------------------------------------------------------------------------------------------

/** The mean of the days before the last one, the last being today so far; 0 with no full day. */
export function meanOfFullDays(days: readonly { count: number }[]): number {
  const full = days.slice(0, -1)
  return full.length === 0 ? 0 : full.reduce((sum, day) => sum + day.count, 0) / full.length
}

// -- plan more ----------------------------------------------------------------------------------------------------------------
