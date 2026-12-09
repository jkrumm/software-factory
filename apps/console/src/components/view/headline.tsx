import { DegradedBlock } from './degraded'
import type { BlockOf } from '@/lib/view'

/** One sentence that cites figures: the server has filled each `{name}` from its read. */
export function HeadlineBlock({ block }: { block: BlockOf<'Headline'> }) {
  if (block.text === undefined) return <DegradedBlock block={block} />
  return <p className="text-lg font-medium text-balance">{block.text}</p>
}
