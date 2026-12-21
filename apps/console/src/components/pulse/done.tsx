import { linkOptions } from '@tanstack/react-router'
import { PLAN_ROADMAP_DAYS } from '@software-factory/contract'
import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { navTarget } from 'basalt-ui/router'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import { DONE_STANDINGS, DONE_WORDS, type DoneRow, doneRows, projectOfPlan } from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'

const INFO = [
  `The plans a lead no longer builds: the ones built or set for a later date, the nearest date first, then the plans that finished in the last ${PLAN_ROADMAP_DAYS} days.`,
  'Proving: built, its reads wait for their date. Scheduled: the rest waits for a date. Stalled: open rows, and nothing moves them. Done: no open row.',
]

/** Rows the box shows before it scrolls: the nearest dates and the latest finished stay in view. */
const SHOWN = 10

const c = col<DoneRow>()

const COLUMNS = [
  c.entity('name', {
    header: 'Plan',
    priority: 1,
    sub: (row) => row.product,
    // one line a plan: a long name is cut, its tooltip whole, so the box holds every row it counts
    wrap: false,
    href: (row) => navTarget(linkOptions({ to: '/projects/$name/plan', params: { name: projectOfPlan(row.plan) } })),
  }),
  c.status('standing', {
    header: 'Stands',
    priority: 1,
    options: DONE_STANDINGS,
    labels: DONE_WORDS,
    tone: (standing) => (({ done: 'good', proving: 'info', scheduled: 'neutral', stalled: 'warn' }) as const)[standing],
  }),
  // a line of its own, not the status's second line: a row stays one table row high, so the box holds every row it counts
  c.text('when', { header: 'When', priority: 2, card: 'meta' }),
  c.meter('built', {
    header: 'Built',
    priority: 2,
    card: 'meta',
    width: 14,
    max: (row) => row.total,
    fraction: true,
    tone: () => 'neutral',
    sentence: (row) => `${row.name}: ${row.built} of ${row.total} build rows done`,
  }),
] as const

/** What is built: the plans that prove or wait for a date, and the plans that finished lately. */
export function Done() {
  const query = shotState(usePlanRoadmap())
  const model = query.data
  const rows = model ? doneRows(model) : undefined
  const table = useDataTable({
    id: 'pulse-done',
    label: 'Done',
    columns: COLUMNS,
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.plan,
    mode: { kind: 'client' },
    phase: query,
    phone: 'columns',
    empty: { cause: `No plan finished in the last ${PLAN_ROADMAP_DAYS} days.` },
  })
  return (
    <div id="pulse-done" data-testid="pulse-done" data-shot="pulse-done" className="min-w-0">
      <DataPanel
        title="Done"
        headingLevel={2}
        info={INFO}
        phase={query}
        bodySize={{ rows: Math.min(rows?.length ?? SHOWN, SHOWN) + 1 }}
        footer={
          model && rows
            ? ([
                { label: `Finished in ${PLAN_ROADMAP_DAYS} days`, value: format.number(model.recent.length) },
                { label: 'Built, still open', value: format.number(rows.length - model.recent.length) },
              ] as const)
            : undefined
        }
        // past ten rows the box scrolls: the nearest dates and the latest finished stay in view
        body={() => <DataTable table={table} height={rows && rows.length > SHOWN ? 'fill' : 'auto'} />}
      />
    </div>
  )
}
