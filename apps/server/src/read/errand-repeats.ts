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
  closed_kind: z.string().nullable(),
  closed_by: z.string().nullable(),
  done_note: z.string().nullable(),
})

/**
 * The Errands that reached the owner in the last `days` days to `now`, oldest first, each with the repo of the Issue that
 * raised it (none for a request) and whether its words may be read (`isWorkRepo`): what the friction loop's errand finder
 * groups. Read-only SQL.
 */
export async function readReachedErrands(sql: SQL, options: { now: Date; days: number }): Promise<ReachedErrand[]> {
  const from = new Date(options.now.getTime() - options.days * 86_400_000)
  const rows: unknown[] = await sql`
    SELECT e.id, e.summary, e.match_key, i.repo, e.raised_at, e.reached_owner_at, e.closed_kind, e.closed_by, e.done_note
    FROM factory.errands e LEFT JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.reached_owner_at IS NOT NULL AND e.reached_owner_at >= ${from} AND e.reached_owner_at <= ${options.now}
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
      closedKind: row.closed_kind,
      closedBy: row.closed_by,
      doneNote: row.done_note,
    }
  })
}
