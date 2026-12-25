import type { PlanDocument } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { isWorkRepo, type OpenProject } from './work.ts'

/** The documents of plans (`factory.artifact_plans`), newest first. A retired one is on no list. */

const Row = z.object({
  plan: z.string(),
  id: z.string(),
  title: z.string(),
  kind: z.enum(['concept', 'spec', 'report']),
  created_at: z.date(),
  how: z.enum(['stated', 'issue', 'named', 'session', 'title']),
  repo: z.string().nullable(),
})

export async function readPlanDocuments(
  sql: SQL,
  /** `open` set: the reader may not hear of a work repo, so only the documents of these projects are listed */
  { plans, open }: { plans: readonly string[]; open?: readonly OpenProject[] | undefined },
): Promise<Map<string, PlanDocument[]>> {
  const found = new Map<string, PlanDocument[]>()
  if (plans.length === 0) return found
  const rows: unknown[] = await sql`
    SELECT p.plan, a.id, a.title, a.kind, a.created_at, p.how, COALESCE(a.repo, i.repo) AS repo
    FROM factory.artifact_plans p
    JOIN factory.artifacts a ON a.id = p.artifact_id AND a.kind <> 'decision' AND a.retired_at IS NULL
    LEFT JOIN factory.issues i ON i.id = a.issue_id
    WHERE p.plan IN ${sql([...plans])}
    ORDER BY a.created_at DESC, a.id DESC`
  for (const raw of rows) {
    const row = Row.parse(raw)
    if (open && (row.repo === null || isWorkRepo(row.repo, open))) continue
    const list = found.get(row.plan) ?? []
    list.push({ id: row.id, title: row.title, kind: row.kind, at: row.created_at.toISOString(), how: row.how })
    found.set(row.plan, list)
  }
  return found
}
