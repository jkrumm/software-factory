import { PLAN_ROADMAP_DAYS } from '@software-factory/contract'
import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import { DONE_STANDINGS, DONE_WORDS, type DoneRow, doneRows, planNameOf } from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import { PlanDetailBody } from '@/components/pulse/plan-detail'

const INFO = [
  `The plans a lead no longer builds: first those that finished in the last ${PLAN_ROADMAP_DAYS} days, the latest first, then the ones built or set for a later date, the nearest date first.`,
  'Proving: built, its reads wait for their date. Scheduled: the rest waits for a date. Stalled: open rows, and nothing moves them. Done: no open row.',
]

/** Rows the box shows before it scrolls: the latest finished and the nearest dates stay in view. */
const SHOWN = 12

const c = col<DoneRow>()

const COLUMNS = [
  c.entity('name', {
    header: 'Plan',
    priority: 1,
    sub: (row) => row.product,
    width: 18,
  }),
  c.status('standing', {
    header: 'Stands',
    priority: 1,
    // a narrow table keeps the name, the value and the first meta: the standing is that meta, the bar the value
    card: 'meta',
    options: DONE_STANDINGS,
    labels: DONE_WORDS,
    tone: (standing) => (({ done: 'good', proving: 'info', scheduled: 'neutral', stalled: 'warn' }) as const)[standing],
  }),
  // a line of its own, not the status's second line: a row stays one table row high, so the box holds every row it counts
  c.text('when', { header: 'When', priority: 3, card: 'meta' }),
  c.meter('built', {
    header: 'Built',
    priority: 2,
    card: 'value',
    width: 12,
    max: (row) => row.total,
    fraction: true,
    tone: () => 'neutral',
    sentence: (row) => `${row.name}: ${row.built} of ${row.total} build rows done`,
  }),
] as const

/** What is built: the plans that prove or wait for a date, and the plans that finished lately. */
export function Done({ now }: { now: number }) {
  const query = shotState(usePlanRoadmap())
  const model = query.data
  const rows = model ? doneRows(model) : undefined
  const table = useDataTable({
    id: 'pulse-done',
    label: 'Done',
    columns: COLUMNS,
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.plan,
    // a row opens the plan beside the page: what it is for, where its rows stand, what lies ahead
    detailById: (id) => <PlanDetailBody plan={id} now={now} />,
    detailTitle: (row) => row.name,
    detailTitleById: (id) => planNameOf(model, id),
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
        // two rows of slack for a name that wraps: a box taller than its rows takes their height, so it leaves no band
        bodySize={{ rows: Math.min(rows?.length ?? SHOWN, SHOWN) + 3 }}
        footer={
          model && rows
            ? ([
                { label: `Finished in ${PLAN_ROADMAP_DAYS} days`, value: format.number(model.recent.length) },
                { label: 'Built, still open', value: format.number(rows.length - model.recent.length) },
              ] as const)
            : undefined
        }
        // past twelve rows the box scrolls
        body={() => <DataTable table={table} height={rows && rows.length > SHOWN ? 'fill' : 'auto'} />}
      />
    </div>
  )
}
