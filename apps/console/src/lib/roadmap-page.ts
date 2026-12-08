import { format } from './format.ts'
import { numberOf } from './flow.ts'
import { firstRows, nextRows } from './project.ts'
import {
  type PlanRowView,
  PRODUCT_HEALTH,
  type ProductHealthKind,
  type RoadmapFolded,
  type RoadmapModel,
  type RoadmapProduct,
} from '@software-factory/contract'

/** The six parts of a plan strip, in the order a row moves. */
export const STRIP_PARTS = [
  { key: 'done', label: 'Done' },
  { key: 'inWork', label: 'In work' },
  { key: 'ready', label: 'Ready' },
  { key: 'waitingFactory', label: 'Waiting on the factory' },
  { key: 'onYou', label: 'On you' },
  { key: 'held', label: 'Held' },
] as const

export type StripPart = (typeof STRIP_PARTS)[number]['key']

export interface StripSegment {
  key: StripPart
  label: string
  count: number
  /** percent of the track from its left edge */
  x: number
  /** percent of the track */
  width: number
}

/** The narrowest a part with a row in it is drawn, in percent of the track. */
const LEAST_PERCENT = 4

/**
 * The strip of a plan: a segment for each part with a row in it, widths summing to the whole track. Done counts the rows
 * that left the plan file too, as the label does. A part too thin to see is widened and the rest give up the room.
 */
export function stripSegments(plan: RoadmapProduct['plan']): StripSegment[] {
  const counts: Record<StripPart, number> = { ...plan.strip, done: plan.done }
  const held = STRIP_PARTS.map((part) => ({ ...part, count: counts[part.key] })).filter((part) => part.count > 0)
  const total = held.reduce((sum, part) => sum + part.count, 0)
  const raw = held.map((part) => (part.count / total) * 100)
  const lifted = raw.reduce((sum, share) => sum + Math.max(0, LEAST_PERCENT - share), 0)
  const room = raw.reduce((sum, share) => sum + Math.max(0, share - LEAST_PERCENT), 0)
  let x = 0
  return held.map((part, at) => {
    const share = raw[at] ?? 0
    const width = share <= LEAST_PERCENT ? LEAST_PERCENT : share - (lifted * (share - LEAST_PERCENT)) / room
    const segment = { ...part, x, width }
    x += width
    return segment
  })
}

/** The strip in a sentence, for its accessible name. */
export const stripSentence = (product: RoadmapProduct): string =>
  `${product.name}: ${product.plan.done} of ${product.plan.total} plan rows done${STRIP_PARTS.slice(1)
    .filter((part) => product.plan.strip[part.key] > 0)
    .map((part) => `, ${product.plan.strip[part.key]} ${part.label.toLowerCase()}`)
    .join('')}`

/** The days the bands behind the horizon bar end at. */
const HORIZON_BANDS = [1, 2] as const

export interface HorizonMark {
  /** percent of the scale the bar fills; 0 when nothing is supply */
  bar: number
  /** percent of the scale the target sits at */
  target: number
  /** the ends of the bands, in percent */
  bands: number[]
  /** the horizon ends past the scale: the bar is full and a caret says so */
  offScale: boolean
  /** "4.6 d", or a dash */
  words: string
}

const share = (days: number, scale: number): number => Math.min(100, Math.max(0, (days / scale) * 100))

export function horizonMark(horizon: RoadmapProduct['horizon'], target: RoadmapModel['target']): HorizonMark {
  const { days } = horizon
  return {
    bar: days === null ? 0 : share(days, target.scaleDays),
    target: share(target.home, target.scaleDays),
    bands: HORIZON_BANDS.map((end) => share(end, target.scaleDays)),
    offScale: horizon.offScale,
    words: days === null ? '—' : `${days} d`,
  }
}

export const horizonSentence = (product: RoadmapProduct, target: RoadmapModel['target']): string =>
  product.horizon.days === null
    ? `${product.name}: no planned supply`
    : `${product.name}: ${product.horizon.days} days of supply, target ${target.home} days`

/** Warn is only for what is the owner's: a pause he set, or a wait he ends. */
export const healthTone = (health: ProductHealthKind): 'warn' | 'neutral' =>
  PRODUCT_HEALTH[health].tone === 'warn' ? 'warn' : 'neutral'

export interface WeekBar {
  day: string
  /** percent of the bar's height, from the baseline */
  planned: number
  upkeep: number
}

/** The busiest day of any product drawn: every row's bars share it, so volume compares across rows. */
export const busiestDay = (model: RoadmapModel): number =>
  Math.max(
    1,
    ...model.groups.flatMap((group) =>
      group.products.flatMap((product) => product.week.map((day) => day.planned + day.upkeep)),
    ),
  )

/** The least a part with a ship in it is drawn, in percent of the height. */
const LEAST_BAR = 8
const heightOf = (count: number, most: number): number => (count === 0 ? 0 : Math.max(LEAST_BAR, (count / most) * 100))

/** The seven days of one product on the board's scale: planned from the baseline, upkeep on it. */
export const weekBars = (week: RoadmapProduct['week'], most: number): WeekBar[] =>
  week.map((day) => {
    const planned = heightOf(day.planned, most)
    return { day: day.day, planned, upkeep: Math.min(100 - planned, heightOf(day.upkeep, most)) }
  })

export const weekWords = (product: RoadmapProduct): string => `${product.shipped7d} · ${product.planned7d} planned`

const SHOWN_NAMES = 3

/**
 * The one line for the products of a group with no open row, in its two halves: who they are, what they shipped.
 * `beside` says that the group has drawn rows above it.
 */
export function foldedLine(folded: RoadmapFolded, beside: boolean): [string, string] {
  const names = folded.names.slice(0, SHOWN_NAMES).join(', ')
  const rest = folded.names.length > SHOWN_NAMES ? ' …' : ''
  const planned = folded.planned7d === 0 ? 'all upkeep' : `${folded.planned7d} of them planned`
  const shipped = folded.shipped7d === 0 ? 'nothing shipped in 7 d' : `${folded.shipped7d} shipped in 7 d, ${planned}`
  return [`${folded.count} ${beside ? 'more ' : ''}with no open row: ${names}${rest}`, shipped]
}

/** The two lines of "what holds it": the root wait, then what starts next or why nothing does. */
export function holdsLines(product: RoadmapProduct): { wait: string | null; next: string } {
  const { root, next } = product
  const wait = root ? `Behind: ${root.words}` : null
  if (next) {
    const word = next.state === 'ready' ? 'Next' : 'To file'
    return { wait, next: `${word}: ${next.title === root?.title ? 'that same row' : next.title}` }
  }
  const { ready, inWork } = product.plan.strip
  return { wait, next: ready + inWork === 0 ? 'No row is ready or in work' : 'No row is next' }
}

const SHOWN_REPOS = 1

/** The repos under a product's name, the product's own left out; null when it has no other. */
export function reposLine(product: RoadmapProduct): string | null {
  const others = product.repos.filter((repo) => repo !== product.name)
  if (others.length === 0) return null
  const more = others.length - SHOWN_REPOS
  return `${others.slice(0, SHOWN_REPOS).join(', ')}${more > 0 ? ` +${more}` : ''}`
}

/** The Work filter of a product: the projects that hold its plan, else the product's own name. */
export const workSearch = (product: RoadmapProduct): { project: string } => ({
  project: (product.homeProjects.length > 0 ? product.homeProjects : [product.name]).join(','),
})

/** The products opened in place, as the address holds them: `?open=argo,brain`. */
export const openProducts = (open: unknown): string[] =>
  typeof open === 'string' ? [...new Set(open.split(',').filter(Boolean))] : []

/** The address after a click on a product's row: opened if it was shut, shut if it was open; undefined with none open. */
export function toggledOpen(open: unknown, product: string): string | undefined {
  const now = openProducts(open)
  const next = now.includes(product) ? now.filter((name) => name !== product) : [...now, product]
  return next.length === 0 ? undefined : next.join(',')
}

/** The open rows of a plan one product shows before the rest are a count. */
export const OPEN_ROWS_SHOWN = 8

export interface PlanLine {
  key: string
  title: string
  state: PlanRowView['state']
  issue: string | null
  /** what the row waits on, in words; empty when the plan names nothing */
  waits: string
}

const AFTER_DAYS = /^after_days (\d+): closed \S+, until (\S+)$/

/** What a row waits on, from the plan read: its reason, or for a row in flight the rows before it that are not done. */
function waitsWords(project: string, row: PlanRowView, rows: readonly PlanRowView[]): string {
  const own = (text: string) => text.replaceAll(`${project}:`, '')
  if (row.state === 'open') {
    const unmet = row.after.filter((key) => rows.some((other) => other.key === own(key) && other.state !== 'done'))
    return unmet.length === 0 ? '' : `after ${unmet.map(own).join(', ')}`
  }
  if (row.reason === null) return ''
  const dated = AFTER_DAYS.exec(row.reason)
  if (!dated) return own(row.reason)
  const [, days, until] = dated
  return `until ${format.date(Date.parse(until ?? ''), 'day')}, ${days} days after ${row.after.map(own).join(', ')}`
}

/** The second level of an opened product: the open rows of one project's plan, in flight first, and how many are left. */
export function planLines(project: string, rows: readonly PlanRowView[]): { shown: PlanLine[]; more: number } {
  const { shown, more } = firstRows(nextRows(rows), OPEN_ROWS_SHOWN)
  return {
    shown: shown.map((row) => ({
      key: row.key,
      // a row that adopts an Issue filed by hand has no title of its own
      title: row.title ?? (row.issue ? `Issue ${numberOf(row.issue)}` : row.key),
      state: row.state,
      issue: row.issue,
      // a row in flight with nothing before it names its Issue, whose own wait the peek of it shows
      waits: waitsWords(project, row, rows) || (row.issue && row.title ? `Issue ${numberOf(row.issue)}` : ''),
    })),
    more,
  }
}

export interface WeekCell {
  product: string
  day: string
  planned: number
}

/** The week grid's cells: planned ships of every product the board draws, in the board's order, by day. */
export const weekCells = (model: RoadmapModel): WeekCell[] =>
  model.groups.flatMap((group) =>
    group.products.flatMap((product) =>
      product.week.map((day) => ({ product: product.name, day: day.day, planned: day.planned })),
    ),
  )
