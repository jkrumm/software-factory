import {
  type DoneLine,
  type DoneModel,
  UPKEEP_CLASSES,
  UPKEEP_WORDS,
  type UpkeepClass,
} from '@software-factory/contract'
import { format } from './format.ts'

/** The local wall-clock time of an instant: "09:12". */
const clockOf = (iso: string): string =>
  format.time(new Date(iso), { hour: '2-digit', minute: '2-digit', hour12: false })

/** The planned completions the block lists; the rest is a link to Work. */
export const DONE_SHOWN = 8

export interface DoneGroup {
  product: string
  /** every completion of the product in the window, listed or not */
  total: number
  /** the listed ones, newest first */
  lines: DoneLine[]
}

/**
 * Up to `DONE_SHOWN` completions grouped by product (products by name), and how many are not listed. The products take
 * turns, each giving its newest left, so a busy one never crowds the others out of the block.
 */
export function doneGroups(planned: readonly DoneLine[]): { groups: DoneGroup[]; more: number } {
  const newest = planned.toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const queues = Map.groupBy(newest, (line) => line.product)
  const turns = Math.max(0, ...[...queues.values()].map((lines) => lines.length))
  const shown = Array.from({ length: turns }, (_, turn) => [...queues.values()].flatMap((lines) => lines[turn] ?? []))
    .flat()
    .slice(0, DONE_SHOWN)
  const products = [...queues.keys()].toSorted((a, b) => a.localeCompare(b, 'en'))
  const groups = products.flatMap((product) => {
    const lines = shown.filter((line) => line.product === product)
    return lines.length ? [{ product, total: queues.get(product)?.length ?? 0, lines }] : []
  })
  return { groups, more: planned.length - shown.length }
}

/** The count beside a product: "5", or "4 of 5" where the cut leaves some of its rows out. */
export const groupCount = ({ lines, total }: DoneGroup): string =>
  lines.length < total ? `${lines.length} of ${total}` : String(total)

export const moreWords = (more: number): string => `${more} more in Work`

const upkeepWord = (name: UpkeepClass): string => (name === 'you' ? 'filed by you' : UPKEEP_WORDS[name])

/** "Upkeep 62: hygiene findings 38, alerts 18, other 6": the classes that are not zero, the largest first. */
export function upkeepLine(upkeep: DoneModel['upkeep']): string {
  if (upkeep.count === 0) return 'No upkeep shipped'
  const classes = UPKEEP_CLASSES.filter((name) => upkeep.byClass[name])
    .toSorted((a, b) => (upkeep.byClass[b] ?? 0) - (upkeep.byClass[a] ?? 0))
    .map((name) => `${upkeepWord(name)} ${upkeep.byClass[name]}`)
  return `Upkeep ${upkeep.count}: ${classes.join(', ')}`
}

export const totalWords = (totals: DoneModel['totals']): [string, ...string[]] => [
  `${totals.shipped} shipped`,
  `${totals.dropped} dropped`,
  `${totals.failed} failed`,
]

const dayNumber = (at: Date): number => Date.UTC(at.getFullYear(), at.getMonth(), at.getDate()) / 86_400_000

/**
 * The block's title: the window's fixed start, never a visit ("Done since 07:00 yesterday"). An answer kept from an
 * earlier day names that day instead; before the first answer the server's default window is named.
 */
export function windowLabel(from: string | undefined, now: number): string {
  if (!from) return 'Done since 07:00 yesterday'
  const days = dayNumber(new Date(now)) - dayNumber(new Date(from))
  const day = days === 1 ? 'yesterday' : days === 0 ? 'today' : `on ${format.date(new Date(from), 'weekday')}`
  return `Done since ${clockOf(from)} ${day}`
}

/** The window's start in full, for the title's hover. */
export const windowStart = (from: string): string =>
  `From ${format.date(new Date(from), 'day', { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}`
