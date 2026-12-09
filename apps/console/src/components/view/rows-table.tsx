import type { ViewScalar } from '@software-factory/contract'
import { Section } from 'basalt-ui/page'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { type TableRow, tableOf } from '@/lib/view'

const c = col<TableRow>()

/** Rows under columns, as basalt-ui's table: a column of figures sorts as figures, the rest as text. */
export function RowsTable({
  id,
  title,
  columns,
  rows,
}: {
  id: string
  title: string
  columns: readonly string[]
  rows: readonly (readonly ViewScalar[])[]
}) {
  const shaped = tableOf(columns, rows)
  const table = useDataTable({
    id,
    label: title,
    columns: shaped.columns.map((column, i) =>
      column.numeric
        ? c.number(column.key as `n${number}`, { header: column.title, priority: i < 2 ? 1 : 2 })
        : c.text(column.key as `t${number}`, { header: column.title, priority: i < 2 ? 1 : 2 }),
    ),
    data: shaped.rows,
    getRowId: (row) => row.id,
    mode: { kind: 'client' },
    empty: { cause: 'The read answered with no rows.' },
  })
  return (
    <Section title={title}>
      <DataTable table={table} />
    </Section>
  )
}
