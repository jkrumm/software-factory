import type { SQL } from 'bun'
import * as z from 'zod'
import { PLAN_EVENT_KINDS, planStatus } from '../kernel/plan-status.ts'
import { readLater } from './plan-later.ts'
import { askingOf, waitsOnOwner } from './waits-on-owner.ts'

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
})

/** The open Issues of the named projects (a read across the work domain's tables, so it lives here and writes nothing). */
export function basaltIssuesReader(tx: SQL) {
  return async (projects: readonly string[]): Promise<OpenBasaltIssue[]> => {
    if (projects.length === 0) return []
    const rows: unknown[] = await tx`
      SELECT i.id, i.repo, i.state, i.wait_reason, COALESCE(e.payload->>'title', '') AS title, e.key,
             (SELECT max(x.at) FROM factory.issue_events x WHERE x.issue_id = i.id AND x.result = 'applied') AS since
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      WHERE i.repo = ANY(${tx.array([...projects], 'TEXT')}) AND i.state <> 'closed'
      ORDER BY i.id`
    const parsed = rows.map((raw) => Row.parse(raw))
    const asking = await askingOf(
      tx,
      parsed.map((row) => row.id),
    )
    return parsed.map((row) => {
      const { id, repo: project, state, title, since, key: filedKey } = row
      const waitingOnOwner = waitsOnOwner({ state, waitReason: row.wait_reason, asking: asking.has(id) })
      return { id, project, state, title, since, filedKey, waitingOnOwner }
    })
  }
}

const UiBump = z.object({ repo: z.string(), at: z.date() })

/**
 * By consumer, when the bump finder last recorded a basalt-ui target. The ledger row's own time, never the Issue's: an
 * amend can add basalt-ui to a bump filed days before.
 */
export function basaltUiBumpsReader(tx: SQL) {
  return async (): Promise<Record<string, Date>> => {
    const rows: unknown[] = await tx`
      SELECT repo, max(filed_at) AS at FROM factory.loop_findings
      WHERE loop = 'basalt' AND key LIKE 'basalt-bump:basalt-ui@%'
      GROUP BY repo`
    return Object.fromEntries(rows.map((raw) => UiBump.parse(raw)).map((row) => [row.repo, row.at]))
  }
}

const Trial = z.object({ week: z.int(), blob: z.string().nullable() })

/**
 * The newest closed-done page trials by week, each with the blob of its Report's last revision (found by its title,
 * `Page trial <week>: <id>`); null with none. A trial is an Issue filed under `page-trial:<week>`.
 */
export function basaltTrialsReader(tx: SQL) {
  return async (limit: number): Promise<{ week: number; blob: string | null }[]> => {
    const rows: unknown[] = await tx`
      SELECT t.week, (SELECT r.blob FROM factory.artifacts a
          JOIN factory.artifact_revisions r ON r.artifact_id = a.id
          WHERE a.issue_id IS NULL AND a.repo = i.repo AND a.kind = 'report'
            AND starts_with(a.title, 'Page trial ' || t.week || ':')
          ORDER BY a.created_at DESC, r.n DESC LIMIT 1) AS blob
      FROM factory.issues i
      JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.version = 1
      CROSS JOIN LATERAL (SELECT substring(e.key from '^request:page-trial%3A([0-9]+)$')::int AS week) t
      WHERE i.state = 'closed' AND i.outcome = 'done' AND t.week IS NOT NULL
      ORDER BY t.week DESC LIMIT ${limit}`
    return rows.map((raw) => Trial.parse(raw))
  }
}

const PlanRowText = z.object({ plan_id: z.string(), project: z.string(), filed: z.boolean(), text: z.string() })
const PlanEvent = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS) })

/**
 * The words of the open plan rows that will move a pin of the named projects (a row's `repo`, else its plan's project):
 * its title, `what`, `change` and `acceptance`. An unfiled row of a later or closed plan is filed by nobody, so it is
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
    const later = await readLater(tx)
    return raw
      .map((one) => PlanRowText.parse(one))
      .filter((row) => {
        const status = planStatus(events.filter((event) => event.plan_id === row.plan_id))
        return row.filed || (!later.has(row.plan_id) && status !== 'closed')
      })
      .map(({ project, text }) => ({ project, text }))
  }
}
