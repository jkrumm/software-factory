import type {
  PlanClosingCard,
  PlanRoadmapDone,
  PlanRoadmapEntry,
  PlanRoadmapMark,
  PlanRoadmapModel,
  PlanNow,
} from '@software-factory/contract'
import { format } from './format.ts'

const DAY = 86_400_000

/** The project of a plan id (`<project>/<plan>`), where its Plan tab is. */
export const projectOfPlan = (plan: string): string => plan.split('/')[0] ?? plan

/** A date as the plans read it: the gates are UTC dates. */
const dayWords = (at: number): string => format.date(at, 'day', { timeZone: 'UTC' })

/** One plan's state, the word of `now` in the read (`kernel/plan-state.ts` on the server). */
export type PlanWord = PlanNow['state']
export const PLAN_WORDS: Record<PlanWord, string> = {
  building: 'Building',
  waiting: 'Waiting',
  proving: 'Proving',
  over: 'Over',
  later: 'Later',
}

/** The words of an entry's phase, for an answer kept from before the read carried `now`. */
const PHASE_STATE: Record<PlanRoadmapEntry['phase'], PlanWord> = {
  building: 'building',
  proving: 'proving',
  paused: 'later',
  later: 'later',
  done: 'over',
}

/** An entry as a page may hold it: an answer kept from before `now` has none. */
type Entry = Omit<PlanRoadmapEntry, 'now'> & { now?: PlanRoadmapEntry['now'] }

/** A plan of a drained project is phase `paused` while its rows still read as building: it is Later, as a paused one. */
const planState = (entry: Pick<Entry, 'phase' | 'now'>): PlanWord =>
  entry.phase === 'paused' ? 'later' : (entry.now?.state ?? PHASE_STATE[entry.phase])

/** The plans a lead builds and the ones that wait for the owner are on Building; a later plan is on neither table. */
export const isBuilding = (entry: Pick<Entry, 'phase' | 'now'>): boolean => {
  const state = planState(entry)
  return state === 'building' || (state === 'waiting' && entry.now?.holder === 'you')
}

/** The date a plan's state names: when it measures until, or when what it waits for is next; null where none is known. */
const untilOf = (entry: Pick<Entry, 'now' | 'proofDate'>): number | null => {
  const at = entry.now?.until ?? entry.proofDate
  return at ? Date.parse(at) : null
}

const dated = (at: number | null, fallback: string): string => (at === null ? fallback : `until ${dayWords(at)}`)

/** What follows the state word: whom or what a plan waits for, or until when it is measured; empty where the word says all. */
function stateLine(entry: Pick<Entry, 'phase' | 'now' | 'proofDate'>): string {
  const state = planState(entry)
  if (state === 'proving') return dated(untilOf(entry), 'no date')
  if (state !== 'waiting') return ''
  switch (entry.now?.holder) {
    case 'you':
      return 'for you'
    case 'plan':
      return 'for another plan'
    case 'release':
      return 'for a release'
    case 'pull_request':
      return 'for a pull request'
    case 'stopped':
      return 'for a held row'
    case 'date':
      return dated(untilOf(entry), 'for a date')
    default:
      return ''
  }
}

/** Where a plan stands, in one word and its line: "Waiting for a release", "Proving until 27 Dec", "Building". */
export const standsWords = (entry: Pick<Entry, 'phase' | 'now' | 'proofDate'>): string =>
  [PLAN_WORDS[planState(entry)], stateLine(entry)].filter(Boolean).join(' ')

/** When the plan ends by the estimate of the work left, counted from now; null where the read knows none. */
export function endAt(entry: PlanRoadmapEntry, now: number): number | null {
  if (entry.estimateDays === null || entry.estimateDays <= 0) return null
  return now + entry.estimateDays * DAY
}

/** One plan the Building table draws. */
export interface BuildingRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  built: number
  total: number
  /** its rows a lead works on now */
  atWork: number
  /** "25 Dec" or "No estimate" */
  ends: string
  stands: BuildingStands
}

/** A plan on Building builds, or waits for the owner. */
export const BUILDING_STANDS = ['waiting', 'building'] as const
export type BuildingStands = (typeof BUILDING_STANDS)[number]
export const BUILDING_WORDS: Record<BuildingStands, string> = { waiting: 'Waiting for you', building: 'Building' }

/** The plans a lead builds and the ones that wait for the owner, in the owner's order. */
export const buildingRows = (model: PlanRoadmapModel, now: number): BuildingRow[] =>
  model.entries.filter(isBuilding).map((entry) => {
    const at = endAt(entry, now)
    return {
      plan: entry.plan,
      name: entry.name,
      product: entry.product,
      outcome: entry.outcome,
      built: entry.built,
      total: entry.buildTotal,
      atWork: entry.rows.inWork,
      ends: at === null ? 'No estimate' : dayWords(at),
      stands: planState(entry) === 'waiting' ? 'waiting' : 'building',
    }
  })

/** One plan the Done table draws. */
export interface DoneRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  standing: PlanWord
  built: number
  total: number
  /** when it finished, or the date its state names; null where none is known */
  at: number | null
  /** the line beside the state: "on 18 Dec", "until 27 Dec", "for a release" */
  when: string
}

/**
 * The plans that are over, prove or wait for something other than the owner: the plans that finished lately, the latest
 * first, then the open ones by their nearest date.
 */
export function doneRows(model: PlanRoadmapModel): DoneRow[] {
  const open = model.entries
    .filter((entry) => planState(entry) !== 'later' && !isBuilding(entry))
    .map((entry): DoneRow => ({
      plan: entry.plan,
      name: entry.name,
      product: entry.product,
      outcome: entry.outcome,
      standing: planState(entry),
      built: entry.built,
      total: entry.buildTotal,
      at: untilOf(entry),
      when: stateLine(entry),
    }))
    .sort((a, b) => (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY))
  const finished = model.recent.map((one): DoneRow => {
    const at = Date.parse(one.at)
    return {
      plan: one.plan,
      name: one.name,
      product: one.product,
      outcome: one.outcome,
      standing: 'over',
      built: one.shipped,
      total: one.shipped,
      at,
      when: `on ${dayWords(at)}`,
    }
  })
  return [...finished, ...open]
}

/** The plans the owner paused: on neither table, counted under Building. */
export const pausedCount = (model: PlanRoadmapModel): number =>
  model.entries.filter((entry) => entry.phase === 'paused').length

/** What the plan panel opens: a plan with open rows, one that finished lately, or none of them. */
export type PlanDetail = { kind: 'open'; entry: PlanRoadmapEntry } | { kind: 'done'; done: PlanRoadmapDone } | null

export function planDetailOf(model: PlanRoadmapModel, plan: string): PlanDetail {
  const entry = model.entries.find((one) => one.plan === plan)
  if (entry) return { kind: 'open', entry }
  const done = model.recent.find((one) => one.plan === plan)
  return done ? { kind: 'done', done } : null
}

/** The plan's name for a row id, for the panel's title before its body reads. */
export const planNameOf = (model: PlanRoadmapModel | undefined, plan: string): string => {
  const found = model ? planDetailOf(model, plan) : null
  if (!found) return plan
  return found.kind === 'open' ? found.entry.name : found.done.name
}

/** One stored figure in words: "Lead time: 4 h before, target 1 h, now 50 min, met". */
export function figureLine(one: PlanClosingCard['figures'][number]): string {
  const facts = [
    one.before ? `${one.before} before` : null,
    one.target ? `target ${one.target}` : null,
    `now ${one.now}`,
    one.verdict,
  ]
  return `${one.figure}: ${facts.filter(Boolean).join(', ')}`
}

/** One row a finished plan did not reach: "Apply the result: cancelled, no longer needed". */
export function notReachedLine(one: PlanClosingCard['notReached'][number]): string {
  if (one.why === 'not_measured') return `${one.title}: not measured`
  return `${one.title}: ${one.why}${one.reason ? `, ${one.reason}` : ''}`
}

/** One mark ahead of a plan in words: "Read the ledger: on 27 Dec", "Switch billing: needs you until 30 Dec, default switch". */
export function markLine(mark: PlanRoadmapMark): string {
  const when = mark.at ? dayWords(Date.parse(mark.at)) : null
  if (mark.kind === 'owner') {
    const fallback = mark.default ? `, default ${mark.default}` : ''
    return `${mark.title}: needs you${when ? ` until ${when}${fallback}` : ''}`
  }
  if (mark.kind === 'date') {
    if (when) return `${mark.title}: on ${when}`
    return mark.days ? `${mark.title}: ${mark.days} days after its blocker closes` : `${mark.title}: no date yet`
  }
  const what = mark.kind === 'release' ? 'a release' : 'a pull request'
  return `${mark.title}: after ${what}${mark.ref ? ` (${mark.ref})` : ''}${when ? `, ${when}` : ''}`
}

/** The plan's last 14 days of shipped rows as points, the day as the label. */
export const shippedPoints = (entry: PlanRoadmapEntry): { value: number; label: string }[] =>
  entry.closed.map((one) => ({ value: one.rows, label: dayWords(Date.parse(one.day)) }))
