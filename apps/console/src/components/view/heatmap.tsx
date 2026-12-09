import { ChartCard, Heatmap } from 'basalt-ui/charts'
import { SERIES } from '@/components/kit/series'
import { DegradedBlock } from './degraded'
import { blockTitle, type BlockOf, distinct, scalarText } from '@/lib/view'

type Cell = NonNullable<BlockOf<'Heatmap'>['cells']>[number]

const column = (cell: Cell): string => scalarText(cell.x)
const row = (cell: Cell): string => scalarText(cell.y)
const intensity = (cell: Cell): number => cell.value

/** Two ordered categories crossed, each cell's intensity one number on a single scale. */
export function HeatmapBlock({ block }: { block: BlockOf<'Heatmap'> }) {
  const cells = block.cells
  if (!cells) return <DegradedBlock block={block} />
  const title = blockTitle(block.title, 'Grid')
  return (
    <ChartCard
      title={title}
      chart={(box) => (
        <Heatmap
          height={box.height}
          label={title}
          data={cells}
          x={{ value: column, order: distinct(cells.map((cell) => cell.x)) }}
          y={{ value: row, order: distinct(cells.map((cell) => cell.y)) }}
          value={intensity}
          color={SERIES.first}
        />
      )}
    />
  )
}
