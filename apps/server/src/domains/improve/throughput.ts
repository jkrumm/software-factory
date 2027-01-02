/**
 * The throughput loop's rules, with no I/O: what a day's facts rank as costs, the one improvement a project is asked for,
 * the figure that ledger row is measured by, and whether the figure moved three days after the ship. Costs are minutes of
 * the host's capacity (slot-minutes of failed or over-budget runs, minutes of queue or of a process that kept growing), so
 * the largest is the one worth a lead's time.
 */
import { whenWords, dayWords } from '@software-factory/contract'
import type { LostCause } from '@software-factory/contract'
import { CAUSE_WORDS } from './lost.ts'
import { movedDown, READ_AFTER_DAYS, type ClosedFinding } from './ledger.ts'
import { subjectKeyOf, type Finding } from './selfwatch-model.ts'
import {
  BASELINE_DAYS,
  DEFAULT_TENANT_BUDGET_MIB,
  DEFAULT_PEAK_MIB,
  PROCESS_GROWTH_MIB,
  QUEUE_PROJECT,
  SLOT_MEMORY_MIB,
  TENANT_DAY_HOURS,
  TENANT_GROWTH_MIB,
  isCompiler,
  isFileEventsDaemon,
  isKernelTask,
  isSharedMemoryProgram,
  isTransientScanner,
  isVmTenant,
  WAIT_SUBJECTS,
  type WaitSubject,
} from '../../kernel/throughput-limits.ts'

export const THROUGHPUT_KPIS = [
  'slot_minutes_per_issue',
  'step_peak_mib',
  'process_growth_mib',
  'queued_minutes',
  'tenant_class_mib',
  'tenant_growth_mib',
  'kept_home_minutes',
  'lost_minutes',
  'ci_gate_minutes',
] as const
export type ThroughputKpi = (typeof THROUGHPUT_KPIS)[number]

/**
 * Figures no finder files any more. The ledger still holds their rows, which are read, titled and judged as before.
 * `failed_run_minutes`: a failed run is mostly a red the change itself made, so the figure follows the work, not the fix.
 */
const RETIRED_KPIS = ['failed_run_minutes'] as const
/** Every figure a stored finding can name. */
export const LEDGER_KPIS = [...THROUGHPUT_KPIS, ...RETIRED_KPIS] as const
export type LedgerKpi = (typeof LEDGER_KPIS)[number]

/** The window the ranking reads, and the window a ship is measured over. */
export const RANK_DAYS = 7
/** The newest days of the ranking window: a cost they already left behind is not asked for again. */
export const RECENT_DAYS = 3
const DAY_MS = 86_400_000
const AFTER_DELAY_MS = READ_AFTER_DAYS.throughput * DAY_MS

/** A lost cause is a finding when this many ships hit it in the ranking window, or it cost `MIN_COST_MINUTES`. */
const MIN_LOST_SHIPS = 3
/** A finding costing less than this many minutes in the ranking window is not worth an Issue. */
const MIN_COST_MINUTES = 30
/** Slot-minutes per closed Issue is a finding when it is this far above the project's median of the 14 days before. */
const PER_ISSUE_FACTOR = 1.25
/** Steps left out of slot-minutes per closed Issue are named in its finding from this share of the repo's slot-minutes on. */
const LEFT_OUT_SHARE = 0.25
/** The most left-out steps a finding names. */
const LEFT_OUT_LISTED = 5
/** The KPIs counted from single runs: a shipped fix of one retires the project's runs from before it (`lastFixes`). */
const RUN_KPIS: readonly string[] = ['step_peak_mib', 'kept_home_minutes']
/** A step peak is not read again from fewer runs than this since the last fix: one run is no percentile. */
const MIN_RUNS_SINCE_FIX = 3
/** The most runs a finding lists. */
const RUNS_LISTED = 20
/** The share of `before` a time figure is asked to fall to. */
const TARGET_SHARE = 0.5
/** A week of fewer green CI runs than this has no median to compare. */
const CI_MIN_RUNS = 20
/** CI got slower when the week's median is this many times the one before, and this many minutes above it. */
const CI_SLOWER_FACTOR = 1.5
const CI_SLOWER_MINUTES = 2
/** A batch run holds every test back from the changes behind it: its week's median has a limit of its own. */
const BATCH_LIMIT_MINUTES = 15
/** A repo runs few batches a week: this many are a median. */
const BATCH_MIN_RUNS = 5

/** One week (or any window) of a workflow's green runs. */
export interface CiWeek {
  runs: number
  /** the median minutes of a run; 0 with no run */
  minutes: number
  /** the median of each run's longest runner wait, in minutes; null: no run stored one */
  waitMinutes: number | null
  /** the job that was most often the run's slowest, with its median minutes; null: none is stored */
  slowestJob: { name: string; minutes: number } | null
}

/**
 * How long one workflow of a project takes to answer: its green push runs where the project ships by push, else the green
 * pull request runs of its CI workflow, and its green batch runs where it has a `batch`. `before` is the window of the same length before, read for a ranking only.
 */
export interface CiFact {
  project: string
  workflow: string
  event: 'push' | 'pull_request' | 'batch'
  now: CiWeek
  before: CiWeek | null
}

/** What a finding of a CI run is named by: one file can run both a pull request's checks and the batch. */
const ciSubject = (c: CiFact): string => (c.event === 'batch' ? `${c.workflow} batch` : c.workflow)
const ciMinRuns = (c: CiFact): number => (c.event === 'batch' ? BATCH_MIN_RUNS : CI_MIN_RUNS)

/** One finished test-slot step, as a finding lists the runs behind its figure. */
export interface StepRun {
  at: Date
  name: string
  minutes: number
  peakMib: number | null
  exitCode: number | null
  commit: string | null
  /** the last directory of where it was started: a lead's worktree names its Issue */
  dir: string | null
}

/** The host in the window `[from, to)`, as the loop reads it: raw figures per project, thresholds not applied. */
export interface WindowFacts {
  days: number
  runs: {
    project: string
    runs: number
    failedRuns: number
    failedMinutes: number
    minutes: number
  }[]
  /**
   * slot minutes and Issues closed `done` in the window; the median of the same ratio per day over the 14 days before (null:
   * none). `leftOutMinutes`: the steps in neither figure, whose name the baseline holds on too few days; `leftOutSteps`:
   * the same minutes by name
   */
  perIssue: {
    project: string
    minutes: number
    closed: number
    baselineMedian: number | null
    leftOutMinutes?: number
    leftOutSteps?: { name: string; minutes: number }[]
  }[]
  /** per project and tier: runs with a peak, their 90th percentile, the project's peak budget and the minutes of runs over it */
  steps: {
    project: string
    tier: string
    runs: number
    peakP90Mib: number
    budgetMib: number
    overMinutes: number
    /** the runs over the budget */
    over?: StepRun[]
  }[]
  /** a process whose footprint grew between its first and last notable minute in the window */
  processes: { name: string; class: string; project: string; grownMib: number; minutes: number }[]
  /** the minutes queued Issues waited for a reason a lead can cut, per reason and the project it is acted on */
  waits: WaitFact[]
  /** since when waits are counted (the first stored stretch), `waits` empty for a window that began before; null or absent: none is stored */
  waitsCountedSince?: Date | null
  /** the tenant class (launchd jobs and VMs) as the hourly rollups of the window give it */
  tenants: TenantFacts
  /** the mini runs whose stored reason a repo or the factory can remove, per project, step and reason */
  keptHome: KeptHomeFact[]
  /** the minutes closed changes lost per cause (`factory.way_time`); absent: not read */
  lost?: LostFact[]
  /** the step runs per project and tier, before the peak rules: a tier with none in the recent window is gone (`alreadyAtTarget`); absent: not read */
  tierRuns?: { project: string; tier: string; runs: number }[]
  /** the green CI runs per project and workflow file (`factory.ci_runs`); absent: not read */
  ci?: CiFact[]
}

/** One cause of lost minutes in the window: how many ships it hit, their minutes and the products. */
export interface LostFact {
  cause: LostCause
  ships: number
  minutes: number
  products: { project: string; ships: number; minutes: number }[]
  /** the ships that lost the most, largest first */
  worst: { issue: string; project: string; minutes: number }[]
}

/** Mini runs of one step for one stored reason (`step_placements.why`), and the minutes they queued for the mini. */
export interface KeptHomeFact {
  project: string
  /** the step's name, a lead's `factory-<issue>-<attempt> ` prefix left off */
  step: string
  why: string
  runs: number
  minutes: number
}

/** Who can remove a reason: the repo itself, or only the factory's code. It is the finding's subject. */
type Remover = 'repo' | 'factory'

/**
 * The stored reasons that can be removed, each with the entry of docs/ci-patterns.md that removes it. The first match
 * counts; a reason none matches is left out. The words are the ones `app/capacity-slots.ts` and `kernel/step-hosts.ts` write.
 */
const REMOVALS: readonly { words: string; by: Remover; pattern: string; fix: string }[] = [
  {
    words: 'is not named',
    by: 'repo',
    pattern: 'Name every step',
    fix: 'name the step in project.yaml `steps:`, one label for one Makefile target',
  },
  {
    words: 'by its path on this host',
    by: 'repo',
    pattern: 'Say that a step may leave',
    fix: 'declare the step `remote: true` in project.yaml',
  },
  {
    words: 'names no bun',
    by: 'repo',
    pattern: 'Say which bun a step runs',
    fix: 'set `packageManager` in package.json, or `bun:` on the step',
  },
  {
    words: 'belongs to no project',
    by: 'repo',
    pattern: 'Give the repo a project.yaml',
    fix: 'add project.yaml and follow the repo as a project',
  },
  {
    words: 'it needed the network off the mini',
    by: 'repo',
    pattern: 'Declare that a step needs the network',
    fix: 'declare `needs: [network]` and `remote: true` on the step in project.yaml',
  },
  {
    words: 'it wrote files off the mini',
    by: 'repo',
    pattern: 'Leave the tree as it was',
    fix: 'have the step write only ignored or temporary files',
  },
  {
    words: 'was red on',
    by: 'repo',
    pattern: 'Be green on every step host',
    fix: 'fix what differs on the step host (image, needs, timing)',
  },
  {
    words: 'it disagreed',
    by: 'repo',
    pattern: 'Be green on every step host',
    fix: 'fix what differs on the step host (image, needs, timing)',
  },
  {
    words: 'after a red on',
    by: 'factory',
    pattern: 'Confirm a red on another machine',
    fix: 'let another step host confirm the red',
  },
  {
    words: 'is not admitted to',
    by: 'factory',
    pattern: 'Admit the repo to a step host',
    fix: 'give the step hosts `*` or add the repo to their list (FACTORY_STEP_HOSTS)',
  },
  {
    words: 'outside the worktree',
    by: 'factory',
    pattern: 'Run a step from inside the worktree',
    fix: 'have the factory read the command (a shell or timer around a step) or tell leads not to wrap one',
  },
]

const removalOf = (why: string) => REMOVALS.find((r) => why.includes(r.words))

/** Whether an entry removes a stored reason: a test holds every word the read counts as removable against it. */
export const hasRemoval = (why: string): boolean => removalOf(why) !== undefined

/** The reasons of one finding: a repo's own, or (filed on the factory) every project's that only its code can remove. */
const keptBy = (facts: WindowFacts, project: string, by: string) =>
  facts.keptHome.flatMap((k) => {
    const removal = removalOf(k.why)
    if (removal?.by !== by || (by === 'repo' && k.project !== project)) return []
    return [{ ...k, removal }]
  })

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)

function keptHomeCandidates(facts: WindowFacts): Candidate[] {
  const days = Math.max(1, facts.days)
  const owners = new Map<string, { project: string; by: Remover }>()
  for (const k of facts.keptHome) {
    const by = removalOf(k.why)?.by
    if (!by) continue
    const project = by === 'factory' ? QUEUE_PROJECT : k.project
    owners.set(`${project}:${by}`, { project, by })
  }
  return [...owners.values()].flatMap(({ project, by }) => {
    const kept = keptBy(facts, project, by)
    const minutes = sum(kept.map((k) => k.minutes))
    const largest = kept.toSorted((a, b) => b.minutes - a.minutes || a.step.localeCompare(b.step))
    const top = largest[0]
    if (!top || minutes < MIN_COST_MINUTES) return []
    const perDay = minutes / days
    const line = (k: (typeof kept)[number]) =>
      `${k.step}: ${k.runs} runs, ${minutesText(k.minutes)} queued, "${k.why}" (docs/ci-patterns.md "${k.removal.pattern}")`
    const rest = largest.length - RUNS_LISTED
    return [
      {
        project,
        kpi: 'kept_home_minutes' as const,
        subject: by,
        label: `steps queued ${minutesText(minutes)} for the mini for a reason ${by === 'repo' ? 'this repo' : 'the factory'} can remove; the largest: \`${top.step}\` with ${top.runs} runs and ${minutesText(top.minutes)}, stored reason "${top.why}". Entry "${top.removal.pattern}" of docs/ci-patterns.md (repo software-factory): ${top.removal.fix}`,
        value: round(perDay),
        unit: 'minutes/day',
        target: round(perDay * TARGET_SHARE),
        costMinutes: round(minutes),
        query: `the wait_ms of these steps' mini runs in step_costs; \`factory read machine-use ${READ_HOURS} --format json | .miniCauses\` for the runs per reason`,
        evidence: [...largest.slice(0, RUNS_LISTED).map(line), ...(rest > 0 ? [`${rest} more`] : [])],
      },
    ]
  })
}

/**
 * The tenant class over a window, from `host_class_hours`: means are the summed MiB-minutes over the sampled hours times 60,
 * so an hour a tenant is absent counts 0 (a cluster's shared mapping is counted once, as the class rows store it).
 */
export interface TenantFacts {
  /** the hours of the window with class rows; 0 means the window has no reading */
  hours: number
  /** the class's mean footprint over the window, MiB */
  classMib: number
  /** every tenant's mean footprint over the window, largest first */
  members: { tenant: string; mib: number }[]
  /** with a baseline: each tenant's mean over the window's newest 24 hours, and its median over the 14 days before them (null: too short a past to say) */
  day: { tenant: string; mib: number; medianMib: number | null }[]
}

/** Where tenant findings are filed (the repo that owns the host's configuration) and the class's budget. */
export interface TenantPolicy {
  project: string
  budgetMib: number
}

/**
 * Queue minutes the reason held Issues by itself (`factory.queue_alone`), clipped to the window, for one reason of `WAIT_SUBJECTS`. A memory or account wait
 * is the factory's to cut (`project` is the factory); a claim or lane wait is a repo's (`project` is that repo). A claim or
 * lane wait is never a candidate: its cap is the owner's setting (the weekly retro recommends). The ledger still reads it as
 * the after of an earlier finding.
 */
export interface WaitFact {
  reason: WaitSubject
  project: string
  minutes: number
  /** the distinct Issues that waited */
  issues: number
  /** the repos the waiting Issues belonged to, the most minutes first */
  repos: { project: string; minutes: number }[]
}

/** One thing that costs capacity, with the figure that measures it. */
export interface Candidate {
  project: string
  kpi: ThroughputKpi
  subject: string
  label: string
  /** per day for a minutes figure, a peak or a ratio otherwise */
  value: number
  unit: string
  target: number
  costMinutes: number
  query: string
  /** the runs the figure was computed from, one line each; absent for a figure no single run makes */
  evidence?: string[]
  /** said before the label, when the label alone would mislead */
  lead?: string
  /** set when only the runs since a shipped fix were counted */
  since?: FixShip
}

/** A shipped improvement of a project's KPI. */
export interface FixShip {
  at: Date
  issueId: string
}

const runLine = (r: StepRun): string =>
  [
    `${r.at.toISOString().slice(0, 16)}Z ${r.name}`,
    r.peakMib === null ? null : `peak ${r.peakMib} MiB`,
    `${Math.round(r.minutes * 10) / 10} min`,
    r.exitCode === null ? 'no exit code' : `exit ${r.exitCode}`,
    r.commit === null ? null : `commit ${r.commit.slice(0, 8)}`,
    r.dir === null ? null : `in ${r.dir}`,
  ]
    .filter((part) => part !== null)
    .join(', ')

/** The listed runs, largest first by `size`, and how many are left out. */
const evidenceOf = (runs: readonly StepRun[] | undefined, size: (r: StepRun) => number): { evidence?: string[] } => {
  if (!runs || runs.length === 0) return {}
  const listed = runs
    .toSorted((a, b) => size(b) - size(a) || b.at.getTime() - a.at.getTime())
    .slice(0, RUNS_LISTED)
    .map(runLine)
  const rest = runs.length - listed.length
  return { evidence: rest > 0 ? [...listed, `${rest} more`] : listed }
}

const byCost = (a: Candidate, b: Candidate): number =>
  b.costMinutes - a.costMinutes ||
  a.project.localeCompare(b.project) ||
  a.kpi.localeCompare(b.kpi) ||
  a.subject.localeCompare(b.subject)

const round = (value: number, decimals = 1): number => Math.round(value * 10 ** decimals) / 10 ** decimals

const READ_HOURS = '--hours 168'
const READ = `factory read throughput ${READ_HOURS}`
const MINUTES_PER_DAY = 1440

const gib = (mib: number): string => `${round(mib / 1024)} GiB`

const minutesText = (minutes: number): string => `${Math.round(minutes)} min`
const hitMost = (repos: WaitFact['repos']): string =>
  repos.length === 0
    ? ''
    : `; hit most: ${repos
        .slice(0, 3)
        .map((r) => `${r.project} ${minutesText(r.minutes)}`)
        .join(', ')}`
/** The waits that rank: the factory's own to cut. A claim or lane wait is a repo's cap, the owner's setting. */
type RankedWait = WaitFact & { reason: 'memory' | 'account' }
const isRanked = (q: WaitFact): q is RankedWait => q.reason === 'memory' || q.reason === 'account'

/** What a wait finding says it measured, and who it hit. */
function waitLabel(q: RankedWait): string {
  const issues = `${q.issues} Issue${q.issues === 1 ? '' : 's'}`
  switch (q.reason) {
    case 'memory':
      return `${round(q.minutes)} minutes queued for host memory alone by ${issues}${hitMost(q.repos)}`
    case 'account':
      return `${round(q.minutes)} minutes queued for an account (its window closed) alone by ${issues}${hitMost(q.repos)}`
  }
}

/** The read that shows a wait finding's figure again. */
function waitQuery(q: RankedWait, days: number): string {
  const kinds = WAIT_SUBJECTS[q.reason].map((k) => `.kind == "${k}"`).join(' or ')
  return `\`factory read capacity-loop --days ${days} | .queueByReason[] | select(${kinds})\` (aloneHours, divided by the ${days} days)`
}

/** The end of a slot-minutes label: the left-out steps by name, when they are a large share of what the repo ran. */
function leftOutText(p: WindowFacts['perIssue'][number]): string {
  const left = p.leftOutMinutes ?? 0
  if (left <= 0 || left < (p.minutes + left) * LEFT_OUT_SHARE) return ''
  const steps = (p.leftOutSteps ?? []).toSorted((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name))
  const listed = steps.slice(0, LEFT_OUT_LISTED).map((s) => `\`${s.name}\` ${minutesText(s.minutes)}`)
  const rest = steps.slice(LEFT_OUT_LISTED)
  if (rest.length > 0) listed.push(`${rest.length} more ${minutesText(sum(rest.map((s) => s.minutes)))}`)
  return `; not counted, because the baseline does not hold them: ${minutesText(left)} of steps (${listed.join(', ')})`
}

/** What the window's facts rank as costs, largest first (then project, kpi, subject). */
export function rankCandidates(facts: WindowFacts, tenants: TenantPolicy | null = null): Candidate[] {
  const found: Candidate[] = []
  const days = Math.max(1, facts.days)
  for (const p of facts.perIssue) {
    if (p.closed < 2 || p.baselineMedian === null || p.baselineMedian <= 0) continue
    const ratio = p.minutes / p.closed
    if (ratio < p.baselineMedian * PER_ISSUE_FACTOR) continue
    const costMinutes = (ratio - p.baselineMedian) * p.closed
    if (costMinutes < MIN_COST_MINUTES) continue
    found.push({
      project: p.project,
      kpi: 'slot_minutes_per_issue',
      subject: '*',
      label: `${round(ratio)} slot-minutes per closed Issue against a 14-day median of ${round(p.baselineMedian)}${leftOutText(p)}`,
      value: round(ratio),
      unit: 'slot-minutes/Issue',
      target: round(p.baselineMedian),
      costMinutes: round(costMinutes),
      query: `${READ} | .project[] | select(.repo == "${p.project}") | .slot.minutesPerClosedIssue${
        p.leftOutMinutes
          ? ` (that read counts every step; this figure leaves out ${round(p.leftOutMinutes)} min of steps whose name its baseline does not hold)`
          : ''
      }`,
    })
  }
  for (const s of facts.steps) {
    if (s.peakP90Mib <= s.budgetMib || s.overMinutes < 1) continue
    found.push({
      project: s.project,
      kpi: 'step_peak_mib',
      subject: s.tier,
      label: `the ${s.tier} step peaks at ${s.peakP90Mib} MiB (90th percentile of ${s.runs} runs)`,
      value: s.peakP90Mib,
      unit: 'MiB',
      target: s.budgetMib,
      costMinutes: round(s.overMinutes),
      query: `step_costs of ${s.project}, tier ${s.tier}: the 90th percentile of peak_rss_mib; \`${READ} | .project[] | select(.repo == "${s.project}") | .slot.peakMib\` for the largest`,
      ...evidenceOf(s.over, (run) => run.peakMib ?? 0),
    })
  }
  for (const p of facts.processes) {
    // a tenant's growth is `tenant_growth_mib`'s, filed on the repo that owns the host's configuration; an owner's process
    // (an app, a terminal's `npm` or `bun`) runs no code of a repo here, so no Issue can shrink it
    if (
      p.grownMib < PROCESS_GROWTH_MIB ||
      isSharedMemoryProgram(p.name) ||
      isFileEventsDaemon(p.name) ||
      isKernelTask(p.name) ||
      isTransientScanner(p.name) ||
      isCompiler(p.name) ||
      p.class === 'tenant' ||
      p.class === 'owner'
    )
      continue
    found.push({
      project: p.project,
      kpi: 'process_growth_mib',
      subject: p.name,
      label: `${p.name} (${p.class}) grew by ${p.grownMib} MiB over ${p.minutes} notable minutes`,
      value: p.grownMib,
      unit: 'MiB',
      target: PROCESS_GROWTH_MIB / 2,
      costMinutes: p.minutes,
      query: `${READ} | .host.topProcesses[] | select(.name == "${p.name}") | .grownMib`,
    })
  }
  for (const q of facts.waits) {
    if (!isRanked(q) || q.minutes < MIN_COST_MINUTES) continue
    const perDay = q.minutes / days
    found.push({
      project: q.project,
      kpi: 'queued_minutes',
      subject: q.reason,
      label: waitLabel(q),
      value: round(perDay),
      unit: 'minutes/day',
      target: round(perDay * TARGET_SHARE),
      costMinutes: round(q.minutes),
      query: waitQuery(q, days),
    })
  }
  found.push(...keptHomeCandidates(facts))
  if (tenants) found.push(...tenantCandidates(facts, tenants))
  found.push(...lostCandidates(facts))
  found.push(...ciCandidates(facts))
  // value and target are stored at the precision the text prints, so this is the printed comparison: a figure that
  // prints as its target is no finding, since no change could show as an improvement at that precision
  return found.filter((c) => c.value > c.target).toSorted(byCost)
}

const ciWeekWords = (week: CiWeek): string =>
  [
    `median ${week.minutes} minutes over ${week.runs} runs`,
    week.slowestJob
      ? `slowest job \`${week.slowestJob.name}\` ${week.slowestJob.minutes} minutes`
      : 'slowest job not stored',
    week.waitMinutes === null ? 'runner wait not stored' : `median runner wait ${week.waitMinutes} minutes`,
  ].join(', ')

const ciQuery = (c: CiFact, runs: string): string =>
  `factory.ci_runs of ${c.project}, workflow_file ${c.workflow}, ${runs}: the median of finished_at - started_at over the green runs (newest attempt, no stand-in) of each week`

/** The batch runs of a week over their limit: the cost is the minutes they took beyond it. */
function batchCandidates(c: CiFact): Candidate[] {
  const { now, before } = c
  if (now.runs < BATCH_MIN_RUNS) return []
  return [
    {
      project: c.project,
      kpi: 'ci_gate_minutes',
      subject: ciSubject(c),
      label: `the median green batch run of ${c.workflow} takes ${now.minutes} minutes, over the limit of ${BATCH_LIMIT_MINUTES}`,
      value: now.minutes,
      unit: 'minutes',
      target: BATCH_LIMIT_MINUTES,
      costMinutes: round((now.minutes - BATCH_LIMIT_MINUTES) * now.runs),
      query: ciQuery(c, 'event workflow_dispatch (batch runs)'),
      evidence: [
        ...(before && before.runs > 0 ? [`week before: ${ciWeekWords(before)}`] : []),
        `newest week: ${ciWeekWords(now)}`,
      ],
    },
  ]
}

/**
 * A workflow whose green runs got clearly slower from one week to the next: the cost is the minutes its runs waited longer.
 * A batch run is held to its limit instead.
 */
function ciCandidates(facts: WindowFacts): Candidate[] {
  return (facts.ci ?? []).flatMap((c) => {
    if (c.event === 'batch') return batchCandidates(c)
    const { now, before } = c
    if (!before || now.runs < CI_MIN_RUNS || before.runs < CI_MIN_RUNS) return []
    const rise = round(now.minutes - before.minutes)
    if (now.minutes < before.minutes * CI_SLOWER_FACTOR || rise < CI_SLOWER_MINUTES) return []
    const waitRise =
      now.waitMinutes === null || before.waitMinutes === null ? null : round(now.waitMinutes - before.waitMinutes)
    const event = c.event === 'push' ? 'push' : 'pull request'
    return [
      {
        project: c.project,
        kpi: 'ci_gate_minutes' as const,
        subject: c.workflow,
        label: `the median green ${event} run of ${c.workflow} takes ${now.minutes} minutes against ${before.minutes} the week before`,
        ...(waitRise !== null && waitRise >= rise
          ? {
              lead: `the rise is runner wait alone: the median runner wait grew by ${waitRise} minutes, the median run by ${rise}`,
            }
          : {}),
        value: now.minutes,
        unit: 'minutes',
        target: before.minutes,
        costMinutes: round(rise * now.runs),
        query: ciQuery(c, `event ${c.event}`),
        evidence: [`week before: ${ciWeekWords(before)}`, `newest week: ${ciWeekWords(now)}`],
      },
    ]
  })
}

/** The minutes a ship lost are the factory's to repair, whichever product lost them: one candidate per cause, filed on the factory. */
function lostCandidates(facts: WindowFacts): Candidate[] {
  const days = Math.max(1, facts.days)
  return (facts.lost ?? [])
    .filter((l) => l.ships >= MIN_LOST_SHIPS || l.minutes >= MIN_COST_MINUTES)
    .map((l) => ({
      project: QUEUE_PROJECT,
      kpi: 'lost_minutes' as const,
      subject: l.cause,
      label: `${round(l.minutes)} minutes were lost by ${l.ships} ship${l.ships === 1 ? '' : 's'} because ${CAUSE_WORDS[l.cause]}; products hit: ${l.products.map((p) => `${p.project} (${p.ships}, ${round(p.minutes)} min)`).join(', ')}`,
      value: round(l.minutes / days, 2),
      unit: 'minutes/day',
      target: round((l.minutes / days) * TARGET_SHARE, 2),
      costMinutes: round(l.minutes),
      query: `factory issue spans ${l.worst[0]?.issue ?? '<issue>'} | .lost, the minutes per cause of each closed Issue in factory.way_time`,
      evidence: l.worst.map((w) => `${w.issue} (${w.project}): ${round(w.minutes)} min`),
    }))
}

/** A shipped fix of a figure the throughput ledger does not hold: a peak budget breach's Issue. */
export interface ShippedFix extends FixShip {
  project: string
  kpi: ThroughputKpi
}

/** What a fix is of: one project's KPI, whatever its subject. */
export const figureKey = (f: { project: string; kpi: string }): string => `${f.project}:${f.kpi}`

/**
 * The newest fix shipped after `after` of each project's run-counted KPI, by `figureKey`: the ledger's shipped rows and
 * `others`. A KPI not counted from runs has none.
 */
export function lastFixes(
  rows: readonly FindingRow[],
  others: readonly ShippedFix[],
  after: Date,
): Map<string, FixShip> {
  const shipped = rows.flatMap((r) =>
    r.shippedAt ? [{ project: r.project, kpi: r.kpi, at: r.shippedAt, issueId: r.issueId }] : [],
  )
  const last = new Map<string, FixShip>()
  for (const fix of [...shipped, ...others]) {
    if (!RUN_KPIS.includes(fix.kpi) || fix.at <= after) continue
    const seen = last.get(figureKey(fix))
    if (!seen || fix.at > seen.at) last.set(figureKey(fix), { at: fix.at, issueId: fix.issueId })
  }
  return last
}

/**
 * What `facts` of the window since a fix rank for a figure; null when those runs do not (under its threshold, or too few of
 * them for a step's percentile).
 */
export function rankedSince(
  facts: WindowFacts,
  figure: Pick<Candidate, 'project' | 'kpi' | 'subject'>,
): Candidate | null {
  const again = rankCandidates(facts).find((c) => subjectKey(c) === subjectKey(figure))
  if (!again) return null
  if (again.kpi === 'step_peak_mib') {
    const step = facts.steps.find((s) => s.project === again.project && s.tier === again.subject)
    if (!step || step.runs < MIN_RUNS_SINCE_FIX) return null
  }
  return again
}

/** A candidate read again from the window since the last fix, so runs the fix already covered make no finding. */
export function countedSince(facts: WindowFacts, candidate: Candidate, fix: FixShip): Candidate | null {
  const again = rankedSince(facts, candidate)
  if (!again) return null
  // the read that shows the figure again covers the same window as the figure
  const hours = Math.max(1, Math.round(facts.days * 24))
  return { ...again, query: again.query.replace(READ_HOURS, `--hours ${hours}`), since: fix }
}

export const rankOrder = (candidates: readonly Candidate[]): Candidate[] => candidates.toSorted(byCost)

/**
 * The two findings about standing memory, both filed on `policy.project` (a tenant is a launchd job or VM that repo
 * configures). The excess is turned into minutes of capacity as slot-minutes: the minutes a test slot of `SLOT_MEMORY_MIB`
 * (the default step budget) could have held it, over the window for the class and over the newest day for a tenant.
 */
function tenantCandidates(facts: WindowFacts, policy: TenantPolicy): Candidate[] {
  const found: Candidate[] = []
  const { tenants } = facts
  if (tenants.hours === 0) return found
  const days = Math.max(1, facts.days)
  if (tenants.classMib > policy.budgetMib) {
    const largest = tenants.members
      .slice(0, 3)
      .map((m) => `${m.tenant} ${gib(m.mib)}`)
      .join(', ')
    found.push({
      project: policy.project,
      kpi: 'tenant_class_mib',
      subject: '*',
      label: `the tenant class held ${gib(tenants.classMib)} on average over ${round(days)} days against its budget of ${gib(policy.budgetMib)}; the largest tenants: ${largest}`,
      value: round(tenants.classMib, 0),
      unit: 'MiB',
      target: policy.budgetMib,
      costMinutes: round(((tenants.classMib - policy.budgetMib) / SLOT_MEMORY_MIB) * days * MINUTES_PER_DAY),
      query: `${READ} | .host.byCause[] | select(.class == "tenant") | .footprintMib, against .host.tenantBudget.budgetMib; .host.byTenant[] for the tenants`,
    })
  }
  for (const t of tenants.day) {
    if (t.medianMib === null || t.mib - t.medianMib < TENANT_GROWTH_MIB) continue
    // a VM that ran in the past fills up to its ceiling (`isVmTenant`); one that was not there (median 0) is new memory
    if (isVmTenant(t.tenant) && t.medianMib > 0) continue
    found.push({
      project: policy.project,
      kpi: 'tenant_growth_mib',
      subject: t.tenant,
      label: `${t.tenant} held ${gib(t.mib)} on average over the last ${TENANT_DAY_HOURS} hours against a median of ${gib(t.medianMib)} over the 14 days before`,
      value: round(t.mib, 0),
      unit: 'MiB',
      target: round(t.medianMib, 0),
      costMinutes: round(((t.mib - t.medianMib) / SLOT_MEMORY_MIB) * (TENANT_DAY_HOURS * 60)),
      query: `${READ} | .host.byTenant[] | select(.tenant == "${t.tenant}") | .footprintMib; its median of the 14 days before is in \`host_class_hours\` (class tenant, one row per hour)`,
    })
  }
  return found
}

/**
 * The figure of a finding in another window, from the same facts: what the ledger reads as the `after`. Null when the
 * window has nothing to say about it (a project with no run, no Issue closed, no step of the tier); a process or queue
 * that does not appear is 0.
 */
export function figureOf(
  facts: WindowFacts,
  finding: { project: string; kpi: LedgerKpi; subject: string },
): number | null {
  const days = Math.max(1, facts.days)
  switch (finding.kpi) {
    case 'ci_gate_minutes': {
      const c = facts.ci?.find((x) => x.project === finding.project && ciSubject(x) === finding.subject)
      return c && c.now.runs >= ciMinRuns(c) ? c.now.minutes : null
    }
    case 'failed_run_minutes': {
      const r = facts.runs.find((x) => x.project === finding.project)
      return r ? round(r.failedMinutes / days) : null
    }
    case 'slot_minutes_per_issue': {
      const p = facts.perIssue.find((x) => x.project === finding.project)
      return p && p.closed > 0 ? round(p.minutes / p.closed) : null
    }
    case 'step_peak_mib': {
      const s = facts.steps.find((x) => x.project === finding.project && x.tier === finding.subject)
      return s ? s.peakP90Mib : null
    }
    case 'process_growth_mib':
      // a row filed on a compiler before the rule left it out: nothing reads its growth, so no verdict on its fix
      if (isCompiler(finding.subject)) return null
      return Math.max(
        0,
        ...facts.processes
          .filter((x) => x.project === finding.project && x.name === finding.subject)
          .map((x) => x.grownMib),
      )
    case 'queued_minutes': {
      // the one figure of the first rule (`*`: every wait from filing to admission) is not recorded by reason: nothing to read
      if (finding.subject === '*') return null
      const q = facts.waits.find((x) => x.project === finding.project && x.reason === finding.subject)
      return q ? round(q.minutes / days) : 0
    }
    case 'kept_home_minutes':
      // the factory's own figure sums every project's reasons, so any run says the window was read
      return facts.runs.some((x) => finding.subject === 'factory' || x.project === finding.project)
        ? round(sum(keptBy(facts, finding.project, finding.subject).map((k) => k.minutes)) / days)
        : null
    case 'lost_minutes':
      return facts.lost ? round((facts.lost.find((l) => l.cause === finding.subject)?.minutes ?? 0) / days, 2) : null
    case 'tenant_class_mib':
      return facts.tenants.hours === 0 ? null : round(facts.tenants.classMib, 0)
    case 'tenant_growth_mib':
      // a tenant that does not appear in a window with readings held nothing
      return facts.tenants.hours === 0
        ? null
        : round(facts.tenants.members.find((m) => m.tenant === finding.subject)?.mib ?? 0, 0)
  }
}

/** One finding as the ledger stores it (`loop_findings`, `migrations/1061_loop_ledger.sql`); `id` is its Issue. */
export interface FindingRow {
  id: string
  project: string
  kpi: LedgerKpi
  subject: string
  before: number
  target: number
  direction: 'up' | 'down'
  unit: string
  costMinutes: number
  signalId: string | null
  issueId: string
  filedAt: Date
  shippedAt: Date | null
  after: number | null
  afterAt: Date | null
  status: 'open' | 'shipped' | 'moved' | 'flat' | 'worse' | 'dropped' | 'unmeasured'
  reopens: string | null
}

/** An Issue as the ledger step sees it: how it ended and when it shipped. */
export interface IssueFate {
  state: string
  outcome: string | null
  shippedAt: Date | null
}

/** What reading the ledger changes in a row; `null` leaves it. */
export interface LedgerChange {
  id: string
  patch: Partial<Pick<FindingRow, 'status' | 'shippedAt' | 'after' | 'afterAt'>>
}

/**
 * The ledger's reading: an open finding whose Issue shipped is `shipped` with its ship time; one whose Issue closed
 * without shipping is `dropped`; a shipped one whose three days are over is measured over `[shipped, shipped + 3 days)`,
 * moved, flat or worse (`unmeasured` when its window has nothing to say). `measure` is called once per due finding; `undefined` (it could not read) leaves the row for the next pass.
 */
export async function readLedger(
  rows: readonly FindingRow[],
  fates: ReadonlyMap<string, IssueFate>,
  now: Date,
  measure: (row: FindingRow, window: { from: Date; to: Date }) => Promise<number | null | undefined>,
  /** the counting epoch: a shipped finding filed before it has no `before` on this side, so it is `unmeasured`, never judged */
  epoch: Date | null = null,
): Promise<LedgerChange[]> {
  const changes: LedgerChange[] = []
  for (const row of rows) {
    if (epoch !== null && row.status === 'shipped' && row.filedAt < epoch) {
      changes.push({ id: row.id, patch: { status: 'unmeasured', afterAt: now } })
      continue
    }
    if (row.status === 'open' && row.issueId) {
      const fate = fates.get(row.issueId)
      if (fate?.shippedAt) changes.push({ id: row.id, patch: { status: 'shipped', shippedAt: fate.shippedAt } })
      else if (fate?.state === 'closed') changes.push({ id: row.id, patch: { status: 'dropped' } })
      continue
    }
    if (row.status !== 'shipped' || !row.shippedAt) continue
    const to = new Date(row.shippedAt.getTime() + AFTER_DELAY_MS)
    if (to.getTime() > now.getTime()) continue
    const after = await measure(row, { from: row.shippedAt, to })
    if (after === undefined) continue
    changes.push({
      id: row.id,
      patch:
        after === null
          ? { status: 'unmeasured', afterAt: now }
          : { status: movedDown(row.before, after, row.direction), after, afterAt: now },
    })
  }
  return changes
}

/**
 * A project holds one open improvement: while its Issue is not shipped nothing else is filed for it (a shipped one waits for
 * its after without holding, `heldSubjects` keeps its subject out of the ranking). A lost cause holds only itself.
 */
export const holdsProject = (rows: readonly FindingRow[], project: string): boolean =>
  rows.some((r) => r.project === project && r.status === 'open' && r.kpi !== 'lost_minutes')

/** The newest finding row of a subject that did not move, so its Issue's text can name it. */
export function reopenedFrom(
  rows: readonly FindingRow[],
  c: Pick<Candidate, 'project' | 'kpi' | 'subject'>,
): FindingRow | null {
  return (
    rows
      .filter(
        (r) =>
          r.project === c.project &&
          r.kpi === c.kpi &&
          r.subject === c.subject &&
          (r.status === 'flat' || r.status === 'worse'),
      )
      .toSorted((a, b) => b.filedAt.getTime() - a.filedAt.getTime())[0] ?? null
  )
}

/**
 * The subjects the next ranking leaves out: a finding still `open` or `shipped` (its after is not read yet), one that moved
 * while the ranking window still reaches back before its ship (the cost it fixed is still in the window), and one dropped in
 * the last 14 days.
 */
export function heldSubjects(rows: readonly FindingRow[], now: Date): Set<string> {
  const held = new Set<string>()
  for (const r of rows) {
    const sinceFiled = now.getTime() - r.filedAt.getTime()
    const sinceShip = r.shippedAt ? now.getTime() - r.shippedAt.getTime() : Infinity
    if (
      r.status === 'open' ||
      r.status === 'shipped' ||
      (r.status === 'moved' && sinceShip < RANK_DAYS * DAY_MS) ||
      (r.status === 'dropped' && sinceFiled < BASELINE_DAYS * DAY_MS)
    ) {
      held.add(`${r.project}:${r.kpi}:${r.subject}`)
    }
  }
  return held
}

export const subjectKey = (c: Pick<Candidate, 'project' | 'kpi' | 'subject'>): string =>
  `${c.project}:${c.kpi}:${c.subject}`

const num = (value: number): string => {
  const text = value.toFixed(2)
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/** What a `queued_minutes` subject waited for, in a title. */
const QUEUE_WAITS: Record<string, string> = {
  memory: 'host memory',
  account: 'an account',
}

/** The improvement signal's title: stable per project and figure, so a repeat of an open Issue amends it. */
export const improvementTitle = (c: { project: string; kpi: LedgerKpi; subject: string }): string => {
  const what: Record<LedgerKpi, string> = {
    failed_run_minutes: 'cut the slot-minutes lost to failed test runs',
    slot_minutes_per_issue: 'bring the slot-minutes per closed Issue back to the median',
    step_peak_mib: `bring the ${c.subject} step’s peak memory under its budget`,
    process_growth_mib: `stop ${c.subject} growing without bound`,
    queued_minutes: `cut the time Issues wait queued for ${QUEUE_WAITS[c.subject] ?? 'a reason'}`,
    tenant_class_mib: 'bring the standing memory of the tenant class under its budget',
    tenant_growth_mib: `bring ${c.subject} back to the memory it usually holds`,
    kept_home_minutes:
      c.subject === 'factory' ? 'send off the mini what only the factory keeps there' : 'let the steps leave the mini',
    lost_minutes: `stop ships losing minutes because ${CAUSE_WORDS[c.subject as LostCause]}`,
    ci_gate_minutes: `cut the minutes until ${c.subject} answers`,
  }
  return `Throughput: ${what[c.kpi]} in ${c.project}`
}

/**
 * The improvement's text: the measured before, the target, the query, the earlier attempt when this finding comes back,
 * and the figure the ledger stores with the finding.
 */
export function improvementText(c: Candidate, input: { date: string; reopens: FindingRow | null }): string {
  const window = c.since
    ? `since ${whenWords(c.since.at)}, when the last fix of this figure (${c.since.issueId}) shipped; earlier runs are not counted`
    : `in the last ${RANK_DAYS} days`
  const lines = [
    c.kpi === 'lost_minutes'
      ? `Why: in the last ${RANK_DAYS} days ${c.label}. None of these minutes had to happen; the code of this repo repairs the cause.`
      : `Why: ${c.lead ? `${c.lead}; ` : ''}${c.label}. It is the largest measured cost of ${c.project} ${window} (${num(c.costMinutes)} minutes), ranked by the throughput loop without a model.`,
    `Measured before: ${num(c.value)} ${c.unit} (kpi ${c.kpi}${c.subject === '*' ? '' : `, ${c.subject}`}). Target: ${num(c.target)} ${c.unit}.`,
    `Query: ${c.query}.`,
  ]
  if (c.kpi === 'step_peak_mib')
    lines.push(
      `The target is the project's peak budget (\`budgets.peak\` in project.yaml, ${DEFAULT_PEAK_MIB} MiB when none).`,
    )
  if (c.kpi === 'tenant_class_mib' || c.kpi === 'tenant_growth_mib')
    lines.push(
      c.kpi === 'tenant_class_mib'
        ? `The memory is the host's, not this repo's: a tenant is a launchd job or a VM this repo configures. The target is the tenant class's budget (${DEFAULT_TENANT_BUDGET_MIB} MiB). The cost counts the excess as slot-minutes: the minutes a test slot of ${SLOT_MEMORY_MIB} MiB could have held it over ${RANK_DAYS} days.`
        : `The memory is the host's, not this repo's: a tenant is a launchd job or a VM this repo configures. The rule needs no list of tenants: a tenant ${TENANT_GROWTH_MIB} MiB or more above its own median fires it (a VM only when it was not there before: one that ran fills up to its configured ceiling), and the target is that median. The cost counts the excess as slot-minutes over the ${TENANT_DAY_HOURS} hours.`,
    )
  if (input.reopens) {
    lines.push(
      `Comes back: an earlier improvement (${input.reopens.issueId ?? 'no Issue'}) shipped on ${input.reopens.shippedAt ? dayWords(input.reopens.shippedAt) : 'a date not recorded'}; its after of ${num(input.reopens.after ?? 0)} ${c.unit} did not move from ${num(input.reopens.before)}. Find what the earlier change did not reach.`,
    )
  }
  if (c.evidence) {
    const what =
      c.kpi === 'step_peak_mib'
        ? 'Runs over the budget, largest peak first'
        : c.kpi === 'kept_home_minutes'
          ? 'Steps that stayed, by queued minutes'
          : c.kpi === 'lost_minutes'
            ? 'Ships that lost the most'
            : c.kpi === 'ci_gate_minutes'
              ? 'The two weeks'
              : 'Runs that failed, longest first'
    lines.push(`${what}:\n${c.evidence.map((line) => `- ${line}`).join('\n')}`)
  }
  if (c.kpi === 'ci_gate_minutes')
    lines.push('The measured ways to a faster CI are in `docs/ci-patterns.md` of the software-factory repo.')
  lines.push(
    `Change only what moves this figure and keep the same coverage of what ships. Three days after the ship the loop reads the figure again over those days and says whether it moved; if it did not, this comes back.`,
  )
  return lines.join('\n')
}

// ---- budgets --------------------------------------------------------------------------------------------------------------

/** One budget of one project against the last day's runs. */
export interface BudgetFact {
  project: string
  /** the repo text intake knows the project by */
  repo: string
  budget: 'fast' | 'peak' | 'fail'
  /** what the budget says, in words (`90s`, `2GiB`, `10%`) */
  limit: string
  /** the day's figure in words, and whether it is over the limit */
  value: string
  over: boolean
  /** the `fast` budget judges `checks.quick`'s runs: its breach is a `quick_slow` signal of its own, so muting `budget_breach` does not mute it */
  quick?: true
  /** the `fast` budget has had no run to judge although the repo records steps: filed as its own finding, never `over` */
  unmeasured?: boolean
  /** more lines for the lead (the failing steps of a `fail` breach): context, never hashed */
  detail?: string[]
  /** the day's number the breach is filed against, kept in the ledger: ms (`fast`), MiB (`peak`) or the failed share in percent (`fail`) */
  figure?: number
}

/** The budget's name in words: a `fast` budget that judges `checks.quick` is the `quick` one. */
const budgetName = (fact: BudgetFact): string => (fact.quick ? 'quick' : fact.budget)

/** A breach of a project budget as a self-watch finding: one signal on the project's repo until the figure is back inside. */
export function budgetFindings(facts: readonly BudgetFact[]): Finding[] {
  return facts
    .filter((fact) => fact.over || fact.unmeasured)
    .map((fact) => ({
      kind: fact.quick ? ('quick_slow' as const) : ('budget_breach' as const),
      subject: `${fact.project}:${budgetName(fact)}${fact.unmeasured ? ':unmeasured' : ''}`,
      repo: fact.repo,
      title: fact.unmeasured
        ? `Throughput budget: nothing measures the ${budgetName(fact)} budget of ${fact.limit} of ${fact.project}`
        : `Throughput budget: ${fact.project} is over its ${budgetName(fact)} budget of ${fact.limit}`,
      ...(fact.figure === undefined ? {} : { figure: fact.figure }),
      facts: [
        `budget ${budgetName(fact)} of ${fact.project} is ${fact.limit}`,
        fact.unmeasured ? 'no recorded step is a run it judges' : 'the last day is over it',
      ],
      context: [
        fact.unmeasured ? `Nothing is measured: ${fact.value}.` : `Last day: ${fact.value}.`,
        ...(fact.detail ?? []),
        'The budget is `budgets:` in the project’s project.yaml.',
      ],
      reproduce: `factory read throughput --hours 24 | .project[] | select(.repo == "${fact.project}")`,
    }))
}

/**
 * Why a `fail` breach is not filed now, or null to file it (any other finding: null). After the breach's last Issue closed
 * `dropped` (`previous`), only a share worse than the one that Issue was filed against is news.
 */
export function failBreachHeld(finding: Finding, previous: ClosedFinding | undefined): string | null {
  if (finding.kind !== 'budget_breach' || !finding.subject.endsWith(':fail')) return null
  if (previous?.outcome !== 'dropped' || previous.figure === null || finding.figure === undefined) return null
  if (finding.figure > previous.figure) return null
  return `${subjectKeyOf(finding)} (${previous.issue} was dropped at ${previous.figure}%, now ${finding.figure}%)`
}

/** A project's budgets as the loop judges them, with the repo text intake files its signals on. */
export interface ProjectBudgets {
  project: string
  repo: string
  /** the make target of the runs the `fast` budget judges: a step whose name ends in it (`budgetsOf`) */
  fastTarget: string
  /** the measured target is `checks.quick`: its breach is a `quick_slow` signal (`budgetsOf`) */
  quick?: boolean
  fastMs: number | null
  peakMib: number | null
  failShare: number | null
}

/**
 * Whether a candidate's cost is already gone: its figure over the newest days (`recent`, the window a ship is measured over)
 * is at or under the target. A cost fixed days ago still sits in the 7-day total, and an Issue filed for it could only be
 * closed. A figure the recent days cannot give (no run, no closed Issue) says nothing, so the candidate stands, except a
 * step tier the recent days have no run of while the project ran other steps in them: that tier is gone.
 */
export function alreadyAtTarget(recent: WindowFacts, candidate: Candidate): boolean {
  if (stepTierGone(recent, candidate)) return true
  const figure = figureOf(recent, candidate)
  return figure !== null && figure <= candidate.target
}

const stepTierGone = (recent: WindowFacts, candidate: Candidate): boolean => {
  if (candidate.kpi !== 'step_peak_mib' || !recent.tierRuns) return false
  const ranTier = recent.tierRuns.some(
    (t) => t.project === candidate.project && t.tier === candidate.subject && t.runs > 0,
  )
  const ranProject = recent.runs.some((r) => r.project === candidate.project && r.runs > 0)
  return ranProject && !ranTier
}
