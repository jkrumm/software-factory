import { linkOptions } from '@tanstack/react-router'
import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { Facts, QueryState, useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import type { PlanRoadmapModel } from '@software-factory/contract'
import { Command } from '@/components/needs/desk'
import { format } from '@/lib/format'
import { type LaterRow, laterRows, monthsWords, projectOfPlan } from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'

const INFO = ['Plans written for later; none is filed or counted.']

const c = col<LaterRow>()

/** On the phone the group stands under the name in place of the outcome, which is in the row's side panel. */
const columnsOf = (phone: boolean) =>
  [
    c.entity('name', {
      header: 'Plan',
      priority: 1,
      sub: (row) => (phone ? row.group : (row.outcome ?? undefined)),
      // the sub is a line of its own under the name
      stacked: true,
      width: 18,
      href: (row) => navTarget(linkOptions({ to: '/projects/$name/plan', params: { name: projectOfPlan(row.plan) } })),
    }),
    // the phone has the group under the name, so it draws no column of its own there
    ...(phone ? [] : [c.text('group', { header: 'Group', priority: 2, card: 'meta' })]),
    c.text('about', { header: 'About', priority: 3 }),
    c.number('rows', { header: 'Rows', priority: 2 }),
    c.text('when', { header: 'When', priority: 1, card: 'value' }),
    c.text('release', { header: 'Release', priority: 3 }),
  ] as const

const DESK = columnsOf(false)
const PHONE = columnsOf(true)

/** A later plan's row and the initiative that names it; null once the read no longer holds it. */
function detailOf(model: PlanRoadmapModel, plan: string) {
  const row = laterRows(model).find((one) => one.plan === plan)
  if (!row) return null
  const id = model.later.find((one) => one.plan === plan)?.initiative
  return { row, initiative: model.initiatives.find((one) => one.id === id) }
}

/** What a row opens: the initiative it belongs to, what releases the plan and the command that does it by hand. */
function LaterDetail({ plan }: { plan: string }) {
  const query = shotState(usePlanRoadmap())
  const found = query.data ? detailOf(query.data, plan) : null
  const initiative = found?.initiative
  return (
    <div data-testid="later-detail" className="flex min-w-0 flex-col gap-4 p-4">
      <QueryState
        phase={query}
        tier="section"
        label="the plan"
        empty={{ when: () => found === null, cause: 'This plan is no longer on Later.' }}
      >
        {found ? (
          <>
            {found.row.outcome ? <p className="text-sm">{found.row.outcome}</p> : null}
            <Facts
              rows={[
                ...(initiative
                  ? [
                      { label: 'Initiative', value: initiative.name },
                      { label: 'Its outcome', value: initiative.outcome },
                      {
                        label: 'Its window',
                        value: initiative.window ? monthsWords(initiative.window) : 'No date',
                      },
                    ]
                  : []),
                { label: 'About', value: found.row.about },
                { label: 'When', value: found.row.when },
                { label: 'Release', value: found.row.release },
              ]}
            />
            <Command command={`factory plan promote ${plan}`} />
          </>
        ) : null}
      </QueryState>
    </div>
  )
}

/** The plans written and waiting, by initiative and then product. With none waiting the block is not drawn. */
export function Later() {
  const query = shotState(usePlanRoadmap())
  const model = query.data
  const rows = model ? laterRows(model) : undefined
  const phone = useSizeClass() === 'compact'
  const table = useDataTable({
    id: 'pulse-later',
    label: 'Later',
    columns: phone ? PHONE : DESK,
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.plan,
    detailById: (id) => <LaterDetail plan={id} />,
    detailTitle: (row) => row.name,
    detailTitleById: (id) => model?.later.find((one) => one.plan === id)?.name ?? id,
    mode: { kind: 'client' },
    phase: query,
    phone: 'columns',
  })
  if (rows?.length === 0) return null
  return (
    <div id="pulse-later" data-testid="pulse-later" data-shot="pulse-later" className="min-w-0">
      <DataPanel
        title="Later"
        headingLevel={2}
        info={INFO}
        phase={query}
        // every row: long text wraps to three lines, and a box taller than its rows takes their height
        // while the read runs the box is as tall as Done's, not three lines for each row it does not know yet
        bodySize={{ rows: rows ? rows.length * 3 + 1 : 9 }}
        footer={
          rows
            ? ([
                { label: 'Plans later', value: format.number(rows.length) },
                { label: 'Rows drafted', value: format.number(rows.reduce((sum, row) => sum + row.rows, 0)) },
              ] as const)
            : undefined
        }
        body={() => <DataTable table={table} />}
      />
    </div>
  )
}
