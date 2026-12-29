import {
  WAY_PARTS,
  WAY_WAITS,
  type WayLost,
  type WayModel,
  type WayPart,
  type WayParts,
} from '@software-factory/contract'
import { timeWords } from './sealed.ts'
import { capital } from './standing.ts'

// The words of a way to live: the parts of a change and the lost time, for "How fast" and a product's page.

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

/** "38 min", "2 h 31 min"; under a minute "under 1 min". */
export function minuteWords(minutes: number): string {
  if (minutes > 0 && minutes < 1) return 'under 1 min'
  const whole = Math.round(minutes)
  if (whole < 60) return `${whole} min`
  const [hours, rest] = [Math.floor(whole / 60), whole % 60]
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export const shipWords = (ships: number): string => `${ships} ship${ships === 1 ? '' : 's'}`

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

export const productName = (product: string | null): string => product ?? 'Other work'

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
