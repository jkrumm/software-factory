import type { RunwayModel, RunwayProject } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { DataPanel } from 'basalt-ui/cards'
import { Sparkline } from 'basalt-ui/charts'
import { shotState } from 'basalt-ui/data'
import { navTarget } from 'basalt-ui/router'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { format } from '@/lib/format'
import { LANGUAGE } from '@/lib/language.gen'
import { meanOfFullDays } from '@/lib/pulse-page'
import { hoursWords, lowEndWords, planNext, runwayRows, runwayWords, trackDays } from '@/lib/runway'
import { usePulse } from '@/queries/pulse'
import { usePlanRoadmap } from '@/queries/roadmap'
import { useFlowTrend } from '@/queries/work'

const INFO = [
  `${LANGUAGE.runway}. The figures: how long all the work filed now lasts at every lead's pace together, how many leads work now against their 24-hour mean, what shipped in 24 hours against the mean day, and what a lead can take next.`,
  'The table: one row per project with work filed or planned, the soonest dry first, each at its own pace, against one day. Running: a lead works on it. Ready: only capacity keeps it. Blocked: behind other work. Planned: rows of an active plan not filed yet, in no runway until they are. Dated checks and what needs you are in no figure.',
]

/** The empty card's cause, the table's and the panel's. */
const NO_WORK = 'No project has work to start: plan the product that shipped most.'

interface Row {
  project: string
  running: number
  ready: number
  blocked: number
  /** rows of an active plan not filed yet: the work beyond the runway */
  planned: number
  /** the low end of the runway in hours; null with no pace, which says nothing about how long */
  hours: number | null
  range: string
}

const rowOf = (project: RunwayProject, planned: number): Row => ({
  project: project.project,
  running: project.running,
  ready: project.ready,
  blocked: project.blocked,
  planned,
  // nothing filed has no runway, only what is planned
  hours:
    project.days === null || project.running + project.ready + project.blocked === 0 ? null : project.days.low * 24,
  range: runwayWords(project),
})

const c = col<Row>()

/** The longest track the Runs dry in bars draw: past it a bar is full and its words say how long. */
const TRACK_CAP_HOURS = 72

// no kind icon in a header: the table draws none, yet each would keep 24 px that fold Blocked away on the desk screen
const plain = { headerIcon: false } as const

/** The columns; the meter's track is as long as the longest runway shown, never under the one day that asks for a plan. */
const columnsOf = (trackHours: number) =>
  [
    c.entity('project', {
      header: 'Project',
      priority: 1,
      // a project name is short: the three counts after the meter keep their room on a narrow card
      width: 12,
      href: (row) => navTarget(linkOptions({ to: '/projects/$name', params: { name: row.project } })),
    }),
    c.meter('hours', {
      header: 'Runs dry in',
      priority: 1,
      card: 'value',
      ...plain,
      width: 8,
      // past three days the bar is full: one long runway would leave every other row a sliver
      max: Math.min(trackHours, TRACK_CAP_HOURS),
      target: () => 24,
      // a row with nothing filed or no pace carries no hours: a null that reached these would read as under 1 h
      tone: (hours: number | null) => (hours === null ? 'neutral' : hours < 24 ? 'warn' : 'good'),
      format: (hours: number | null) => (hours === null ? '–' : hoursWords(hours)),
      sentence: (row) => `${row.project} runs dry in ${row.range}`,
    }),
    c.number('running', { header: 'Running', priority: 2, card: 'meta', ...plain }),
    c.number('ready', { header: 'Ready', priority: 2, card: 'meta', ...plain }),
    // blocked is mostly zero: on a card too narrow for every count it is the one that moves to the row's details
    c.number('blocked', { header: 'Blocked', priority: 3, ...plain }),
    c.number('planned', { header: 'Planned', priority: 2, card: 'meta', ...plain }),
  ] as const

/** The two facts under the table: the projects with nothing filed, and the dated checks (in no figure). */
function footerOf(model: RunwayModel, dry: number) {
  // dry: no work filed; its planned rows wait in its plan
  const dated = model.dated.filter((one) => one.kind !== 'owner' && one.kind !== 'switch').length
  return [
    { label: 'Projects with no work', value: format.number(dry) },
    { label: 'Dated checks', value: format.number(dated) },
  ] as const
}

const one = (v: number): string => format.number(v, { maximumFractionDigits: 1 })
const dayLabel = (day: string): string => format.date(Date.parse(day), 'day', { timeZone: 'UTC' })
const timeLabel = (at: string): string => format.time(Date.parse(at), { hour: '2-digit', minute: '2-digit' })
const signed = (v: number): string => `${Math.abs(v) < 0.05 ? '±' : v > 0 ? '+' : '−'}${one(Math.abs(v))}`

/**
 * The runway: four figures over the table, each against its base (how long the work lasts, the leads at work, what shipped
 * in 24 hours, what a lead can take next), then one row per project with work filed, the shortest first. Every figure is the
 * pulse read's, so the figures and the rows never name two different numbers.
 */
export function Runway() {
  const query = shotState(usePulse())
  const trend = useFlowTrend('24h', '20m')
  const roadmap = usePlanRoadmap().data
  const pulse = query.data
  const model = pulse?.runway
  const all = model?.all
  const split = model ? runwayRows(model) : null
  const plannedOf = new Map((roadmap?.planned ?? []).map((one) => [one.project, one.rows] as const))
  // a project with planned rows and nothing filed is a row too: its work is coming, the table says how much
  const rows = split ? split.queued.map((p) => rowOf(p, plannedOf.get(p.project) ?? 0)) : undefined
  const trackHours = split ? trackDays(split.queued) * 24 : 24
  const day = trend.data?.buckets.map((b) => ({ value: b.withLead.avg, label: timeLabel(b.at) })) ?? []
  const dayMean = day.length === 0 ? 0 : day.reduce((sum, p) => sum + p.value, 0) / day.length
  const atWork = pulse?.states.running.count ?? null
  const atWorkChange = atWork === null || dayMean === 0 ? null : atWork - dayMean
  const shippedMean = all ? meanOfFullDays(all.shipped) : 0
  // in Issues, not percent: against a mean under one a day the percent is huge and is cut in a narrow cell
  const shippedChange = model && shippedMean > 0 ? model.shipped24h - shippedMean : null
  const toStart = all ? all.ready + all.blocked : null
  const table = useDataTable({
    id: 'pulse-runway',
    label: 'Runway by project',
    columns: columnsOf(trackHours),
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.project,
    mode: { kind: 'client' },
    phase: query,
    phone: 'columns',
    empty: { cause: NO_WORK },
  })
  return (
    <div id="pulse-runway" data-testid="pulse-runway" data-shot="pulse-runway" className="min-w-0">
      <DataPanel
        title="Runway"
        headingLevel={2}
        info={INFO}
        phase={query}
        // live, the table says when it is empty; this only gives a shot's forced empty the same cause
        empty={{ cause: NO_WORK, when: () => false }}
        // every project with work is a row: a box shorter than the rows would cut the longest runways off
        // a phone keeps the table (`columns`), so its row is a table row, not the card the frame would reserve
        bodySize={{ rows: (rows?.length ?? 8) + 1, cardHeight: 32 }}
        strip={[
          {
            label: 'Runs dry in',
            // the low end of the range: the whole range is cut at a narrow card, and the low end is what asks for a plan
            value: all ? lowEndWords(all) : null,
            sub: all ? (planNext(all) ? 'Under a day' : 'Supplied') : undefined,
          },
          {
            label: 'Leads at work',
            value: atWork,
            // the base stands on its own line: beside the figure it is cut in a quarter of a narrow card
            delta: atWorkChange === null ? undefined : { value: signed(atWorkChange), polarity: 'neutral' },
            sub: atWorkChange === null ? undefined : `vs ${one(dayMean)} mean`,
            chart: (box) => (
              <Sparkline
                points={day}
                height={box.height}
                form="area"
                format={one}
                sentence={`Leads at work over the last 24 hours, ${one(dayMean)} on average`}
              />
            ),
          },
          {
            label: 'Shipped in 24 h',
            value: model ? model.shipped24h : null,
            delta: shippedChange === null ? undefined : { value: signed(shippedChange), polarity: 'up-good' },
            sub:
              shippedChange === null
                ? undefined
                : `vs ${format.number(shippedMean, { maximumFractionDigits: shippedMean < 10 ? 1 : 0 })}/day`,
            chart: (box) => (
              <Sparkline
                points={(all?.shipped ?? []).map((d) => ({ value: d.count, label: dayLabel(d.day) }))}
                height={box.height}
                sentence="Issues shipped per day over the last 14 days, the last day so far"
              />
            ),
          },
          {
            label: 'Not started',
            value: toStart,
            sub: all ? (toStart === 0 ? 'Nothing to start' : `${all.ready} free to start`) : undefined,
          },
        ]}
        footer={model && split ? footerOf(model, split.dry.length) : undefined}
        body={() => <DataTable table={table} />}
      />
    </div>
  )
}
