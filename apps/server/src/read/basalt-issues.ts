import type { SQL } from 'bun'
import * as z from 'zod'
import { OWNER_WAITS } from '../kernel/edge-need.ts'
import { PLAN_EVENT_KINDS, planStatus } from '../kernel/plan-status.ts'

/** An open Issue of a repo and the time of its newest applied event: how long it has stood where it is. */
export interface OpenBasaltIssue {
  id: string
  project: string
  state: string
  title: string
  since: Date
  /** the key of its filing event: whose filing it was */
  filedKey?: string
  /** waits for the owner: a wait of his, or an open Decision, Errand or owner gate */
  waitingOnOwner?: boolean
}

const Row = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  since: z.date(),
  key: z.string(),
  wait_reason: z.string().nullable(),
  asking: z.boolean(),
})

/** The open Issues of the named projects (a read across the work domain's tables, so it lives here and writes nothing). */
export function basaltIssuesReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<OpenBasaltIssue[]> => {
    if (projects.length === 0) return []
    const rows: unknown[] = await tx`
      SELECT i.id, i.repo, i.state, i.wait_reason,
             (EXISTS (SELECT 1 FROM factory.decisions d
                      WHERE d.issue_id = i.id AND d.answered_at IS NULL AND d.withdrawn_at IS NULL)
              OR EXISTS (SELECT 1 FROM factory.errands r WHERE r.issue_id = i.id AND r.done_at IS NULL)
              OR EXISTS (SELECT 1 FROM factory.planning_gates g
                         WHERE g.issue_id = i.id AND g.kind = 'owner' AND g.passed_at IS NULL)) AS asking,
             COALESCE(e.payload->>'title', '') AS title, e.key,
             (SELECT max(x.at) FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied') AS since
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      WHERE i.repo = ANY(${tx.array([...projects], 'TEXT')}) AND i.state <> 'closed'
      ORDER BY i.id`
    return rows.map((raw) => {
      const row = Row.parse(raw)
      const { id, repo: project, state, title, since, key: filedKey } = row
      const waitingOnOwner = (state === 'waiting' && OWNER_WAITS.has(row.wait_reason ?? '')) || row.asking
      return { id, project, state, title, since, filedKey, waitingOnOwner }
    })
  }
}

const PlanRowText = z.object({ plan_id: z.string(), project: z.string(), filed: z.boolean(), text: z.string() })
const PlanEvent = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS) })

/**
 * The words of the open plan rows that will move a pin of the named projects (a row's `repo`, else its plan's project):
 * its title, `what`, `change` and `acceptance`. An unfiled row of a shelved or closed plan is filed by nobody, so it is
 * left out.
 */
export function basaltRowsReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<{ project: string; text: string }[]> => {
    if (projects.length === 0) return []
    const raw: unknown[] = await tx`
      SELECT r.project || '/' || r.plan AS plan_id, COALESCE(r.head->>'repo', r.project) AS project,
        EXISTS (SELECT 1 FROM factory.planning_filed_rows f WHERE f.project = r.project AND f.row_key = r.key) AS filed,
        concat_ws(E'\\n', r.head->>'title', r.facts->>'what', r.facts->>'change', r.facts->>'acceptance') AS text
      FROM factory.plan_rows r
      WHERE r.open AND COALESCE(r.head->>'repo', r.project) = ANY(${tx.array([...projects], 'TEXT')})
      ORDER BY r.project, r.key`
    const events = ((await tx`SELECT plan_id, kind FROM factory.plan_events ORDER BY id`) as unknown[]).map((one) =>
      PlanEvent.parse(one),
    )
    return raw
      .map((one) => PlanRowText.parse(one))
      .filter((row) => {
        const status = planStatus(events.filter((event) => event.plan_id === row.plan_id))
        return row.filed || (status !== 'shelved' && status !== 'closed')
      })
      .map(({ project, text }) => ({ project, text }))
  }
}
