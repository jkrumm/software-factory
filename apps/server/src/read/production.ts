import { ISSUE_STATES } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

/**
 * What is wrong in production, the one definition the Projects table and a project's page both read. An incident is open
 * while its Issue is not closed, however old. A regression counts while its Issue is not closed, dated by its first
 * regression: one healed and closed is history. Read-only SQL.
 */

const IncidentRow = z.object({
  repo: z.string(),
  issue_id: z.string(),
  title: z.string().nullable(),
  kind: z.string().nullable(),
  at: z.date(),
  open: z.boolean(),
  outcome: z.string().nullable(),
  unreachable: z.boolean(),
})
export type IncidentRow = z.infer<typeof IncidentRow>

const RegressionRow = IncidentRow.omit({ open: true, outcome: true, unreachable: true }).extend({
  state: z.enum(ISSUE_STATES),
})
export type RegressionRow = z.infer<typeof RegressionRow>

/** Every open incident, and with `closedSince` the closed ones opened since then (the page's history); newest first. */
export async function readIncidents(sql: SQL, closedSince: Date | null = null): Promise<IncidentRow[]> {
  const rows: unknown[] = await sql`
    SELECT i.repo, n.issue_id, f.payload->>'title' AS title, f.payload->>'kind' AS kind, n.opened_at AS at,
      i.state <> 'closed' AS open, i.outcome,
      EXISTS (SELECT 1 FROM factory.intake_signals g WHERE g.issue_id = n.issue_id AND ${unreachable(sql)}) AS unreachable
    FROM factory.intake_incidents n
    JOIN factory.issues i ON i.id = n.issue_id
    LEFT JOIN factory.issue_events f ON f.issue_id = n.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE i.state <> 'closed' OR n.opened_at >= ${closedSince}::timestamptz
    ORDER BY n.opened_at DESC, n.issue_id DESC`
  return rows.map((raw) => IncidentRow.parse(raw))
}

const HealedRow = RegressionRow.omit({ state: true }).extend({ closed_at: z.date() })

/**
 * Whether an alert says somebody cannot use something: its monitor tries to reach the thing and could not. A push beat (a
 * job's own report: drift, a backup) and a threshold (a disk that fills) are findings, not an outage. `g` is the signal.
 */
export const unreachable = (sql: SQL) =>
  // an alert filed after its grace keeps the source's facts one level down
  sql`coalesce(g.alert->'facts'->'monitor', g.alert->'facts'->'details'->'monitor')->>'type' <> 'push'`

/** The Issues that regressed and have closed done or healed since `closedSince` (a dropped or cancelled one healed nothing), each once with its first regression; the last closed first. */
export async function readHealedRegressions(sql: SQL, closedSince: Date): Promise<z.infer<typeof HealedRow>[]> {
  const rows: unknown[] = await sql`
    SELECT i.repo, e.issue_id, f.payload->>'title' AS title, f.payload->>'kind' AS kind, min(e.at) AS at, max(c.at) AS closed_at
    FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id
    JOIN factory.issue_events c ON c.issue_id = e.issue_id AND c.result = 'applied' AND c.to_state = 'closed'
    LEFT JOIN factory.issue_events f ON f.issue_id = e.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE e.kind = 'regressed' AND e.result = 'applied' AND i.state = 'closed' AND i.outcome IN ('done', 'healed')
    GROUP BY i.repo, e.issue_id, f.payload
    HAVING max(c.at) >= ${closedSince}
    ORDER BY max(c.at) DESC, e.issue_id DESC`
  return rows.map((raw) => HealedRow.parse(raw))
}

/** The Issues that regressed and are not closed, each once with its first regression and the state it stands in now; newest first. */
export async function readOpenRegressions(sql: SQL): Promise<RegressionRow[]> {
  const rows: unknown[] = await sql`
    SELECT i.repo, e.issue_id, f.payload->>'title' AS title, f.payload->>'kind' AS kind, min(e.at) AS at, i.state
    FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id
    LEFT JOIN factory.issue_events f ON f.issue_id = e.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE e.kind = 'regressed' AND e.result = 'applied' AND i.state <> 'closed'
    GROUP BY i.repo, i.state, e.issue_id, f.payload
    ORDER BY min(e.at) DESC, e.issue_id DESC`
  return rows.map((raw) => RegressionRow.parse(raw))
}
