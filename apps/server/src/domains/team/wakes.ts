import * as z from 'zod'
import { OWNER_DAY_HOUR } from '../../kernel/clock.ts'
import { MEMBER_NAMES } from '../../kernel/events.ts'
import { key } from '../../kernel/keys.ts'
import { BUDGET, pausedBy, pauseState, shiftRunning, shiftStarts, type TeamEvent } from './record.ts'

/**
 * The wake queue of a team member (row tm-wake-queue), as rules over the team record: nothing is stored beside the
 * events, and no model is called. A wake is a key and a reason; the key makes it idempotent. Every wake that arrives is
 * pending until a shift takes it (`shift_started.wakes`), and a shift takes all that are pending, so reasons that arrive
 * while a shift runs, while the owner types or past the day's cap are listed together in the next shift's packet. A
 * paused or budget-parked member takes none, bar a budget park's `keptWhileParked` wakes.
 */

/** `config/team.json`. */
const TeamFile = z.strictObject({
  /** shifts a member may begin in one host-local day; further wakes wait for the next day's first shift */
  wakesPerDay: z.number().int().min(1),
  /** a closed shift that left more context than this has its session cleared (`app/team-shifts.ts`) */
  clearAboveTokens: z.number().int().min(1).default(175_000),
  /** per member, the list dollars a week at which it is parked (`budget.ts`); a member without one has no bound */
  weeklyBudgetUsd: z.partialRecord(z.enum(MEMBER_NAMES), z.number().positive()).default({}),
  /** per member, the list dollars a host-local day at which it is parked to the next morning (`budget.ts`) */
  dailyBudgetUsd: z.partialRecord(z.enum(MEMBER_NAMES), z.number().positive()).default({}),
})
export type TeamConfig = z.infer<typeof TeamFile>

/** Parses the team config's text; throws with zod's message when it is not one. */
export const parseTeamConfig = (text: string): TeamConfig => TeamFile.parse(JSON.parse(text))

/** herdr-core holds a send this long after the owner's last key in a tab: a wake that arrives within it folds. */
export const OWNER_TYPING_MS = 60_000

/** The key prefix of a burst wake (`queue-manager-wakes.ts`). */
export const BURST_PREFIX = 'burst:'
/**
 * From midnight to the owner's day a burst alone makes no shift due: a night of them is one shift, not the day's cap. Any
 * other wake takes it along.
 */
const heldForDay = (wake: string, now: Date): boolean =>
  wake.startsWith(BURST_PREFIX) && now.getHours() < OWNER_DAY_HOUR

/** A wake a rule asks for. */
export interface WakeCandidate {
  wake: string
  reason: string
}

/** How far back the record still wakes: a first run does not wake on the whole of it. */
export const RECENT_MS = 24 * 3_600_000

const FAILED_PREFIX = 'failed:'

/** A wake that is waiting for a shift. */
export interface Wake {
  key: string
  reason: string
  /** how it arrived */
  kind: 'queued' | 'folded' | 'capped'
  at: Date
}

/** The key of the wake's event: one per member and wake key, so the same wake sent twice is one row. */
const wakeEventKey = (member: string, wake: string) => key('wake', member, wake)

interface MemberWakes {
  /** a shift was started and has no closing line */
  running: boolean
  /** shifts begun on the host-local day of `now` */
  startedToday: number
  /** wakes no shift has taken, oldest first */
  pending: Wake[]
}

const WAKE_KINDS = { wake_queued: 'queued', wake_folded: 'folded', wake_capped: 'capped' } as const

/** Every wake that ever arrived for the member, oldest first. */
export function arrivedWakes(events: readonly TeamEvent[], member: string): Wake[] {
  const arrived: Wake[] = []
  for (const event of events) {
    if (event.member !== member) continue
    if (event.kind === 'wake_queued' || event.kind === 'wake_folded' || event.kind === 'wake_capped') {
      arrived.push({
        key: event.payload.wake ?? event.key,
        reason: event.payload.reason,
        kind: WAKE_KINDS[event.kind],
        at: event.at,
      })
    }
  }
  return arrived.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** The wakes no shift has taken, oldest first, whether or not a shift is due for them now. */
export function pendingWakes(events: readonly TeamEvent[], member: string): Wake[] {
  const taken = new Set(
    events.flatMap((event) =>
      event.member === member && event.kind === 'shift_started' ? (event.payload.wakes ?? []) : [],
    ),
  )
  return arrivedWakes(events, member).filter((wake) => !taken.has(wake.key))
}

/** When the member's `cap`th shift of the host-local day of `now` began; null while it has begun fewer. */
export function capHitAt(events: readonly TeamEvent[], member: string, now: Date, cap: number): Date | null {
  return shiftStarts(events, member, now)[cap - 1] ?? null
}

/** What a member's record says about its wakes. Order-free except for the pending list, so a tie in time cannot change a count. */
function memberWakes(events: readonly TeamEvent[], member: string, now: Date): MemberWakes {
  const own = events.filter((event) => event.member === member)
  return {
    running: shiftRunning(own),
    startedToday: shiftStarts(own, member, now).length,
    pending: pendingWakes(own, member),
  }
}

export type WakeDecision =
  | { outcome: 'duplicate' }
  /** a paused or budget-parked member queues nothing (bar `keptWhileParked`), and the answer says which */
  | { outcome: 'refused'; why: 'paused' | 'parked' }
  | { outcome: 'queued' | 'folded' | 'capped'; event: TeamEvent }

export interface EnqueueInput {
  member: string
  /** the idempotency key: the same wake sent twice is one wake (`errand:5110:raised-2`, `referral:<id>`, `sweep:stale-72h:<day>`) */
  wake: string
  reason: string
  now: Date
  /** shifts a member may begin in a host-local day */
  cap: number
  /** the owner pressed a key in the member's tab within `OWNER_TYPING_MS` */
  ownerTyping: boolean
  /**
   * the writer sends this wake only once (a referral's; the drift run's, whose hash is stored with it): a budget park keeps
   * it for the first shift after the park instead of refusing it; a pause still refuses
   */
  keptWhileParked?: boolean
}

/**
 * Whether a wake is taken, and as which kind: past the cap it is capped; while a shift runs, while the owner types or for
 * a burst before the owner's day it folds; else it is queued.
 */
export function decideWake(events: readonly TeamEvent[], input: EnqueueInput): WakeDecision {
  const eventKey = wakeEventKey(input.member, input.wake)
  if (events.some((event) => event.key === eventKey)) return { outcome: 'duplicate' }
  const stop = pausedBy(pauseState(events, input.now), input.member)
  const parked = stop?.by === BUDGET
  if (stop && !(parked && input.keptWhileParked)) return { outcome: 'refused', why: parked ? 'parked' : 'paused' }
  const state = memberWakes(events, input.member, input.now)
  // a kept wake of a parked member folds: `nextShift` starts nothing until the park ends
  const folds = parked || state.running || input.ownerTyping || heldForDay(input.wake, input.now)
  const outcome = state.startedToday >= input.cap ? 'capped' : folds ? 'folded' : 'queued'
  const payload = { wake: input.wake, reason: input.reason }
  return {
    outcome,
    event: { key: eventKey, member: input.member, at: input.now, kind: `wake_${outcome}`, payload } as TeamEvent,
  }
}

/**
 * The reasons of the member's next shift, oldest first; null when none is due: nothing pending, a shift still running, the
 * day's cap reached (the pending ones wait for the next day's first shift), only bursts pending before the owner's day or
 * the member paused.
 */
export function nextShift(
  events: readonly TeamEvent[],
  input: { member: string; now: Date; cap: number },
): Wake[] | null {
  if (pausedBy(pauseState(events, input.now), input.member)) return null
  const state = memberWakes(events, input.member, input.now)
  if (state.running || state.startedToday >= input.cap) return null
  // true of an empty list too
  if (state.pending.every((wake) => heldForDay(wake.key, input.now))) return null
  return state.pending
}

/** A shift that started and has no closing line yet. */
export interface RunningShift {
  shift: string
  at: Date
  /** the keys of the wakes it took */
  wakes: string[]
}

/** The member's shift that started and has no closing line; the newest when there are several. Null: none runs. */
export function runningShift(events: readonly TeamEvent[], member: string): RunningShift | null {
  const logged = new Set<string>()
  for (const event of events)
    if (event.member === member && event.kind === 'shift_logged') logged.add(event.payload.shift)
  let running: RunningShift | null = null
  for (const event of events) {
    if (event.member !== member || event.kind !== 'shift_started' || logged.has(event.payload.shift)) continue
    if (!running || event.at.getTime() >= running.at.getTime()) {
      running = { shift: event.payload.shift, at: event.at, wakes: event.payload.wakes ?? [] }
    }
  }
  return running
}

/** The wakes shift `shift` took, as `nextShift` listed them: what a session started again for it is sent. */
export function shiftWakes(events: readonly TeamEvent[], member: string, shift: string): Wake[] {
  const taken = new Set<string>()
  for (const event of events)
    if (event.member === member && event.kind === 'shift_started' && event.payload.shift === shift)
      for (const wake of event.payload.wakes ?? []) taken.add(wake)
  return events.flatMap((event) => {
    if (event.member !== member) return []
    if (event.kind !== 'wake_queued' && event.kind !== 'wake_folded' && event.kind !== 'wake_capped') return []
    const wake = event.payload.wake ?? event.key
    return taken.has(wake)
      ? [{ key: wake, reason: event.payload.reason, kind: WAKE_KINDS[event.kind], at: event.at }]
      : []
  })
}

/**
 * The number of the member's next shift: one past every shift it began, so "Shift N" counts its shifts; a number a shift
 * named by hand already holds is skipped, so the next shift always gets a key of its own.
 */
export function nextShiftNumber(events: readonly TeamEvent[], member: string): number {
  const used = new Set<string>()
  for (const event of events)
    if (event.member === member && event.kind === 'shift_started') used.add(event.payload.shift)
  let next = used.size + 1
  while (used.has(String(next))) next += 1
  return next
}

/** The event that starts shift `shift` with the wakes it takes; null when `nextShift` says none is due. */
export function beginShift(
  events: readonly TeamEvent[],
  input: { member: string; shift: string; now: Date; cap: number },
): { event: TeamEvent; wakes: Wake[] } | null {
  const wakes = nextShift(events, input)
  if (!wakes) return null
  const event: TeamEvent = {
    key: key('shift', input.member, input.shift, 'started'),
    member: input.member,
    at: input.now,
    kind: 'shift_started',
    payload: { shift: input.shift, wakes: wakes.map((wake) => wake.key) },
  }
  return { event, wakes }
}

/**
 * The member's failed shifts. A shift that only a failed shift had woken wakes nothing when it fails too: one try again,
 * never a chain of failing shifts up to the day's cap.
 */
export function failedShiftWakes(events: readonly TeamEvent[], member: string, now: Date): WakeCandidate[] {
  return events.flatMap((event) => {
    if (now.getTime() - event.at.getTime() > RECENT_MS) return []
    if (event.kind !== 'shift_logged' || event.member !== member || event.payload.endState !== 'failed') return []
    const { shift } = event.payload
    const took = shiftWakes(events, member, shift)
    if (took.length > 0 && took.every((wake) => wake.key.startsWith(FAILED_PREFIX))) return []
    return [{ wake: `${FAILED_PREFIX}${shift}`, reason: `its shift ${shift} failed` }]
  })
}
