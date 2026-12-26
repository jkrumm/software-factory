import type { AccountsView } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { CartesianChart, ChartCard } from 'basalt-ui/charts'
import { alpha, BASALT } from 'basalt-ui/tokens'
import { SERIES } from '@/components/kit/series'
import { format } from '@/lib/format'
import { AHEAD_DAYS, changeWords, chartPoints } from '@/lib/subscriptions'
import tokens from '@/basalt.tokens'

const percent = (value: number) => `${Math.round(value)} %`
const day = (ms: number) => format.date(new Date(ms), 'day')

/** What is left of all accounts together: as it was, at the usual pace from now on, and between a quiet and a busy one. */
export function PoolChart({ query, now }: { query: UseQueryResult<AccountsView>; now: Date }) {
  const pool = query.data?.pool
  const points = pool ? chartPoints(pool) : []
  const end = points.at(-1)?.at ?? now
  const change = pool?.changes.find((c) => new Date(c.at) < end)
  return (
    <ChartCard
      title="Left in all"
      headingLevel={2}
      subtitle="All accounts, one week"
      phase={query}
      figure={{
        value: pool && pool.units > 0 ? percent((pool.left_now / pool.units) * 100) : '–',
        period: 'left now',
      }}
      chart={(box) =>
        pool ? (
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
                      label: changeWords(change),
                    },
                  ]
                : []
            }
            refLines={[
              {
                value: new Date(points.at(-(Math.min(pool.days.length, AHEAD_DAYS) + 1))?.at ?? now),
                axis: 'x',
                color: tokens.series.console.rule,
                label: 'now',
              },
              ...pool.expiring
                .filter((reset) => new Date(reset.at) <= end)
                .map((reset) => ({
                  value: new Date(reset.at),
                  axis: 'x' as const,
                  color: tokens.series.console.rule,
                  dashed: true,
                })),
            ]}
            series={[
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
            ]}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{query.data?.pool_reason ?? 'No forecast'}</p>
        )
      }
    />
  )
}
