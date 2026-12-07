import { localDay } from '../../kernel/clock.ts'
import { key } from '../../kernel/keys.ts'
import type { MemberName } from '../../kernel/events.ts'
import type { TeamEvent } from './record.ts'

/**
 * A member's weekly budget in list dollars (row tm-member-budget), as rules over the team record: at 80 percent one
 * `budget_warned`, at 100 percent one `budget_parked`, which `pauseState` reads as a pause set by `budget` until the next
 * Monday 00:00 host time. Both are one per member and week, so an owner's `resume` of a parked member holds until then.
 * A figure that could not be read is never judged: the caller passes none.
 */

/** The share of the budget at which the member is named. */
const WARN_SHARE = 0.8

/** What a member spent, in list dollars: the host-local day and the week (Monday to Sunday) of the read. */
export interface Spend {
  today: number
  week: number
}

/** Monday 00:00 host time of the week of `at`. */
export const weekStart = (at: Date): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() - ((at.getDay() + 6) % 7))

/** Monday 00:00 host time after `at`. */
export function nextWeekStart(at: Date): Date {
  const from = weekStart(at)
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7)
}

/** Midnight host time of the day of `at`. */
export const dayStart = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate())

/** The budget events a week's spend owes that the record does not hold yet: none, the warning, the park, or both. */
export function budgetDue(
  events: readonly TeamEvent[],
  input: { member: MemberName; spent: number; budget: number; now: Date },
): TeamEvent[] {
  const { member, spent, budget, now } = input
  if (spent < budget * WARN_SHARE) return []
  const week = localDay(weekStart(now))
  const facts = { week, spent: Math.round(spent * 100) / 100, budget }
  const due: TeamEvent[] = [
    { key: key('budget', member, week, 'warned'), member, at: now, kind: 'budget_warned', payload: facts },
  ]
  if (spent >= budget) {
    due.push({
      key: key('budget', member, week, 'parked'),
      member,
      at: now,
      kind: 'budget_parked',
      payload: { ...facts, until: nextWeekStart(now).toISOString() },
    })
  }
  return due.filter((event) => !events.some((stored) => stored.key === event.key))
}
