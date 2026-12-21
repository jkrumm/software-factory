import { budgetDue, type Spend } from '../domains/team/budget.ts'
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
import { MEMBER_NAMES, type MemberName } from '../kernel/events.ts'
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
  /** the budgets; absent, no member is warned or parked */
  budget?: {
    /** `config/team.json` `weeklyBudgetUsd` */
    weeklyUsd: Partial<Record<MemberName, number>>
    /** `config/team.json` `dailyBudgetUsd` */
    dailyUsd?: Partial<Record<MemberName, number>>
    /** what the member spent as the usage record prices it; null when it cannot be read. Read before the transaction opens. */
    spend(member: MemberName, now: Date): Promise<Spend | null>
  }
}

export interface TeamWakes {
  /** Writes `budget_warned`, `budget_parked` and `day_parked` when the member's spend owes them (`budget.ts`); nothing when unreadable. */
  checkBudget(member: string): Promise<Result<void, PortError>>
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
  async function checkBudget(member: string): Promise<Result<void, PortError>> {
    const name = MEMBER_NAMES.find((known) => known === member)
    const budget = name && deps.budget?.weeklyUsd[name]
    const allowance = name && deps.budget?.dailyUsd?.[name]
    if (!name || (!budget && !allowance)) return ok(undefined)
    const now = deps.clock.now()
    const spent = await deps.budget?.spend(name, now)
    if (!spent) return ok(undefined)
    return deps.uow.run(async ({ team }) => {
      const input = { member: name, spend: spent, budget, allowance, now }
      for (const event of budgetDue(await team.events(), input)) await team.append(event)
      return ok(undefined)
    })
  }
  return {
    checkBudget,

    async enqueue({ member, wake, reason }) {
      // first, so a wake that finds the budget spent is refused; a failed write is the queue's own to report
      await checkBudget(member)
      const now = deps.clock.now()
      const keyAt = (await deps.ownerKeyAt?.(member)) ?? null
      const input: EnqueueInput = {
        member,
        wake,
        reason,
        now,
        cap,
        ownerTyping: keyAt !== null && now.getTime() - keyAt.getTime() < OWNER_TYPING_MS,
      }
      return deps.uow.run(async ({ team }) => ok(await queueWake(team, input)))
    },

    async next(member) {
      const due = () =>
        deps.uow.run(async ({ team }) => ok(nextShift(await team.events(), { member, now: deps.clock.now(), cap })))
      const first = await due()
      if (!first.ok || !first.value) return first
      // no shift opens on a spend not yet read: the last one may have taken the day past its allowance
      await checkBudget(member)
      return due()
    },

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
