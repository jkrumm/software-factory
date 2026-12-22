import type { StoredRowFile } from '@software-factory/contract/plan-folder'
import type { SQL } from 'bun'
import { whileUnchanged } from '../adapters/postgres/unchanged.ts'
import * as z from 'zod'

const Row = z.object({
  project: z.string(),
  key: z.string(),
  plan: z.string(),
  path: z.string(),
  open: z.boolean(),
  head: z.unknown(),
  facts: z.unknown(),
  parse_error: z.string().nullable(),
})

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

/** The stored plan folder rows of every project (or of one), as `servedFolderRows` takes them. */
export const readFolderRows = (sql: SQL, project?: string): Promise<Map<string, StoredRowFile[]>> =>
  project === undefined ? everyRow(sql) : readRows(sql, project)

async function readRows(sql: SQL, project?: string): Promise<Map<string, StoredRowFile[]>> {
  const rows: unknown[] = await sql`
    SELECT project, key, plan, path, open, head, facts, parse_error FROM factory.plan_rows
    WHERE ${project === undefined ? sql`true` : sql`project = ${project}`} ORDER BY project, key`
  const out = new Map<string, StoredRowFile[]>()
  for (const raw of rows) {
    const { project, head, facts, parse_error, ...row } = Row.parse(raw)
    const stored = { ...row, head: json(head), facts: json(facts), parseError: parse_error }
    out.set(project, [...(out.get(project) ?? []), stored])
  }
  return out
}

const everyRow = whileUnchanged('factory.plan_rows', (sql) => readRows(sql))
