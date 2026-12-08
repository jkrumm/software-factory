import type { SQL } from 'bun'
import * as z from 'zod'

const Row = z.object({
  id: z.string(),
  issue_id: z.string().nullable(),
  repo: z.string(),
  title: z.string(),
  created_at: z.date(),
  comments_by: z.date(),
  origin: z.string().nullable(),
})

/** A Report that asks for the owner's comments and that he has not opened. */
export interface CommentAsk {
  artifact: string
  issue: string | null
  repo: string
  title: string
  since: Date
  /** from when its author may take its defaults */
  by: Date
  origin: string | null
}

/**
 * Every open comment ask, the one whose time comes first first: Needs you and the morning letter draw them. His read mark
 * (`artifact_seen`, made by opening the Report, never by opening a collection it is in) or a retire ends one; neither its time nor its Issue's close does, and nothing waits on one.
 * Read-only SQL.
 */
export async function readCommentAsks(sql: SQL): Promise<CommentAsk[]> {
  const rows: unknown[] = await sql`
    SELECT a.id, a.issue_id, coalesce(i.repo, a.repo) AS repo, a.title, a.created_at, a.comments_by,
      (SELECT f.payload->>'origin' FROM factory.issue_events f WHERE f.issue_id = a.issue_id AND f.kind = 'filed' AND f.version = 1) AS origin
    FROM factory.artifacts a LEFT JOIN factory.issues i ON i.id = a.issue_id
    WHERE a.comments_by IS NOT NULL AND a.retired_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM factory.artifact_seen s WHERE s.subject_id = a.id)
    ORDER BY a.comments_by, a.id`
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return {
      artifact: row.id,
      issue: row.issue_id,
      repo: row.repo,
      title: row.title,
      since: row.created_at,
      by: row.comments_by,
      origin: row.origin,
    }
  })
}
