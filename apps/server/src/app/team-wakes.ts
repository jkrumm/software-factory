import type { TeamStore } from '../domains/team/ports.ts'
import {
  beginShift,
  decideWake,
  nextShift,
  nextShiftNumber,
  OWNER_TYPING_MS,
  runningShift,
  type EnqueueInput,
  type RunningShift,
  type Wake,
  type WakeDecision,
} from '../domains/team/wakes.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** Writes a wake's event, inside the caller's transaction: what `enqueue` does, for a use case that wakes with its own write. */
export async function queueWake(team: TeamStore, input: EnqueueInput): Promise<WakeDecision['outcome']> {
  const decision = decideWake(await team.events(), input)
  if (decision.outcome === 'duplicate' || decision.outcome === 'refused') return decision.outcome
  return (await team.append(decision.event)) ? decision.outcome : 'duplicate'
}

export interface TeamWakeDeps {
  uow: UnitOfWork<{ team: TeamStore }>
  clock: Clock
  /** `config/team.json`: shifts a member may begin in a host-local day */
  wakesPerDay: number
  /** when the owner last pressed a key in the member's tab; null when not known. Read before the transaction opens. */
  ownerKeyAt?: (member: string) => Promise<Date | null>
  /** whether the member's weekly budget is spent (row tm-member-budget). Read before the transaction opens. */
  parked?: (member: string) => Promise<boolean>
}

export interface TeamWakes {
  /** Idempotent on the wake key. Writes `wake_queued`, `wake_folded` or `wake_capped`; a paused or parked member writes nothing. */
  enqueue(input: { member: string; wake: string; reason: string }): Promise<Result<WakeDecision['outcome'], PortError>>
  /** The reasons of the member's next shift, or null when none is due. */
  next(member: string): Promise<Result<Wake[] | null, PortError>>
  /** Starts the member's shift `shift` with the wakes `next` lists and writes `shift_started`; null when none is due. */
  begin(input: { member: string; shift: string }): Promise<Result<Wake[] | null, PortError>>
  /** `begin` under the member's next shift number (`nextShiftNumber`), counted in the same transaction; null when none is due. */
  open(member: string): Promise<Result<{ shift: string; wakes: Wake[] } | null, PortError>>
  /** The member's shift that has no closing line yet, or null. */
  running(member: string): Promise<Result<RunningShift | null, PortError>>
}

/** The wake queue over the team record. A port is never called inside a transaction: the two signals are read first. */
export function teamWakes(deps: TeamWakeDeps): TeamWakes {
  const cap = deps.wakesPerDay
  return {
    async enqueue({ member, wake, reason }) {
      const now = deps.clock.now()
      const keyAt = (await deps.ownerKeyAt?.(member)) ?? null
      const input: EnqueueInput = {
        member,
        wake,
        reason,
        now,
        cap,
        ownerTyping: keyAt !== null && now.getTime() - keyAt.getTime() < OWNER_TYPING_MS,
        parked: (await deps.parked?.(member)) ?? false,
      }
      return deps.uow.run(async ({ team }) => ok(await queueWake(team, input)))
    },

    next: (member) =>
      deps.uow.run(async ({ team }) => ok(nextShift(await team.events(), { member, now: deps.clock.now(), cap }))),

    begin: ({ member, shift }) =>
      deps.uow.run(async ({ team }) => {
        const begun = beginShift(await team.events(), { member, shift, now: deps.clock.now(), cap })
        // a shift id used before stores nothing, so it takes nothing
        if (!begun || !(await team.append(begun.event))) return ok(null)
        return ok(begun.wakes)
      }),

    open: (member) =>
      deps.uow.run(async ({ team }) => {
        const events = await team.events()
        const shift = String(nextShiftNumber(events, member))
        const begun = beginShift(events, { member, shift, now: deps.clock.now(), cap })
        if (!begun || !(await team.append(begun.event))) return ok(null)
        return ok({ shift, wakes: begun.wakes })
      }),

    running: (member) => deps.uow.run(async ({ team }) => ok(runningShift(await team.events(), member))),
  }
}
