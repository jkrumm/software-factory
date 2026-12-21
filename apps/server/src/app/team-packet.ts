import { TEAM_ACT_WINDOW_MS } from '@software-factory/contract'
import { actList, type FieldWrite } from '../domains/team/acts.ts'
import {
  BUDGET,
  lastLines,
  openReferrals,
  pausedBy,
  pauseState,
  shiftStarts,
  type TeamEvent,
  wakesToday,
} from '../domains/team/record.ts'
import { arrivedWakes, nextShiftNumber, pendingWakes, runningShift, type Wake } from '../domains/team/wakes.ts'
import type { MemberName } from '../kernel/events.ts'
import { err, ok, type Result } from '../kernel/result.ts'
import type { PacketTeamFacts } from '../read/packet-team.ts'
import { WITH_OFFSET } from './team.ts'

/** The team record's part of a member's packet. Pure over the record, so the same events give the same facts. */

const DAY_MS = 86_400_000
const OWN_LINES = 10
/** Who speaks for the owner in a team note: he, and his planning sessions. */
const OWNER_VOICES = new Set(['owner', 'planner'])
const SHIFT_ID = /^[A-Za-z0-9_-]+$/

export interface PacketTeamInput {
  events: readonly TeamEvent[]
  /** every write of an act's field in the last 24 hours */
  writes: readonly FieldWrite[]
  member: MemberName
  now: Date
  cap: number
  /** list dollars of the week against the member's budget; absent or null: not measured */
  budget?: PacketTeamFacts['budget']
  /** today's list dollars against the member's day allowance; absent or null: not measured, or none */
  day?: PacketTeamFacts['day']
  /** the shift the server is sending; absent: the running one, else the next */
  shift?: { shift: string; wakes: readonly Wake[] }
  /** an earlier shift's number or an instant; absent: the start of the last closed shift, else a day ago */
  since?: string
}

function sinceOf(input: PacketTeamInput, current: string): Result<Date, string> {
  const own = input.events.filter((event) => event.member === input.member)
  const starts = own.flatMap((event) =>
    event.kind === 'shift_started' ? [{ shift: event.payload.shift, at: event.at }] : [],
  )
  const { since, now } = input
  if (since !== undefined) {
    if (WITH_OFFSET.test(since)) {
      const at = new Date(since)
      if (!Number.isNaN(at.getTime()) && at.getTime() <= now.getTime()) return ok(at)
      return err(`since is ${since}: an instant no later than now`)
    }
    const started = SHIFT_ID.test(since) ? starts.find((start) => start.shift === since) : undefined
    if (started) return ok(started.at)
    return err(`since is ${since}: give a shift of ${input.member} or an instant with its offset`)
  }
  // a shift the server closed may never have been read: the window stays where the member last closed one itself
  const closed = new Set(
    own.flatMap((event) => (event.kind === 'shift_logged' && !event.payload.byServer ? [event.payload.shift] : [])),
  )
  const last = starts
    .filter((start) => start.shift !== current && closed.has(start.shift))
    .reduce<Date | null>((newest, start) => (!newest || start.at > newest ? start.at : newest), null)
  return ok(last ?? new Date(now.getTime() - DAY_MS))
}

/** Why the member is parked now, by its week's budget or its day's allowance; null: it is not, or someone paused it. */
function parkOf(events: readonly TeamEvent[], member: string, now: Date): string | null {
  const stop = pausedBy(pauseState(events, now), member)
  return stop?.by === BUDGET ? stop.reason : null
}

export function packetTeamFacts(input: PacketTeamInput): Result<PacketTeamFacts, string> {
  const { events, member, now } = input
  const running = input.shift ? null : runningShift(events, member)
  const shift = input.shift?.shift ?? running?.shift ?? String(nextShiftNumber(events, member))
  const taken = running && new Set(running.wakes)
  const wakes =
    input.shift?.wakes ??
    (taken ? arrivedWakes(events, member).filter((wake) => taken.has(wake.key)) : pendingWakes(events, member))
  const since = sinceOf(input, shift)
  if (!since.ok) return since
  const lines = lastLines(events)
  const own = events
    .flatMap((event) =>
      event.member === member && event.kind === 'shift_logged'
        ? [{ member, at: event.at, ...event.payload, key: event.key }]
        : [],
    )
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.key.localeCompare(a.key))
    .slice(0, OWN_LINES)
  return ok({
    shift,
    since: since.value,
    wakes,
    shiftsToday: shiftStarts(events, member, now).length,
    cap: input.cap,
    budget: input.budget ?? null,
    day: input.day ?? null,
    park: parkOf(events, member, now),
    wakesToday: wakesToday(events, now)[member] ?? { queued: 0, folded: 0, capped: 0 },
    referrals: openReferrals(events, now, member),
    others: Object.entries(lines)
      .filter(([name]) => name !== member)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, line]) => ({ member: name, ...line })),
    own,
    acts: actList(input.writes, member, new Date(now.getTime() - TEAM_ACT_WINDOW_MS)).toReversed(),
    notes: events
      .flatMap((event) =>
        event.kind === 'noted' && OWNER_VOICES.has(event.member) && event.at > since.value
          ? [{ at: event.at, by: event.member, text: event.payload.text, key: event.key }]
          : [],
      )
      .sort((a, b) => b.at.getTime() - a.at.getTime() || b.key.localeCompare(a.key)),
  })
}
