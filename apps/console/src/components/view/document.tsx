import type { ResolvedBlock, ResolvedView } from '@software-factory/contract'
import { BarListBlock } from './bar-list'
import { ChainViewBlock } from './chain-view'
import { DataTableBlock } from './data-table'
import { DegradedBlock } from './degraded'
import { HeadlineBlock } from './headline'
import { HeatmapBlock } from './heatmap'
import { LinesBlock } from './lines'
import { StatRowBlock } from './stat-row'
import { TextBlock } from './text'

/** One block, drawn by the part its kind names; a block that did not resolve is the table the server sent. */
function ViewBlockView({ block, index }: { block: ResolvedBlock; index: number }) {
  if (block.status === 'degraded') return <DegradedBlock block={block} />
  switch (block.block) {
    case 'Headline':
      return <HeadlineBlock block={block} />
    case 'Text':
      return <TextBlock block={block} />
    case 'StatRow':
      return <StatRowBlock block={block} />
    case 'BarList':
      return <BarListBlock block={block} />
    case 'Lines':
      return <LinesBlock block={block} />
    case 'Heatmap':
      return <HeatmapBlock block={block} />
    case 'DataTable':
      return <DataTableBlock block={block} index={index} />
    case 'ChainView':
      return <ChainViewBlock block={block} />
    default:
      return block satisfies never
  }
}

/** A view opened: its blocks in the order the spec gives them, each with the figures the factory read. */
export function ViewDocument({ view }: { view: ResolvedView }) {
  return (
    <div data-testid="view-document" className="flex min-w-0 flex-col gap-6">
      {view.blocks.map((block, index) => (
        <ViewBlockView key={index} block={block} index={index} />
      ))}
    </div>
  )
}
