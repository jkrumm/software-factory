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
  Standing,
} from '@software-factory/contract'
import type { Tone } from '@/components/kit/tone'
import { ageWords } from '@/lib/age'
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
  kept: 'It is red again after its Issue was reopened twice. A person decides; no Issue is filed.',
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

export const PLAN_ROW_WORDS: Record<PlanRowView['state'], string> = {
  done: 'Done',
  open: 'In flight',
  filable: 'May file',
  waiting: 'Waits',
}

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

/** The rows that are not done, the ones in flight first, then the ones that may file now, then the waiting ones; each group in plan order. */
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
export const FIRST_SCREEN_ROWS = 5

/** The first rows of a list and how many are left behind a count. */
export function firstRows<Row>(rows: readonly Row[], cap: number = FIRST_SCREEN_ROWS): { shown: Row[]; more: number } {
  return { shown: rows.slice(0, cap), more: Math.max(0, rows.length - cap) }
}

/** A plan row that no Issue is on yet: the rows the first screen names as what comes next (an open row is an Issue already listed). */
export const upcomingRows = <Row extends Pick<PlanRowView, 'state'>>(rows: readonly Row[]): Row[] =>
  nextRows(rows).filter((row) => row.state === 'filable' || row.state === 'waiting')

/** One answer of the health band: a lamp tone, a label, a sentence and the tab that has the detail. */
export interface HealthCell {
  key: 'production' | 'checks' | 'files'
  label: string
  tone: Tone
  text: string
  tab: 'health' | 'setup'
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Whether the project is healthy, in three answers: production (open incidents, open regressions, what is in Watch), the
 * checks (the findings of the newest full hygiene pass, and what of it did not run) and the project's files (a `project.yaml` or a plan that does not parse). A
 * read that has not arrived says so in neutral, never green.
 */
export function healthOf({
  page,
  hygiene,
  plan,
  now,
}: {
  page: Pick<ProjectPageModel, 'production' | 'projectError' | 'source' | 'syncedAt'>
  hygiene: Pick<ProjectHygieneModel, 'checks'> | undefined
  plan: Pick<ProjectPlanModel, 'error'> | undefined
  now: number
}): HealthCell[] {
  const { production } = page
  const openIncidents = production.incidents.filter((incident) => incident.open).length
  const watching = production.watching.length
  const productionCell: HealthCell = (() => {
    const base = { key: 'production', label: 'Production', tab: 'health' } as const
    const inWatch = watching === 0 ? '' : `, ${watching} checking in its Watch`
    if (openIncidents > 0) return { ...base, tone: 'bad', text: `${plural(openIncidents, 'incident')} open${inWatch}` }
    if (production.regressions.length > 0) {
      return {
        ...base,
        tone: 'warn',
        text: `${plural(production.regressions.length, 'regression')} open${inWatch}`,
      }
    }
    return { ...base, tone: 'good', text: `No open incident or regression${inWatch}` }
  })()

  const checksCell: HealthCell = (() => {
    const base = { key: 'checks', label: 'Checks', tab: 'health' } as const
    if (!hygiene) return { ...base, tone: 'neutral', text: 'The hygiene report did not load. Reload the page.' }
    const { lastPassAt, outcome, findings, notRun } = hygiene.checks
    if (!lastPassAt) return { ...base, tone: 'neutral', text: 'No hygiene pass has swept this project yet' }
    const swept = `swept ${ageWords(Math.max(0, now - Date.parse(lastPassAt)))}`
    const unrun = notRun === 0 ? '' : `${plural(notRun, 'check')} did not run`
    const text = (...parts: string[]) => [...parts.filter(Boolean), swept].join(', ')
    if (findings > 0) return { ...base, tone: 'warn', text: text(plural(findings, 'finding'), unrun) }
    if (outcome === 'failed') return { ...base, tone: 'bad', text: text('The judgment of the files failed', unrun) }
    if (notRun > 0) return { ...base, tone: 'warn', text: text(unrun) }
    if (outcome !== 'answered') return { ...base, tone: 'neutral', text: text('No finding, files not judged') }
    return { ...base, tone: 'good', text: text('No findings') }
  })()

  const filesCell: HealthCell = (() => {
    const base = { key: 'files', label: 'Project files', tab: 'setup' } as const
    if (page.projectError)
      return { ...base, tone: 'bad', text: 'The project.yaml does not parse; the setup is the last valid one' }
    if (plan?.error)
      return { ...base, tone: 'bad', text: 'The plan does not parse; its rows are the last valid plan’s' }
    if (page.source === 'defaults') return { ...base, tone: 'neutral', text: 'No project.yaml: the defaults apply' }
    const read = page.syncedAt ? `read ${ageWords(Math.max(0, now - Date.parse(page.syncedAt)))}` : 'not read yet'
    return {
      ...base,
      tone: 'good',
      text: `${page.source === 'local' ? 'host-local project file' : 'project.yaml'} ${read}`,
    }
  })()

  return [productionCell, checksCell, filesCell]
}

/** The switch that holds a project back, in words; null under `run`. Whose it is, since when, who set it and why. */
export function projectSwitchWords(queue: ProjectIndexRow['queue']): string | null {
  const { state, whole, setAt, setBy, reason, until } = queue
  if (state === 'run' || setAt === null) return null
  return `${drainWords(whole ? 'the whole queue' : 'this project')} ${queueSwitchWords({ setAt, setBy, reason, until })}`
}

const DAY = 24 * 3_600_000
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
  const incidents = problems.filter((problem) => problem.what === 'incident').length
  const regressions = problems.length - incidents
  const counted = [
    incidents > 0 ? plural(incidents, 'incident') : '',
    regressions > 0 ? plural(regressions, 'regression') : '',
  ]
  const verdict = incidents > 0 ? 'Not healthy' : 'Regressed'
  return { tone: incidents > 0 ? 'bad' : 'warn', text: `${verdict}: ${counted.filter(Boolean).join(' and ')} open` }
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
