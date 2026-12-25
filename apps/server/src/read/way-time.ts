import type { SQL } from 'bun'
import * as z from 'zod'
import { boundedRead } from './bounded.ts'

const TIMEOUT_MS = 5_000

const Row = z.object({ issue_id: z.string(), repo: z.string(), closed_at: z.coerce.date() })

/** A closed Issue with no `factory.way_time` row of its last close, newest first, closed since `since`. */
export async function readDueWayTimes(
  sql: SQL,
  { since, limit }: { since: Date; limit: number },
): Promise<{ issue: string; project: string; closedAt: Date }[]> {
  const rows: unknown[] = await boundedRead(
    sql,
    TIMEOUT_MS,
    (tx) => tx`
      SELECT i.id AS issue_id, i.repo, c.at AS closed_at
      FROM factory.issues i
      JOIN LATERAL (SELECT e.at FROM factory.issue_events e WHERE e.issue_id = i.id AND e.result = 'applied'
        AND e.to_state = 'closed' ORDER BY e.version DESC LIMIT 1) c ON true
      LEFT JOIN factory.way_time w ON w.issue_id = i.id
      WHERE i.state = 'closed' AND c.at >= ${since} AND (w.issue_id IS NULL OR w.closed_at < c.at)
      ORDER BY c.at DESC LIMIT ${limit}`,
  )
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return { issue: row.issue_id, project: row.repo, closedAt: row.closed_at }
  })
}
