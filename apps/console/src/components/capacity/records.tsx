import { DataTable, type KindColumn, useDataTable } from 'basalt-ui/table'

/** A plain table of rows: client mode, one phone layout, and the cause when there is nothing to list. */
export function Records<T>({
  id,
  label,
  columns,
  rows,
  rowId,
  empty,
}: {
  id: string
  label: string
  columns: readonly KindColumn<T, string, string>[]
  rows: readonly T[]
  rowId: (row: T) => string
  /** Why there are no rows, and what to do about it. */
  empty: string
}) {
  const table = useDataTable({
    id,
    label,
    columns,
    data: rows,
    getRowId: rowId,
    mode: { kind: 'client' },
    empty: { cause: empty },
  })
  return <DataTable table={table} />
}
