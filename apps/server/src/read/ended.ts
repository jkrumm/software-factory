/**
 * The changes closed in the last 24 hours that had a lead's attempt: the agents that ended. Read-only SQL.
 */
import type { EndedModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { orderedByOfIssues } from './ordered-by.ts'
import { readProductRows } from './product-rows.ts'
import { REDACTED_TITLE } from './work.ts'
import { issueNumberOf, workingMsOf } from './sessions.ts'
import { namedChange, storedPlanName } from './short-name.ts'

const ENDED_WINDOW_MS = 24 * 60 * 60 * 1000

const Closed = z.object({
  id: z.string(),
  repo: z.string(),
  plan: z.string().nullable(),
  name: z.string().nullable(),
  title: z.string(),
  outcome: z.string().nullable(),
  closed_at: z.date(),
  reason: z.string().nullable(),
  plan_name: z.string().nullable(),
  plan_title: z.string().nullable(),
})
const Turn = z.object({
  session: z.string(),
  issue_id: z.string(),
  kind: z.enum(['turn_started', 'turn_ended', 'session_ended', 'pane_gone']),
  at: z.date(),
  /** where the attempt itself ended at the latest: the close, its terminal's close or its loss */
  until: z.date(),
})
type Turn = z.infer<typeof Turn>

export async function readEnded(sql: SQL, input: { now: Date; productsFile: string }): Promise<EndedModel> {
  const since = new Date(input.now.getTime() - ENDED_WINDOW_MS)
  const found: unknown[] = await sql`
    SELECT i.id, i.repo, i.plan, i.name, i.outcome, i.closed_at, p.name AS plan_name, p.title AS plan_title,
      COALESCE(i.title, f.payload->>'title', i.id) AS title,
      (SELECT e.payload->>'reason' FROM factory.issue_events e
        WHERE e.issue_id = i.id AND e.result = 'applied' AND e.kind IN ('closed', 'cancelled')
        ORDER BY e.version DESC LIMIT 1) AS reason
    FROM factory.issues i
    LEFT JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN factory.plans p ON p.id = i.plan
    WHERE i.state = 'closed' AND i.closed_at > ${since}
      AND EXISTS (SELECT 1 FROM factory.lead_attempts a WHERE a.issue_id = i.id)
    ORDER BY i.closed_at DESC, i.id DESC`
  const closed = found.map((raw) => Closed.parse(raw))
  if (closed.length === 0) return { at: input.now.toISOString(), rows: [] }
  const ids = closed.map((row) => row.id)
  const [products, chats, turnRows] = await Promise.all([
    readProductRows(sql, input.productsFile),
    orderedByOfIssues(
      sql,
      closed.filter((row) => row.plan === null),
    ),
    sql`
      SELECT e.session, e.issue_id, e.kind, e.at, LEAST(i.closed_at, f.terminals_at, a.gone_at) AS until
      FROM factory.lead_hook_events e
      JOIN factory.issues i ON i.id = e.issue_id AND e.at <= i.closed_at
      LEFT JOIN factory.lead_attempts a ON a.issue_id = e.issue_id AND a.attempt = e.attempt
      LEFT JOIN factory.lead_finalizations f ON f.issue_id = e.issue_id AND f.attempt = e.attempt
      WHERE e.issue_id IN ${sql(ids)} AND e.kind IN ('turn_started', 'turn_ended', 'session_ended', 'pane_gone')
      ORDER BY e.at, e.seq` as Promise<unknown[]>,
  ])
  const turns = Map.groupBy(
    turnRows.map((raw) => Turn.parse(raw)),
    (turn) => turn.issue_id,
  )
  return {
    at: input.now.toISOString(),
    rows: closed.map((row) => {
      const sessions = Map.groupBy(turns.get(row.id) ?? [], (turn: Turn) => turn.session)
      const shipped = row.outcome === 'done'
      // as on Work's list: a work repo's change, or one of no known project, carries no words
      const product = products.rowOf(row.repo)
      const other = !product
      const from =
        row.plan === null
          ? (chats.get(row.id)?.title ?? null)
          : storedPlanName(row.plan, { name: row.plan_name, title: row.plan_title })
      return {
        issue: row.id,
        number: issueNumberOf(row.id),
        ...(other ? { title: REDACTED_TITLE, short: REDACTED_TITLE } : namedChange(row.name, row.title, row.repo)),
        product: products.shownAs(row.repo),
        from: other ? null : from,
        workedMs: [...sessions.values()].reduce(
          (sum, own) => sum + workingMsOf(own, own[0]?.until ?? row.closed_at),
          0,
        ),
        endedAt: row.closed_at.toISOString(),
        outcome: shipped ? 'shipped' : 'dropped',
        reason: shipped || other ? null : row.reason,
      }
    }),
  }
}
