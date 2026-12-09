import { ChartCard, Lines } from 'basalt-ui/charts'
import { format } from '@/lib/format'
import tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { DegradedBlock } from './degraded'
import { blockTitle, type BlockOf, type LineRow, lineRows } from '@/lib/view'

/** One slot of the Console's series file per line, in the order the spec lists them. */
const COLORS = Object.values(tokens.series.console)

const day = (x: string | number | Date): string =>
  x instanceof Date ? format.date(x, 'day', { timeZone: 'UTC' }) : String(x)

/** Up to six series over one axis, as basalt-ui `Lines` in a chart card. */
export function LinesBlock({ block }: { block: BlockOf<'Lines'> }) {
  const series = block.series
  if (!series) return <DegradedBlock block={block} />
  const rows = lineRows(series)
  const title = blockTitle(block.title, 'Over time')
  return (
    <ChartCard
      title={title}
      chart={(box) => (
        <Lines
          height={box.height}
          label={title}
          data={rows}
          table
          x={{ value: (row: LineRow) => row.x, format: day }}
          series={series.map((line, n) => ({
            mark: 'line' as const,
            key: `s${n}`,
            label: line.label,
            color: COLORS[n % COLORS.length] ?? SERIES.first,
            y: (row: LineRow) => row[`s${n}`] ?? null,
          }))}
        />
      )}
    />
  )
}
