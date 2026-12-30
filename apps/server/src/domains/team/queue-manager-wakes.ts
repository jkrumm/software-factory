import { localDay } from '../../kernel/clock.ts'
import type { TeamEvent } from './record.ts'
import { failedShiftWakes, RECENT_MS, type WakeCandidate } from './wakes.ts'

/**
 * When the Queue Manager is woken (row tm-wake-qm-conditions), as rules over what is stored: no model and no clock of its
 * own. Each answer is a wake key and a reason; the queue keeps one wake per key (`wakes.ts`), so a pass that finds the
 * same subject again adds nothing. A referral is not here: `team refer` queues its wake in its own transaction.
 * A reason names ids, never a repo or an Issue's words: the record is read by every caller of the team.
 */

export const QUEUE_MANAGER = 'queue-manager'

/** An Errand raised again within this long is one the factory did not learn from. */
export const ERRAND_AGAIN_MS = 48 * 3_600_000
/** Nothing ready for this long, while an account and the host have room, is the queue running dry. */
const READY_ZERO_MS = 60 * 60_000

/** An Errand as a raise of its need; `raiseId`: the first Errand it revised (`oneRaisePerRequest`), which keys the wake. */
interface RaisedErrand {
  id: string
  raisedAt: Date
  raiseId?: string
}

const ERRAND_PREFIX = 'errand-again:'
const HANDED_BACK_PREFIX = 'handed-back:'

/**
 * `repeats`: per need raised more than once within `ERRAND_AGAIN_MS`, its Errands. One wake per time the need came: keyed
 * on the first Errand of the newest episode, so a replacement raised within `episodeGapMs` adds none.
 */
function errandWakes(repeats: readonly (readonly RaisedErrand[])[], episodeGapMs: number): WakeCandidate[] {
  return repeats.flatMap((errands) => {
    const sorted = errands.toSorted((a, b) => a.raisedAt.getTime() - b.raisedAt.getTime())
    const first = sorted.findLast((errand, i) => {
      const before = sorted[i - 1]
      return before === undefined || errand.raisedAt.getTime() - before.raisedAt.getTime() > episodeGapMs
    })
    if (first === undefined) return []
    const ids = sorted.map((errand) => errand.id)
    return [
      {
        wake: `${ERRAND_PREFIX}${first.raiseId ?? first.id}`,
        reason: `an Errand was raised again within 48 hours: ${ids.join(', ')}`,
      },
    ]
  })
}

/** The owner's notes: they wake the Queue Manager alone. */
function noteWakes(events: readonly TeamEvent[], now: Date): WakeCandidate[] {
  return events.flatMap((event) =>
    event.kind === 'noted' && event.member === 'owner' && now.getTime() - event.at.getTime() <= RECENT_MS
      ? [{ wake: event.key, reason: 'a note from the owner' }]
      : [],
  )
}

const MATTERS_PREFIX = 'matters:'
/** The morning look begins at 06:30 host time and is still taken until 09:00, so a restart or a late matter gets it. */
const MORNING_FROM_MINUTE = 6 * 60 + 30
const MORNING_TO_MINUTE = 9 * 60
/** Back after this long, he is met with a second look. */
export const LONG_AWAY_MS = 4 * 3_600_000

export const isMorningLook = (now: Date): boolean => {
  const minute = now.getHours() * 60 + now.getMinutes()
  return minute >= MORNING_FROM_MINUTE && minute < MORNING_TO_MINUTE
}

/**
 * The two looks at what is open with him, one a morning and one at his first long return of a day (the keys hold each to
 * one); none when nothing is open.
 */
export function mattersWakes(input: { now: Date; open: number; back: boolean }): WakeCandidate[] {
  if (input.open === 0) return []
  const day = `${MATTERS_PREFIX}${localDay(input.now)}`
  return [
    input.back
      ? { wake: `${day}:back`, reason: `the owner is back after four hours or more; ${input.open} matters open` }
      : { wake: day, reason: `the morning look: ${input.open} matters open` },
  ]
}

/** What wakes at once, read on every pass. */
export function eventWakes(input: {
  events: readonly TeamEvent[]
  repeats: readonly (readonly RaisedErrand[])[]
  /** raises this close together are one time the need came (the friction loop's episode) */
  episodeGapMs: number
  now: Date
  /** requests no Issue raised that he handed back and nobody returned or raised again (`read/errand-handed-back.ts`) */
  handedBack?: readonly string[]
}): WakeCandidate[] {
  return [
    // nobody may be left who hears a request: the Queue Manager does the thing or files it
    ...(input.handedBack ?? []).map((id) => ({
      wake: `${HANDED_BACK_PREFIX}${id}`,
      reason: `the request ${id} was handed back and nobody returned or raised it: do it yourself or file it`,
    })),
    ...errandWakes(input.repeats, input.episodeGapMs),
    ...noteWakes(input.events, input.now),
    ...failedShiftWakes(input.events, QUEUE_MANAGER, input.now),
  ]
}

/** What the 45-minute sweep wakes on. */
export function sweepWakes(input: {
  /** the Issues `read stale-waits` lists: waiting, held or without a live lead 72 hours with no act, parked ones left out */
  stale: readonly { issue: string; hours: number }[]
  /** the last instant an Issue was ready; null when none ever was */
  lastReadyAt: Date | null
  accountHasRoom: boolean
  /** the leads running are under the lead aim */
  hostHasRoom: boolean
  now: Date
}): WakeCandidate[] {
  const day = localDay(input.now)
  const wakes = input.stale.map(({ issue, hours }) => ({
    wake: `stale:${issue}:${day}`,
    reason: `${issue} has waited ${hours} hours with no act`,
  }))
  const dry = input.lastReadyAt === null || input.now.getTime() - input.lastReadyAt.getTime() >= READY_ZERO_MS
  if (dry && input.accountHasRoom && input.hostHasRoom) {
    wakes.push({
      // once a day, however often the queue fills and runs dry again
      wake: `ready-zero:${day}`,
      reason:
        'nothing has been ready for 60 minutes while an account and the host have room: end the shift with a referral to planning',
    })
  }
  return wakes
}
