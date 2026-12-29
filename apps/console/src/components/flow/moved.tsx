import { Section } from 'basalt-ui/page'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { openPeek } from '@/lib/peek'
import type { Move } from '@/lib/flow-picture'

const c = col<Move>()

const COLUMNS = [
  c.text('time', { header: 'When', priority: 2, card: 'value' }),
  c.entity('name', { header: 'Change', priority: 1 }),
  c.text('product', { header: 'Product', priority: 3 }),
  c.text('step', { header: 'From, to', priority: 1, card: 'meta' }),
  c.text('why', { header: 'Why it went back', priority: 2 }),
  c.text('was', { header: 'Was there', priority: 3, quiet: true }),
] as const

/** What just moved from one station to the next, and why it went back. A row opens its change. */
export function Moved({ moves }: { moves: Move[] }) {
  const table = useDataTable({
    id: 'flow-moved',
    label: 'Just moved',
    columns: COLUMNS,
    data: moves,
    getRowId: (move) => move.key,
    mode: { kind: 'client' },
    onRowActivate: (move) => openPeek({ kind: 'issue', id: String(move.number) }),
    empty: { cause: 'Nothing has moved in the last 24 hours.' },
  })
  return (
    <div data-testid="flow-moved" data-shot="flow-moved" className="min-w-0">
      <Section title="Just moved">
        <DataTable table={table} />
      </Section>
    </div>
  )
}
