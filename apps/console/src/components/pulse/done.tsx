import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { PLAN_NOW_STATES, PLAN_ROADMAP_DAYS } from '@software-factory/contract'
import { format } from '@/lib/format'
import { type DoneRow, doneRows, openOnDone, PLAN_WORDS, planNameOf } from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import { PlanDetailBody } from '@/components/pulse/plan-detail'

const INFO = [
  `A group of plans is one line that opens its plans. Plans not being built: first those finished in the last ${PLAN_ROADMAP_DAYS} days, latest first, then those proving or waiting, nearest date first. A plan that waits for you is under Building.`,
  'Proving: shipped, its measurements wait for their date. Waiting: what is left waits for another plan, a release, a pull request, a date or a held row. Over: every row is closed.',
]

const c = col<DoneRow>()

// An unbroken word gets break points: at 390 the name wraps, and one long word would else push Built off the card.
const breakable = (name: string) => name.replace(/\S{16}(?=\S)/g, '$&\u200B')

const COLUMNS = [
  c.entity('name', {
    header: 'Plan',
    priority: 1,
    sub: (row) => row.product,
    // the product stands under the name: beside a wrapped name it has no width left at 390
    stacked: true,
    width: 18,
  }),
  c.status('standing', {
    header: 'Stands',
    priority: 1,
    // a narrow table keeps the name, the value and the first meta: the standing is that meta, the bar the value
    card: 'meta',
    options: PLAN_NOW_STATES,
    labels: PLAN_WORDS,
    tone: (standing) => (standing === 'over' ? 'good' : standing === 'proving' ? 'info' : 'neutral'),
  }),
  // a line of its own, not the status's second line: a row stays one table row high, so the box holds every row it counts
  c.text('when', { header: 'When', priority: 3, card: 'meta' }),
  c.meter('built', {
    header: 'Shipped',
    priority: 2,
    card: 'value',
    width: 12,
    max: (row) => row.total,
    fraction: true,
    tone: () => 'neutral',
    sentence: (row) => `${row.name}: ${row.built} of ${row.total} build rows done`,
  }),
] as const

/** What is not being built: the plans that prove or wait, and the plans that finished lately. */
export function Done({ now }: { now: number }) {
  const query = shotState(usePlanRoadmap())
  const model = query.data
  const rows = model ? doneRows(model).map((row) => ({ ...row, name: breakable(row.name) })) : undefined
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
        // every row, no scroll inside the card: the list is at most two weeks of plans. A name wraps at 390, so the box
        // declares two table rows per plan: a box taller than its rows takes their height, so it leaves no band
        bodySize={{ rows: rows ? rows.length * 2 + 3 : 9 }}
        footer={
          model && rows
            ? ([
                { label: `Finished in ${PLAN_ROADMAP_DAYS} days`, value: format.number(model.recent.length) },
                { label: 'Still open', value: format.number(openOnDone(model)) },
              ] as const)
            : undefined
        }
        body={() => <DataTable table={table} />}
      />
    </div>
  )
}
