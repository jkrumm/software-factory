import { localDay, OWNER_DAY_HOUR, weekStart } from '../../kernel/clock.ts'
import { key } from '../../kernel/keys.ts'
import type { MemberName } from '../../kernel/events.ts'
import { shiftRunning, type TeamEvent } from './record.ts'

/**
 * A member's weekly budget in list dollars (row tm-member-budget), as rules over the team record: at 80 percent one
 * `budget_warned`, at 100 percent one `budget_parked`, which `pauseState` reads as a pause set by `budget` until the next
 * Monday 00:00 host time. Both are one per member and week, so an owner's `resume` of a parked member holds until then.
 * A figure that could not be read is never judged: the caller passes none.
 *
 * A member with a day allowance (row tm-bm-spread-week) is parked by its own `day_parked`, one per member and day, once the
 * host-local day's spend reaches it, until the owner's day begins the next morning. It is not written while a shift runs,
 * so a running shift is never cut: the check after the shift's line writes it, and no shift opens without that check.
 */

/** The share of the budget at which the member is named. */
const WARN_SHARE = 0.8

/** What a member spent, in list dollars: the host-local day and the week (Monday to Sunday) of the read. */
export interface Spend {
  today: number
  week: number
}

/** Monday 00:00 host time after `at`. */
export function nextWeekStart(at: Date): Date {
  const from = weekStart(at)
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7)
}

/** The start of the owner's day after `at`'s host-local day: where a day park ends. */
const nextMorning = (at: Date): Date => new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, OWNER_DAY_HOUR)

const cents = (dollars: number): number => Math.round(dollars * 100) / 100

export interface BudgetInput {
  member: MemberName
  spend: Spend
  /** list dollars a week; absent: no weekly bound */
  budget?: number
  /** list dollars a host-local day; absent: no daily bound */
  allowance?: number
  now: Date
}

function weekDue({ member, spend, budget, now }: BudgetInput): TeamEvent[] {
  if (budget === undefined || spend.week < budget * WARN_SHARE) return []
  const week = localDay(weekStart(now))
  const facts = { week, spent: cents(spend.week), budget }
  const due: TeamEvent[] = [
    { key: key('budget', member, week, 'warned'), member, at: now, kind: 'budget_warned', payload: facts },
  ]
  if (spend.week >= budget) {
    due.push({
      key: key('budget', member, week, 'parked'),
      member,
      at: now,
      kind: 'budget_parked',
      payload: { ...facts, until: nextWeekStart(now).toISOString() },
    })
  }
  return due
}

function dayDue(events: readonly TeamEvent[], { member, spend, allowance, now }: BudgetInput): TeamEvent[] {
  if (allowance === undefined || spend.today < allowance) return []
  if (shiftRunning(events.filter((event) => event.member === member))) return []
  const day = localDay(now)
  const payload = { day, spent: cents(spend.today), allowance, until: nextMorning(now).toISOString() }
  return [{ key: key('budget', member, day, 'day-parked'), member, at: now, kind: 'day_parked', payload }]
}

/** The budget events a member's spend owes that the record does not hold yet: the week's warning and park, the day's park. */
export function budgetDue(events: readonly TeamEvent[], input: BudgetInput): TeamEvent[] {
  return [...weekDue(input), ...dayDue(events, input)].filter(
    (event) => !events.some((stored) => stored.key === event.key),
  )
}
