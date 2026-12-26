import type { AccountsView } from '@software-factory/contract'
import { CartesianChart, ChartCard, type Series } from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { SERIES } from '@/components/kit/series'
import { format } from '@/lib/format'
import { hhmm } from '@/lib/sealed'
import { changeWords, type ChartPoint, chartPoints } from '@/lib/subscriptions'
import tokens from '@/basalt.tokens'

const percent = (value: number) => `${Math.round(value)} %`
const day = (ms: number) => format.date(new Date(ms), 'day')

const SERIES_ALL: readonly Series<ChartPoint>[] = [
  {
    mark: 'band',
    key: 'range',
    label: 'Quiet to busy',
    color: SERIES.first,
    low: (p) => p.low,
    high: (p) => p.high,
    format: percent,
  },
  { mark: 'line', key: 'past', label: 'So far', color: SERIES.first, y: (p) => p.past, format: percent },
  {
    mark: 'line',
    key: 'usual',
    label: 'Usual pace, about',
    color: SERIES.first,
    y: (p) => p.usual,
    format: percent,
    dash: true,
    weight: 'quiet',
  },
]

/**
 * What is left of all accounts together: as it was, at the usual pace from now on, and between a quiet and a busy one. An
 * `old` reading draws no forecast: the line ends where it was read.
 */
export function PoolChart({ view, now, old }: { view: AccountsView; now: Date; old: boolean }) {
  const { pool } = view
  const points = (pool ? chartPoints(pool) : []).filter((p) => !old || p.past !== null)
  const end = points.at(-1)?.at ?? now
  const change = old ? undefined : pool?.changes.find((c) => new Date(c.at) < end)
  return (
    <ChartCard
      title="Left in all"
      headingLevel={2}
      subtitle={
        old ? `Not known after ${hhmm(end)}` : change ? `Shaded: ${changeWords(change)}` : 'All accounts, one week'
      }
      empty={pool ? null : { cause: view.pool_reason ?? 'No forecast' }}
      figure={{
        value: pool && pool.units > 0 ? percent((pool.left_now / pool.units) * 100) : '–',
        period: old ? `left at ${hhmm(end)}` : 'left now',
      }}
      chart={(box) => (
        <CartesianChart
          label="What is left in all accounts together"
          height={box.height}
          naming="legend"
          data={points}
          x={{ value: (p) => p.at, format: (at) => day(new Date(at).getTime()) }}
          y={{ domain: [0, 100], format: percent }}
          zones={
            change
              ? [
                  {
                    axis: 'x',
                    from: new Date(change.at),
                    to: end,
                    fill: alpha(BASALT.brand, 0.08),
                  },
                ]
              : []
          }
          refLines={[
            {
              value: points.findLast((p) => p.past !== null)?.at ?? now,
              axis: 'x',
              color: tokens.series.console.rule,
              label: old ? hhmm(end) : 'now',
            },
            ...(pool?.expiring ?? [])
              .filter((reset) => new Date(reset.at) <= end)
              .map((reset) => ({
                value: new Date(reset.at),
                axis: 'x' as const,
                color: tokens.series.console.rule,
              })),
          ]}
          series={SERIES_ALL.filter((line) => !old || line.key === 'past')}
        />
      )}
    />
  )
}
