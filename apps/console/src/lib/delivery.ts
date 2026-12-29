import {
  WAY_MIN_SHIPS,
  WAY_PARTS,
  WAY_WAITS,
  type WayLost,
  type WayModel,
  type WayPart,
  type WayParts,
  type WayRow,
  type WayWindow,
} from '@software-factory/contract'
import { timeWords } from './sealed.ts'
import { capital } from './standing.ts'

// The words and widths of Delivery: the room draws them, this says them.

const PART_WORDS: Record<WayPart, string> = {
  start: 'before a start',
  owner: 'for an answer or a review',
  agent: 'agent',
  review: 'review',
  slot: 'in line for a test slot',
  checks: 'checks',
  github: 'checks at GitHub',
  merge: 'merge line',
  live: 'going live',
}

/** The key under the head: solid is work, one grey a kind; hatched is waiting. */
export const PART_LEGEND: readonly { part: WayPart | 'waits'; words: string }[] = [
  { part: 'agent', words: 'Agent and review' },
  { part: 'checks', words: 'Checks and going live, our machines' },
  { part: 'github', words: 'Checks at GitHub' },
  { part: 'waits', words: 'Waits' },
]

const WINDOW_WORDS: Record<WayWindow, string> = {
  '24h': 'the last 24 hours',
  '7d': 'the last 7 days',
  '30d': 'the last 30 days',
}

/** "38 min", "2 h 31 min"; under a minute "under 1 min". */
export function minuteWords(minutes: number): string {
  if (minutes > 0 && minutes < 1) return 'under 1 min'
  const whole = Math.round(minutes)
  if (whole < 60) return `${whole} min`
  const [hours, rest] = [Math.floor(whole / 60), whole % 60]
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export const shipWords = (ships: number): string => `${ships} ship${ships === 1 ? '' : 's'}`

export interface HeadWords {
  title: string
  /** what it is read over, the slowest tenth, the window before */
  facts: string
  /** shares of the median: worked and waited */
  split: { worked: number; waited: number } | null
  worked: string
  waited: string
}

export function headWords({ head, before, window }: Pick<WayModel, 'head' | 'before' | 'window'>): HeadWords {
  const times = head.toLive
  const over = `${capital(WINDOW_WORDS[window])}, ${shipWords(head.ships)}`
  if (!times)
    return {
      title: head.ships === 0 ? 'Nothing shipped in this time' : 'No ship of this time was seen live',
      facts: `${over}.`,
      split: null,
      worked: '',
      waited: '',
    }
  const was = before.toLive
    ? `The time before: ${minuteWords(before.toLive.median)}.`
    : 'No figure for the time before.'
  const unseen = head.ships - head.live
  return {
    title: `Filed to live: about ${minuteWords(times.median)}, ${minuteWords(times.waited)} of it idle`,
    facts: `${over}${unseen > 0 ? `, ${unseen} never seen live` : ''}. The slowest tenth takes more than ${minuteWords(times.slowest)}. ${was}`,
    split: times.median > 0 ? { worked: times.worked / times.median, waited: times.waited / times.median } : null,
    worked: minuteWords(times.worked),
    waited: minuteWords(times.waited),
  }
}

export const isWait = (part: WayPart): boolean => WAY_WAITS.includes(part)

export interface Piece {
  part: WayPart
  /** of the bar's full width, the longest sum of the page */
  share: number
  words: string
}

export const piecesOf = (parts: WayParts, scale: number): Piece[] =>
  WAY_PARTS.flatMap((part) =>
    parts[part] > 0
      ? [{ part, share: scale > 0 ? parts[part] / scale : 0, words: `${PART_WORDS[part]} ${minuteWords(parts[part])}` }]
      : [],
  )

export const sumOfParts = (parts: WayParts): number => WAY_PARTS.reduce((sum, part) => sum + parts[part], 0)

export const productName = (product: string | null): string => product ?? 'Other work'

/** The longest sum of the products: every bar of the list is drawn against it. */
export const scaleOf = (rows: readonly WayRow[]): number => Math.max(0, ...rows.map((row) => row.sum ?? 0))

/** Under a product's name where the columns have no room: its ships and its median. */
export const rowWords = (row: Pick<WayRow, 'ships' | 'median'>): string =>
  row.median === null ? shipWords(row.ships) : `${shipWords(row.ships)}, median to live ${minuteWords(row.median)}`

/** A row too small for a median says its counts. */
export const countWords = (row: Pick<WayRow, 'ships' | 'live'>): string =>
  `${shipWords(row.ships)}, ${row.live} seen live. A median needs ${WAY_MIN_SHIPS} ships.`

export const gateWords = (row: Pick<WayRow, 'gate' | 'parts'>): string =>
  row.gate === 'after' && row.parts && row.parts.github > 0 ? 'Checks at GitHub after it is live' : ''

/** A loss worth a line: under this, one sentence. */
const WORTH_MINUTES = 30

export const nothingLost = (lost: WayModel['lost']): boolean =>
  lost.lines.every((line) => line.minutes <= WORTH_MINUTES)

export const causeWords = (line: Pick<WayLost, 'words'>): string => capital(line.words)

export function repairWords(repair: NonNullable<WayLost['repair']>, now: number): string {
  if (repair.state === 'filed') return 'Repair filed'
  if (repair.state === 'building') return 'Being built'
  return repair.since ? `Live since ${timeWords(repair.since, now)}` : 'Live'
}

export const restWords = (rest: WayModel['lost']['rest']): string =>
  `${rest.lines} more cause${rest.lines === 1 ? '' : 's'} and products: ${minuteWords(rest.minutes)}`
