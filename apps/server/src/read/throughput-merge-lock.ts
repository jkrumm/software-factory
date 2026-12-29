import type { ThroughputModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'

type MergeLock = ThroughputModel['project'][number]['mergeLock']

/** A window held shorter than this and not merged is a refusal at the door, not a burned window. */
const BURNED_SECONDS = 20

const num = z.coerce.number()
const nullNum = z.coerce.number().nullable()

const Row = z.object({
  repo: z.string(),
  windows: num,
  wait_minutes: num,
  wait_p90: nullNum,
  wait_max: nullNum,
  hold_minutes: num,
  merged: num,
  burned: num,
  burned_minutes: num,
  entered_green: nullNum,
  overtaken: num,
  gave_up: num,
  hold_median: nullNum,
  head_moved: num,
  head_moved_minutes: num,
})
const StepRow = z.object({ repo: z.string(), step: z.string(), count: num })
const ProofRow = z.object({ repo: z.string(), ci: z.string(), count: num })
const RunsRow = z.object({ repo: z.string(), runs_per_merge: num })

const round = (value: number) => Math.round(value * 100) / 100
const roundOr = (value: number | null) => (value === null ? null : round(value))

export const NO_MERGE_LOCK: MergeLock = {
  windows: 0,
  waitMinutes: 0,
  waitP90Minutes: null,
  waitMaxMinutes: null,
  holdMinutes: 0,
  merged: 0,
  burned: 0,
  burnedMinutes: 0,
  enteredGreen: null,
  overtaken: 0,
  gaveUp: 0,
  holdMedianMinutes: null,
  headMoved: 0,
  headMovedHoldMinutes: 0,
  ciRunsPerMerge: null,
  refusedBy: {},
  mergedBy: {},
}

/** Per project, what its `factory.merge_windows` rows released in `[from, to)` measured. Stored rows only. */
export async function readMergeLock(tx: SQL, from: Date, to: Date): Promise<Map<string, MergeLock>> {
  const rows: unknown[] = await tx`
    WITH calls AS (
      SELECT w.*, extract(epoch FROM coalesce(acquired_at, released_at) - requested_at) / 60 AS waited,
        extract(epoch FROM released_at - acquired_at) AS held,
        -- a later request of the same project got the window while this one was still waiting
        EXISTS (SELECT 1 FROM factory.merge_windows later
          WHERE later.project = w.project AND later.released_at > w.requested_at
            AND later.requested_at > w.requested_at AND later.acquired_at < coalesce(w.acquired_at, w.released_at)) AS passed
      FROM factory.merge_windows w WHERE w.released_at >= ${from} AND w.released_at < ${to})
    SELECT project AS repo, count(*) AS windows,
      coalesce(sum(waited), 0)::float8 AS wait_minutes,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY waited)::float8 AS wait_p90,
      max(waited)::float8 AS wait_max,
      coalesce(sum(held), 0)::float8 / 60 AS hold_minutes,
      count(*) FILTER (WHERE exit_code = 0 AND acquired_at IS NOT NULL) AS merged,
      count(*) FILTER (WHERE exit_code IS DISTINCT FROM 0 AND held >= ${BURNED_SECONDS}) AS burned,
      coalesce(sum(held) FILTER (WHERE exit_code IS DISTINCT FROM 0 AND held >= ${BURNED_SECONDS}), 0)::float8 / 60 AS burned_minutes,
      -- over the acquired windows that said: a call from before the column, or a bare \`merge-lock\`, says nothing
      avg(entered_green::int) FILTER (WHERE acquired_at IS NOT NULL)::float8 AS entered_green,
      count(*) FILTER (WHERE passed) AS overtaken,
      count(*) FILTER (WHERE acquired_at IS NULL) AS gave_up,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY held / 60) FILTER (WHERE exit_code = 0 AND acquired_at IS NOT NULL)::float8 AS hold_median,
      count(*) FILTER (WHERE acquired_at IS NOT NULL AND NOT entered_green AND NOT coalesce(no_ci, false)) AS head_moved,
      coalesce(sum(held) FILTER (WHERE NOT entered_green AND NOT coalesce(no_ci, false)), 0)::float8 / 60 AS head_moved_minutes
    FROM calls GROUP BY project`
  const stepRows: unknown[] = await tx`
    SELECT project AS repo, step, count(*) AS count FROM factory.merge_windows
    WHERE released_at >= ${from} AND released_at < ${to} AND step IS NOT NULL
    GROUP BY project, step ORDER BY project, step`
  // over the same windows `merged` counts, so a project's counts add up to it
  const proofRows: unknown[] = await tx`
    SELECT project AS repo, coalesce(ci, 'unknown') AS ci, count(*) AS count FROM factory.merge_windows
    WHERE released_at >= ${from} AND released_at < ${to} AND exit_code = 0 AND acquired_at IS NOT NULL
    GROUP BY project, 2 ORDER BY project, 2`
  // a merged change is a merged window of a lead's worktree; its runs are every pull request run of that lead's branch
  const runRows: unknown[] = await tx`
    WITH merged AS (
      SELECT DISTINCT m.project, a.branch
      FROM factory.merge_windows m JOIN factory.lead_attempts a ON a.worktree_path = m.cwd
      WHERE m.released_at >= ${from} AND m.released_at < ${to} AND m.exit_code = 0 AND m.acquired_at IS NOT NULL
        AND a.branch IS NOT NULL),
    runs AS (
      SELECT m.project, m.branch, count(DISTINCT r.run_id) AS runs
      FROM merged m JOIN factory.ci_runs r ON r.repo = m.project AND r.head_branch = m.branch AND r.event = 'pull_request'
      WHERE r.finished_at < ${to}
      GROUP BY m.project, m.branch)
    SELECT project AS repo, avg(runs)::float8 AS runs_per_merge FROM runs GROUP BY project`

  const steps = new Map<string, Record<string, number>>()
  for (const raw of stepRows) {
    const row = StepRow.parse(raw)
    steps.set(row.repo, { ...steps.get(row.repo), [row.step]: row.count })
  }
  const proofs = new Map<string, Record<string, number>>()
  for (const raw of proofRows) {
    const row = ProofRow.parse(raw)
    proofs.set(row.repo, { ...proofs.get(row.repo), [row.ci]: row.count })
  }
  const runs = new Map(runRows.map((raw) => RunsRow.parse(raw)).map((r) => [r.repo, r.runs_per_merge]))
  return new Map(
    rows
      .map((raw) => Row.parse(raw))
      .map((r) => [
        r.repo,
        {
          windows: r.windows,
          waitMinutes: round(r.wait_minutes),
          waitP90Minutes: roundOr(r.wait_p90),
          waitMaxMinutes: roundOr(r.wait_max),
          holdMinutes: round(r.hold_minutes),
          merged: r.merged,
          burned: r.burned,
          burnedMinutes: round(r.burned_minutes),
          enteredGreen: r.entered_green === null ? null : Math.round(r.entered_green * 10_000) / 10_000,
          overtaken: r.overtaken,
          gaveUp: r.gave_up,
          holdMedianMinutes: roundOr(r.hold_median),
          headMoved: r.head_moved,
          headMovedHoldMinutes: round(r.head_moved_minutes),
          ciRunsPerMerge: roundOr(runs.get(r.repo) ?? null),
          refusedBy: steps.get(r.repo) ?? {},
          mergedBy: proofs.get(r.repo) ?? {},
        },
      ]),
  )
}
