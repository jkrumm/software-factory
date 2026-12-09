import { BarList } from 'basalt-ui/cards'
import { DegradedBlock } from './degraded'
import { blockTitle, scalarText, withUnit, type BlockOf } from '@/lib/view'

/** A ranked list on one scale: the server sends the rows in the order the read gave them. */
export function BarListBlock({ block }: { block: BlockOf<'BarList'> }) {
  const rows = block.rows
  if (!rows) return <DegradedBlock block={block} />
  return (
    <BarList
      title={blockTitle(block.title, 'Ranking')}
      items={rows.map((row) => ({ label: scalarText(row.label), value: row.value }))}
      format={(value) => withUnit(value, block.unit)}
      bodyRows={Math.min(Math.max(rows.length, 1), 10)}
    />
  )
}
