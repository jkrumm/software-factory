import type { PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import { format } from './format.ts'

const DAY = 86_400_000

/** The project of a plan id (`<project>/<plan>`), where its Plan tab is. */
export const projectOfPlan = (plan: string): string => plan.split('/')[0] ?? plan

/** A date as the plans read it: the gates are UTC dates. */
const dayWords = (at: number): string => format.date(at, 'day', { timeZone: 'UTC' })

/**
 * A plan a lead still builds: a build row is in work or can start, or waits on the owner. A plan whose build is done, or
 * whose open rows only wait for a date or for nothing that moves them, is on Done; a paused plan is on neither.
 */
export const isBuilding = (entry: Pick<PlanRoadmapEntry, 'phase' | 'state'>): boolean =>
  entry.phase === 'building' && (entry.state === 'building' || entry.state === 'next' || entry.state === 'waits_on_you')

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
  /** "25 Dec", "Needs you" or "No estimate" */
  ends: string
}

/** The plans a lead still builds, in the owner's order. */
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
      ends: entry.state === 'waits_on_you' ? 'Needs you' : at === null ? 'No estimate' : dayWords(at),
    }
  })

/**
 * Where a plan on Done stands: `done` (no open row, finished within the read's days), `proving` (built, its reads wait for
 * their date), `scheduled` (what is left waits for a date) or `stalled` (open rows, and nothing moves them).
 */
export const DONE_STANDINGS = ['done', 'proving', 'scheduled', 'stalled'] as const
export type DoneStanding = (typeof DONE_STANDINGS)[number]

export const DONE_WORDS: Record<DoneStanding, string> = {
  done: 'Done',
  proving: 'Proving',
  scheduled: 'Scheduled',
  stalled: 'Stalled',
}

/** One plan the Done table draws. */
export interface DoneRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  standing: DoneStanding
  built: number
  total: number
  /** when it finished, or the date it waits for; null where none is known */
  at: number | null
  /** the line under the standing: "on 18 Dec", "until 27 Dec", "next 31 Dec", "no row can start" */
  when: string
}

/** The first date a plan waits for: its first dated mark (the marks are sorted by date), else its first dated read. */
const nextDateOf = (entry: PlanRoadmapEntry): number | null => {
  const at =
    entry.marks.find((mark) => mark.kind === 'date' && mark.at !== null)?.at ?? entry.measures.find((one) => one.at)?.at
  return at ? Date.parse(at) : null
}

const standingOf = (entry: PlanRoadmapEntry): DoneStanding => {
  if (entry.phase === 'proving') return 'proving'
  return entry.state === 'waiting_for_date' ? 'scheduled' : 'stalled'
}

const whenOf = (standing: DoneStanding, at: number | null): string => {
  if (standing === 'stalled') return 'no row can start'
  if (at === null) return 'no date'
  const day = dayWords(at)
  return { done: `on ${day}`, proving: `until ${day}`, scheduled: `next ${day}` }[standing]
}

/**
 * The plans that are built or finished: the plans that finished lately, the latest first, then the open ones a lead no longer
 * builds, the nearest date first.
 */
export function doneRows(model: PlanRoadmapModel): DoneRow[] {
  const open = model.entries
    .filter((entry) => entry.phase !== 'paused' && !isBuilding(entry))
    .map((entry): DoneRow => {
      const standing = standingOf(entry)
      const at = entry.phase === 'proving' && entry.proofDate ? Date.parse(entry.proofDate) : nextDateOf(entry)
      return {
        plan: entry.plan,
        name: entry.name,
        product: entry.product,
        outcome: entry.outcome,
        standing,
        built: entry.built,
        total: entry.buildTotal,
        at,
        when: whenOf(standing, at),
      }
    })
    .sort((a, b) => (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY))
  const finished = model.recent.map((one): DoneRow => {
    const at = Date.parse(one.at)
    return {
      plan: one.plan,
      name: one.name,
      product: one.product,
      outcome: one.outcome,
      standing: 'done',
      built: one.shipped,
      total: one.shipped,
      at,
      when: whenOf('done', at),
    }
  })
  return [...finished, ...open]
}

/** The plans the owner paused: on neither table, counted under Building. */
export const pausedCount = (model: PlanRoadmapModel): number =>
  model.entries.filter((entry) => entry.phase === 'paused').length
