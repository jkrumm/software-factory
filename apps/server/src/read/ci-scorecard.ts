import type { SQL } from 'bun'
import * as z from 'zod'
import { COUNTED_RUN, newestAttempt } from './ci-attempts.ts'
import type { Window } from './throughput-heads.ts'

/** The two figures the project scorecards and the CI parts of the cycle KPI both state. */

const num = z.coerce.number()
const nullNum = z.coerce.number().nullable()

const ClosedRow = z.object({ repo: z.string(), closed: num })
const CiRow = z.object({
  repo: z.string(),
  runs: num,
  minutes: num,
  queue_minutes: num,
  p50: nullNum,
  p90: nullNum,
  failed_runs: num,
  failed_minutes: num,
})
export type CiByRepo = z.infer<typeof CiRow>

/** The Issues closed in the window, per repo. */
export async function closedIssuesByRepo(tx: SQL, window: Window): Promise<Map<string, number>> {
  const rows: unknown[] = await tx`
    SELECT i.repo, count(DISTINCT e.issue_id) AS closed
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.result = 'applied' AND e.to_state = 'closed' AND e.at >= ${window.from} AND e.at < ${window.to}
    GROUP BY i.repo`
  return new Map(rows.map((raw) => ClosedRow.parse(raw)).map((r) => [r.repo, r.closed]))
}

/** The counted CI runs that finished in the window, per repo. */
export async function ciRunsByRepo(tx: SQL, window: Window): Promise<Map<string, CiByRepo>> {
  // a run counts once, as its newest attempt, for its number and duration; every failed attempt counts as a failure
  const rows: unknown[] = await tx`
    WITH counted AS (
      SELECT repo, conclusion, extract(epoch FROM finished_at - started_at) AS secs,
        extract(epoch FROM started_at - queued_at) AS queue_secs, ${tx.unsafe(newestAttempt('ci_runs'))} AS newest
      FROM factory.ci_runs
      WHERE ${tx.unsafe(COUNTED_RUN)} AND finished_at >= ${window.from} AND finished_at < ${window.to})
    SELECT repo, count(*) FILTER (WHERE newest) AS runs,
      coalesce(sum(secs) FILTER (WHERE newest), 0)::float8 / 60 AS minutes,
      coalesce(sum(queue_secs) FILTER (WHERE newest), 0)::float8 / 60 AS queue_minutes,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY secs / 60) FILTER (WHERE newest)::float8 AS p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY secs / 60) FILTER (WHERE newest)::float8 AS p90,
      count(*) FILTER (WHERE conclusion <> 'success') AS failed_runs,
      coalesce(sum(secs) FILTER (WHERE conclusion <> 'success'), 0)::float8 / 60 AS failed_minutes
    FROM counted GROUP BY repo`
  return new Map(rows.map((raw) => CiRow.parse(raw)).map((r) => [r.repo, r]))
}
