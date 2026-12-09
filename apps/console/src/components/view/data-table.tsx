import { DegradedBlock } from './degraded'
import { RowsTable } from './rows-table'
import { blockTitle, type BlockOf } from '@/lib/view'

/** The rows of a read with the columns the spec names. */
export function DataTableBlock({ block, index }: { block: BlockOf<'DataTable'>; index: number }) {
  if (!block.columns || !block.rows) return <DegradedBlock block={block} />
  return (
    <RowsTable
      id={`view-table-${index}`}
      title={blockTitle(block.title, 'Table')}
      columns={block.columns}
      rows={block.rows}
    />
  )
}
