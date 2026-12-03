import { REASON_COUNTS, type ReasonCount } from '@software-factory/contract'
import { createFormat } from 'basalt-ui'
import { ChartCard } from 'basalt-ui/charts'
import { filterSlot, spec } from 'basalt-ui/controls'
import { useCardChoice } from '@/components/kit/card-choice'
import { SERIES } from '@/components/kit/series'
import { TimeChart } from '@/components/kit/time-chart'
import { useWindowKeys } from '@/components/shortcuts'
import { bucketWords, DEFAULT_TREND_RANGE, TREND_RANGES, type TrendRange, trendLines } from '@/lib/flow'
import { LANGUAGE } from '@/lib/language.gen'
import { useFlowTrend } from '@/lib/queries'
import { countLabel } from '@/lib/standing'

/** The word each series is defined under in `docs/language.md`; In work has none of its own yet. */
const COUNT_WORD = { notStarted: 'not started', inWork: undefined, checking: 'checking' } as const satisfies Record<
  ReasonCount,
  'not started' | 'checking' | undefined
>

const COUNT_CHOICES = REASON_COUNTS.map((key) => ({ value: key, label: countLabel(key) }))
const RANGE_CHOICES = TREND_RANGES.map((choice) => ({ value: choice.key, label: choice.label }))
/** The windows from shorter to longer: `[` and `]` step through them. */
const RANGE_KEYS = TREND_RANGES.map((choice) => choice.key)

const figure = createFormat({ locale: 'en-GB' })
const whole = (value: number): string => figure.number(value, { maximumFractionDigits: 1 })

/**
 * Issues over time: the peak and the average of one count (not started, in work or checking) in every bucket of a window,
 * from the server's applied events, so a daytime peak between two instants still shows. The count and the window are
 * chosen in the card's header; both lines are plotted from zero.
 */
export default function TrendChart() {
  const countField = useCardChoice<ReasonCount>('trend-count', 'inWork', COUNT_CHOICES)
  const rangeField = useCardChoice<TrendRange['key']>('trend-window', DEFAULT_TREND_RANGE.key, RANGE_CHOICES)
  const [count] = countField.useValue()
  const [rangeKey, setRangeKey] = rangeField.useValue()
  useWindowKeys(RANGE_KEYS, rangeKey, setRangeKey)
  const range = TREND_RANGES.find((choice) => choice.key === rangeKey) ?? DEFAULT_TREND_RANGE
  const query = useFlowTrend(range.window, range.bucket)
  const lines = query.data ? trendLines(query.data, count) : null
  const points = lines ? lines.times.map((at, i) => ({ at, peak: lines.peak[i] ?? 0, avg: lines.avg[i] ?? 0 })) : []
  const word = COUNT_WORD[count]
  return (
    <div data-testid="flow-trend" className="min-w-0 pb-4">
      <ChartCard
        title="Issues over time"
        info={word ? LANGUAGE[word] : undefined}
        subtitle={
          range.bucket === 'hour'
            ? 'Issues, never sessions: the most at any instant of an hour and the average over it'
            : 'Issues, never sessions: the most at any instant of a day (UTC) and the average over it'
        }
        controls={filterSlot([
          spec(countField, 'Count', { as: 'segmented' }),
          spec(rangeField, 'Window', { as: 'segmented' }),
        ])}
        phase={query}
        figure={{
          value: lines ? Math.max(0, ...lines.peak) : null,
          period: `peak ${countLabel(count).toLowerCase()} in the window`,
        }}
        height="short"
        chart={(box) => (
          <TimeChart
            name={`${countLabel(count)} Issues`}
            height={box.height}
            naming="legend"
            data={points}
            at={(point) => point.at}
            timeLabel={(ms) => bucketWords(ms, range.bucket)}
            series={[
              { key: 'avg', name: 'Average', color: SERIES.quiet, value: (point) => point.avg, area: true },
              { key: 'peak', name: 'Peak', color: SERIES.first, value: (point) => point.peak },
            ]}
            format={whole}
          />
        )}
      />
    </div>
  )
}
