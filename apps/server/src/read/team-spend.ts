import type { SQL } from 'bun'
import { dayStart, type Spend, weekStart } from '../domains/team/budget.ts'
import { memberKey, memberRole } from '../domains/team/keep.ts'
import { MEMBER_NAMES, type MemberName } from '../kernel/events.ts'
import { loadLaneSpend } from './usage.ts'

const SPEND_TIMEOUT_MS = 5_000

/** Each member's list dollars of the host-local day and week of `now`; null when the usage record cannot be read. */
export async function readTeamSpend(sql: SQL, now: Date): Promise<Record<MemberName, Spend> | null> {
  const spend = await loadLaneSpend(sql, {
    lanes: MEMBER_NAMES.map((member) => ({ lane: memberKey(member), role: memberRole(member) })),
    weekFrom: weekStart(now),
    dayFrom: dayStart(now),
    timeoutMs: SPEND_TIMEOUT_MS,
  })
  if (!spend) return null
  return Object.fromEntries(MEMBER_NAMES.map((member, i) => [member, spend[i]])) as Record<MemberName, Spend>
}
