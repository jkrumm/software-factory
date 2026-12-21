import { useControl } from 'basalt-ui'
import { CartesianChart, ChartCard } from 'basalt-ui/charts'
import { filterSlot, spec } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { bucketWords } from '@/lib/flow'
import { pulseFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { ACTIVITY_BUCKET, activityPoints, BUCKET_WORD, WINDOW_WORD, wholeTicks } from '@/lib/pulse-page'
import { useFlowTrend } from '@/queries/work'

const one = (v: number): string => format.number(v, { maximumFractionDigits: 1 })

const INFO = [
  'Bars: Issues shipped in each bucket, on the right axis. Lines: leads at work and Issues filed but not started, each the average over the bucket, on the left axis.',
  'When the queue line falls to zero while the bars stay high, the factory is out of planned work: plan more.',
]

/**
 * What the factory did over time in one chart: what shipped per bucket against how many leads worked and how much waited to
 * start. The window is the card's own (24 hours in 20 minutes, 7 days by the hour, 30 days in 3 hours) and the address keeps it.
 */
export function Activity() {
  const [window] = useControl(pulseFilters.widget.activity.window)
  const bucket = ACTIVITY_BUCKET[window]
  const query = shotState(useFlowTrend(window, bucket))
  const points = query.data ? activityPoints(query.data) : undefined
  const shipped = points?.reduce((sum, p) => sum + p.shipped, 0) ?? null
  const shippedTicks = wholeTicks(Math.max(0, ...(points ?? []).map((p) => p.shipped)))
  return (
    // the card is as tall as a third of the desk: the chart takes what the head, the figure and the legend leave
    <div data-testid="pulse-activity" data-shot="pulse-activity" className="h-96 min-w-0">
      <ChartCard
        title="Activity"
        headingLevel={2}
        info={INFO}
        controls={filterSlot([spec(pulseFilters.widget.activity.window, 'Window', { as: 'segmented' })])}
        phase={query}
        figure={{ value: shipped, period: `shipped in ${WINDOW_WORD[window]}` }}
        height="fill"
        chart={(box) =>
          points ? (
            <CartesianChart
              label={`Issues shipped per ${BUCKET_WORD[bucket]}, leads at work and Issues not started, the last ${WINDOW_WORD[window]}`}
              height={box.height}
              data={points}
              x={{ value: (p) => p.at, format: (at) => bucketWords(+at, bucket) }}
              y={{ title: 'Leads and Issues not started', domain: { floor: 0 } }}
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
                  color: SERIES.quiet,
                  y: (p) => p.shipped,
                },
                {
                  mark: 'line',
                  key: 'running',
                  label: 'Leads at work',
                  color: tokens.series.console.s1,
                  weight: 'strong',
                  format: one,
                  y: (p) => p.running,
                },
                {
                  mark: 'line',
                  key: 'notStarted',
                  label: 'Not started',
                  color: tokens.series.console.s4,
                  format: one,
                  y: (p) => p.notStarted,
                },
              ]}
            />
          ) : null
        }
      />
    </div>
  )
}
