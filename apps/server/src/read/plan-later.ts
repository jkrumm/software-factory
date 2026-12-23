import type { SQL } from 'bun'
import * as z from 'zod'
import { laterPlans, type LaterSince, openBuildsOf } from '../kernel/plan-later.ts'
import { type PlanEventKind, planStatus } from '../kernel/plan-status.ts'
import { readFolderRows } from './plan-rows.ts'

const PlanRow = z.object({ id: z.string(), later: z.unknown(), synced_at: z.date() })
const ClosedRow = z.object({ project: z.string(), row_key: z.string() })

/** The plans in phase later (`kernel/plan-later.ts`), for the reads. Read-only SQL. */
export async function readLater(sql: SQL): Promise<LaterSince> {
  const stored: unknown[] = await sql`SELECT id, later, synced_at FROM factory.plans`
  const plans = stored.map((raw) => {
    const { id, later, synced_at } = PlanRow.parse(raw)
    return { id, later: later ?? null, syncedAt: synced_at }
  })
  if (plans.every((plan) => plan.later === null)) return new Map()
  const [eventRows, folderRows, closedRows] = await Promise.all([
    sql`SELECT plan_id, kind FROM factory.plan_events ORDER BY id` as Promise<
      { plan_id: string; kind: PlanEventKind }[]
    >,
    readFolderRows(sql),
    sql`
      SELECT f.project, f.row_key FROM factory.planning_filed_rows f
      JOIN factory.issues i ON i.id = f.issue_id AND i.state = 'closed'` as Promise<unknown[]>,
  ])
  const events = Map.groupBy(eventRows, (event) => event.plan_id)
  return laterPlans({
    plans,
    closed: new Set([...events].flatMap(([plan, own]) => (planStatus(own) === 'closed' ? [plan] : []))),
    openBuilds: openBuildsOf(
      [...folderRows].flatMap(([project, rows]) => rows.map((row) => ({ ...row, project }))),
      new Set(closedRows.map((raw) => ClosedRow.parse(raw)).map((row) => `${row.project}:${row.row_key}`)),
    ),
  })
}
