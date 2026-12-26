import type { ShortOrderView } from '@software-factory/contract'
import { format } from './format.ts'

// The order for short weeks as the Subscriptions page words it (packages/accounts/docs/accounts.md §The order for short weeks).

export type Purpose = ShortOrderView['order'][number]

/** A place of the order, as its row names it. */
export const PURPOSE_ROWS: Readonly<Record<Purpose, string>> = {
  research: 'Research',
  building: 'Building',
  you: 'You',
}

const IN_A_SENTENCE: Readonly<Record<Purpose, string>> = { research: 'research', building: 'building', you: 'you' }

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1)

/** The end of the page's top sentence while the order is on. */
export function orderSentence([first, second, last]: readonly Purpose[]): string {
  if (!first || !second || !last) return ''
  const stops = first === 'you' ? 'You stop' : `${capital(IN_A_SENTENCE[first])} stops`
  return `${stops} first, then ${IN_A_SENTENCE[second]}, ${IN_A_SENTENCE[last]} last.`
}

/** The order with the place at `index` one higher. */
export function movedUp(order: readonly Purpose[], index: number): Purpose[] {
  const next = [...order]
  const [word] = next.splice(index, 1)
  if (word) next.splice(Math.max(0, index - 1), 0, word)
  return next
}

/**
 * The one figure of the replay over a month of weeks (`claude-account order replay`, run for Issue 11949): the share of
 * his own sessions that find no account in a week that needs half as much again as there is. It was measured with research
 * first and building second, so another order gets no figure.
 */
export function figureWords(order: readonly Purpose[]): string | null {
  return order.join() === 'research,building,you'
    ? 'From a replay: in a week that needs half as much again as you have, you wait for an account 0.8 % of the time with this order, and 7.4 % without it.'
    : null
}

/** When the places below stop, and how far the week is from it. */
export function ceilingWords(used: number | null): string {
  const now = used === null ? '' : ` ${used} % is used now.`
  return `Only in a short week does new work stop, once this much of all accounts is used.${now} Running work continues.`
}

/** While it holds: the share of all accounts each place stops at, and who is stopped now. */
export function holdWords(short: ShortOrderView): string | null {
  if (!short.active || short.held.length === 0) return null
  const names = short.held.map((purpose) => IN_A_SENTENCE[purpose]).join(' and ')
  return `Stopped now: ${names}.`
}

/** How long the first stop is news. */
const NEWS_MS = 7 * 86_400_000

/** The one line about the first time the order stopped something, for a week after it, while the order is on. */
export function firstStopWords(short: ShortOrderView, now: Date): string | null {
  const stop = short.first_stop
  if (!short.on || !stop || now.getTime() - Date.parse(stop.at) > NEWS_MS) return null
  const names = stop.held.map((purpose) => IN_A_SENTENCE[purpose]).join(' and ')
  const day = format.date(new Date(stop.at), 'day', { weekday: 'long' })
  return `The week got short, so ${names} stopped for the first time on ${day}.`
}
