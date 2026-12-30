import { Loading } from '@/components/loading'
import {
  type CapacityLoopModel,
  checkName,
  limitName,
  type ThroughputModel,
  whenWords,
} from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { EmptyState, Facts, Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { col } from 'basalt-ui/table'
import { lazy, type ReactNode, Suspense, useState } from 'react'
import { Fold, InfoHint, type InfoWord } from '@/components/kit'
import { SERIES } from '@/components/kit/series'
import { busyPct } from '@/lib/capacity'
import { LANGUAGE } from '@/lib/language.gen'
import { machineWords } from '@/lib/machines'
import {
  CAPACITY_HINT,
  CLASS_LABEL,
  classRows,
  constantRows,
  edgeSourceWords,
  hoursWords,
  issueNumber,
  kpiLabel,
  kpiValue,
  levelHeight,
  mibWords,
  msWords,
  percentWords,
  perDayWords,
  secondsWords,
  splitRows,
  stampWords,
  STATUS,
} from '@/lib/throughput'
import { useMachines } from '@/queries/figures'
import { Records } from './records'

// The Capacity page's details, one closed fold each: nothing in them is needed to read the page above.

type Model = ThroughputModel

const NO_MINUTE = 'The host loop recorded no minute in this window. Choose a longer window above.'
const NO_STEP = 'No step ran in this window. Choose a longer window above.'
const dash = (value: number | null, format: (v: number) => string): string => (value === null ? '–' : format(value))
const one = (value: number): number => Math.round(value * 10) / 10
const projectHref = (name: string) => navTarget(linkOptions({ to: '/projects/$name', params: { name } }))

/** A part of a detail under its own heading. */
function Part({
  title,
  summary,
  words,
  children,
}: {
  title: string
  summary?: string
  /** The domain words this part's figures are counted in, each hinted from `docs/language.md`. */
  words?: readonly InfoWord[]
  children: ReactNode
}) {
  return (
    <Section
      title={title}
      headingLevel={3}
      {...(summary === undefined ? {} : { summary })}
      {...(words === undefined ? {} : { info: words.map((word) => LANGUAGE[word]) })}
    >
      <div className="grid min-w-0 gap-3">{children}</div>
    </Section>
  )
}

type Point = Model['host']['timeline']['points'][number]

const HostChart = lazy(() => import('@/components/throughput/host-chart'))
const QueueChart = lazy(() => import('./time-chart'))
/** A short ChartCard's height, held while the chart code loads. */
const HOST_CARD_HEIGHT = 228

function Timeline({ model }: { model: Model }) {
  const { points, bucketMinutes } = model.host.timeline
  const { now } = model.host
  const gb = (bytes: number | null) => (bytes === null ? null : bytes / 1024 ** 3)
  const charts = [
    {
      name: 'CPU busy, share of all cores',
      label: 'CPU',
      color: SERIES.first,
      value: (p: Point) => busyPct(p.cpuBusyPct),
      format: (v: number) => `${Math.round(v)} %`,
      reference: 100,
    },
    {
      name: 'Memory used, GB',
      label: 'Memory',
      color: SERIES.quiet,
      value: (p: Point) => gb(p.memoryUsedBytes),
      format: (v: number) => `${one(v)} GB`,
      reference: gb(now?.ramBytes ?? null) ?? undefined,
    },
    {
      name: 'Swap used, GB',
      label: 'Swap',
      color: SERIES.first,
      value: (p: Point) => gb(p.swapUsedBytes),
      format: (v: number) => `${one(v)} GB`,
    },
    {
      name: 'Memory pressure',
      label: 'Pressure',
      color: SERIES.warn,
      value: (p: Point) => levelHeight(p.pressureLevel),
      format: (v: number) => (v >= 2 ? 'Critical' : v >= 1 ? 'Warning' : 'Normal'),
      ticks: [0, 1, 2],
    },
    {
      name: 'Load average',
      label: 'Load',
      color: SERIES.quiet,
      value: (p: Point) => p.load,
      format: (v: number) => String(one(v)),
      reference: now?.loadCeiling ?? undefined,
    },
  ]
  return (
    <Part
      title="CPU, memory, swap, pressure and load"
      summary={`${bucketMinutes}-minute buckets, the busiest minute of each`}
      words={['cpu busy', 'memory used', 'swap used', 'memory pressure', 'load']}
    >
      {points.length === 0 ? (
        <EmptyState tier="line" cause={NO_MINUTE} />
      ) : (
        <div className="grid gap-4 @wide:grid-cols-3">
          {charts.map((chart) => (
            <Suspense key={chart.name} fallback={<Loading height={HOST_CARD_HEIGHT} />}>
              <HostChart {...chart} points={points} />
            </Suspense>
          ))}
        </div>
      )}
    </Part>
  )
}

type ProcessRow = { id: string; name: string; what: string; peak: number }
const process = col<ProcessRow>()
const PROCESS_COLUMNS = [
  process.entity('name', { header: 'Process', sub: (r) => r.what, priority: 1 }),
  process.number('peak', { header: 'Peak', unit: 'MiB', digits: 0, priority: 1 }),
]

/** The five processes with the largest peak: what to look at when the host is the limit. */
function Processes({ model }: { model: Model }) {
  const rows = model.host.topProcesses.slice(0, 5).map((p, i) => ({
    id: `${i}-${p.name}`,
    name: p.name,
    what: [
      CLASS_LABEL[p.class] ?? p.class,
      p.repo ?? p.tenant,
      p.grownMib === null ? null : `grew ${mibWords(p.grownMib)}`,
    ]
      .filter(Boolean)
      .join(', '),
    peak: Math.round(p.peakMib),
  }))
  return (
    <Part title="Largest processes" summary="By peak memory">
      <Records
        id="processes"
        label="Notable processes"
        columns={PROCESS_COLUMNS}
        rows={rows}
        rowId={(r) => r.id}
        empty="No notable process."
      />
    </Part>
  )
}

type ReasonRow = { kind: string; reason: string; hours: string; issues: number }
const reason = col<ReasonRow>()
const REASON_COLUMNS = [
  reason.entity('reason', { header: 'Reason', priority: 1 }),
  reason.text('hours', { header: 'Hours', priority: 1 }),
  reason.number('issues', { header: 'Issues', priority: 1 }),
]

/** What each queue reason cost over the window, most first. */
function Reasons({ model }: { model: Model }) {
  const rows = model.answers.queue.byReason.map((r) => ({
    kind: r.kind,
    reason: limitName(r.kind),
    hours: hoursWords(r.hours),
    issues: r.issues,
  }))
  return (
    <Part title="What each reason cost" summary={model.answers.queue.sentence} words={['binding reason']}>
      <Records
        id="reasons"
        label="Queue hours by reason"
        columns={REASON_COLUMNS}
        rows={rows}
        rowId={(r) => r.kind}
        empty="No Issue waited for a cost of the factory in this window."
      />
    </Part>
  )
}

type SplitView = { key: string; part: string; time: string; share: number }
const split = col<SplitView>()
const SPLIT_COLUMNS = [
  split.entity('part', { header: 'Where', priority: 1 }),
  split.text('time', { header: 'Time', priority: 1 }),
  split.meter('share', { header: 'Share, %', max: 100, priority: 1 }),
]

function LeadTime({ model }: { model: Model }) {
  const { lead } = model
  const rows = (lead.closed === 0 ? [] : splitRows(lead.split)).map((r) => ({
    key: r.key,
    part: r.label,
    time: secondsWords(r.seconds),
    share: Math.round(r.share * 100),
  }))
  return (
    <Part
      title="Where a lead's time goes"
      summary={`${lead.closed} ${lead.closed === 1 ? 'Issue' : 'Issues'} closed, ${secondsWords(lead.wallSeconds)} of wall time`}
    >
      <Records
        id="lead-time"
        label="Lead time split"
        columns={SPLIT_COLUMNS}
        rows={rows}
        rowId={(r) => r.key}
        empty="No Issue with a lead closed in this window."
      />
    </Part>
  )
}

type ClassView = { class: string; label: string; share: number; mean: string; peak: string }
const byClass = col<ClassView>()
const CLASS_COLUMNS = [
  byClass.entity('label', { header: 'Class', priority: 1 }),
  byClass.meter('share', { header: 'Share, %', max: 100, priority: 1 }),
  byClass.text('mean', { header: 'Mean', priority: 2 }),
  byClass.text('peak', { header: 'Peak', priority: 1 }),
]

function Classes({ model }: { model: Model }) {
  const rows =
    model.host.minutes === 0
      ? []
      : classRows(model).map((r) => ({
          class: r.class,
          label: r.label,
          share: Math.round(r.share * 100),
          mean: mibWords(r.footprintMib),
          peak: mibWords(r.peakMib),
        }))
  return (
    <Part title="Memory by class" summary={`Mean footprint over ${model.host.minutes} minutes read`}>
      <Records
        id="classes"
        label="Footprint by process class"
        columns={CLASS_COLUMNS}
        rows={rows}
        rowId={(r) => r.class}
        empty={NO_MINUTE}
      />
    </Part>
  )
}

type HolderView = { key: string; name: string; note: string; peak: number; mean: number }
const holder = col<HolderView>()
const TENANT_COLUMNS = [
  holder.entity('name', { header: 'Tenant', sub: (r) => r.note, priority: 1 }),
  holder.number('peak', { header: 'Peak', unit: 'MiB', digits: 0, priority: 1 }),
  holder.number('mean', { header: 'Mean', unit: 'MiB', digits: 0, priority: 2 }),
]
const REPO_COLUMNS = [
  holder.entity('name', { header: 'Project', sub: (r) => r.note, href: (r) => projectHref(r.name), priority: 1 }),
  holder.number('peak', { header: 'Peak', unit: 'MiB', digits: 0, priority: 1 }),
  holder.number('mean', { header: 'Mean', unit: 'MiB', digits: 0, priority: 2 }),
]

function Tenants({ model }: { model: Model }) {
  const { byTenant, byRepo, tenantBudget } = model.host
  const budget = `${mibWords(tenantBudget.footprintMib)} on average of a ${mibWords(tenantBudget.budgetMib)} budget${tenantBudget.over ? ', over it' : ''}`
  const tenants = byTenant.map((t) => ({
    key: t.tenant,
    name: t.tenant,
    note: '',
    peak: Math.round(t.peakMib),
    mean: Math.round(t.footprintMib),
  }))
  const repos = byRepo.map((r) => ({
    key: r.repo,
    name: r.repo,
    note: `leads ${mibWords(r.leadMib)}, steps ${mibWords(r.stepMib)}`,
    peak: Math.round(r.peakMib),
    mean: Math.round(r.footprintMib),
  }))
  return (
    <>
      <Part title="Tenants" summary={`${model.answers.cost.sentence} ${budget}`} words={['avoidable cost']}>
        <Records
          id="tenants"
          label="Memory by tenant"
          columns={TENANT_COLUMNS}
          rows={tenants}
          rowId={(r) => r.key}
          empty="No tenant used memory."
        />
      </Part>
      <Part title="Projects" summary="Leads and check steps, largest first">
        <Records
          id="repo-memory"
          label="Memory by project"
          columns={REPO_COLUMNS}
          rows={repos}
          rowId={(r) => r.key}
          empty="No lead or step used memory."
        />
      </Part>
    </>
  )
}

type ScoreView = { repo: string; closed: number; slot: string; check: string; failed: string; lead: string }
const score = col<ScoreView>()
const SCORE_COLUMNS = [
  score.entity('repo', { header: 'Project', href: (r) => projectHref(r.repo), priority: 1 }),
  score.number('closed', { header: 'Closed', priority: 1 }),
  score.text('slot', { header: 'Slot min / Issue', priority: 2 }),
  score.text('check', { header: 'Check p50 / p90', priority: 2 }),
  score.text('failed', { header: 'Failed min', priority: 2 }),
  score.text('lead', { header: 'Lead time', priority: 2 }),
]

/** The slot minutes per closed Issue over the window, with the counts it comes from: the line above the scorecard. */
function scorecardSummary(model: Model): string {
  const slotMinutes = model.project.reduce((sum, p) => sum + p.slot.minutes, 0)
  const closed = model.project.reduce((sum, p) => sum + p.closedIssues, 0)
  return closed === 0
    ? 'No Issue closed in this window'
    : `${one(slotMinutes / closed)} slot minutes per closed Issue (${Math.round(slotMinutes)} over ${closed})`
}

function Scorecard({ model }: { model: Model }) {
  const rows = model.project.map((p) => ({
    repo: p.repo,
    closed: p.closedIssues,
    slot: dash(p.slot.minutesPerClosedIssue, (v) => String(one(v))),
    check:
      p.check.tiers.length === 0
        ? '–'
        : p.check.tiers
            .slice(0, 2)
            .map((t) => `${t.tier} ${msWords(t.p50Ms)} / ${msWords(t.p90Ms)}`)
            .join(', '),
    failed: String(one(p.slot.failedMinutes)),
    lead: p.leadTime.closed === 0 ? '–' : secondsWords(p.leadTime.wallSeconds / p.leadTime.closed),
  }))
  return (
    <Part title="Project scorecard" summary={scorecardSummary(model)}>
      <Records
        id="scorecard"
        label="One row per project"
        columns={SCORE_COLUMNS}
        rows={rows}
        rowId={(r) => r.repo}
        empty="No project closed an Issue, ran a step or finished a CI run in this window."
      />
    </Part>
  )
}

type HostRunView = {
  id: string
  host: string
  runs: number
  failed: number
  minutes: string
  wait50: string
  wait90: string
  run50: string
  disagreed: number
}
const hostRun = col<HostRunView>()
const HOST_COLUMNS = [
  hostRun.entity('host', { header: 'Host', priority: 1 }),
  hostRun.number('runs', { header: 'Runs', priority: 1 }),
  hostRun.number('failed', { header: 'Red', priority: 1 }),
  hostRun.text('minutes', { header: 'Slot min', priority: 2 }),
  hostRun.text('wait50', { header: 'Wait p50', priority: 2 }),
  hostRun.text('wait90', { header: 'Wait p90', priority: 2 }),
  hostRun.text('run50', { header: 'Run p50', priority: 2 }),
  hostRun.number('disagreed', { header: 'Red off, green home', priority: 2 }),
]

type RemoteProjectView = { project: string; admitted: string; declared: string; away: number; mini: number }
const remoteProject = col<RemoteProjectView>()
const REMOTE_PROJECT_COLUMNS = [
  remoteProject.entity('project', { header: 'Project', priority: 1 }),
  remoteProject.text('admitted', { header: 'Admitted', priority: 2 }),
  remoteProject.text('declared', { header: 'Declared remote', priority: 2 }),
  remoteProject.number('away', { header: 'Placed away', priority: 1 }),
  remoteProject.number('mini', { header: 'Placed mini', priority: 1 }),
]

type RemoteStepView = {
  step: string
  away: number
  mini: number
  placed: string
  kept: string
  bench: string
}
const remoteStep = col<RemoteStepView>()
const REMOTE_STEP_COLUMNS = [
  remoteStep.entity('step', { header: 'Step', priority: 1 }),
  remoteStep.number('away', { header: 'Runs away', priority: 1 }),
  remoteStep.number('mini', { header: 'Runs mini', priority: 1 }),
  remoteStep.text('placed', { header: 'Placed away', priority: 2 }),
  remoteStep.text('kept', { header: 'Kept on the mini', priority: 2 }),
  remoteStep.text('bench', { header: 'Bench', priority: 2 }),
]

type RemoteStep = Model['tests']['remote']['steps'][number]

function benchWords(r: RemoteStep): string {
  const bench =
    r.bench === null
      ? '–'
      : `${r.bench.active ? 'Benched' : 'Benched until'} ${whenWords(r.bench.until)}${r.bench.active ? '' : ' (ended)'} for ${msWords(r.bench.benchMs)}, disagreement ${r.bench.disagreements}`
  const last = r.lastDisagreement
  if (last === null) return bench
  const what =
    last.tests.length > 0
      ? last.tests
          .map(
            (t) =>
              `${t.name} (${msWords(t.durationMs)}${t.timeoutMs === null ? '' : `, timeout ${msWords(t.timeoutMs)}`})`,
          )
          .join('; ')
      : (last.tail ?? '').split('\n').slice(-3).join(' | ')
  return `${bench}. Red off the mini ${whenWords(last.at)}: ${what}`
}

/** The steps their project declared remote: where they ran, why the mini kept them, the bench, and the pressure line. */
function RemoteSteps({ model }: { model: Model }) {
  const { pressure, steps, projects } = model.tests.remote
  const baseline = pressure.baseline
  const line =
    pressure.from === 'baseline' && baseline
      ? `from ${baseline.samples} samples over ${baseline.spanHours} h with no step running (p99 memory ${baseline.memoryP99} %, io ${baseline.ioP99} %).`
      : baseline
        ? `the default until a day of samples exists (${baseline.samples} so far over ${baseline.spanHours} h, p99 memory ${baseline.memoryP99} %, io ${baseline.ioP99} %).`
        : 'the default until a day of samples with no step running exists (none yet).'
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {`Production pressure line: memory ${pressure.memoryPct} %, io ${pressure.ioPct} % of the last 10 s, ${line}`}
      </p>
      {projects.length === 0 ? null : (
        <Records
          id="remote-projects"
          label="Projects with remote steps"
          columns={REMOTE_PROJECT_COLUMNS}
          rows={projects.map((p) => ({
            project: p.project,
            admitted: p.admitted ? 'Yes' : 'No, its steps stay on the mini',
            declared: p.declared.length === 0 ? '–' : p.declared.join(', '),
            away: p.placedVps,
            mini: p.placedMini,
          }))}
          rowId={(r) => r.project}
          empty="No project declares a step remote."
        />
      )}
      <Records
        id="remote-steps"
        label="Remote steps"
        columns={REMOTE_STEP_COLUMNS}
        rows={steps.map((r) => ({
          step: checkName(r.step),
          away: r.vpsRuns,
          mini: r.miniRuns,
          placed: String(r.placed.vps),
          kept: `slot free ${r.placed.free}, no room ${r.placed.noRoom}, not sooner ${r.placed.notSooner}, benched ${r.placed.benched}`,
          bench: benchWords(r),
        }))}
        rowId={(r) => r.step}
        empty="No step declared remote was placed in this window."
      />
    </>
  )
}

function StepsByHost({ model }: { model: Model }) {
  const word = machineWords(useMachines().data?.machines)
  const rows = model.tests.byHost.map((h) => ({
    id: h.host,
    host: word(h.host),
    runs: h.runs,
    failed: h.failed,
    minutes: String(one(h.minutes)),
    wait50: dash(h.waitP50Ms, msWords),
    wait90: dash(h.waitP90Ms, msWords),
    run50: dash(h.durationP50Ms, msWords),
    disagreed: h.disagreed,
  }))
  return (
    <Part title="Steps by host" summary="Test steps of the window on each host">
      <Records
        id="host-steps"
        label="One row per host"
        columns={HOST_COLUMNS}
        rows={rows}
        rowId={(r) => r.id}
        empty={NO_STEP}
      />
      <RemoteSteps model={model} />
    </Part>
  )
}

type TopStepView = { name: string; runs: number; peak: string; p80: string; duration: string; wait: string }
const topStep = col<TopStepView>()
const TOP_STEP_COLUMNS = [
  topStep.entity('name', { header: 'Step', priority: 1 }),
  topStep.number('runs', { header: 'Runs', priority: 2 }),
  topStep.text('peak', { header: 'Peak', priority: 1 }),
  topStep.text('p80', { header: '80th pct', priority: 2 }),
  topStep.text('duration', { header: 'Duration', priority: 2 }),
  topStep.text('wait', { header: 'Wait', priority: 2 }),
]

type EdgeView = {
  source: string
  by: string
  added: number
  needed: number
  notNeeded: number
  unknown: number
  removed: number
  share: string
}
const edge = col<EdgeView>()
const EDGE_COLUMNS = [
  edge.entity('by', { header: 'Added by', priority: 1 }),
  edge.number('added', { header: 'Edges', priority: 1 }),
  edge.number('needed', { header: 'Needed', priority: 2 }),
  edge.number('notNeeded', { header: 'Not needed', priority: 2 }),
  edge.number('unknown', { header: 'Not measured', priority: 2 }),
  edge.number('removed', { header: 'Taken back', priority: 2 }),
  edge.text('share', { header: 'Share not needed', priority: 1 }),
]

/** What the capacity loop did over the window, and the tables behind it. */
function CapacityLoop({ model }: { model: CapacityLoopModel }) {
  const wait = model.slotWait
  const newest = model.reaped.newest[0]
  return (
    <>
      <Part title="Over the window" words={['issues closed', 'load ceiling', 'test slot wait']}>
        <Facts
          rows={[
            {
              label: 'Issues closed',
              value: `${perDayWords(model.throughput.total, model.days)} (${model.throughput.total})`,
            },
            { label: 'Minutes over load ceiling', value: String(model.minutesOverCeiling.total) },
            {
              label: 'Test slot wait',
              value:
                wait.n === 0
                  ? 'No steps recorded yet'
                  : `median ${msWords(wait.p50Ms)}, 90th percentile ${msWords(wait.p90Ms)}`,
            },
          ]}
        />
      </Part>
      <Part title="Steps by peak memory" summary="Test-slot steps with the largest peak memory in the window">
        <Records
          id="top-steps"
          label="Peak memory by step"
          columns={TOP_STEP_COLUMNS}
          rows={model.topSteps.map((s) => ({
            name: s.name,
            runs: s.runs,
            peak: mibWords(s.maxPeakMib),
            p80: mibWords(s.p80PeakMib),
            duration: msWords(s.medianDurationMs),
            wait: msWords(s.medianWaitMs),
          }))}
          rowId={(r) => r.name}
          empty="No steps recorded yet."
        />
      </Part>
      <Part
        title="Edges by shared files"
        summary="After edges triage and the queue loop added, and whether the two Issues shared a file"
      >
        <Records
          id="edges"
          label="After-edges by author"
          columns={EDGE_COLUMNS}
          rows={model.edges.bySource.map((s) => ({
            source: s.source,
            by: `${edgeSourceWords(s.source)}${s.stopped ? ' (no new edges)' : ''}`,
            added: s.added,
            needed: s.needed,
            notNeeded: s.notNeeded,
            unknown: s.unknown,
            removed: s.removed,
            share: s.notNeededShare === null ? 'none measured' : percentWords(s.notNeededShare),
          }))}
          rowId={(r) => r.source}
          empty="No edge added in the window."
        />
      </Part>
      <p className="flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
        <span>
          <span className="tabular-nums">{model.reaped.total}</span> processes of closed attempts ended by the
        </span>
        <span className="inline-flex items-center">
          reaper
          <InfoHint word={CAPACITY_HINT.reaped} />
        </span>
        <span>
          {newest
            ? `in the window; the newest ${newest.comm} (by ${newest.reason}) at ${stampWords(newest.at)}`
            : 'in the window'}
        </span>
      </p>
      <Facts rows={constantRows(model.constants).map((row) => ({ label: row.label, value: row.value }))} />
    </>
  )
}

const STATUS_KEYS = ['open', 'shipped', 'moved', 'flat', 'worse', 'dropped', 'unmeasured'] as const
type StatusKey = (typeof STATUS_KEYS)[number]
type FindingView = {
  id: string
  project: string
  measures: string
  before: string
  target: string
  after: string
  status: StatusKey
  reason: string
  issue: string
}
const finding = col<FindingView>()
const FINDING_COLUMNS = [
  finding.entity('project', { header: 'Project', href: (r) => projectHref(r.project), priority: 1 }),
  finding.text('measures', { header: 'Measures', priority: 2 }),
  finding.text('before', { header: 'Before', priority: 2 }),
  finding.text('target', { header: 'Target', priority: 2 }),
  finding.text('after', { header: 'After', priority: 1 }),
  finding.status('status', {
    header: 'Status',
    options: STATUS_KEYS,
    labels: Object.fromEntries(STATUS_KEYS.map((k) => [k, STATUS[k]?.label ?? k])) as Record<StatusKey, string>,
    tone: (value) => STATUS[value]?.tone ?? 'neutral',
    sub: (r) => r.reason,
    priority: 1,
  }),
  finding.link('issue', {
    header: 'Issue',
    href: (r) => (r.issue === '' ? undefined : navTarget(linkOptions({ to: '/issues/$id', params: { id: r.issue } }))),
    label: (r) => (r.issue === '' ? '–' : `#${r.issue}`),
    priority: 2,
  }),
]

function Improvements({ model }: { model: Model }) {
  const rows = model.improvements.map((f) => ({
    id: f.id,
    project: f.project,
    measures: f.subject === '*' ? kpiLabel(f.kpi) : `${kpiLabel(f.kpi)}, ${f.subject}`,
    before: kpiValue(f.kpi, f.before),
    target: kpiValue(f.kpi, f.target),
    after: f.after === null ? 'not read' : kpiValue(f.kpi, f.after),
    status: STATUS_KEYS.find((k) => k === f.status) ?? 'unmeasured',
    reason: f.reason ?? '',
    issue: f.issue === null ? '' : issueNumber(f.issue),
  }))
  return (
    <Part title="Improvements" summary="What the loop filed, before and after">
      <Records
        id="improvements"
        label="Improvement findings"
        columns={FINDING_COLUMNS}
        rows={rows}
        rowId={(r) => r.id}
        empty="The loop has filed no improvement yet. One shows here once the loop files it."
      />
    </Part>
  )
}

/** One detail, closed until opened; its body is not drawn while closed, so a chart measures itself when it appears. */
function Detail({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Fold title={title} count={count} open={open} onOpenChange={setOpen}>
      {open ? <div className="grid min-w-0 gap-6">{children}</div> : null}
    </Fold>
  )
}

/** Everything behind the page's answers: the host over time, the queue, the cost, the capacity loop and its findings. */
export function Details({
  model,
  loop,
  mini,
}: {
  model: Model
  loop: CapacityLoopModel | undefined
  /** The mini's CPU and memory together. */
  mini: ReactNode
}) {
  return (
    <Section title="History and cost">
      <div className="grid gap-2">
        <Detail title="Host history">
          <p className="text-sm text-muted-foreground">{model.answers.host.sentence}</p>
          {mini}
          <Timeline model={model} />
          <Processes model={model} />
        </Detail>
        <Detail title="Queue over time">
          <Suspense fallback={<Loading height={HOST_CARD_HEIGHT} />}>
            <QueueChart />
          </Suspense>
        </Detail>
        <Detail title="Queue and lead time">
          <Reasons model={model} />
          <LeadTime model={model} />
        </Detail>
        <Detail title="Memory by class and tenant">
          <Classes model={model} />
          <Tenants model={model} />
        </Detail>
        <Detail title="Project scorecard">
          <Scorecard model={model} />
        </Detail>
        <Detail title="Steps by host">
          <StepsByHost model={model} />
        </Detail>
        {loop ? (
          <Detail title="Capacity loop">
            <CapacityLoop model={loop} />
          </Detail>
        ) : null}
        <Detail title="Improvements ledger">
          <Improvements model={model} />
        </Detail>
      </div>
    </Section>
  )
}
