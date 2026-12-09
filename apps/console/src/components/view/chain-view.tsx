import { Section } from 'basalt-ui/page'
import { WorkChain } from '@/components/chain/view'
import type { WorkState } from '@/lib/work'
import { DegradedBlock } from './degraded'
import { blockTitle, type BlockOf } from '@/lib/view'

/** A view has no Work list beside it: a node is worded by what the chain itself says. */
const NO_STATES: ReadonlyMap<string, WorkState> = new Map()

/** The dependency chain, whole: the Work page's own graph over the answer of `read chain`. */
export function ChainViewBlock({ block }: { block: BlockOf<'ChainView'> }) {
  if (!block.chain) return <DegradedBlock block={block} />
  return (
    <Section title={blockTitle(block.title, 'Chain')}>
      <WorkChain data={block.chain} filters={{}} states={NO_STATES} />
    </Section>
  )
}
