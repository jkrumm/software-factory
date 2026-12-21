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
  'Left axis, Issues: the bars are what shipped in each bucket, the blue line the leads at work, its average over the bucket. Right axis: Not started, the filed Issues no lead has taken yet, a drained project left out.',
  'A planning session lifts Not started; how fast it falls back is how fast the leads work it off. Near zero while the bars stay high: the factory is running out of planned work.',
]

/**
 * What the factory did over time: what shipped per bucket and how many leads worked, on one axis of Issues, against how much
 * filed work was up next, on its own axis. The window is the card's own (24 hours by the hour, 7 days in 3 hours, 30 days by the
 * day) and the address keeps it.
 */
export function Activity() {
  const [window] = useControl(pulseFilters.widget.activity.window)
  const bucket = ACTIVITY_BUCKET[window]
  const query = shotState(useFlowTrend(window, bucket))
  const points = query.data ? activityPoints(query.data) : undefined
  const shipped = points?.reduce((sum, p) => sum + p.shipped, 0) ?? null
  const perBucket = points && points.length > 0 && shipped !== null ? shipped / points.length : null
  const issueTicks = wholeTicks(Math.max(0, ...(points ?? []).flatMap((p) => [p.shipped, p.running])))
  const nextTicks = wholeTicks(Math.max(0, ...(points ?? []).map((p) => p.startable)))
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
              label={`Issues shipped per ${BUCKET_WORD[bucket]}, leads at work and the Issues not started, the last ${WINDOW_WORD[window]}`}
              height={box.height}
              data={points}
              x={{ value: (p) => p.at, format: (at) => bucketWords(+at, bucket) }}
              y={{ title: 'Issues', domain: { floor: 0, ceil: issueTicks.at(-1) ?? 1 }, ticks: issueTicks }}
              y2={{ title: 'Not started', domain: { floor: 0, ceil: nextTicks.at(-1) ?? 1 }, ticks: nextTicks }}
              naming="legend"
              series={[
                {
                  mark: 'bar',
                  key: 'shipped',
                  label: `Shipped per ${BUCKET_WORD[bucket]}`,
                  color: SERIES.quiet,
                  // the bars are the ground the two lines read against: half strength keeps both lines legible over them
                  opacity: () => 0.45,
                  y: (p) => p.shipped,
                },
                {
                  mark: 'line',
                  key: 'running',
                  label: 'Leads at work',
                  color: tokens.series.console.s1,
                  format: one,
                  y: (p) => p.running,
                },
                {
                  mark: 'line',
                  key: 'startable',
                  label: 'Not started',
                  axis: 'right',
                  color: tokens.series.console.s4,
                  format: one,
                  y: (p) => p.startable,
                },
              ]}
            />
          ) : null
        }
      />
    </div>
  )
}
