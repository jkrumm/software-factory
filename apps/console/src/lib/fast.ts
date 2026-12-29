import { WAY_MIN_SHIPS, type WayModel, type WayPart, type WayRow, type WayWindow } from '@software-factory/contract'
import { isWait, minuteWords, productName } from './delivery.ts'

// The words and rows of "How fast" (`/results/fast`): the page draws them, this says them.

const BEFORE_WORDS: Record<WayWindow, string> = {
  '24h': 'The day before',
  '7d': 'The 7 days before',
  '30d': 'The 30 days before',
}

/** The part of the way, as "What takes longest" names it. */
const PART_NAMES: Record<WayPart, string> = {
  start: 'Waits for a start',
  owner: 'Set aside, or waits for an answer',
  agent: 'The agent writes',
  checks: 'Checks on our machines',
  github: 'Checks at GitHub',
  merge: 'Waits for its turn to land',
  slot: 'Waits for a test place',
  review: 'A second agent reads',
  live: 'Going live',
}

/** A part under this many minutes over all changes is no line of its own. */
const PART_MIN_MINUTES = 30

const percent = (share: number): string => `${Math.round(share * 100)} %`

/** The share of all recorded hours in which nothing was done; null where nothing was recorded. */
function waitShare(parts: WayModel['parts']): number | null {
  const all = parts.reduce((sum, one) => sum + one.minutes, 0)
  return all > 0 ? parts.filter((one) => isWait(one.part)).reduce((sum, one) => sum + one.minutes, 0) / all : null
}

export function headSentences({
  head,
  before,
  parts,
  window,
}: Pick<WayModel, 'head' | 'before' | 'parts' | 'window'>): {
  title: string
  facts: string
} {
  const times = head.toLive
  if (!times)
    return {
      title: head.ships === 0 ? 'Nothing shipped in this time' : 'No change of this time was seen live',
      facts: `${head.ships} shipped.`,
    }
  const waits = times.median > 0 ? `The median change waits ${percent(times.waited / times.median)} of its time` : ''
  const all = waitShare(parts)
  const was = before.toLive
    ? `${BEFORE_WORDS[window]} half took ${minuteWords(before.toLive.median)}`
    : `No figure for the time before`
  return {
    title: `Half of all changes are live within ${minuteWords(times.median)}`,
    facts: `${waits}${all === null ? '' : `, all hours together ${percent(all)}`}. ${was}, the slowest tenth takes more than ${minuteWords(times.slowest)}.`,
  }
}

/** "230 changes, 77 not checked live yet". */
export const shippedWords = (head: Pick<WayModel['head'], 'ships' | 'live'>): string =>
  `${head.ships} change${head.ships === 1 ? '' : 's'}${head.ships > head.live ? `, ${head.ships - head.live} not checked live yet` : ''}`

/** One change as one mark on its product's row. */
export interface Dot {
  row: string
  /** null: a change of a work repo, which is never named */
  issue: string | null
  name: string
  minutes: number
  /** null with no name */
  worked: number | null
}

export interface ByProduct {
  rows: string[]
  dots: Dot[]
  /** what stands behind a row: its counts and its median taken apart */
  end: Record<string, string>
}

const endWords = (row: WayRow): string => {
  const counts = `${row.live} of ${row.ships} live`
  return row.toLive
    ? `${counts}: ${minuteWords(row.toLive.waited)} waited, ${minuteWords(row.toLive.worked)} worked`
    : counts
}

const dotsOf = (row: WayRow, key: string): Dot[] =>
  row.product === null
    ? row.minutes.map((minutes) => ({ row: key, issue: null, name: 'Other work', minutes, worked: null }))
    : row.points.map((point) => ({
        row: key,
        issue: point.issue,
        name: point.name,
        minutes: point.toLive,
        worked: point.worked,
      }))

/** Products with under five changes seen live fold into one row, where there are two of them or more. */
export function byProduct(model: Pick<WayModel, 'products' | 'other'>): ByProduct {
  const all = model.other ? [...model.products, model.other] : model.products
  const many = all.filter((row) => row.live >= WAY_MIN_SHIPS).toSorted((a, b) => b.ships - a.ships)
  const few = all.filter((row) => row.live < WAY_MIN_SHIPS)
  const out: ByProduct = { rows: [], dots: [], end: {} }
  for (const row of many) {
    const key = productName(row.product)
    out.rows.push(key)
    out.end[key] = endWords(row)
    out.dots.push(...dotsOf(row, key))
  }
  const [only, ...rest] = few
  if (!only) return out
  const key = rest.length === 0 ? productName(only.product) : `${few.length} products with under five`
  const ships = few.reduce((sum, row) => sum + row.ships, 0)
  out.rows.push(key)
  out.end[key] = `${few.reduce((sum, row) => sum + row.live, 0)} of ${ships} live`
  out.dots.push(...few.flatMap((row) => dotsOf(row, key)))
  return out
}

/** The ticks of the axis from filed to live, whose steps are uneven: it is logarithmic. */
const LIVE_TICKS = [10, 60, 360, 1440, 10_080]

/** The axis over these times: at least up to a day, and no tick past its end, which the chart would draw outside the plot. */
export function liveAxis(minutes: readonly number[]): { domain: [number, number]; ticks: number[] } {
  const end = Math.max(1440, ...minutes)
  // the start leaves room under the first tick, or its word leaves the plot
  return { domain: [Math.min(7, ...minutes), end], ticks: LIVE_TICKS.filter((tick) => tick <= end) }
}

export const axisWords = (minutes: number): string =>
  minutes === 1440 ? '1 day' : minutes === 10_080 ? '1 week' : minuteWords(minutes)

export interface Longest {
  part: WayPart
  name: string
  waits: boolean
  minutes: number
  /** "406 h" or "40 min" */
  total: string
  /** "median 36 min in 158 changes" */
  detail: string
}

export const hourWords = (minutes: number): string =>
  minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes)} min`

export const longestOf = (parts: WayModel['parts']): Longest[] =>
  parts
    .filter((one) => one.minutes >= PART_MIN_MINUTES)
    .map((one) => ({
      part: one.part,
      name: PART_NAMES[one.part],
      waits: isWait(one.part),
      minutes: one.minutes,
      total: hourWords(one.minutes),
      detail: `median ${minuteWords(one.median)} in ${one.changes} change${one.changes === 1 ? '' : 's'}`,
    }))

export function longestWords({ head, parts }: Pick<WayModel, 'head' | 'parts'>): string {
  const all = waitShare(parts)
  const hours = hourWords(parts.reduce((sum, one) => sum + one.minutes, 0))
  return `${hours.replace(/ h$/, ' hours')} in ${head.ships} change${head.ships === 1 ? '' : 's'}${all === null ? '' : `, ${percent(all)} of them waited`}`
}
