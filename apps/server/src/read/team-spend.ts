import type { SQL } from 'bun'
import type { Spend } from '../domains/team/budget.ts'
import { dayStart, weekStart } from '../kernel/clock.ts'
import { MEMBER_NAMES, memberRole, type MemberName } from '../kernel/events.ts'
import { loadRoleSpend } from './usage.ts'

const SPEND_TIMEOUT_MS = 5_000
/** How long a sum is used: the usage record changes only with the ingest, about every 15 minutes. */
const KEPT_MS = 5 * 60_000

type TeamSpend = Record<MemberName, Spend> | null

/** The last sum of each database handle: a host-local day names its week too. */
const kept = new WeakMap<SQL, { day: number; at: number; spend: Promise<TeamSpend> }>()

/**
 * Each member's list dollars of the host-local day and week of `now`; null when the usage record cannot be read. A sum is
 * used for under 5 minutes of the `now` given, and asks at the same time share one read; a null is not kept.
 */
export function readTeamSpend(sql: SQL, now: Date): Promise<TeamSpend> {
  const day = dayStart(now).getTime()
  const last = kept.get(sql)
  const age = now.getTime() - (last?.at ?? Number.NaN)
  if (last?.day === day && age >= 0 && age < KEPT_MS) return last.spend
  const entry = { day, at: now.getTime(), spend: sumTeamSpend(sql, now) }
  kept.set(sql, entry)
  const forget = () => {
    if (kept.get(sql) === entry) kept.delete(sql)
  }
  void entry.spend.then((spend) => (spend ? undefined : forget()), forget)
  return entry.spend
}

async function sumTeamSpend(sql: SQL, now: Date): Promise<TeamSpend> {
  const spend = await loadRoleSpend(sql, {
    roles: MEMBER_NAMES.map(memberRole),
    weekFrom: weekStart(now),
    dayFrom: dayStart(now),
    timeoutMs: SPEND_TIMEOUT_MS,
  })
  if (!spend) return null
  return Object.fromEntries(MEMBER_NAMES.map((member, i) => [member, spend[i]])) as Record<MemberName, Spend>
}
