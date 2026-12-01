import type { SQL } from 'bun'
import * as z from 'zod'
import type { StoppedHead } from '../domains/planning/ports.ts'
import { readChain } from './chain.ts'
import { holdsOf } from './holds.ts'

/** `waiting` for these reasons is a stall (`WAITS` in the work domain: `stall: true`); `blocked` is the lead's own report that it cannot go on. */
const STALL_REASONS = ['wall', 'unreported', 'blocked', 'lead_gone', 'regressed']

const Row = z.object({
  id: z.string(),
  repo: z.string(),
  version: z.number().int(),
  wait_reason: z.string(),
  title: z.string().nullable(),
  since: z.date(),
  detail: z.string().nullable(),
  stalls: z.coerce.number().int(),
})

/**
 * The Issues that stopped with work behind them: one the lead reported `blocked`, and one that stalled for a second time in
 * the same attempt (a `stalled` event the lead's attempt already had once), each with the open Issues and plan rows that wait
 * behind it, directly or through others. A head with nothing behind it is not listed: a wait is harmless on a leaf. The
 * chain is read only when a candidate exists. Read-only SQL.
 */
export async function readStoppedHeads(sql: SQL, now: Date): Promise<StoppedHead[]> {
  const rows: unknown[] = await sql`
    SELECT i.id, i.repo, i.version, i.wait_reason, f.payload->>'title' AS title,
      COALESCE(s.at, f.at) AS since, s.payload->>'detail' AS detail,
      (SELECT count(*) FROM factory.issue_events x
        WHERE x.issue_id = i.id AND x.kind = 'stalled' AND x.result = 'applied'
          AND x.payload->>'attempt' IS NOT DISTINCT FROM s.payload->>'attempt') AS stalls
    FROM factory.issues i
    JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN LATERAL (
      SELECT e.at, e.payload FROM factory.issue_events e
      WHERE e.issue_id = i.id AND e.kind = 'stalled' AND e.result = 'applied' ORDER BY e.version DESC LIMIT 1
    ) s ON true
    WHERE i.state = 'waiting' AND i.wait_reason IN ${sql(STALL_REASONS)}
    ORDER BY COALESCE(s.at, f.at), i.id`
  const candidates = rows.map((raw) => Row.parse(raw)).filter((row) => row.wait_reason === 'blocked' || row.stalls >= 2)
  if (candidates.length === 0) return []
  const holds = holdsOf(await readChain(sql, now))
  return candidates.flatMap((row): StoppedHead[] => {
    const held = holds(row.id)
    if (held.issues.length === 0 && held.rows.length === 0) return []
    return [
      {
        issue: row.id,
        repo: row.repo,
        title: row.title ?? row.id,
        kind: row.wait_reason === 'blocked' ? 'issue_blocked' : 'issue_stalled',
        version: row.version,
        since: row.since,
        cause: row.wait_reason,
        detail: row.detail ?? '',
        heldIssues: held.issues,
        heldRows: held.rows,
      },
    ]
  })
}
