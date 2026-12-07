import type { SQL } from 'bun'
import * as z from 'zod'

const EdgeRow = z.object({ issue_id: z.string(), after_issue: z.string() })
const WaitRow = z.object({ id: z.string(), after: z.array(z.string()) })

/** Who waits on whom now: the unmet stored `after` and `needs` edges of open Issues and the leads' dependency waits. */
export async function readWaitingEdges(sql: SQL): Promise<{ issue: string; after: string }[]> {
  const stored: unknown[] = await sql`
    SELECT e.issue_id, e.after_issue
    FROM factory.planning_edges e JOIN factory.issues i ON i.id = e.issue_id AND i.state <> 'closed'
    WHERE e.satisfied_at IS NULL AND e.kind IN ('after', 'needs')
    ORDER BY e.issue_id, e.after_issue`
  const waits: unknown[] = await sql`
    SELECT i.id, e.wait->'after' AS after
    FROM factory.issues i
    JOIN LATERAL (
      SELECT x.wait FROM factory.issue_events x
      WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1
    ) e ON true
    WHERE i.state = 'waiting' AND i.wait_reason = 'dependency'
    ORDER BY i.id`
  const edges = [
    ...stored.map((raw) => EdgeRow.parse(raw)).map((row) => ({ issue: row.issue_id, after: row.after_issue })),
    ...waits.map((raw) => WaitRow.parse(raw)).flatMap((row) => row.after.map((after) => ({ issue: row.id, after }))),
  ]
  return [...new Map(edges.map((edge) => [`${edge.issue} ${edge.after}`, edge])).values()]
}
