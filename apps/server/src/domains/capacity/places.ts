/**
 * The places of a repo: how many of its leads may work at once, following what its merge window clears. A pull-request
 * repo always has a count and starts at `PLACES_START`; a push repo has one only while its windows are slow
 * (`slowPush`) and starts at the leads it runs (`pushStart`). The count moves by one an hour on the merge-window
 * ledger: up while merges wait under one hold and an Issue wants a place, down while they wait over two. The file's
 * `leads:` stays the ceiling.
 */

import { PLACES_START } from '../../kernel/places.ts'

export const PLACES_EVERY_MS = 3_600_000
export const PLACES_WINDOW_MS = 7 * 86_400_000
/** The newest merged windows whose median wait is judged; with fewer in the window nothing steps down. */
export const PLACES_MERGES = 5

const min = (value: number) => `${Math.round(value * 10) / 10} min`

/** A push repo is slow from this mean hold over `PUSH_HOLD_WINDOW_MS`, and free again under it. */
const PUSH_SLOW_HOLD_MINUTES = 5
export const PUSH_HOLD_WINDOW_MS = 86_400_000

/**
 * Whether a push repo's merge windows are slow enough for a count: the mean hold of the last 24 hours (`day`), and, to
 * get one, `PLACES_MERGES` merged windows in the week (`week`). A day with no merged window measures nothing: not slow.
 */
export function slowPush(day: MergeFigures, week?: MergeFigures): boolean {
  if (week && week.merges < PLACES_MERGES) return false
  return day.holdMinutes !== null && day.holdMinutes >= PUSH_SLOW_HOLD_MINUTES
}

/** The count a slow push repo starts at: the leads it runs now, so nothing jumps, within 2 and `leads:`. */
export function pushStart(running: number, leads: number, day: MergeFigures): { count: number; reason: string } {
  const count = Math.max(PLACES_START, Math.min(running, leads))
  return {
    count,
    reason: `starts at ${count} (${running} lead(s) running): merge windows held ${min(day.holdMinutes ?? 0)} on average in 24 hours`,
  }
}

/** A project's stored count, when it was last judged, and the time and reason of its last step. */
export interface Places {
  count: number
  checkedAt: Date
  steppedAt: Date
  reason: string
  /** the last look of the queue that found an Issue this count kept out; `notePlacesWanted` writes it, never `savePlaces` */
  wantedAt?: Date | null
}

/** What the merged windows of the last seven days measured. */
export interface MergeFigures {
  merges: number
  /** the median wait (request to acquire) of the newest `PLACES_MERGES`; null: no merge */
  waitMinutes: number | null
  /**
   * The mean hold of all of them. A hold has two modes (a window entered green takes seconds, one whose head a rebase
   * moved takes a CI run), so a median flips between them with the share entered green; a wait is the sum of the holds
   * ahead, which the mean measures.
   */
  holdMinutes: number | null
}

/**
 * One hour's judgment: the count to store and why, or null when it stays. `wanted`: since the last judgment the count
 * kept a queued Issue of the project out.
 */
export function placesStep(
  count: number,
  input: MergeFigures & { leads: number; wanted: boolean },
): { count: number; reason: string } | null {
  const { merges, waitMinutes, holdMinutes, leads, wanted } = input
  const ceiling = Math.max(PLACES_START, leads)
  const from = Math.min(count, ceiling)
  const enough = merges >= PLACES_MERGES && waitMinutes !== null && holdMinutes !== null
  const waited = enough
    ? `the last ${PLACES_MERGES} merges waited ${min(waitMinutes)} in the median against a mean hold of ${min(holdMinutes)}`
    : `${merges} merge(s) in 7 days, too few to judge a wait`
  if (enough && waitMinutes > 2 * holdMinutes && from > PLACES_START) {
    return { count: from - 1, reason: `one less, ${from} to ${from - 1}: ${waited}, over two holds` }
  }
  if (wanted && from < ceiling && (!enough || waitMinutes < holdMinutes)) {
    return { count: from + 1, reason: `one more, ${from} to ${from + 1}: an Issue wants a place and ${waited}` }
  }
  return from === count ? null : { count: from, reason: `${count} to ${from}: the file's \`leads:\` is ${leads}` }
}
