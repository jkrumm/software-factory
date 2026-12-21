import type {
  PlanRoadmapChunk,
  PlanRoadmapEntry,
  PlanRoadmapMark,
  PlanRoadmapModel,
  PlanRoadmapPhase,
} from '@software-factory/contract'
import { PLAN_ROADMAP_DAYS } from '@software-factory/contract'
import { format } from './format.ts'

const DAY = 86_400_000

/** The axis runs from this many days before today to this many after, today's whole day included on both counts. */
const DAYS_BACK = 9
const DAYS_AHEAD = 13
/** The day columns of the axis: the days back, today and the days ahead. */
export const AXIS_DAYS = DAYS_BACK + 1 + DAYS_AHEAD

export interface RoadmapAxis {
  /** UTC midnight of the first day, ms */
  start: number
  /** UTC midnight after the last day, ms */
  end: number
  now: number
}

/** The axis of the moment `now`: days are UTC days, as the read counts the closes. */
export function axisOf(now: number): RoadmapAxis {
  const today = Math.floor(now / DAY) * DAY
  return { start: today - DAYS_BACK * DAY, end: today + (DAYS_AHEAD + 1) * DAY, now }
}

/** Where a moment sits on the axis, in percent of its width. */
export const percentOf = (axis: RoadmapAxis, at: number): number => ((at - axis.start) / (axis.end - axis.start)) * 100

const onAxis = (axis: RoadmapAxis, at: number): boolean => at >= axis.start && at < axis.end

/** The width of the part of the axis that holds the days up to and including today, in percent. */
export const SHIPPED_PERCENT = ((DAYS_BACK + 1) / AXIS_DAYS) * 100

/** The key of the time axis, one entry per kind of mark it draws. */
export const LEGEND = [
  { kind: 'shipped', words: 'Rows shipped that day' },
  { kind: 'estimate', words: 'Estimate of the work left' },
  { kind: 'gate', words: 'A gate that waits on you' },
  { kind: 'read', words: 'A read that waits for its date' },
  { kind: 'beyond', words: '+N beyond the axis' },
] as const

export type LegendKind = (typeof LEGEND)[number]['kind']

/** The project of a plan id (`<project>/<plan>`), where its Plan tab is. */
export const projectOfPlan = (plan: string): string => plan.split('/')[0] ?? plan

export interface RoadmapGroup {
  product: string
  entries: PlanRoadmapEntry[]
}

/** The entries by product, products in the order of their first plan: the read's order is the owner's. */
export function groupByProduct(entries: readonly PlanRoadmapEntry[]): RoadmapGroup[] {
  const groups = new Map<string, RoadmapGroup>()
  for (const entry of entries) {
    const group = groups.get(entry.product) ?? { product: entry.product, entries: [] }
    group.entries.push(entry)
    groups.set(entry.product, group)
  }
  return [...groups.values()]
}

/** The rows done of the plan's rows, in percent of the track. */
export const donePercent = ({ done, total }: { done: number; total: number }): number =>
  total === 0 ? 0 : Math.round((done / total) * 100)

export const rowsLabel = ({ done, total }: { done: number; total: number }): string => `${done}/${total}`

export const chunkSentence = (chunk: PlanRoadmapChunk): string =>
  `${chunk.name}: ${chunk.done} of ${chunk.total} rows done`

/** A date in the axis's own zone: the gates are UTC dates and the axis is drawn in UTC days. */
const dayWords = (at: number): string => format.date(at, 'day', { timeZone: 'UTC' })

/** The days of a plan's closes, today last, as far back as the axis reaches. */
export function shippedDays(entry: PlanRoadmapEntry, axis: RoadmapAxis): { day: string; rows: number }[] {
  return entry.closed.filter((one) => onAxis(axis, Date.parse(one.day)) && Date.parse(one.day) <= axis.now)
}

/** The busiest day of any plan among the days the axis draws: every row's marks share it, so volume compares across rows. */
export const busiestClose = (model: PlanRoadmapModel, axis: RoadmapAxis): number =>
  Math.max(1, ...model.entries.flatMap((entry) => shippedDays(entry, axis).map((one) => one.rows)))

/** The least a day with a close in it is drawn, as a share of the busiest day. */
const LEAST_BAR = 0.15

/** The days as bar values on the card's scale: a day with one close is raised far enough to be seen beside the busiest. */
export const shippedValues = (days: readonly { rows: number }[], most: number): number[] =>
  days.map((day) => (day.rows === 0 ? 0 : Math.max(most * LEAST_BAR, day.rows)))

export const shippedSentence = (entry: PlanRoadmapEntry, days: readonly { rows: number }[]): string => {
  const total = days.reduce((sum, day) => sum + day.rows, 0)
  return `${entry.name}: ${total} ${total === 1 ? 'row' : 'rows'} shipped in the last ${DAYS_BACK + 1} days`
}

export interface EstimateBar {
  /** percent of the axis */
  from: number
  span: number
  /** the estimate runs past the last day */
  cut: boolean
}

/** The remaining critical path as a bar from now; null where the read does not know it. */
export function estimateBar(entry: PlanRoadmapEntry, axis: RoadmapAxis): EstimateBar | null {
  if (entry.estimateDays === null || entry.estimateDays <= 0) return null
  const from = percentOf(axis, axis.now)
  const to = percentOf(axis, axis.now + entry.estimateDays * DAY)
  return { from, span: Math.min(100, to) - from, cut: to > 100 }
}

export const estimateWords = (entry: PlanRoadmapEntry): string => {
  if (entry.estimateDays === null) return 'No estimate: the plan is paused, a row is held or a gate has no date'
  if (entry.estimateDays <= 0) return 'No days of work lie ahead'
  return `About ${entry.estimateDays} days of work left`
}

export interface MarkOnAxis {
  mark: PlanRoadmapMark
  /** percent of the axis */
  at: number
  words: string
}

/** What a mark says: its row, what it is, and its date. */
export function markWords(mark: PlanRoadmapMark): string {
  const when = mark.at ? dayWords(Date.parse(mark.at)) : null
  const title = mark.title
  if (mark.kind === 'owner') {
    const fallback = mark.default ? `, default "${mark.default}"` : ''
    return `${title}: waits on you${when ? ` until ${when}${fallback}` : ''}`
  }
  if (mark.kind === 'date') {
    if (mark.at) return `${title}: read on ${when}`
    return mark.days ? `${title}: ${mark.days} days after its blocker closes` : `${title}: waits for a date`
  }
  const what = mark.kind === 'release' ? 'a release' : 'a pull request'
  return `${title}: waits for ${what}${mark.ref ? ` (${mark.ref})` : ''}${when ? `, ${when}` : ''}`
}

/** The marks that fall on the axis, and how many do not (no date, or past the last day, or before the first). */
export function marksOnAxis(
  entry: PlanRoadmapEntry,
  axis: RoadmapAxis,
): { shown: MarkOnAxis[]; off: PlanRoadmapMark[] } {
  const shown: MarkOnAxis[] = []
  const off: PlanRoadmapMark[] = []
  for (const mark of entry.marks) {
    const at = mark.at ? Date.parse(mark.at) : Number.NaN
    if (Number.isNaN(at) || !onAxis(axis, at)) off.push(mark)
    else shown.push({ mark, at: percentOf(axis, at), words: markWords(mark) })
  }
  return { shown, off }
}

/** Marks of one kind this close, in percent of the axis, would draw over each other: about one and a half of its days. */
const CLUSTER_PERCENT = 6

export interface MarkCluster {
  kind: PlanRoadmapMark['kind']
  /** percent of the axis, the first mark's */
  at: number
  /** how many marks it stands for */
  count: number
  words: string
}

/** The marks as the axis draws them: those of one kind that would overlap are one, with their number and all their words. */
export function clusterMarks(shown: readonly MarkOnAxis[]): MarkCluster[] {
  const clusters: MarkCluster[] = []
  for (const { mark, at, words } of [...shown].sort((a, b) => a.at - b.at)) {
    const near = clusters.findLast((one) => one.kind === mark.kind)
    if (near && at - near.at <= CLUSTER_PERCENT) {
      near.count += 1
      near.words = `${near.words}; ${words}`
    } else clusters.push({ kind: mark.kind, at, count: 1, words })
  }
  return clusters
}

/** How a plan's phase reads on the Pulse's first card: building rows only count, the phase is derived by the read. */
const PHASE_WORDS: Record<PlanRoadmapPhase, string> = {
  building: 'Building',
  proving: 'Proving',
  paused: 'Paused by you',
  done: 'Done',
}

/** The phase word of a plan; a proving plan with a proof date says until when. */
export function phaseWords(entry: PlanRoadmapEntry): string {
  if (entry.phase === 'proving' && entry.proofDate)
    return `${PHASE_WORDS.proving} until ${dayWords(Date.parse(entry.proofDate))}`
  return PHASE_WORDS[entry.phase]
}

/** A plan's row of the time axis as one sentence, "Launch: 5 of 8 built, building". */
export const sentenceOf = (entry: PlanRoadmapEntry): string => {
  const words = phaseWords(entry)
  return `${entry.name}: ${entry.built} of ${entry.buildTotal} built, ${words.charAt(0).toLowerCase()}${words.slice(1)}`
}

/** The build rows done of all build rows, "5/8". */
export const builtLabel = (entry: PlanRoadmapEntry): string => `${entry.built}/${entry.buildTotal}`

/** The build rows done, in percent of the track. */
export const builtPercent = (entry: PlanRoadmapEntry): number =>
  donePercent({ done: entry.built, total: entry.buildTotal })

/** What the end slot says for a plan with no proof date and no estimate: the reason, not a bare dash. */
const NO_END = 'No estimate'

/** When the plan ends: the proof date while proving, else the estimate counted from now; "No estimate" where neither is known. */
export function endWords(entry: PlanRoadmapEntry, now: number): string {
  if (entry.phase === 'proving' && entry.proofDate) return dayWords(Date.parse(entry.proofDate))
  if (entry.estimateDays !== null && entry.estimateDays > 0) return dayWords(now + entry.estimateDays * DAY)
  return NO_END
}

/** The footer line of plans that finished lately; null with none. */
export const doneLine = (count: number): string | null =>
  count <= 0 ? null : `${count} ${count === 1 ? 'plan' : 'plans'} done in the last ${PLAN_ROADMAP_DAYS} days`

/** The plans the card lists: every one whose phase is not done. */
export const shownPlans = (model: PlanRoadmapModel): PlanRoadmapEntry[] =>
  model.entries.filter((entry) => entry.phase !== 'done')

/**
 * The model the card draws: every open plan with `all`, else the ones a lead still builds. Proving and paused plans are
 * built or switched off by him, so they stand back behind the Show control and one line names them.
 */
export const plansShown = (model: PlanRoadmapModel, show: 'building' | 'all'): PlanRoadmapModel => ({
  ...model,
  entries: show === 'all' ? shownPlans(model) : model.entries.filter((entry) => entry.phase === 'building'),
})

/** The line that names what Show Building leaves out: "4 proving, 1 paused by you"; null when it leaves none out. */
export function hiddenLine(model: PlanRoadmapModel): string | null {
  const proving = model.entries.filter((entry) => entry.phase === 'proving').length
  const paused = model.entries.filter((entry) => entry.phase === 'paused').length
  const parts = [proving > 0 ? `${proving} proving` : null, paused > 0 ? `${paused} paused by you` : null]
  const words = parts.filter((part) => part !== null)
  return words.length === 0 ? null : `${words.join(', ')} under All`
}
