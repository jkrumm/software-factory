// The Pulse screen's figures and words, as pure functions over the reads (`GET /v1/pulse`, `/v1/flow`, `/v1/machines`,
// `/v1/accounts`, `/v1/flow/trend`). Nothing here fetches or draws.
import {
  type FlowModel,
  type FlowTrendSeries,
  type NeedsModel,
  type PlanRoadmapModel,
  type PulseState,
  type SinceModel,
} from '@software-factory/contract'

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

// -- the line of counts -------------------------------------------------------------------------------------------------------

export interface PulseCount {
  id: 'waits' | 'read' | 'shipped' | 'paused'
  value: number
  words: string
  /** where the count is looked at; null for a figure with no page of its own */
  to: '/needs-you' | '/reading' | null
}

/**
 * The line above the roadmap, in the order waits, read, shipped, paused. A count appears once its read is in, so none shows
 * a zero before it is known; the paused figure only when some endeavour is paused. The figures are the pages' own: Needs
 * you's `counts.yours`, Reading's unread For you rows, the shipped count of `GET /v1/since` (which moves no marker).
 */
export function pulseCounts(input: {
  needs?: Pick<NeedsModel, 'counts'> | undefined
  toRead?: readonly unknown[] | undefined
  since?: Pick<SinceModel, 'categories'> | undefined
  plans?: Pick<PlanRoadmapModel, 'entries'> | undefined
}): PulseCount[] {
  const { needs, toRead, since, plans } = input
  const paused = plans ? plans.entries.filter((entry) => entry.state === 'paused').length : 0
  return [
    ...(needs
      ? [
          {
            id: 'waits',
            value: needs.counts.yours,
            words: needs.counts.yours === 1 ? 'waits on you' : 'wait on you',
            to: '/needs-you',
          } as const,
        ]
      : []),
    ...(toRead ? [{ id: 'read', value: toRead.length, words: 'to read', to: '/reading' } as const] : []),
    ...(since
      ? [
          {
            id: 'shipped',
            value: since.categories.shipped.count,
            words: 'shipped since your last visit',
            to: null,
          } as const,
        ]
      : []),
    ...(paused > 0
      ? [
          {
            id: 'paused',
            value: paused,
            words: paused === 1 ? 'endeavour paused' : 'endeavours paused',
            to: null,
          } as const,
        ]
      : []),
  ]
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
