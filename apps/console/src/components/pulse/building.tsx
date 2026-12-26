import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import {
  BUILDING_STANDS,
  BUILDING_WORDS,
  type BuildingRow,
  buildingRows,
  pausedCount,
  planNameOf,
} from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import { PlanDetailBody } from '@/components/pulse/plan-detail'

const INFO = [
  'A group of plans is one line that opens its plans. Plans being built or waiting for you, in your order: build rows done of all, where each stands, estimated end, rows in work now. Others are under Done; paused plans are on neither.',
  'Waiting for you: what is left needs a gate or question of yours. Answer it under Needs you and it moves on.',
]

const c = col<BuildingRow>()

const COLUMNS = [
  c.entity('name', {
    header: 'Plan',
    priority: 1,
    sub: (row) => row.product,
    width: 18,
    // a long plan name keeps one line with an ellipsis: wrapped, an unbroken word widens the table past its card
    wrap: false,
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
    options: BUILDING_STANDS,
    labels: BUILDING_WORDS,
    tone: (stands) => (stands === 'waiting' ? 'warn' : 'neutral'),
  }),
  c.text('ends', { header: 'Ends', priority: 2 }),
  // the rows in work stand in the footer too, so they give way first on a narrow card
  c.number('atWork', { header: 'In work', priority: 3 }),
] as const

/**
 * What the factory is building: one row per plan a lead builds or that waits for the owner, in his order. Every other
 * plan is on Done; a paused one on neither, counted in the footer.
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
