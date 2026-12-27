import { Link } from '@tanstack/react-router'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { DataTable, useDataTable } from 'basalt-ui/table'
import { Part } from '@/components/overview/part'
import { Fold } from '@/components/kit/fold'
import type { AtWorkList, WaitingRow } from '@/lib/at-work'
import { atWorkColumns, atWorkControls } from '@/lib/at-work-table'
import type { Reading } from '@/lib/sealed'

function Agents({ rows }: { rows: AtWorkList['rows'] }) {
  const table = useDataTable({
    id: 'at-work',
    label: 'Agents at work',
    columns: atWorkColumns,
    data: rows,
    getRowId: (row) => row.id,
    mode: { kind: 'client' },
    state: atWorkControls.field.table,
    group: { by: 'station', fold: false },
    bodyRows: 12,
    empty: { cause: 'No agent is at work. One starts when a change can.' },
  })
  return <DataTable table={table} />
}

/** Changes no agent is on, closed until asked for: what waits, and what is watched since it shipped. */
function Waiting({ title, rows }: { title: string; rows: WaitingRow[] }) {
  if (rows.length === 0) return null
  return (
    <Fold title={title} count={rows.length}>
      <DividedList label={title} padding="compact">
        {rows.map((row) => (
          <DividedItem key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
            <Link
              to="/issues/$id"
              params={{ id: String(row.number) }}
              className="min-w-0 rounded-sm focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              {row.title}
            </Link>
            <span className="text-muted-foreground tabular-nums">
              {row.product}, {row.words}
            </span>
          </DividedItem>
        ))}
      </DividedList>
    </Fold>
  )
}

/** Every agent at work by station, and under it what waits and what is proving. */
export function AtWorkLists({ reading }: { reading: Reading<AtWorkList> }) {
  return (
    <Part name="at-work" reading={reading} height={480} className="flex flex-col gap-4">
      {({ rows, aside, proving }) => (
        <>
          <Agents rows={rows} />
          <Waiting title="Aside" rows={aside} />
          <Waiting title="Proving" rows={proving} />
        </>
      )}
    </Part>
  )
}
