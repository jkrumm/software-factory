import type { SQL } from 'bun'
import * as z from 'zod'
import { isCureLimit, parseCure, pulseStateOf } from '@software-factory/contract'
import type { ThroughputFacts, WaitingRepair } from '../domains/team/throughput-manager-wakes.ts'
import { REPAIR_JUDGED_MS } from '../kernel/machine-change.ts'
import { boundedRead } from './bounded.ts'
import { readCi } from './ci-window.ts'
import { readLimitKinds } from './limit-hours.ts'
import { ciCostOf, type CiCost } from './movable-work.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { readDueChanges, readMiniWaits } from './packet-throughput-manager.ts'

/** The reads of the team's wake check that no other read answers. Read-only SQL. */

const TIMEOUT_MS = 5_000
const HOUR_MS = 3_600_000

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

const RepairRow = z.object({ kind: z.string(), project: z.string().nullable(), repair: z.string(), at: z.date() })

/**
 * The repairs of the 24 hours before `now` with no verdict: a turned setting by its time, and a closed Issue tied to a
 * limit by its close while no act of it is judged. A stored `waiting` is no verdict, and an order has no figure to judge.
 */
export async function readWaitingRepairs(sql: SQL, now: Date): Promise<WaitingRepair[]> {
  const since = new Date(now.getTime() - REPAIR_JUDGED_MS)
  const found: unknown[] = await boundedRead(
    sql,
    TIMEOUT_MS,
    async (tx) => tx`
    SELECT limit_kind AS kind, project, coalesce(issue_id, 'change ' || id) AS repair, at
    FROM factory.machine_changes
    WHERE kind = 'tuning' AND limit_kind IS NOT NULL AND (verdict IS NULL OR verdict = 'waiting')
      AND at > ${since} AND at <= ${now}
    UNION ALL
    SELECT c.limit_kind, nullif(c.project, ''), c.issue_id, i.closed_at
    FROM factory.limit_cures c JOIN factory.issues i ON i.id = c.issue_id
    WHERE i.state = 'closed' AND i.closed_at > ${since} AND i.closed_at <= ${now}
      AND NOT EXISTS (SELECT 1 FROM factory.machine_changes m
        WHERE m.issue_id = c.issue_id AND m.kind = 'tuning' AND m.verdict <> 'waiting')
    ORDER BY 4, 3`,
  )
  return found.flatMap((raw) => {
    const { kind, project, repair, at } = RepairRow.parse(raw)
    // an act's limit is its writer's text: the project it names wins over the one it was made in
    const limit = parseCure(kind)
    if (!limit) return []
    return [
      { kind: limit.kind, project: limit.project ?? project, repair, from: new Date(at.getTime() + REPAIR_JUDGED_MS) },
    ]
  })
}

/** The step waits of the hour before `now`: the waits that ended in it, as the thresholds were counted. */
export async function readStepFacts(
  sql: SQL,
  now: Date,
  marks: { lowAim: number },
): Promise<Pick<ThroughputFacts, 'waitMinutes' | 'lowAimMinutes'>> {
  const hourAgo = new Date(now.getTime() - HOUR_MS)
  const waitMinutes =
    (await readMiniWaits(sql, now, HOUR_MS))
      .flatMap(({ split }) => Object.values(split))
      .reduce((sum, ms) => sum + ms, 0) / 60_000
  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    // a waiter an exclusive group holds back waits for the group, not for a slot
    const [aimed] = (await tx`
      SELECT count(*)::int AS minutes FROM factory.slot_shadow
      WHERE at > ${hourAgo} AND at <= ${now} AND aim_slots <= ${marks.lowAim} AND waiters > class_waiters`) as unknown[]
    return { waitMinutes, lowAimMinutes: z.object({ minutes: z.number().int() }).parse(aimed).minutes }
  })
}

/** Runner minutes per shipped change of each repo, the last 24 hours against the seven days before; no work repo. */
export async function readCiCostFacts(sql: SQL, now: Date): Promise<CiCost[]> {
  const open = await loadOpenProjects(sql)
  const ci = await readCi(sql, { now, from: new Date(now.getTime() - 24 * HOUR_MS), to: now, before: 7, open })
  return ciCostOf(ci.repos.filter((repo) => !isWorkRepo(repo.repo, open)))
}

/** What the daily look is taken for: a change due a judgement, a limit named in the last 24 hours. */
export async function readLookFacts(sql: SQL, now: Date): Promise<{ changeDue: boolean; limitNamed: boolean }> {
  const due = await readDueChanges(sql, now)
  const kinds = await readLimitKinds(sql, new Date(now.getTime() - 24 * HOUR_MS), now)
  return { changeDue: due.length > 0, limitNamed: kinds.some(isCureLimit) }
}
