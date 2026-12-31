import type { SQL } from 'bun'
import * as z from 'zod'
import type { ReachedErrand } from '../domains/improve/errand-repeats.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

const Row = z.object({
  id: z.string(),
  summary: z.string(),
  match_key: z.string().nullable(),
  repo: z.string().nullable(),
  raised_at: z.date(),
  reached_owner_at: z.date(),
  request_key: z.string().nullable(),
  replaced: z.boolean(),
  returned_by: z.string().nullable(),
})

/**
 * The Errands that reached the owner in the last `days` days to `now`, and the older versions a request of them replaced
 * (`errandGroups` leaves those out by their `reachedAt`), oldest first, each with the repo of the Issue that
 * raised it (none for a request) and whether its words may be read (`isWorkRepo`): what `errandGroups`
 * groups. Read-only SQL.
 */
export async function readReachedErrands(sql: SQL, options: { now: Date; days: number }): Promise<ReachedErrand[]> {
  const from = new Date(options.now.getTime() - options.days * 86_400_000)
  const rows: unknown[] = await sql`
    SELECT e.id, e.summary, e.match_key, i.repo, e.raised_at, e.reached_owner_at, e.request_key,
      (e.closed_kind IS NOT DISTINCT FROM 'superseded' AND e.closed_by IS NOT DISTINCT FROM 'request') AS replaced,
      -- the return's own line is the one said when the row was raised; a later join adds lines behind it
      (SELECT line->>'who' FROM jsonb_array_elements(e.exchange) line
        WHERE e.returns IS NOT NULL AND (line->>'at')::timestamptz = e.raised_at LIMIT 1) AS returned_by
    FROM factory.errands e LEFT JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.reached_owner_at IS NOT NULL AND e.reached_owner_at <= ${options.now} AND (e.reached_owner_at >= ${from}
      -- and the versions a newer request replaced, whatever their age: a revision is dated at its first
      OR (e.closed_kind = 'superseded' AND e.closed_by = 'request' AND e.request_key IN (
        SELECT request_key FROM factory.errands WHERE reached_owner_at >= ${from})))
    ORDER BY e.reached_owner_at, e.id`
  const shown = await loadOpenProjects(sql)
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return {
      id: row.id,
      summary: row.summary,
      matchKey: row.match_key,
      repo: row.repo,
      raisedAt: row.raised_at,
      open: row.repo !== null && !isWorkRepo(row.repo, shown),
      reachedAt: row.reached_owner_at,
      requestKey: row.request_key,
      replaced: row.replaced,
      returnedBy: row.returned_by,
    }
  })
}
