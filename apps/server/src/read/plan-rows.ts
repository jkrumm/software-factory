import { type ServedRow, servedFolderRows, type StoredRowFile } from '@software-factory/contract/plan-folder'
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

const servedOf = new WeakMap<readonly StoredRowFile[], Map<string, readonly ServedRow[]>>()

/**
 * `servedFolderRows` once per stored array: one answer of a page asks for the same project's rows five times over. The
 * array is the one `readFolderRows` keeps until a row is written, so its answer goes with it. No caller changes it.
 */
export function servedRows(
  rows: readonly StoredRowFile[] | undefined,
  legacyKeys: ReadonlySet<string | undefined>,
): readonly ServedRow[] {
  if (rows === undefined) return []
  let byKeys = servedOf.get(rows)
  if (!byKeys) {
    byKeys = new Map()
    servedOf.set(rows, byKeys)
  }
  const signature = [...legacyKeys].sort().join('\n')
  let served = byKeys.get(signature)
  if (!served) {
    served = servedFolderRows(rows, legacyKeys as ReadonlySet<string>)
    byKeys.set(signature, served)
  }
  return served
}

/** What resolves a row file to the Issue it was filed as. */
export interface RowSources {
  folderRows: ReadonlyMap<string, readonly StoredRowFile[]>
  served: ReadonlySet<string>
  resolve: (project: string, key: string) => string | null
}

/** The served row files of the plans given, each with the Issue it was filed as (null: none). */
export const planRowsFiled = (shared: RowSources, plans: readonly string[]) =>
  plans.flatMap((plan) => {
    const [project = '', name = ''] = plan.split('/')
    return (shared.folderRows.get(project) ?? [])
      .filter((row) => row.plan === name && shared.served.has(`${project}:${row.key}`))
      .map((row) => {
        const id = shared.resolve(project, row.key)
        return { plan, key: row.key, open: row.open, head: row.head, issue: id?.startsWith('issue_') ? id : null }
      })
  })

/** The plan of each Issue: the one it was filed into, overridden by the plan of the row file that names it. */
export function issuePlanOf(
  issues: readonly { id: string; plan: string }[],
  rowsFiled: readonly { plan: string; issue: string | null }[],
): Map<string, string> {
  const planOf = new Map(issues.map((issue) => [issue.id, issue.plan]))
  for (const row of rowsFiled) if (row.issue !== null) planOf.set(row.issue, row.plan)
  return planOf
}

/**
 * What holds a plan open and closes it: its rows, each by its Issue's state where it has one, else by where its file lies.
 * A plan with no row file (a legacy `plan.yaml`) counts its Issues instead.
 */
export async function readPlanRows(
  sql: SQL,
  input: {
    shared: RowSources
    issues: readonly { id: string; plan: string; open: boolean }[]
    plans: readonly string[]
  },
): Promise<{
  open: ReadonlySet<string>
  /** plans with at least one row (without row files: Issue) closed */
  closed: ReadonlySet<string>
  /** every Issue of each plan: its rows' and those filed into it */
  issues: readonly { id: string; plan: string }[]
  /** those whose close dates their plan: the rows', or the Issues of a plan with no row file */
  dating: ReadonlySet<string>
}> {
  const { shared } = input
  const rows = planRowsFiled(shared, input.plans)
  const ids = rows.flatMap((row) => row.issue ?? [])
  const states: { id: string; open: boolean }[] =
    ids.length === 0 ? [] : await sql`SELECT id, state <> 'closed' AS open FROM factory.issues WHERE id IN ${sql(ids)}`
  const stateOf = new Map(states.map((row) => [row.id, row.open]))
  const withRows = new Set(rows.map((row) => row.plan))
  const loose = input.issues.filter((issue) => !withRows.has(issue.plan))
  return {
    open: new Set([
      ...rows.flatMap((row) => ((stateOf.get(row.issue ?? '') ?? row.open) ? [row.plan] : [])),
      ...loose.flatMap((issue) => (issue.open ? [issue.plan] : [])),
    ]),
    closed: new Set([
      ...rows.flatMap((row) => ((stateOf.get(row.issue ?? '') ?? row.open) ? [] : [row.plan])),
      ...loose.flatMap((issue) => (issue.open ? [] : [issue.plan])),
    ]),
    // a row's Issue comes last, so it counts for the plan of its row file
    issues: [...input.issues, ...rows.flatMap((row) => (row.issue ? [{ id: row.issue, plan: row.plan }] : []))],
    dating: new Set([...ids, ...loose.map((issue) => issue.id)]),
  }
}
