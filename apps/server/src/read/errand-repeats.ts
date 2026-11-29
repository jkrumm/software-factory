import type { SQL } from 'bun'
import * as z from 'zod'
import type { ReachedErrand } from '../domains/improve/errand-repeats.ts'

const Row = z.object({
  id: z.string(),
  summary: z.string(),
  match_key: z.string().nullable(),
  repo: z.string().nullable(),
  open: z.boolean(),
  reached_owner_at: z.date(),
  closed_kind: z.string().nullable(),
  closed_by: z.string().nullable(),
  done_note: z.string().nullable(),
})

/**
 * The Errands that reached the owner in the last `days` days to `now`, oldest first, each with the repo of the Issue that
 * raised it (none for a request) and whether that repo is a known project that is not a work repo (the rule of
 * `read/work.ts` `isWorkRepo`): what the friction loop's errand finder groups. Read-only SQL.
 */
export async function readReachedErrands(sql: SQL, options: { now: Date; days: number }): Promise<ReachedErrand[]> {
  const from = new Date(options.now.getTime() - options.days * 86_400_000)
  const rows: unknown[] = await sql`
    SELECT e.id, e.summary, e.match_key, i.repo, e.reached_owner_at, e.closed_kind, e.closed_by, e.done_note,
      EXISTS (SELECT 1 FROM factory.planning_projects p WHERE p.source = 'file' AND COALESCE(p.project->>'work', 'false') <> 'true'
        AND (p.name = i.repo OR p.repo = i.repo OR left(i.repo, length(p.repo) + 1) = p.repo || '/')) AS open
    FROM factory.errands e LEFT JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.reached_owner_at IS NOT NULL AND e.reached_owner_at >= ${from} AND e.reached_owner_at <= ${options.now}
    ORDER BY e.reached_owner_at, e.id`
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return {
      id: row.id,
      summary: row.summary,
      matchKey: row.match_key,
      repo: row.repo,
      open: row.open,
      reachedAt: row.reached_owner_at,
      closedKind: row.closed_kind,
      closedBy: row.closed_by,
      doneNote: row.done_note,
    }
  })
}
