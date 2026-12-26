import type { AccountsView } from '@software-factory/contract'
import { CartesianChart, type Series } from 'basalt-ui/charts'
import { useSizeClass } from 'basalt-ui/page'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { SERIES } from '@/components/kit/series'
import { format } from '@/lib/format'
import { hhmm } from '@/lib/sealed'
import { changeWords, type ChartPoint, chartPoints, leftLabel } from '@/lib/subscriptions'
import tokens from '@/basalt.tokens'

const percent = (value: number) => `${Math.round(value)} %`
const day = (ms: number) => format.date(new Date(ms), 'day')

const seriesOf = (accounts: number): readonly Series<ChartPoint>[] => [
  { mark: 'line', key: 'past', label: leftLabel(accounts), color: SERIES.ink, y: (p) => p.past, format: percent },
  {
    mark: 'line',
    key: 'usual',
    label: 'At your usual pace',
    color: SERIES.ink,
    y: (p) => p.usual,
    format: percent,
    dash: true,
    weight: 'quiet',
  },
  {
    mark: 'band',
    key: 'range',
    label: 'Quiet to busy',
    color: SERIES.idle,
    low: (p) => p.low,
    high: (p) => p.high,
    format: percent,
  },
]

/**
 * What is left of all accounts together: as it was, at the usual pace from now on, and between a quiet and a busy one. An
 * `old` reading draws no forecast: the line ends where it was read. With no forecast the heading says why, and there is
 * nothing to draw.
 */
export function PoolChart({ view, now, old }: { view: AccountsView; now: Date; old: boolean }) {
  const { pool } = view
  // the shade of a phone is narrower than the words, and a caption that does not fit is left out
  const narrow = useSizeClass() === 'compact'
  if (!pool) return null
  const points = chartPoints(pool).filter((p) => !old || p.past !== null)
  const end = points.at(-1)?.at ?? now
  const change = old ? undefined : pool.changes.find((c) => new Date(c.at) < end)
  return (
    <div className="grid min-w-0 gap-1">
      {old ? <p className="text-sm text-muted-foreground">Not known after {hhmm(end)}</p> : null}
      <CartesianChart
        label="What is left in all accounts together"
        height={240}
        naming="legend"
        data={points}
        x={{ value: (p) => p.at, format: (at) => day(new Date(at).getTime()) }}
        y={{ domain: [0, 100], ticks: [0, 50, 100], format: percent }}
        zones={
          change
            ? [
                {
                  axis: 'x',
                  from: new Date(change.at),
                  to: end,
                  fill: alpha(BASALT.inkMuted, 0.08),
                  label: narrow && change.factor === 1 ? 'In full' : changeWords(change),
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
        ]}
        series={seriesOf(pool.accounts).filter((line) => !old || line.key === 'past')}
      />
    </div>
  )
}
