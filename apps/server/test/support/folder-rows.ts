import type { SQL } from 'bun'

/** One stored plan folder row of `docs/plan/<plan>/` (its `done/` when the head names an Issue). */
export async function insertFolderRow(
  sql: SQL,
  row: { project: string; key: string; head: Record<string, unknown>; facts?: Record<string, unknown> },
): Promise<void> {
  const done = row.head.issue !== undefined
  const path = `docs/plan/v2/${done ? 'done/' : ''}${row.key}.yaml`
  await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, paths, synced_at)
    VALUES (${row.project}, ${row.key}, 'v2', ${path}, ${!done}, 'b', 'c', ${row.head}, ${row.facts ?? {}}, '{}'::text[], now())`
}
