import { useControl } from 'basalt-ui'
import { CartesianChart, ChartCard } from 'basalt-ui/charts'
import { filterSlot, spec } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import tokens from '@/basalt.tokens'
import { bucketWords } from '@/lib/flow'
import { pulseFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { ACTIVITY_BUCKET, activityPoints, BUCKET_WORD, WINDOW_WORD, wholeTicks } from '@/lib/pulse-page'
import { useFlowTrend } from '@/queries/work'

const one = (v: number): string => format.number(v, { maximumFractionDigits: 1 })

const INFO = [
  'Bars: Issues shipped in each bucket, on the right axis. Line: leads at work, the average over the bucket, on the left axis. Each axis runs to its own top, so both fill the chart.',
  'Bars that stay high while the line drops: the leads finish fast. A line that stays high with low bars: the work is slow or stuck.',
]

/**
 * What the factory did over time: what shipped per bucket against how many leads worked. Each measure has its own axis, scaled
 * to its own top, so neither is pressed flat by the other. The window is the card's own (24 hours in 20 minutes, 7 days by the
 * hour, 30 days in 3 hours) and the address keeps it.
 */
export function Activity() {
  const [window] = useControl(pulseFilters.widget.activity.window)
  const bucket = ACTIVITY_BUCKET[window]
  const query = shotState(useFlowTrend(window, bucket))
  const points = query.data ? activityPoints(query.data) : undefined
  const shipped = points?.reduce((sum, p) => sum + p.shipped, 0) ?? null
  const perBucket = points && points.length > 0 && shipped !== null ? shipped / points.length : null
  const shippedTicks = wholeTicks(Math.max(0, ...(points ?? []).map((p) => p.shipped)))
  const leadTicks = wholeTicks(Math.max(0, ...(points ?? []).map((p) => p.running)))
  return (
    // the card is as tall as the desk's upper half: the chart takes what the head and the figure leave
    <div data-testid="pulse-activity" data-shot="pulse-activity" className="h-112 min-w-0">
      <ChartCard
        title="Activity"
        headingLevel={2}
        info={INFO}
        controls={filterSlot([spec(pulseFilters.widget.activity.window, 'Window', { as: 'segmented' })])}
        phase={query}
        figure={{
          value: shipped,
          period:
            perBucket === null
              ? `shipped in ${WINDOW_WORD[window]}`
              : `shipped in ${WINDOW_WORD[window]}, ${one(perBucket)} per ${BUCKET_WORD[bucket]}`,
        }}
        height="fill"
        chart={(box) =>
          points ? (
            <CartesianChart
              label={`Issues shipped per ${BUCKET_WORD[bucket]} and leads at work, the last ${WINDOW_WORD[window]}`}
              height={box.height}
              data={points}
              x={{ value: (p) => p.at, format: (at) => bucketWords(+at, bucket) }}
              y={{
                title: 'Leads at work',
                domain: { floor: 0, ceil: leadTicks.at(-1) ?? 1 },
                ticks: leadTicks,
              }}
              y2={{
                title: `Shipped per ${BUCKET_WORD[bucket]}`,
                domain: { floor: 0, ceil: shippedTicks.at(-1) ?? 1 },
                ticks: shippedTicks,
              }}
              naming="legend"
              series={[
                {
                  mark: 'bar',
                  key: 'shipped',
                  label: 'Shipped',
                  axis: 'right',
                  color: tokens.series.console.s3,
                  opacity: () => 0.7,
                  y: (p) => p.shipped,
                },
                {
                  mark: 'line',
                  key: 'running',
                  label: 'Leads at work',
                  color: tokens.series.console.s1,
                  weight: 'strong',
                  area: 'fade',
                  format: one,
                  y: (p) => p.running,
                },
              ]}
            />
          ) : null
        }
      />
    </div>
  )
}
