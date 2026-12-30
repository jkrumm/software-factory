import { whenWords } from '@software-factory/contract'
import * as z from 'zod'
import { localDay } from '../../kernel/clock.ts'
import type { Key } from '../../kernel/keys.ts'

/** How a shift ended: the five end states of the team's charter. */
export const END_STATES = ['acted', 'nothing', 'handed', 'needs-owner', 'failed'] as const
export type EndState = (typeof END_STATES)[number]

/** A pause or resume target that is the whole team; no member may be named so. */
export const ALL = 'all'
/**
 * Planning as a referral's receiver: no member and no standing session. An open one shows in the owner's Needs you
 * (`read/needs-next.ts`) until he or a planning session takes or declines it, and wakes nobody.
 */
export const PLANNING = 'planning'
/** The setter a spent weekly budget or day allowance pauses a member as (`budget.ts`); no caller of `team pause` is recorded so. */
export const BUDGET = 'budget'
/** A shift's closing line. */
const LINE_MAX = 280

const IDLE_WINDOW_MS = 7 * 86_400_000

const text = z.string().trim().min(1)
const iso = z.iso.datetime({ offset: true })
/** `week`: its Monday, host time; `spent` and `budget`: list dollars. */
const budgetFacts = { week: text, spent: z.number().nonnegative(), budget: z.number().positive() }
/** A member's name in kebab case, or `planner`. */
const MemberName = z
  .string()
  .regex(/^[a-z][a-z0-9-]*$/, 'a member name is kebab case')
  .refine((name) => name !== ALL, { message: `${ALL} names the whole team, not a member` })
const target = z.union([z.literal(ALL), MemberName])
const referralKey = z.custom<Key>((value) => typeof value === 'string' && value !== '', { message: 'not a key' })

/** The payload of every kind of event; a kind that is not here is not a fact of the record. */
const PAYLOADS = {
  /** `wakes`: the keys of the wakes this shift took (`wakes.ts`); absent on a shift no wake started */
  shift_started: z.object({ shift: text, wakes: z.array(text).optional() }),
  shift_logged: z.object({
    shift: text,
    endState: z.enum(END_STATES),
    line: text.max(LINE_MAX),
    issues: z.array(text).default([]),
    /** the context the member's session held when it closed the shift: its last model call's input and cache tokens */
    contextTokens: z.number().int().nonnegative().optional(),
    /** the server's watchdog closed it, not the member: no route sets it */
    byServer: z.boolean().optional(),
  }),
  /** one hook event of a member's session (`keep.ts`): how a wall, a hung shift and the transcript are known */
  hooked: z.object({ hook: text, transcriptPath: text.optional() }),
  /** the server started a member's session on `account`; `shift`: for a shift that was running */
  tab_started: z.object({
    account: text,
    why: z.enum(['wake', 'wall', 'gone', 'hung', 'stale']),
    shift: text.optional(),
  }),
  /** the server cleared the session's context after shift `shift` */
  cleared: z.object({ shift: text, contextTokens: z.number().int().nonnegative() }),
  /** the writer asks `to` for one thing about a subject, by a date; the event's key names the referral */
  referred: z.object({ to: MemberName, about: text, ask: text, by: iso, evidence: text.optional() }),
  taken: z.object({ referral: referralKey }),
  declined: z.object({ referral: referralKey, reason: text }),
  noted: z.object({ text }),
  paused: z.object({ target, reason: text, by: text }),
  resumed: z.object({ target, by: text }),
  /** the member's week reached 80 percent of its budget */
  budget_warned: z.object(budgetFacts),
  /** the member's week spent its budget: it is paused until `until` */
  budget_parked: z.object({ ...budgetFacts, until: iso }),
  /** the member's day spent its allowance: it is paused until `until`; `day`: host time */
  day_parked: z.object({
    day: text,
    spent: z.number().nonnegative(),
    allowance: z.number().positive(),
    until: iso,
  }),
  /**
   * A wake is its `wake` key and a reason; the three kinds say how it arrived (`wakes.ts`). Referral wakes stored before
   * the queue carry no `wake`: the event's own key stands for it.
   */
  wake_queued: z.object({ wake: text.optional(), reason: text }),
  wake_folded: z.object({ wake: text.optional(), reason: text }),
  wake_capped: z.object({ wake: text.optional(), reason: text }),
} as const
type TeamEventKind = keyof typeof PAYLOADS

const kinds = (Object.keys(PAYLOADS) as TeamEventKind[]).map((kind) =>
  z.object({ kind: z.literal(kind), payload: PAYLOADS[kind] }),
) as unknown as [z.ZodObject, ...z.ZodObject[]]

type Body = { [K in TeamEventKind]: { kind: K; payload: z.output<(typeof PAYLOADS)[K]> } }[TeamEventKind]

/** One fact of the record: who wrote it, what, when, under which idempotency key. */
export type TeamEvent = { key: Key; member: string; at: Date } & Body

/** What a stored row must parse as, before a fold sees it. */
export const TeamEventSchema = z
  .object({ key: text, member: MemberName, at: z.date() })
  .and(z.discriminatedUnion('kind', kinds)) as unknown as z.ZodType<TeamEvent>

/** Oldest first; one event per key (the store keeps one, a fold of a merged list must too). */
function ordered(events: readonly TeamEvent[]): TeamEvent[] {
  const seen = new Set<string>()
  const unique = events.filter((event) => !seen.has(event.key) && seen.add(event.key))
  return unique.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

export interface LastLine {
  at: Date
  shift: string
  endState: EndState
  line: string
  issues: string[]
}

/** Per member, the closing line of its latest shift. */
export function lastLines(events: readonly TeamEvent[]): Record<string, LastLine> {
  const lines: Record<string, LastLine> = {}
  for (const event of ordered(events)) {
    if (event.kind !== 'shift_logged') continue
    const { shift, endState, line, issues } = event.payload
    lines[event.member] = { at: event.at, shift, endState, line, issues }
  }
  return lines
}

export interface Referral {
  key: Key
  from: string
  to: string
  about: string
  ask: string
  evidence: string | null
  at: Date
  by: Date
  /** its by-date is behind `now` and it is still open */
  overdue: boolean
}

/**
 * The referrals nobody has answered. Only the receiver closes one: a `taken` or `declined` of anyone else changes
 * nothing. A referral past its by-date stays open, flagged `overdue`. Oldest first; `to` limits it to one receiver.
 */
export function openReferrals(events: readonly TeamEvent[], now: Date, to?: string): Referral[] {
  const open = new Map<string, Referral>()
  for (const event of ordered(events)) {
    if (event.kind === 'referred') {
      const { payload } = event
      const by = new Date(payload.by)
      open.set(event.key, {
        key: event.key,
        from: event.member,
        to: payload.to,
        about: payload.about,
        ask: payload.ask,
        evidence: payload.evidence ?? null,
        at: event.at,
        by,
        overdue: by.getTime() < now.getTime(),
      })
    } else if (event.kind === 'taken' || event.kind === 'declined') {
      const referral = open.get(event.payload.referral)
      if (referral?.to === event.member) open.delete(event.payload.referral)
    }
  }
  return [...open.values()].filter((r) => to === undefined || r.to === to)
}

export interface Pause {
  reason: string
  by: string
  at: Date
  /** a budget park's end; a pause someone set has none */
  until?: Date
}
export interface PauseState {
  /** the whole team is stopped */
  all: Pause | null
  /** members stopped by name */
  members: Record<string, Pause>
}

/**
 * Who is paused at `now`. `resumed all` lifts the whole stop and every member's own pause with it; `resumed <member>` lifts
 * only that member's. A budget park, of the week or of the day, is a member's pause that ends by itself; of two in force
 * the one that ends later is shown. A pause someone set, of the member or of all, is shown before it and outlasts it.
 */
export function pauseState(events: readonly TeamEvent[], now: Date): PauseState {
  const state: PauseState = { all: null, members: {} }
  const parked: Record<string, Pause> = {}
  const ends: Record<string, number> = {}
  for (const event of ordered(events)) {
    if (event.kind === 'budget_parked' || event.kind === 'day_parked') {
      const until = new Date(event.payload.until)
      const end = until.getTime()
      if (now.getTime() >= end || (parked[event.member] && end < (ends[event.member] ?? 0))) continue
      const reason =
        event.kind === 'budget_parked'
          ? `weekly budget spent: ${event.payload.spent} of ${event.payload.budget} list dollars; parked until ${whenWords(until, { now })}`
          : `day allowance spent: ${event.payload.spent} of ${event.payload.allowance} list dollars; parked until ${whenWords(until, { now })}`
      parked[event.member] = { reason, by: BUDGET, at: event.at, until }
      ends[event.member] = end
    } else if (event.kind === 'paused') {
      const pause = { reason: event.payload.reason, by: event.payload.by, at: event.at }
      if (event.payload.target === ALL) state.all = pause
      else state.members[event.payload.target] = pause
    } else if (event.kind === 'resumed') {
      if (event.payload.target === ALL) {
        state.all = null
        state.members = {}
        for (const member of Object.keys(parked)) delete parked[member]
      } else {
        delete state.members[event.payload.target]
        delete parked[event.payload.target]
      }
    }
  }
  if (!state.all) state.members = { ...parked, ...state.members }
  return state
}

/** The pause that stops a member now: its own, else the whole team's; null when it may run. */
export const pausedBy = (state: PauseState, member: string): Pause | null => state.members[member] ?? state.all

export interface MemberDay {
  /** shifts begun */
  started: number
  /** shifts closed with a line */
  logged: number
  endStates: Record<EndState, number>
}

const noEndStates = (): Record<EndState, number> => ({ acted: 0, nothing: 0, handed: 0, 'needs-owner': 0, failed: 0 })

/** Per host-local day, per member: shifts begun and closed, and how the closed ones ended. A day or member with none is absent. */
export function shiftsByDay(events: readonly TeamEvent[]): Record<string, Record<string, MemberDay>> {
  const days: Record<string, Record<string, MemberDay>> = {}
  for (const event of ordered(events)) {
    if (event.kind !== 'shift_started' && event.kind !== 'shift_logged') continue
    const day = (days[localDay(event.at)] ??= {})
    const member = (day[event.member] ??= { started: 0, logged: 0, endStates: noEndStates() })
    if (event.kind === 'shift_started') member.started += 1
    else {
      member.logged += 1
      member.endStates[event.payload.endState] += 1
    }
  }
  return days
}

/** When each shift of the member on the host-local day of `now` began, oldest first: what the cap counts and a read shows. */
export function shiftStarts(events: readonly TeamEvent[], member: string, now: Date): Date[] {
  const day = localDay(now)
  return events
    .filter((event) => event.member === member && event.kind === 'shift_started' && localDay(event.at) === day)
    .map((event) => event.at)
    .sort((a, b) => a.getTime() - b.getTime())
}

/** Whether a shift among one member's events was started and has no closing line: what holds its wakes and what a read shows. */
export function shiftRunning(own: readonly TeamEvent[]): boolean {
  const logged = new Set(own.flatMap((event) => (event.kind === 'shift_logged' ? [event.payload.shift] : [])))
  return own.some((event) => event.kind === 'shift_started' && !logged.has(event.payload.shift))
}

/** A member's closed shifts of the last 7 days, and those that ended `nothing`. */
export function idleShifts(
  events: readonly TeamEvent[],
  member: string,
  now: Date,
): { shifts: number; nothing: number } {
  const from = now.getTime() - IDLE_WINDOW_MS
  const closed = events.flatMap((event) =>
    event.member === member && event.kind === 'shift_logged' && event.at.getTime() >= from
      ? [event.payload.endState]
      : [],
  )
  return { shifts: closed.length, nothing: closed.filter((endState) => endState === 'nothing').length }
}

export interface Wakes {
  queued: number
  folded: number
  capped: number
}

/** Per member, the wakes of the host-local day of `now`. */
export function wakesToday(events: readonly TeamEvent[], now: Date): Record<string, Wakes> {
  const today = localDay(now)
  const wakes: Record<string, Wakes> = {}
  for (const event of ordered(events)) {
    if (localDay(event.at) !== today) continue
    const counter =
      event.kind === 'wake_queued'
        ? 'queued'
        : event.kind === 'wake_folded'
          ? 'folded'
          : event.kind === 'wake_capped'
            ? 'capped'
            : null
    if (counter === null) continue
    const member = (wakes[event.member] ??= { queued: 0, folded: 0, capped: 0 })
    member[counter] += 1
  }
  return wakes
}

export interface TeamFold {
  lastLines: Record<string, LastLine>
  openReferrals: Referral[]
  pause: PauseState
  days: Record<string, Record<string, MemberDay>>
  wakesToday: Record<string, Wakes>
}

/** Every fold of the record at `now`: what a read of the team shows. */
export const foldTeam = (events: readonly TeamEvent[], now: Date): TeamFold => ({
  lastLines: lastLines(events),
  openReferrals: openReferrals(events, now),
  pause: pauseState(events, now),
  days: shiftsByDay(events),
  wakesToday: wakesToday(events, now),
})
