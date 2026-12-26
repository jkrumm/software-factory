import type { SQL } from 'bun'
import * as z from 'zod'

/** How long after he handed a request back somebody still has to return it or raise it again. */
const HANDED_BACK_AFTER_MS = 30 * 60_000

/** How far back a handed-back request still counts: a first run does not wake on the whole record. */
const RECENT_MS = 24 * 3_600_000

const IdRow = z.object({ id: z.string() })

/**
 * The requests no Issue raised that the owner (or his delegate) handed back at least 30 minutes ago and nobody returned
 * or raised again (the same need): their ids. Read-only SQL.
 */
export async function readHandedBack(sql: SQL, now: Date): Promise<string[]> {
  const rows: unknown[] = await sql`
    SELECT e.id FROM factory.errands e
    WHERE e.issue_id IS NULL AND e.closed_kind = 'turned_back' AND e.closed_by IN ('owner', 'orchestrator', 'owner:hermes')
      AND e.done_at <= ${new Date(now.getTime() - HANDED_BACK_AFTER_MS)} AND e.done_at >= ${new Date(now.getTime() - RECENT_MS)}
      AND NOT EXISTS (SELECT 1 FROM factory.errands n
        WHERE n.returns = e.id OR (n.raised_at > e.done_at AND n.match_key = e.match_key))
    ORDER BY e.done_at, e.id`
  return rows.map((raw) => IdRow.parse(raw).id)
}
