import type { FlowMapModel, StandingAgentModel } from '@software-factory/contract'
import { actList, type FieldWrite } from '../domains/team/acts.ts'
import { foldTeam, pausedBy, shiftRunning, type TeamEvent } from '../domains/team/record.ts'
import type { MemberName } from '../kernel/events.ts'
import type { Charter } from '../read/flow-map.ts'

export interface MemberFacts {
  events: readonly TeamEvent[]
  writes: readonly FieldWrite[]
  /** the members this server runs (`FACTORY_TEAM`) */
  running: readonly string[]
  now: Date
  from: Date
}

const SHIFTS_MOST = 12

/** A member's closed shifts, newest first. */
export const memberShifts = (
  id: string,
  events: readonly TeamEvent[],
  words: (text: string) => string | null,
): StandingAgentModel['shifts'] =>
  events
    .flatMap((event) =>
      event.member === id && event.kind === 'shift_logged'
        ? [{ at: event.at.toISOString(), text: words(event.payload.line) }]
        : [],
    )
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .slice(0, SHIFTS_MOST)

/** A member of the flow map: its state by the team record's rules, its last line and what it did in the window. */
export function memberStanding(
  charter: Charter,
  facts: MemberFacts,
  words: (text: string) => string | null,
): FlowMapModel['standing'][number] {
  const { id } = charter
  const fold = foldTeam(facts.events, facts.now)
  const own = facts.events.filter((event) => event.member === id)
  const stop = pausedBy(fold.pause, id)
  const line = fold.lastLines[id]
  const off = !facts.running.includes(id)
  const waiting = own.some((event) => event.kind.startsWith('wake_') && event.at.getTime() > (line?.at.getTime() ?? 0))
  const [state, reason] = off
    ? (['off', 'this server does not run it'] as const)
    : stop
      ? (['paused', words(stop.reason)] as const)
      : shiftRunning(own)
        ? (['awake', 'in a shift'] as const)
        : (['asleep', waiting ? 'a wake waits for its next shift' : 'waits for a wake'] as const)
  // `actList` knows the members the kernel names; a charter added before that has no field writes yet
  const acts =
    actList(facts.writes, id as MemberName, facts.from).length +
    own.filter((event) => (event.kind === 'shift_logged' || event.kind === 'referred') && event.at >= facts.from).length
  return {
    id,
    kind: 'member',
    name: charter.name,
    does: charter.does,
    actsOn: charter.actsOn,
    state,
    reason,
    lastLine: line ? { at: line.at.toISOString(), text: words(line.line) } : null,
    nextAt: null,
    acts,
  }
}
