import { format } from './format.ts'
import type {
  HygieneFindingRow,
  HygieneFixRow,
  HygieneLifecycleRow,
  HygieneProbeRow,
  PlanRowView,
  ProjectChecks,
  ProjectHygieneModel,
  ProjectIndexRow,
  ProjectPageModel,
  ProjectPlanModel,
  RunwayProject,
  Standing,
} from '@software-factory/contract'
import type { Tone } from '@/components/kit/tone'
import { ageWords } from '@/lib/age'
import { dryWords, planNext } from '@/lib/runway'
import { drainWords } from '@/lib/standing'
import { queueSwitchWords } from '@software-factory/contract'

/** The pure logic of the project screens: words, tones and sums. The reads are `lib/api.ts`, the screens `routes/projects.*`. */

export const PROBE_WORDS: Record<HygieneProbeRow['status'], string> = {
  clean: 'Clean',
  found: 'Found',
  failed: 'Could not run',
  skipped: 'Skipped',
  never: 'Not run',
}

/** A probe that found something is a warning, one that could not run is bad; a skipped or unrun one is quiet. */
export const PROBE_TONES: Record<HygieneProbeRow['status'], Tone> = {
  clean: 'good',
  found: 'warn',
  failed: 'bad',
  skipped: 'neutral',
  never: 'neutral',
}

export const FINDING_WORDS: Record<HygieneFindingRow['status'], string> = {
  filed: 'Filed',
  tracked: 'On an Issue',
  reopened: 'Reopened',
  kept: 'Left to you',
  left_out: 'Left out',
  refused: 'Refused',
  not_filed: 'Not filed',
}

export const FINDING_TONES: Record<HygieneFindingRow['status'], Tone> = {
  filed: 'accent',
  tracked: 'neutral',
  reopened: 'warn',
  kept: 'bad',
  left_out: 'neutral',
  refused: 'bad',
  not_filed: 'neutral',
}

export const FINDING_WHY: Record<HygieneFindingRow['status'], string> = {
  filed: 'A signal was filed for it; it became an Issue or joined one.',
  tracked: 'An Issue of this finding is open already, so the pass filed nothing.',
  reopened: 'Its Issue had closed done and the probe is red again: the Issue was opened again, no second one filed.',
  kept: 'It is red again after its Issue was reopened twice. The weekly round takes it up.',
  left_out:
    "The pass's cap, or a finder muted for mostly dropped, cancelled or flat Issues, kept it out. The next pass finds it again.",
  refused: 'Intake refused the signal.',
  not_filed: 'The pass raised it and filed nothing.',
}

/** How the Issue a finding filed stands, in the words of an Issue's end. */
export const ISSUE_STATE_WORDS: Record<NonNullable<HygieneFindingRow['issueState']>, string> = {
  open: 'Open',
  done: 'Done',
  healed: 'Healed',
  dropped: 'Dropped',
  cancelled: 'Cancelled',
}

/** What the pass did to a finding already filed. */
export const ACTION_WORDS: Record<HygieneLifecycleRow['action'], string> = {
  healed: 'Healed',
  noted: 'Told the lead',
  reopened: 'Reopened',
  kept: 'Left to you',
}

export const ACTION_TONES: Record<HygieneLifecycleRow['action'], Tone> = {
  healed: 'good',
  noted: 'neutral',
  reopened: 'warn',
  kept: 'bad',
}

/** What a scripted fix did, in the words the Health tab shows (no state words of an Issue: `scripts/vocabulary.ts`). */
export const FIX_WORDS: Record<HygieneFixRow['outcome'], string> = {
  fixed: 'Fixed by script',
  failed: 'Failed, a lead has it',
  skipped: 'Does not apply',
  deferred: 'Left for the next pass',
}

export const FIX_TONES: Record<HygieneFixRow['outcome'], Tone> = {
  fixed: 'good',
  failed: 'bad',
  skipped: 'neutral',
  deferred: 'warn',
}

/** The catalogue's words: whether a probe runs by default, when, and at what cost. */
export const ENABLED_WORDS: Record<HygieneProbeRow['catalogue']['enabled'], string> = {
  on: 'On',
  auto: 'When detected',
  'opt-in': 'Opt in',
}
export const COST_WORDS: Record<HygieneProbeRow['catalogue']['cost'], string> = {
  file: 'reads files',
  tool: 'runs a tool',
  make: 'runs make',
  agent: 'one agent call',
}

/** How a pass ended in one word, and the tone of that word. */
export const PASS_WORDS = { answered: 'Judged', failed: 'Judgment failed', skipped: 'Judgment skipped' } as const
export const PASS_TONES: Record<keyof typeof PASS_WORDS, Tone> = {
  answered: 'good',
  failed: 'bad',
  skipped: 'neutral',
}

/** The plan's rows by state, and the share that is done. A project with no plan has `total` 0. */
export interface PlanSummary {
  total: number
  done: number
  open: number
  filable: number
  waiting: number
  /** the done rows that left the plan file; already in `total` and `done` */
  pruned: number
  /** whole percent of the rows that are done; null with no rows */
  percent: number | null
}

/** A Flow card's repo text is the project's name, or its path when the name was taken by another directory. */
export const ownsCard = (project: { name: string; repo: string }, repo: string): boolean =>
  repo === project.name || repo === project.repo || repo.startsWith(`${project.repo}/`)

export function planSummary({
  rows,
  pruned,
}: {
  rows: readonly Pick<PlanRowView, 'state'>[]
  pruned: number
}): PlanSummary {
  const count = (state: PlanRowView['state']) => rows.filter((row) => row.state === state).length
  const done = count('done') + pruned
  const total = rows.length + pruned
  return {
    total,
    done,
    open: count('open'),
    filable: count('filable'),
    waiting: count('waiting'),
    pruned,
    percent: total === 0 ? null : Math.round((done / total) * 100),
  }
}

const NEXT_ORDER: Record<PlanRowView['state'], number> = { open: 0, filable: 1, waiting: 2, done: 3 }

const PLAN_ROW_WORDS: Record<Exclude<PlanRowView['state'], 'open'>, string> = {
  done: 'Done',
  filable: 'May file',
  waiting: 'Waits',
}

const OPEN_ROW_WORDS: Record<NonNullable<PlanRowView['stands']>, string> = {
  later: 'Later',
  work: 'In work',
  waits: 'Waits',
}

/** A plan row in one word; an open row by what holds its Issue (`stands`), and "Open" where the read does not say. */
export const planRowWord = ({ state, stands }: Pick<PlanRowView, 'state' | 'stands'>): string =>
  state === 'open' ? (stands ? OPEN_ROW_WORDS[stands] : 'Open') : PLAN_ROW_WORDS[state]

/**
 * A plan row's reason as a person reads it: a row it waits for by that row's title (its key is the agents'), a time as a
 * day. A key of another project's plan, and any other sentence, stays as it is.
 */
export function planWhy(
  reason: string,
  project: string,
  rows: readonly Pick<PlanRowView, 'key' | 'title'>[],
  day: (at: Date) => string,
): string {
  const dated = reason.replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, (at) => day(new Date(at)))
  if (!dated.startsWith('after ')) return dated
  const named = (key: string): string => {
    const own = key.startsWith(`${project}:`) ? key.slice(project.length + 1) : key
    const title = rows.find((row) => row.key === own)?.title
    return title ? `“${title}”` : key
  }
  return `after ${dated.slice('after '.length).split(', ').map(named).join(', ')}`
}

/** The rows that are not done, the open ones first, then the ones that may file now, then the waiting ones; each group in plan order. */
export function nextRows<Row extends Pick<PlanRowView, 'state'>>(rows: readonly Row[]): Row[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => row.state !== 'done')
    .sort((a, b) => NEXT_ORDER[a.row.state] - NEXT_ORDER[b.row.state] || a.index - b.index)
    .map(({ row }) => row)
}

/** `Mon`..`Sun` of the seven days that end at `at`, oldest first (local time). */
export function dayLabels(at: string): string[] {
  const end = new Date(at).getTime()
  return Array.from({ length: 7 }, (_, i) => format.date(end - (6 - i) * 86_400_000, 'weekday'))
}

/** The lanes as words: `apple: 1 at once`. */
export function laneWords(lanes: Record<string, { leads: number }>): string[] {
  return Object.entries(lanes).map(([name, lane]) => `${name}: ${lane.leads} at once`)
}

/** How many Issues of one kind the first screen lists before the rest sit behind a count. */
const FIRST_SCREEN_ROWS = 5

/** The first rows of a list and how many are left behind a count. */
export function firstRows<Row>(rows: readonly Row[], cap: number = FIRST_SCREEN_ROWS): { shown: Row[]; more: number } {
  return { shown: rows.slice(0, cap), more: Math.max(0, rows.length - cap) }
}

const DAY = 24 * 3_600_000

/** One lamp of the Overview: a verdict, one clause under it, and the tab that has the detail. */
export interface Lamp {
  key: 'production' | 'checks' | 'plan'
  tone: Tone
  title: string
  /** why the lamp warns, said first and in the warn tone; null where the rest says it */
  warning: string | null
  /** empty while its read has not arrived */
  text: string
  tab: 'health' | 'plan'
  /** the words that name the tab, where there is a reason to open it */
  action: string | null
  /** the share of the plan that is done; null: no bar */
  share: number | null
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
const sentence = (words: string): string => (words === '' ? '' : `${words.charAt(0).toUpperCase()}${words.slice(1)}.`)

const RELOAD = 'Reload the page to try again.'

function productionLamp(production: Production, now: number): Lamp {
  const base = { key: 'production', tab: 'health', share: null, warning: null } as const
  const problems = productionProblems(production)
  if (problems.length === 0) {
    const watching = production.watching.length
    // "in 7 days" is said only where nothing closed in them either: a healed regression or a closed incident did break
    const quiet = production.healed.length === 0 && production.incidents.length === 0
    const calm = quiet ? 'nothing regressed or broke in 7 days' : 'no open incident or regression'
    return {
      ...base,
      tone: 'good',
      title: 'Production is healthy',
      text: sentence(watching === 0 ? calm : `${calm}, ${plural(watching, 'Issue')} in Watch`),
      action: null,
    }
  }
  const broken = problems.some((problem) => problem.what === 'incident')
  const yours = problems.filter((problem) => problem.standing?.reason === 'on you').length
  const oldest = problems.map((problem) => problem.since).sort()[0] ?? ''
  const next =
    yours > 0 ? `${yours} ${yours === 1 ? 'waits' : 'wait'} on you` : `the oldest for ${stoodWords(oldest, now)}`
  return {
    ...base,
    tone: broken ? 'bad' : 'warn',
    title: broken ? 'Production is not healthy' : 'Production has regressed',
    text: sentence(`${problemWords(problems)}, ${next}`),
    action: 'Open Health',
  }
}

function checksLamp(
  hygiene: Pick<ProjectHygieneModel, 'checks' | 'findings'> | undefined,
  failed: boolean,
  now: number,
): Lamp {
  const base = { key: 'checks', tab: 'health', share: null, action: 'Open Health', warning: null } as const
  if (!hygiene) {
    return failed
      ? { ...base, tone: 'neutral', title: 'The checks did not load', text: RELOAD }
      : { ...base, tone: 'neutral', title: 'Checks', text: '' }
  }
  const { tone, text: title } = checksHeadline(hygiene.checks)
  const oldest = hygiene.findings.map((finding) => finding.since).sort()[0]
  const { lastPassAt, findings } = hygiene.checks
  if (findings > 0 && oldest) {
    return { ...base, tone, title, text: `The oldest has stood ${stoodWords(oldest, now)}.` }
  }
  const swept = lastPassAt
    ? `Swept ${ageWords(Math.max(0, now - Date.parse(lastPassAt)))}.`
    : 'The checks have not run here.'
  return { ...base, tone, title, text: swept }
}

/** When the project's filed work runs out, in one clause; null where the runway read has no row for it. */
function runsOutWords(runway: RunwayProject | undefined, now: number): string | null {
  if (!runway) return null
  if (runway.running + runway.ready + runway.blocked === 0) return 'no work left to run'
  const dry = dryWords(runway, now)
  if (dry) return `work ${dry}`
  // no day to name: either the queue weighs nothing, so it is done within the hour, or there is no pace
  return runway.days ? 'work runs out within the hour' : 'no pace yet to say when work runs out'
}

function planLamp(
  plan: Pick<ProjectPlanModel, 'rows' | 'pruned' | 'error'> | undefined,
  failed: boolean,
  runway: RunwayProject | undefined,
  now: number,
): Lamp {
  const base = { key: 'plan', tab: 'plan', action: 'Open Plan' } as const
  if (!plan) {
    return failed
      ? { ...base, tone: 'neutral', title: 'The plan did not load', text: RELOAD, share: null, warning: null }
      : { ...base, tone: 'neutral', title: 'Plan', text: '', share: null, warning: null }
  }
  const { total, done, open, filable, waiting } = planSummary(plan)
  // under a day of work, or none: the project to plan next, said first as it is why the lamp warns
  const short = runway !== undefined && planNext(runway)
  const runs = runsOutWords(runway, now) ?? ''
  const rows = [
    open > 0 ? `${open} open` : '',
    filable > 0 ? `${filable} may file now` : '',
    waiting > 0 ? `${waiting} ${waiting === 1 ? 'waits' : 'wait'}` : '',
  ]
  const words = (short ? rows : [...rows, runs]).filter(Boolean).join(' · ')
  return {
    ...base,
    tone: plan.error || short ? 'warn' : total === 0 ? 'neutral' : 'accent',
    title: total === 0 ? 'No plan' : `${done} of ${total} plan rows done`,
    warning: short && !plan.error ? sentence(runs) : null,
    text: plan.error ? 'The plan does not parse; these are the last valid rows.' : sentence(words),
    // an empty track reads as a divider: with nothing done the headline's "0 of n" says it
    share: done === 0 ? null : done / total,
  }
}

/**
 * The Overview's three lamps: production (open incidents and regressions), the checks (the newest full sweep) and the plan
 * (how far it is, what is open, what may file and when the work runs out). A read that has not arrived is neutral,
 * never green.
 */
export function lampsOf({
  page,
  hygiene,
  hygieneFailed = false,
  plan,
  planFailed = false,
  runway,
  now,
}: {
  page: Pick<ProjectPageModel, 'production'>
  hygiene: Pick<ProjectHygieneModel, 'checks' | 'findings'> | undefined
  hygieneFailed?: boolean
  plan: Pick<ProjectPlanModel, 'rows' | 'pruned' | 'error'> | undefined
  planFailed?: boolean
  runway: RunwayProject | undefined
  now: number
}): Lamp[] {
  return [
    productionLamp(page.production, now),
    checksLamp(hygiene, hygieneFailed, now),
    planLamp(plan, planFailed, runway, now),
  ]
}

/** How long something has stood, in words: "8 days", "5 hours". */
function stoodWords(since: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(since))
  if (ms >= DAY) return plural(Math.floor(ms / DAY), 'day')
  const hours = Math.floor(ms / 3_600_000)
  return hours === 0 ? 'under an hour' : plural(hours, 'hour')
}

export const WAITS_ON_YOU = 'Waits on you'

/**
 * The line under an Issue that waits: the reason table's word as a sentence. The queue's own message, with its figures, is
 * the line's tooltip: said under every title it buries the titles.
 */
export function waitWords(word: string): string {
  if (word.startsWith('on ')) return `Waits ${word}`
  if (word.startsWith('the ')) return `Waits for ${word}`
  if (word === 'your switch') return 'Held by your switch'
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`
}

/** Seven days against the seven before, in words. */
export function weekWords(total: number, before: number): string {
  const diff = total - before
  const change = diff === 0 ? 'as many as' : `${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than`
  return `${total} in 7 days · ${change} the week before`
}

/** The switch that holds a project back, in words; null under `run`. Whose it is, since when, who set it and why. */
export function projectSwitchWords(queue: ProjectIndexRow['queue']): string | null {
  const { state, whole, setAt, setBy, reason, until } = queue
  if (state === 'run' || setAt === null) return null
  return `${drainWords(whole ? 'the whole queue' : 'this project')} ${queueSwitchWords({ setAt, setBy, reason, until })}`
}

/** A finding that has stood longer than this is red. */
const STANDING_MS = 7 * DAY

/** Where an open Issue stands, in the words of the person who may have to act. */
export function standingWords({ count, reason }: Standing): { text: string; tone: Tone } {
  if (reason === 'on you') return { text: 'Waits on you', tone: 'warn' }
  if (reason === 'stalled') return { text: 'Stalled', tone: 'warn' }
  if (count === 'checking') return { text: 'In Watch', tone: 'neutral' }
  if (count === 'notStarted') return { text: 'Not started', tone: 'neutral' }
  return { text: reason === 'running' ? 'In work' : `In work, ${reason}`, tone: 'neutral' }
}

/** How long a finding has stood, as its chip: red over 7 days. */
export function standingAge(since: string, now: number): { text: string; tone: Tone } {
  const ms = Math.max(0, now - Date.parse(since))
  const text = ms < DAY ? `${Math.floor(ms / 3_600_000)} h` : `${Math.floor(ms / DAY)} d`
  return { text, tone: ms > STANDING_MS ? 'bad' : 'warn' }
}

/** A finding's title without the loop's own prefix, which the card says already. */
export const findingTitle = (title: string): string => {
  const bare = title.replace(/^Hygiene: /, '')
  // a path or a command keeps its own case
  const first = bare.split(' ')[0] ?? ''
  return /[./]/.test(first) ? bare : bare.charAt(0).toUpperCase() + bare.slice(1)
}

/** What a finding or a probe is about, in a word a person reads; a name the list does not have stays as it is. */
const ABOUT_WORDS: Record<string, string> = {
  check: 'Build',
  advisories: 'Security',
  deps: 'Dependencies',
  links: 'Links',
  retired: 'Retired words',
  runrules: 'Run rules',
  document: 'Docs',
  judgment: 'Docs',
  probe: 'Project check',
}
export const aboutWords = (probe: string): string =>
  ABOUT_WORDS[probe] ?? probe.charAt(0).toUpperCase() + probe.slice(1)

/** What to read where a finding has no Issue: nobody is on it, and why. */
export const NOBODY_WORDS: Partial<Record<HygieneFindingRow['status'], string>> = {
  left_out: 'No Issue until the next sweep',
  refused: 'No Issue: the factory refused it',
  not_filed: 'No Issue',
}

export interface Headline {
  tone: Tone
  text: string
}

type Production = ProjectPageModel['production']

/** What is wrong in production now, each Issue once, an open incident before the regression of the same Issue. */
export function productionProblems(production: Production) {
  const incidents = production.incidents
    .filter((incident) => incident.open)
    .map((incident) => ({ ...incident, what: 'incident' as const, since: incident.openedAt }))
  const named = new Set(incidents.map((incident) => incident.id))
  const regressions = production.regressions
    .filter((regression) => !named.has(regression.id))
    .map((regression) => ({ ...regression, what: 'regression' as const, since: regression.at }))
  // what waits on the owner leads: it is the one he can act on
  const waits = (problem: { standing: Standing | null }) => (problem.standing?.reason === 'on you' ? 0 : 1)
  return [...incidents, ...regressions].sort((a, b) => waits(a) - waits(b))
}

/** Is production healthy: the verdict and the open incidents and regressions in one sentence. */
export function productionHeadline(production: Production): Headline {
  const problems = productionProblems(production)
  if (problems.length === 0) return { tone: 'good', text: 'Healthy: no open incident or regression' }
  const broken = problems.some((problem) => problem.what === 'incident')
  return { tone: broken ? 'bad' : 'warn', text: `${broken ? 'Not healthy' : 'Regressed'}: ${problemWords(problems)}` }
}

/** "1 incident and 1 regression open". */
function problemWords(problems: readonly { what: 'incident' | 'regression' }[]): string {
  const incidents = problems.filter((problem) => problem.what === 'incident').length
  const regressions = problems.length - incidents
  const counted = [
    incidents > 0 ? plural(incidents, 'incident') : '',
    regressions > 0 ? plural(regressions, 'regression') : '',
  ]
  return `${counted.filter(Boolean).join(' and ')} open`
}

/** The closed incidents History lists: one whose regression healed shows once, as healed. */
export function closedIncidents(production: Production) {
  const healed = new Set(production.healed.map((issue) => issue.id))
  return production.incidents.filter((incident) => !incident.open && !healed.has(incident.id))
}

/** What History lists as in Watch: an open incident or regression stands above it already. */
export function watchingOnly(production: Production) {
  const open = new Set(productionProblems(production).map((problem) => problem.id))
  return production.watching.filter((issue) => !open.has(issue.id))
}

/** What History holds, in words; empty when it holds nothing. */
export function historyWords(production: Production): string {
  const closed = closedIncidents(production).length
  const watching = watchingOnly(production).length
  return [
    closed > 0 ? plural(closed, 'closed incident') : '',
    production.healed.length > 0 ? plural(production.healed.length, 'healed regression') : '',
    watching > 0 ? `${watching} in Watch` : '',
  ]
    .filter(Boolean)
    .join(', ')
}

/** Are the checks fine: the newest full sweep in one sentence. What did not run is no finding. */
export function checksHeadline({ lastPassAt, outcome, findings, notRun }: ProjectChecks): Headline {
  if (!lastPassAt) return { tone: 'neutral', text: 'No full sweep yet' }
  if (findings > 0) {
    return { tone: 'warn', text: `${plural(findings, 'finding')} ${findings === 1 ? 'needs' : 'need'} a look` }
  }
  if (outcome === 'failed') return { tone: 'bad', text: 'The judgment of the files failed' }
  if (notRun > 0) return { tone: 'warn', text: `${plural(notRun, 'check')} did not run` }
  if (outcome !== 'answered') return { tone: 'neutral', text: 'No finding, files not judged' }
  return { tone: 'good', text: 'No findings' }
}

/** How many probes the newest full pass ran, and how many came back clean. */
export function sweptWords(probes: readonly Pick<HygieneProbeRow, 'status'>[]): string {
  const ran = probes.filter((probe) => probe.status !== 'never' && probe.status !== 'skipped')
  const clean = ran.filter((probe) => probe.status === 'clean').length
  return ran.length === 0 ? '' : `${plural(ran.length, 'check')}, ${clean} clean`
}
