import type { SQL } from 'bun'
import * as z from 'zod'
import { everyFiledRow } from '../adapters/postgres/filed-rows.ts'
import { laterPlans, type LaterSince, openBuildsOf } from '../kernel/plan-later.ts'
import { type PlanEventKind, planStatus } from '../kernel/plan-status.ts'
import { readFolderRows } from './plan-rows.ts'

const PlanRow = z.object({ id: z.string(), later: z.unknown(), synced_at: z.date() })
const OpenRow = z.object({ id: z.string() })

/**
 * The `project:key` of each filed row whose Issue has closed. The open Issues are asked at every call, and only after the
 * filed rows: the other way round, an Issue filed in between would look closed.
 */
async function readClosedRefs(sql: SQL): Promise<Set<string>> {
  const filed = await everyFiledRow(sql)
  const rows: unknown[] = await sql`SELECT id FROM factory.issues WHERE state <> 'closed'`
  const open = new Set(rows.map((raw) => OpenRow.parse(raw).id))
  return new Set([...filed].flatMap(([ref, issue]) => (open.has(issue) ? [] : [ref])))
}

/** The plans in phase later (`kernel/plan-later.ts`), for the reads. Read-only SQL. */
export async function readLater(sql: SQL): Promise<LaterSince> {
  const stored: unknown[] = await sql`SELECT id, later, synced_at FROM factory.plans`
  const plans = stored.map((raw) => {
    const { id, later, synced_at } = PlanRow.parse(raw)
    return { id, later: later ?? null, syncedAt: synced_at }
  })
  if (plans.every((plan) => plan.later === null)) return new Map()
  const [eventRows, folderRows, closedRefs] = await Promise.all([
    sql`SELECT plan_id, kind FROM factory.plan_events ORDER BY id` as Promise<
      { plan_id: string; kind: PlanEventKind }[]
    >,
    readFolderRows(sql),
    readClosedRefs(sql),
  ])
  const events = Map.groupBy(eventRows, (event) => event.plan_id)
  return laterPlans({
    plans,
    closed: new Set([...events].flatMap(([plan, own]) => (planStatus(own) === 'closed' ? [plan] : []))),
    openBuilds: openBuildsOf(
      [...folderRows].flatMap(([project, rows]) => rows.map((row) => ({ ...row, project }))),
      closedRefs,
    ),
  })
}
