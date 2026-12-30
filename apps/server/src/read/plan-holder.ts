// The chat that holds the plan a referral to planning is about: a pointer in the answer, nothing is written to the chat.

import type { SQL } from 'bun'
import * as z from 'zod'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import { boundedRead } from './bounded.ts'

const TIMEOUT_MS = 5_000

const Row = z.object({ chat: z.number().int(), plan: z.string() })
export type PlanHolder = z.infer<typeof Row>

/** `about` is a plan (`<project>/<plan>`) or an Issue (`issue_12`); null when no chat that has not ended holds the plan. */
export async function readPlanHolder(sql: SQL, about: string): Promise<PlanHolder | null> {
  const rows = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`
      SELECT p.thread AS chat, p.project || '/' || p.plan AS plan
      FROM factory.thread_plans p
      JOIN factory.threads t ON t.thread = p.thread AND t.ended_at IS NULL
      WHERE p.until IS NULL AND (
        p.project || '/' || p.plan = ${about}
        OR p.project || '/' || p.plan IN (
          SELECT issue_plan.plan FROM ${issuePlanRows(tx)} WHERE issue_plan.issue_id = ${about}))
      LIMIT 1`
    return found
  })
  return rows[0] === undefined ? null : Row.parse(rows[0])
}
