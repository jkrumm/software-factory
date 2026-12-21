import type { RunwayModel, RunwayProject } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { DataPanel } from 'basalt-ui/cards'
import { shotState } from 'basalt-ui/data'
import { navTarget } from 'basalt-ui/router'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import { LANGUAGE } from '@/lib/language.gen'
import { runwayRows, runwayWords, trackDays } from '@/lib/runway'
import { usePulse } from '@/queries/pulse'

const INFO = [
  `${LANGUAGE.runway}. One row per project with work filed, the shortest first; each lasts at its own pace.`,
  'Lasts is the low end of the range, against one day: under a day the project is the one to plan next. Running: a lead works on it. Ready: only capacity keeps it. Blocked: behind other work.',
]

interface Row {
  project: string
  running: number
  ready: number
  blocked: number
  /** running, ready and blocked together: the work queued in the project */
  queued: number
  /** the low end of the runway in hours; null with no pace, which says nothing about how long */
  hours: number | null
  range: string
}

/** Hours in a cell: "under 1 h", "5 h", "2 d". */
const hoursWords = (hours: number): string => {
  if (hours < 1) return 'under 1 h'
  if (hours < 48) return `${Math.round(hours)} h`
  return `${Math.round(hours / 24)} d`
}

const rowOf = (project: RunwayProject): Row => ({
  project: project.project,
  running: project.running,
  ready: project.ready,
  blocked: project.blocked,
  queued: project.running + project.ready + project.blocked,
  hours: project.days === null ? null : project.days.low * 24,
  range: runwayWords(project),
})

/** One part of the Queued bars over every row shown; none while the rows read. */
const sumOf = (rows: readonly Row[] | undefined, key: 'running' | 'ready' | 'blocked'): number | undefined =>
  rows?.reduce((sum, row) => sum + row[key], 0)

const c = col<Row>()

/** The columns; the meter's track is as long as the longest runway shown, never under the one day that asks for a plan. */
const columnsOf = (trackHours: number) =>
  [
    c.entity('project', {
      header: 'Project',
      priority: 1,
      href: (row) => navTarget(linkOptions({ to: '/projects/$name', params: { name: row.project } })),
    }),
    c.meter('hours', {
      header: 'Lasts',
      priority: 1,
      card: 'value',
      width: 14,
      max: trackHours,
      target: () => 24,
      // a row with no pace carries no hours: a null that reached these would read as under 1 h
      tone: (hours: number | null) => (hours === null ? 'neutral' : hours < 24 ? 'warn' : 'good'),
      format: (hours: number | null) => (hours === null ? 'No pace' : hoursWords(hours)),
      sentence: (row) => `${row.project} lasts ${row.range}`,
    }),
    c.meter('queued', {
      header: 'Work',
      priority: 2,
      card: 'meta',
      width: 12,
      parts: [
        { label: 'Running', tone: 'good', value: (row) => row.running },
        { label: 'Ready', tone: 'neutral', value: (row) => row.ready },
        { label: 'Blocked', tone: 'warn', value: (row) => row.blocked },
      ],
      sentence: (row) => `${row.project}: ${row.running} running, ${row.ready} ready, ${row.blocked} blocked`,
    }),
  ] as const

/** The two facts under the table: the projects with nothing queued, and what waits for a date (in no figure). */
function footerOf(model: RunwayModel, dry: number) {
  const dated = model.later.filter((one) => one.kind === 'date').length
  return [
    { label: 'Projects with no work', value: format.number(dry) },
    { label: 'Dated checks', value: format.number(dated) },
  ] as const
}

/**
 * The runway per project: one row for each project with work queued, the shortest first, its counts, what it shipped in 14
 * days and how long its work lasts against one day. The same runway read as the strip's figure, so the two never disagree.
 */
export function Runway() {
  const query = shotState(usePulse())
  const model = query.data?.runway
  const split = model ? runwayRows(model) : null
  const rows = split ? split.queued.map(rowOf) : undefined
  const trackHours = split ? trackDays(split.queued) * 24 : 24
  const table = useDataTable({
    id: 'pulse-runway',
    label: 'Runway by project',
    columns: columnsOf(trackHours),
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.project,
    mode: { kind: 'client' },
    phase: query,
    bodyRows: 5,
    phone: 'columns',
    empty: { cause: 'No project has work to start: plan the product that shipped most.' },
  })
  return (
    <div id="pulse-runway" data-testid="pulse-runway" data-shot="pulse-runway" className="min-w-0">
      <DataPanel
        title="Runway by project"
        headingLevel={2}
        info={INFO}
        phase={query}
        bodySize={{ rows: Math.min(rows?.length ?? 5, 7) + 1 }}
        footer={model && split ? footerOf(model, split.dry.length) : undefined}
        // the key of the Queued bars, each part with its total over the projects shown
        legend={[
          { key: 'running', label: 'Running', tone: 'good', swatch: 'bar', value: sumOf(rows, 'running') },
          { key: 'ready', label: 'Ready', tone: 'neutral', swatch: 'bar', value: sumOf(rows, 'ready') },
          { key: 'blocked', label: 'Blocked', tone: 'warn', swatch: 'bar', value: sumOf(rows, 'blocked') },
        ]}
        body={() => <DataTable table={table} />}
      />
    </div>
  )
}
