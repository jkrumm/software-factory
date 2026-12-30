import type { SQL } from 'bun'
import * as z from 'zod'
import { isCureLimit, pulseStateOf } from '@software-factory/contract'
import type { FiledIssue } from '../domains/team/queue-manager-wakes.ts'
import type { ThroughputFacts } from '../domains/team/throughput-manager-wakes.ts'
import { boundedRead } from './bounded.ts'
import { readLimitKinds } from './limit-hours.ts'
import { readDueChanges, readMiniWaits } from './packet-throughput-manager.ts'

/** The reads of the team's wake check that no other read answers. Read-only SQL. */

const TIMEOUT_MS = 5_000
const HOUR_MS = 3_600_000

const FiledRow = z.object({
  issue: z.string(),
  repo: z.string(),
  at: z.date(),
  loop: z.string().nullable(),
  class: z.string().nullable(),
  plan: z.string().nullable(),
})

/** The Issues filed after `since`, oldest first, each with the finder that filed it. */
export async function readFiledSince(sql: SQL, since: Date): Promise<FiledIssue[]> {
  const rows: unknown[] = await sql`
    SELECT i.id AS issue, i.repo, i.plan, e.at, f.loop, f.class
    FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id
    LEFT JOIN factory.loop_findings f ON f.issue_id = i.id
    WHERE e.result = 'applied' AND e.kind = 'filed' AND e.at > ${since}
    ORDER BY e.at, i.id`
  return rows.map((raw) => {
    const row = FiledRow.parse(raw)
    return {
      issue: row.issue,
      repo: row.repo,
      plan: row.plan,
      at: row.at,
      finder: row.loop === null ? null : `${row.loop}:${row.class}`,
    }
  })
}

const UntilRow = z.object({ kind: z.string(), until: z.date() })

/**
 * The last instant an Issue stood ready (queued with only capacity keeping it), from the admission pass's queue
 * intervals: `now` while one is; null when none ever was.
 */
export async function readLastReadyAt(sql: SQL, now: Date): Promise<Date | null> {
  const rows: unknown[] = await sql`
    SELECT kind, max(coalesce(to_at, ${now}::timestamptz)) AS until FROM factory.queue_intervals GROUP BY kind`
  return rows
    .map((raw) => UntilRow.parse(raw))
    .filter((row) => pulseStateOf({ state: 'queued', queueKind: row.kind }) === 'ready')
    .reduce<Date | null>((last, row) => (last === null || row.until > last ? row.until : last), null)
}

const RedRow = z.object({
  repo: z.string().nullable(),
  suite: z.string(),
  name: z.string(),
  branches: z.number().int(),
})

/**
 * The step waits of the hour before `now` (the waits that ended in it, as the thresholds were counted) and the tests red
 * on many branches in the 24 hours before.
 */
export async function readStepAndTestFacts(
  sql: SQL,
  now: Date,
  marks: { lowAim: number; redBranches: number },
): Promise<Pick<ThroughputFacts, 'waitMinutes' | 'lowAimMinutes' | 'redTests'>> {
  const hourAgo = new Date(now.getTime() - HOUR_MS)
  const waitMinutes =
    (await readMiniWaits(sql, now, HOUR_MS))
      .flatMap(({ split }) => Object.values(split))
      .reduce((sum, ms) => sum + ms, 0) / 60_000
  const dayAgo = new Date(now.getTime() - 24 * HOUR_MS)
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    // a waiter an exclusive group holds back waits for the group, not for a slot
    const [aimed] = (await tx`
      SELECT count(*)::int AS minutes FROM factory.slot_shadow
      WHERE at > ${hourAgo} AND at <= ${now} AND aim_slots <= ${marks.lowAim} AND waiters > class_waiters`) as unknown[]
    const red: unknown[] = await tx`
      SELECT t.repo, t.test_suite_name AS suite, t.test_case_name AS name, count(DISTINCT s.branch)::int AS branches
      FROM factory.test_result_rows t JOIN factory.step_costs s ON s.id = t.step_cost_id
      WHERE t.at > ${dayAgo} AND t.at <= ${now} AND t.test_case_result_status IN ('fail', 'flaky')
      GROUP BY 1, 2, 3 HAVING count(DISTINCT s.branch) >= ${marks.redBranches}
      ORDER BY 1, 2, 3`
    return {
      waitMinutes,
      lowAimMinutes: z.object({ minutes: z.number().int() }).parse(aimed).minutes,
      redTests: z
        .array(RedRow)
        .parse(red)
        .map((row) => ({ ...row, repo: row.repo ?? 'unknown' })),
    }
  })
}

/** What the daily look is taken for: a change due a judgement, a limit named in the last 24 hours. */
export async function readLookFacts(sql: SQL, now: Date): Promise<{ changeDue: boolean; limitNamed: boolean }> {
  const due = await readDueChanges(sql, now)
  const kinds = await readLimitKinds(sql, new Date(now.getTime() - 24 * HOUR_MS), now)
  return { changeDue: due.length > 0, limitNamed: kinds.some(isCureLimit) }
}
