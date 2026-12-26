import { localDay } from '../../kernel/clock.ts'
import type { TeamEvent } from './record.ts'
import { BURST_PREFIX, shiftWakes } from './wakes.ts'

/**
 * When the Queue Manager is woken (row tm-wake-qm-conditions), as rules over what is stored: no model and no clock of its
 * own. Each answer is a wake key and a reason; the queue keeps one wake per key (`wakes.ts`), so a pass that finds the
 * same subject again adds nothing. A referral is not here: `team refer` queues its wake in its own transaction.
 * A reason names ids, never a repo or an Issue's words: the record is read by every caller of the team.
 */

export const QUEUE_MANAGER = 'queue-manager'

/** An Errand raised again within this long is one the factory did not learn from. */
export const ERRAND_AGAIN_MS = 48 * 3_600_000
/** This many Issues of one finder or repo within `BURST_MS` are a burst. */
const BURST_MIN = 3
export const BURST_MS = 30 * 60_000
/** Nothing ready for this long, while an account and the host have room, is the queue running dry. */
const READY_ZERO_MS = 60 * 60_000
/** How far back an owner note or a failed shift still wakes: a first run does not wake on the whole record. */
const RECENT_MS = 24 * 3_600_000

export interface WakeCandidate {
  wake: string
  reason: string
}

/** One Issue as it was filed. */
export interface FiledIssue {
  issue: string
  repo: string
  /** `<loop>:<class>` of the finder that filed it; null for an Issue no finder filed */
  finder: string | null
  /** the plan folder (`<project>/<plan>`) a plan row filed it into; null for an Issue no plan filed */
  plan: string | null
  at: Date
}

/** An Errand as a raise of its need; `raiseId`: the first Errand it revised (`oneRaisePerRequest`), which keys the wake. */
interface RaisedErrand {
  id: string
  raisedAt: Date
  raiseId?: string
}

const ERRAND_PREFIX = 'errand-again:'
const HANDED_BACK_PREFIX = 'handed-back:'
const FAILED_PREFIX = 'failed:'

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

/** The Issues a burst wake already named: each Issue counts toward one burst. */
function announced(events: readonly TeamEvent[]): Set<string> {
  return new Set(
    events.flatMap((event) =>
      event.member === QUEUE_MANAGER &&
      (event.kind === 'wake_queued' || event.kind === 'wake_folded' || event.kind === 'wake_capped') &&
      event.payload.wake?.startsWith(BURST_PREFIX)
        ? event.payload.wake.slice(BURST_PREFIX.length).split(',')
        : [],
    ),
  )
}

/**
 * One finder filing one Issue to each of several repos is a fan-out (a release bump), not a burst: the Issues are distinct
 * by construction. Exempt by distinct target repo, never by finder name alone.
 */
function isFanOut(issues: readonly FiledIssue[]): boolean {
  const ids = new Set(issues.map((issue) => issue.issue))
  const repos = new Set(issues.map((issue) => issue.repo))
  return repos.size === ids.size
}

/** Bursts by finder first, then by repo over the Issues no finder's burst took. */
function burstWakes(events: readonly TeamEvent[], filed: readonly FiledIssue[], now: Date): WakeCandidate[] {
  const taken = announced(events)
  // a plan's rows are distinct by construction: they are no burst, and no burst counts them
  const recent = filed.filter((issue) => issue.plan === null && now.getTime() - issue.at.getTime() <= BURST_MS)
  const wakes: WakeCandidate[] = []
  const by = (
    subjectOf: (issue: FiledIssue) => string | null,
    words: (subject: string) => string,
    exempt?: (issues: readonly FiledIssue[]) => boolean,
  ) => {
    const groups = Map.groupBy(
      recent.filter((issue) => !taken.has(issue.issue)),
      subjectOf,
    )
    for (const [subject, issues] of groups) {
      const ids = [...new Set(issues.map((issue) => issue.issue).filter((id) => !taken.has(id)))]
      if (subject === null || ids.length < BURST_MIN) continue
      if (exempt?.(issues)) continue
      for (const id of ids) taken.add(id)
      wakes.push({
        wake: `${BURST_PREFIX}${ids.join(',')}`,
        reason: `${ids.length} Issues from ${words(subject)} within 30 minutes: ${ids.join(', ')}`,
      })
    }
  }
  by(
    (issue) => issue.finder,
    (finder) => `the finder ${finder}`,
    isFanOut,
  )
  by(
    (issue) => issue.repo,
    () => 'one repo',
  )
  return wakes
}

/**
 * The owner's notes, and the member's failed shifts. A shift that only a failed shift had woken wakes nothing when it
 * fails too: one try again, never a chain of failing shifts up to the day's cap.
 */
function recordWakes(events: readonly TeamEvent[], now: Date): WakeCandidate[] {
  return events.flatMap((event) => {
    if (now.getTime() - event.at.getTime() > RECENT_MS) return []
    if (event.kind === 'noted' && event.member === 'owner')
      return [{ wake: event.key, reason: 'a note from the owner' }]
    if (event.kind !== 'shift_logged' || event.member !== QUEUE_MANAGER || event.payload.endState !== 'failed')
      return []
    const { shift } = event.payload
    const took = shiftWakes(events, QUEUE_MANAGER, shift)
    if (took.length > 0 && took.every((wake) => wake.key.startsWith(FAILED_PREFIX))) return []
    return [{ wake: `${FAILED_PREFIX}${shift}`, reason: `its shift ${shift} failed` }]
  })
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
  filed: readonly FiledIssue[]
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
    ...burstWakes(input.events, input.filed, input.now),
    ...recordWakes(input.events, input.now),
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
