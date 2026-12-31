import { Section } from 'basalt-ui/page'
import { WorkChain } from '@/components/chain/view'
import { DegradedBlock } from './degraded'
import { blockTitle, type BlockOf } from '@/lib/view'

/** The dependency chain, whole: the Work page's own graph over the answer of `read chain`. */
export function ChainViewBlock({ block }: { block: BlockOf<'ChainView'> }) {
  if (!block.chain) return <DegradedBlock block={block} />
  return (
    <Section title={blockTitle(block.title, 'Chain')}>
      <WorkChain data={block.chain} />
    </Section>
  )
}
