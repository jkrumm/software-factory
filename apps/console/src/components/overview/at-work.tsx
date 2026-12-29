import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { linkOptions } from '@tanstack/react-router'
import { DataTable, useDataTable } from 'basalt-ui/table'
import { Part } from '@/components/overview/part'
import type { AtWorkList, WaitingRow } from '@/lib/at-work'
import { atWorkColumns, atWorkControls } from '@/lib/at-work-table'
import type { Reading } from '@/lib/sealed'
import { capital } from '@/lib/standing'
import { NOW_WORDS } from '@software-factory/contract'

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

/** Changes no agent is on, one group each, closed until asked for. Proving says at the right until when. */
function Waiting({ title, rows, timed = false }: { title: string; rows: WaitingRow[]; timed?: boolean }) {
  if (rows.length === 0) return null
  return (
    <RowList
      size={32}
      groups={[
        {
          label: title,
          fold: 'closed',
          items: rows.map((row) => ({
            key: row.id,
            label: row.title,
            place: row.product,
            ...(timed ? { value: row.words } : { detail: row.words }),
            href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(row.number) } })),
          })),
        },
      ]}
    />
  )
}

/** Every agent at work by station, and under it what waits and what is proving. */
export function AtWorkLists({ reading }: { reading: Reading<AtWorkList> }) {
  return (
    <Part name="at-work" reading={reading} height={480} className="flex flex-col gap-4">
      {({ rows, aside, proving }) => (
        <>
          <Agents rows={rows} />
          <Waiting title={capital(NOW_WORDS.setAside.word)} rows={aside} />
          <Waiting title={capital(NOW_WORDS.proving.word)} rows={proving} timed />
        </>
      )}
    </Part>
  )
}
