import type { SQL } from 'bun'
import * as z from 'zod'
import { pulseStateOf } from '@software-factory/contract'
import type { FiledIssue } from '../domains/team/queue-manager-wakes.ts'

/** The reads of the Queue Manager's wake check that no other read answers. Read-only SQL. */

const FiledRow = z.object({
  issue: z.string(),
  repo: z.string(),
  at: z.date(),
  loop: z.string().nullable(),
  class: z.string().nullable(),
  plan: z.string().nullable(),
})

/** The Issues filed after `since`, oldest first, each with the finder that filed it. */
export async function readFiledSince(sql: SQL, since: Date): Promise<FiledIssue[]> {
  const rows: unknown[] = await sql`
    SELECT i.id AS issue, i.repo, i.plan, e.at, f.loop, f.class
    FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id
    LEFT JOIN factory.loop_findings f ON f.issue_id = i.id
    WHERE e.result = 'applied' AND e.kind = 'filed' AND e.at > ${since}
    ORDER BY e.at, i.id`
  return rows.map((raw) => {
    const row = FiledRow.parse(raw)
    return {
      issue: row.issue,
      repo: row.repo,
      plan: row.plan,
      at: row.at,
      finder: row.loop === null ? null : `${row.loop}:${row.class}`,
    }
  })
}

const UntilRow = z.object({ kind: z.string(), until: z.date() })

/**
 * The last instant an Issue stood ready (queued with only capacity keeping it), from the admission pass's queue
 * intervals: `now` while one is; null when none ever was.
 */
export async function readLastReadyAt(sql: SQL, now: Date): Promise<Date | null> {
  const rows: unknown[] = await sql`
    SELECT kind, max(coalesce(to_at, ${now}::timestamptz)) AS until FROM factory.queue_intervals GROUP BY kind`
  return rows
    .map((raw) => UntilRow.parse(raw))
    .filter((row) => pulseStateOf({ state: 'queued', queueKind: row.kind }) === 'ready')
    .reduce<Date | null>((last, row) => (last === null || row.until > last ? row.until : last), null)
}
