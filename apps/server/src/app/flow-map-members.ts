import type { FlowMapModel } from '@software-factory/contract'
import { actList, type FieldWrite } from '../domains/team/acts.ts'
import { foldTeam, pausedBy, shiftRunning, type TeamEvent } from '../domains/team/record.ts'
import { type MemberName, memberActor } from '../kernel/events.ts'
import type { Charter } from '../read/flow-map.ts'

export interface MemberFacts {
  events: readonly TeamEvent[]
  writes: readonly FieldWrite[]
  /** the members this server runs (`FACTORY_TEAM`) */
  running: readonly string[]
  now: Date
  from: Date
}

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
  // the record names only members the kernel knows; a charter added before that has no acts yet
  const actor = memberActor(id as MemberName)
  const acts =
    actList(facts.writes, id as MemberName, facts.from).length +
    own.filter((event) => event.kind === 'shift_logged' && event.at >= facts.from).length +
    facts.events.filter((event) => event.kind === 'referred' && event.member === actor && event.at >= facts.from).length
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
