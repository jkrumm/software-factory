import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import {
  BUILDING_STANDINGS,
  BUILDING_WORDS,
  type BuildingRow,
  buildingRows,
  pausedCount,
  planNameOf,
} from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import { PlanDetailBody } from '@/components/pulse/plan-detail'

const INFO = [
  'The plans a lead still builds, in your order: the build rows done of all, where the plan stands, when it ends by the estimate of the work left, and the rows in work now. A plan that is built, or whose rest only waits for a date, is under Done; a paused plan is on neither.',
  'Needs you: a row of the plan stands behind a gate or a question of yours; answer it under Needs you and the plan moves on.',
]

const c = col<BuildingRow>()

const COLUMNS = [
  c.entity('name', {
    header: 'Plan',
    priority: 1,
    sub: (row) => row.product,
    width: 18,
  }),
  c.meter('built', {
    header: 'Built',
    priority: 1,
    card: 'value',
    width: 12,
    max: (row) => row.total,
    fraction: true,
    tone: () => 'neutral',
    sentence: (row) => `${row.name}: ${row.built} of ${row.total} build rows done`,
  }),
  // the one hue is spent on the plans held by him: a gate or a question on Needs you stands in front of their rows
  c.status('stands', {
    header: 'Stands',
    priority: 2,
    card: 'meta',
    options: BUILDING_STANDINGS,
    labels: BUILDING_WORDS,
    tone: (stands) => (stands === 'needs_you' ? 'warn' : 'neutral'),
  }),
  c.text('ends', { header: 'Ends', priority: 2 }),
  // the rows in work stand in the footer too, so they give way first on a narrow card
  c.number('atWork', { header: 'In work', priority: 3 }),
] as const

/**
 * What the factory is building: one row per plan a lead still builds, in the owner's order. A built plan and one whose rest
 * waits for a date are on Done; a paused one on neither, counted in the footer.
 */
export function Building({ now }: { now: number }) {
  const query = shotState(usePlanRoadmap())
  const model = query.data
  const rows = model ? buildingRows(model, now) : undefined
  const table = useDataTable({
    id: 'pulse-building',
    label: 'Building',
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
    empty: { cause: 'No plan is being built: start a planning session with /plan.' },
  })
  return (
    <div id="pulse-building" data-testid="pulse-building" data-shot="pulse-building" className="min-w-0">
      <DataPanel
        title="Building"
        headingLevel={2}
        info={INFO}
        phase={query}
        // two rows of slack for a name that wraps: a box taller than its rows takes their height, so it leaves no band
        bodySize={{ rows: (rows?.length ?? 6) + 3 }}
        footer={
          model && rows
            ? ([
                { label: 'Rows in work', value: format.number(rows.reduce((sum, row) => sum + row.atWork, 0)) },
                { label: 'Plans paused by you', value: format.number(pausedCount(model)) },
              ] as const)
            : undefined
        }
        body={() => <DataTable table={table} />}
      />
    </div>
  )
}
