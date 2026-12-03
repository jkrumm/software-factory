import type { ThroughputModel } from '@software-factory/contract'
import { ChartCard, type SeriesColor } from 'basalt-ui/charts'
import { TimeChart } from '@/components/kit/time-chart'

type Point = ThroughputModel['host']['timeline']['points'][number]

export interface HostChartProps {
  /** The card's title and the chart's name. */
  name: string
  /** What the one series is called in the tooltip. */
  label: string
  color: SeriesColor
  points: readonly Point[]
  value: (point: Point) => number | null
  format: (value: number) => string
  ticks?: number[]
  reference?: number
}

/** One host reading of the Throughput window as a card. Its own module: the chart code loads when the fold first opens. */
export default function HostChart({ name, label, color, points, value, format, ticks, reference }: HostChartProps) {
  return (
    <ChartCard
      title={name}
      height="short"
      chart={(box) => (
        <TimeChart
          name={name}
          height={box.height}
          data={points}
          at={(point) => Date.parse(point.at)}
          series={[{ key: 'value', name: label, color, value, area: true }]}
          format={format}
          ticks={ticks}
          reference={reference}
        />
      )}
    />
  )
}
