import { createFormat, useControl } from 'basalt-ui'
import { frameTabs } from 'basalt-ui/cards'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { filterSlot, spec } from 'basalt-ui/controls'
import { SERIES } from '@/components/kit/series'
import { TimeChart } from '@/components/kit/time-chart'
import { bucketWords } from '@/lib/flow'
import { capacityFilters } from '@/lib/filters'
import { countPoints, SERIES_WORD, shippedPoints } from '@/lib/pulse-page'
import { useFlow, useFlowTrend } from '@/queries/work'

const figure = createFormat({ locale: 'en-GB' })
const whole = (value: number): string => figure.number(value, { maximumFractionDigits: 1 })

/**
 * The queue over time, behind Capacity's fold. Running, waiting and not started draw the peak and the average of that
 * count per bucket, shipped draws what closed done per hour or per day. The window is the card's own, 30 days at most,
 * and the address keeps both choices.
 */
export default function QueueChart() {
  const query = useFlow()
  const flow = query.data
  const [series] = useControl(capacityFilters.field.series)
  const [window] = useControl(capacityFilters.widget.trend.window)
  const bucket = window === '30d' ? 'day' : 'hour'
  const trend = useFlowTrend(window, bucket)
  const count = series === 'shipped' ? null : series
  const counts = count && trend.data ? countPoints(trend.data, count) : []
  const shipped = flow ? shippedPoints(flow, window) : []
  const per = bucket === 'day' ? 'day' : 'hour'
  return (
    <div data-testid="flow-trend" className="min-w-0">
      <ChartCard
        title={`${SERIES_WORD[series]} over time`}
        headingLevel={3}
        subtitle={
          count
            ? `the most at any instant of ${bucket === 'day' ? 'a day' : 'an hour'} and the average over it`
            : `closed done per ${per}`
        }
        tabs={frameTabs(spec(capacityFilters.field.series, 'Series'))}
        controls={filterSlot([spec(capacityFilters.widget.trend.window, 'Window', { as: 'segmented' })])}
        phase={count ? trend : query}
        figure={{
          value: count
            ? Math.max(0, ...counts.map((point) => point.peak))
            : shipped.reduce((total, point) => total + point.shipped, 0),
          period: count ? `peak ${SERIES_WORD[series].toLowerCase()} in the window` : 'closed done in the window',
        }}
        height="short"
        chart={(box) =>
          count ? (
            <TimeChart
              name={`${SERIES_WORD[series]} Issues`}
              height={box.height}
              naming="legend"
              data={counts}
              at={(point) => point.at}
              timeLabel={(ms) => bucketWords(ms, bucket)}
              series={[
                { key: 'avg', name: 'Average', color: SERIES.quiet, value: (point) => point.avg, area: true },
                { key: 'peak', name: 'Peak', color: SERIES.first, value: (point) => point.peak },
              ]}
              format={whole}
            />
          ) : (
            <Bars
              label={`Issues closed done per ${per}`}
              height={box.height}
              data={shipped}
              x={{ value: (point) => new Date(point.at) }}
              series={[
                { mark: 'bar', key: 'shipped', label: 'Closed done', color: SERIES.first, y: (point) => point.shipped },
              ]}
            />
          )
        }
      />
    </div>
  )
}
