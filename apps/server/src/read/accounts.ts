import { freshnessOf } from '@software-factory/accounts/policy'
import type { ReadAccountQuota } from '@software-factory/contract'
import type { SQL } from 'bun'

interface ReadingRow {
  account: string
  sampled_at: Date | null
  bulk_open: boolean
  bulk_position: number | null
  bulk_reason: string | null
  five_hour_used: number | null
  weekly_used: number | null
  five_hour_resets_at: Date | null
  weekly_resets_at: Date | null
  exhausted_until: Date | null
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null

/** The newest reading of each account, in the shape the cards carry. */
export async function readAccounts(sql: SQL, now: Date): Promise<ReadAccountQuota[]> {
  const rows: ReadingRow[] = await sql`
    WITH RECURSIVE newest AS (
      (SELECT account, id FROM factory.capacity_readings ORDER BY account, id DESC LIMIT 1)
      UNION ALL
      SELECT n.account, n.id FROM newest m CROSS JOIN LATERAL (
        SELECT r.account, r.id FROM factory.capacity_readings r WHERE r.account > m.account ORDER BY r.account, r.id DESC LIMIT 1) n)
    SELECT r.account, r.sampled_at, r.bulk_open, r.bulk_position, r.bulk_reason, r.five_hour_used, r.weekly_used,
      r.five_hour_resets_at, r.weekly_resets_at, r.exhausted_until
    FROM newest JOIN factory.capacity_readings r ON r.id = newest.id ORDER BY r.account`
  const accounts = rows.map((row) => {
    // the capacity domain's `isFresh`, which `read/` may not import: it admits while the sample is not stale
    const tier = freshnessOf(row.sampled_at === null ? null : (now.getTime() - row.sampled_at.getTime()) / 1000)
    const fresh = tier === 'fresh' || tier === 'aging'
    const ranked = fresh && row.bulk_open && row.bulk_position !== null
    return {
      account: row.account,
      fiveHourUsed: row.five_hour_used,
      weeklyUsed: row.weekly_used,
      fiveHourResetsAt: iso(row.five_hour_resets_at),
      weeklyResetsAt: iso(row.weekly_resets_at),
      exhaustedUntil: iso(row.exhausted_until),
      fresh,
      rank: ranked ? row.bulk_position : null,
      rankReason: ranked ? row.bulk_reason : null,
    }
  })
  return accounts.sort(
    (a, b) =>
      (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.account.localeCompare(b.account),
  )
}
