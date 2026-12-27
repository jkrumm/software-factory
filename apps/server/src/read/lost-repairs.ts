import type { SQL } from 'bun'
import * as z from 'zod'

const Row = z.object({
  key: z.string(),
  issue_id: z.string(),
  state: z.string(),
  live_at: z.coerce.date().nullable(),
})

export interface LostRepair {
  issue: string
  /** the repair's own Issue state; closed means it is live */
  state: string
  /** first seen live; null while the repair is open */
  liveAt: Date | null
}

/**
 * The newest repair the throughput loop filed against each lost cause, by its ledger key, while it is open or once it is
 * live: one closed without going live repairs nothing. The one rule for the Issue's spans and for Delivery.
 */
export async function readLostRepairs(tx: SQL): Promise<Map<string, LostRepair>> {
  const rows: unknown[] = await tx`
    SELECT DISTINCT ON (f.key) f.key, f.issue_id, i.state,
      (SELECT min(s.live_seen_at) FROM factory.quality_ships s
        WHERE s.issue_id = f.issue_id AND s.result = 'accepted') AS live_at
    FROM factory.loop_findings f JOIN factory.issues i ON i.id = f.issue_id
    WHERE f.loop = 'throughput' AND f.class = 'lost_minutes' ORDER BY f.key, f.filed_at DESC`
  return new Map(
    rows
      .map((raw) => Row.parse(raw))
      .filter((row) => row.state !== 'closed' || row.live_at !== null)
      .map((row) => [row.key, { issue: row.issue_id, state: row.state, liveAt: row.live_at }]),
  )
}
