import { createFormat } from 'basalt-ui'
import { Lines, type LinesProps, type SeriesColor } from 'basalt-ui/charts'
import { SERIES } from './series'
import { isolatedOrLast, timeCeiling } from './time-series'

export interface TimeSeries<D> {
  key: string
  /** Names the series in the tooltip, the legend and the table. */
  name: string
  color: SeriesColor
  /** A datum's reading; `null` is a gap, never drawn as zero. */
  value: (datum: D) => number | null
  /** A fade under the line. */
  area?: boolean
}

type Passed<D> = Pick<LinesProps<D>, 'axes' | 'naming' | 'height' | 'focus' | 'cursor'>

export interface TimeChartProps<D> extends Passed<D> {
  /** What the chart shows ("Load"), for the accessible name. */
  name: string
  /** Ascending in time. */
  data: readonly D[]
  /** Epoch ms of a datum. */
  at: (datum: D) => number
  series: TimeSeries<D>[]
  /** A ceiling or target as a dashed line; left off when it is far above the data. */
  reference?: number
  format: (value: number) => string
  /** The y values to label, for a scale of named levels. */
  ticks?: number[]
  /** How a reading's time is worded in the tooltip and on the axis; default the clock time, for a chart that spans days. */
  timeLabel?: (ms: number) => string
}

const format24h = createFormat({ locale: 'en-GB', timeZone: 'host' })
const clock = (ms: number): string => format24h.time(ms)

/**
 * Readings over time as basalt-ui `Lines`, with what every Console time chart shares: an axis from zero, a reference
 * line that never flattens the data, a dot on the latest reading and on one between two gaps.
 */
export function TimeChart<D>({
  name,
  data,
  at,
  series,
  reference,
  format,
  ticks,
  timeLabel = clock,
  naming,
  ...passed
}: TimeChartProps<D>) {
  const { ceiling, line } = timeCeiling(
    series.flatMap((s) => data.map(s.value)),
    reference,
  )
  const first = data[0]
  const last = data.at(-1)
  const hours = first && last ? Math.max(1, Math.round((at(last) - at(first)) / 3_600_000)) : 0
  const word = (x: string | number | Date) => timeLabel(new Date(x).getTime())
  return (
    <Lines
      {...passed}
      // one series is named by the chart's title: no legend and no label at the line's end
      naming={series.length > 1 ? naming : 'legend'}
      label={`${name}, last ${hours} h`}
      data={data}
      table
      x={{ value: (d) => new Date(at(d)), format: word }}
      y={{ domain: [0, ceiling], format, ticks }}
      refLines={line === undefined ? [] : [{ value: line, color: SERIES.faint, dashed: true }]}
      series={series.map((s) => {
        const marked = new Set(isolatedOrLast(data.map(s.value)).map((i) => data[i]))
        return {
          mark: 'line',
          key: s.key,
          label: s.name,
          legend: series.length > 1 ? undefined : false,
          color: s.color,
          y: s.value,
          format,
          area: s.area ? 'fade' : undefined,
          getMarker: (d: D) => (marked.has(d) ? {} : null),
        }
      })}
    />
  )
}
