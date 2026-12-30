// The rows of the table of all products (`routes/products.index.tsx`) as pure functions over the reads it draws.
// Every figure of a product is its head's (`GET /v1/products`), so it equals the product's own page.
import {
  type AtWork,
  type NowModel,
  type PlanRoadmapModel,
  type ProductHead,
  type ProductsLiveModel,
  type ProjectIndexModel,
  type ProjectQueue,
  stoppedOf,
} from '@software-factory/contract'
import { movingFirst } from './product-plans.ts'
import { hoursWords } from './runway.ts'

export const HOURS = 24
export const ONLY = ['', 'atWork', 'yours'] as const
export type Only = (typeof ONLY)[number]
export const ORDERS = ['moves', 'shipped', 'queued', 'name'] as const
export type Order = (typeof ORDERS)[number]

/** The open sign before a name: a fault that lasts, a change long at its station, an incident or a regression. */
export type Sign = 'broken' | 'stuck' | 'report' | null

export interface NextPlan {
  plan: string
  name: string
  /** the steps built and all of them; null: a plan for later, not started */
  built: number | null
  total: number | null
  /** every step is built, so it has no end to name: what is left is its proof */
  proving: boolean
  /** where the plan ends, as the plans read says it */
  end: { now: PlanRoadmapModel['entries'][number]['now']; end: PlanRoadmapModel['entries'][number]['end'] } | null
  /** the other plans of the product with a step left */
  more: number
}

export interface TableRow {
  /** the product's key; '' is the one row of the work repos */
  key: string
  name: string
  work: boolean
  /** by the hour, oldest first */
  shipped: number[]
  atWorkHours: number[]
  day: number | null
  atWork: number | null
  queued: number | null
  /** '' says nothing: no work, or no pace */
  lasts: string
  plan: NextPlan | null
  /** when its newest live change started; null: not known */
  liveSince: string | null
  upkeep: number
  his: number
  sign: Sign
  stuck: number
  reports: number
}

export interface TableSources {
  heads: readonly ProductHead[]
  atWork: AtWork | undefined
  down: ReadonlySet<string>
  projects: ProjectIndexModel['projects'] | undefined
  roadmap: PlanRoadmapModel | undefined
  live: ProductsLiveModel | undefined
  /** the work repos' figures of `/v1/now` */
  other: NowModel['other'] | undefined
}

/** The changes of a product that stand long at their station. */
const stuckOf = (work: AtWork | undefined, key: string, name: string): number =>
  work?.agents.filter((a) => a.stuck && (a.product === name || a.product === key)).length ?? 0

function lastsWords(head: ProductHead, queues: ReadonlyMap<string, ProjectQueue>): string {
  const { queued, atWork } = head.counts
  if (queued === 0 && atWork === 0) return ''
  const stopped = stoppedOf(head.repos, queues)
  if (stopped.all && !stopped.whole) return 'Paused by you'
  return head.lastsHours === null ? '' : hoursWords(head.lastsHours)
}

/**
 * The first open plan with a step left, in the order the product's page draws them; only built ones left: the first of
 * them; none open: the first one for later.
 */
function planOf(head: ProductHead, roadmap: PlanRoadmapModel | undefined): NextPlan | null {
  const open = roadmap?.entries.filter((entry) => entry.product === head.name && entry.phase !== 'done') ?? []
  const ordered = movingFirst(open, open)
  const unbuilt = ordered.filter((entry) => entry.built < entry.buildTotal)
  const named = unbuilt[0] ?? ordered[0]
  if (named) {
    const { plan, name, built, buildTotal, now, end } = named
    const proving = unbuilt.length === 0
    const more = Math.max(unbuilt.length - 1, 0)
    return { plan, name, built, total: buildTotal, proving, end: proving ? null : { now, end }, more }
  }
  return head.nextPlan ? { ...head.nextPlan, built: null, total: null, proving: false, end: null, more: 0 } : null
}

const newest = (times: readonly (string | null)[]): string | null =>
  times.filter((at) => at !== null).toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null

function rowOf(head: ProductHead, sources: TableSources, queues: ReadonlyMap<string, ProjectQueue>): TableRow {
  const { key } = head
  const stuck = stuckOf(sources.atWork, key, head.name)
  const reports =
    sources.projects
      ?.filter((project) => head.repos.includes(project.name))
      .reduce((sum, p) => sum + p.production.incidents + (p.production.regressionAt === null ? 0 : 1), 0) ?? 0
  const broken = head.broken || sources.down.has(head.name) || sources.down.has(key)
  return {
    key,
    name: head.name,
    work: false,
    shipped: head.hours.shipped,
    atWorkHours: head.hours.atWork,
    day: head.counts.shipped,
    atWork: head.counts.atWork,
    queued: head.counts.queued,
    lasts: lastsWords(head, queues),
    plan: planOf(head, sources.roadmap),
    liveSince: newest(sources.live?.products.find((p) => p.product === head.name)?.repos.map((r) => r.since) ?? []),
    upkeep: head.findings,
    his: head.his,
    sign: broken ? 'broken' : stuck > 0 ? 'stuck' : reports > 0 ? 'report' : null,
    stuck,
    reports,
  }
}

/** The work repos as one row: figures alone, no name of theirs. None of them moved: no row. */
export function workRow(other: NowModel['other'] | undefined): TableRow | null {
  if (!other) return null
  return {
    key: '',
    name: 'Work repos',
    work: true,
    shipped: other.shippedPerBucket.slice(-HOURS),
    atWorkHours: other.atWorkPerBucket?.slice(-HOURS) ?? [],
    day: other.shipped24h,
    atWork: other.atWork,
    queued: other.queued,
    lasts: '',
    plan: null,
    liveSince: null,
    upkeep: 0,
    his: 0,
    sign: null,
    stuck: 0,
    reports: 0,
  }
}

export function tableRows(sources: TableSources): TableRow[] {
  const queues = new Map(sources.projects?.map((p) => [p.name, p.queue] as const) ?? [])
  const rows = sources.heads.map((head) => rowOf(head, sources, queues))
  const other = workRow(sources.other)
  return other ? [...rows, other] : rows
}

/** A product with an agent at work or a matter of his; the others stand below the line. */
const moves = (row: TableRow): boolean => (row.atWork ?? 0) > 0 || row.his > 0

const SORTS: Record<Order, (a: TableRow, b: TableRow) => number> = {
  moves: (a, b) =>
    Number(moves(b)) - Number(moves(a)) ||
    b.his - a.his ||
    b.stuck - a.stuck ||
    (b.atWork ?? 0) - (a.atWork ?? 0) ||
    (b.day ?? 0) - (a.day ?? 0),
  shipped: (a, b) => (b.day ?? 0) - (a.day ?? 0),
  queued: (a, b) => (b.queued ?? 0) - (a.queued ?? 0),
  name: () => 0,
}

export interface Shown {
  rows: TableRow[]
  /** the row the group without an agent starts at; -1: no such line */
  split: number
}

/** The rows as picked: the work repos stay last, under no order but the name of their row. */
export function shownRows(
  all: readonly TableRow[],
  { q, only, order }: { q: string; only: Only; order: Order },
): Shown {
  const typed = q.trim().toLowerCase()
  const rows = all
    .filter((row) => row.name.toLowerCase().includes(typed))
    .filter((row) => only === '' || (only === 'yours' ? row.his > 0 : (row.atWork ?? 0) > 0))
    .toSorted((a, b) => Number(a.work) - Number(b.work) || SORTS[order](a, b) || a.name.localeCompare(b.name))
  const split = order === 'moves' && only === '' ? rows.findIndex((row) => !row.work && !moves(row)) : -1
  return { rows, split }
}

/** The shade of an hour's strip: none, 1, 2 to 3, 4 or more agents at work, of the hour's mean. */
export const shadeOf = (atWork: number): 0 | 1 | 2 | 3 => {
  if (atWork <= 0) return 0
  if (atWork < 1.5) return 1
  return atWork < 3.5 ? 2 : 3
}

/** `read`: the faults were read; without them nothing is said of what is broken. */
export function headSentence(rows: readonly TableRow[], read: boolean): string {
  const products = rows.filter((row) => !row.work)
  const broken = products.filter((row) => row.sign === 'broken').map((row) => row.name)
  if (broken.length > 0) return `Something is broken in ${broken.join(', ')}`
  const count = `${products.length} ${products.length === 1 ? 'product' : 'products'}`
  return read ? `Nothing is broken in ${count}` : count
}

export function stuckWords(rows: readonly TableRow[]): string {
  const stuck = rows.filter((row) => row.stuck > 0)
  const n = stuck.reduce((sum, row) => sum + row.stuck, 0)
  if (n === 0) return 'No change is stuck.'
  return `${n === 1 ? 'One change is' : `${n} changes are`} stuck in ${stuck.map((row) => row.name).join(', ')}.`
}
