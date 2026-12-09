import { StatCell, StatGroup } from 'basalt-ui/cards'
import { DegradedBlock } from './degraded'
import { scalarText, type BlockOf } from '@/lib/view'

/** Up to eight labelled figures side by side: figures with no base, so tiles. */
export function StatRowBlock({ block }: { block: BlockOf<'StatRow'> }) {
  const stats = block.stats
  if (!stats) return <DegradedBlock block={block} />
  return (
    <StatGroup variant="tiles" label="Figures">
      {stats.map((stat) => (
        <StatCell
          key={stat.label}
          title={stat.label}
          value={typeof stat.value === 'number' ? stat.value : scalarText(stat.value)}
          {...(stat.unit ? { unit: stat.unit } : {})}
        />
      ))}
    </StatGroup>
  )
}
