import type { SQL } from 'bun'
import * as z from 'zod'

/** An open Issue of a repo and the time of its newest applied event: how long it has stood where it is. */
export interface OpenBasaltIssue {
  id: string
  project: string
  state: string
  title: string
  since: Date
  /** the key of its filing event: whose filing it was */
  filedKey?: string
}

const Row = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  since: z.date(),
  key: z.string(),
})

/** The open Issues of the named projects (a read across the work domain's tables, so it lives here and writes nothing). */
export function basaltIssuesReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<OpenBasaltIssue[]> => {
    if (projects.length === 0) return []
    const rows: unknown[] = await tx`
      SELECT i.id, i.repo, i.state, COALESCE(e.payload->>'title', '') AS title, e.key,
             (SELECT max(x.at) FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied') AS since
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      WHERE i.repo = ANY(${tx.array([...projects], 'TEXT')}) AND i.state <> 'closed'
      ORDER BY i.id`
    return rows.map((raw) => {
      const row = Row.parse(raw)
      const { id, repo: project, state, title, since, key: filedKey } = row
      return { id, project, state, title, since, filedKey }
    })
  }
}

const PlanRowText = z.object({ project: z.string(), text: z.string() })

/** The words of the open plan rows of the named projects that say what a row does: its title, `what`, `change` and `acceptance`. */
export function basaltRowsReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<{ project: string; text: string }[]> => {
    if (projects.length === 0) return []
    const rows: unknown[] = await tx`
      SELECT project, concat_ws(E'\n', head->>'title', facts->>'what', facts->>'change', facts->>'acceptance') AS text
      FROM factory.plan_rows
      WHERE open AND project = ANY(${tx.array([...projects], 'TEXT')})
      ORDER BY project, key`
    return rows.map((raw) => PlanRowText.parse(raw))
  }
}
