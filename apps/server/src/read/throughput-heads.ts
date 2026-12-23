import type { SQL } from 'bun'
import * as z from 'zod'
import { SCORECARD_HISTORY_WINDOWS } from '@software-factory/contract'
import { countedFrom } from '../kernel/epoch.ts'
import { REPO_OF_STEP } from './retro-build.ts'

/** A step asked for this long after the one before it ended starts a new check run. */
const CHECK_GAP = '2 minutes'
/** The steps are read from this far before a window, so a check run that began before it is whole. */
const CHECK_LOOKBACK_MS = 24 * 3_600_000

export interface Window {
  from: Date
  to: Date
}

/**
 * The asked window (first, as counted) and the ones before it, newest first. A window before the counting epoch is cut
 * at it, and one that ends at or before it is left out.
 */
export function windowsOf(current: Window, hours: number, epoch: Date | null): [Window, ...Window[]] {
  const length = hours * 3_600_000
  const before: Window[] = []
  for (let k = 1; k <= SCORECARD_HISTORY_WINDOWS; k++) {
    const to = new Date(current.to.getTime() - k * length)
    if (epoch !== null && to <= epoch) break
    before.push({ from: countedFrom(new Date(to.getTime() - length), epoch), to })
  }
  return [current, ...before]
}

export interface HeadsAndChecks {
  /** per head commit: from its first run's start to its last run's finish */
  heads: number
  headP50Minutes: number | null
  headP90Minutes: number | null
  /** reruns (attempts above 1) of the counted runs that ended in the window */
  reruns: number
  /** lead checks: one run of a check, however many steps it has */
  checkRuns: number
  checkP50Ms: number | null
  checkP90Ms: number | null
}

export const NO_HEADS_OR_CHECKS: HeadsAndChecks = {
  heads: 0,
  headP50Minutes: null,
  headP90Minutes: null,
  reruns: 0,
  checkRuns: 0,
  checkP50Ms: null,
  checkP90Ms: null,
}

const Figure = z.object({
  repo: z.string(),
  n: z.coerce.number().int(),
  p50: z.coerce.number(),
  p90: z.coerce.number(),
})

const Count = z.object({ repo: z.string(), n: z.coerce.number().int() })

/**
 * How long one head's CI and one check take, per repo, in one window. Both are read from rows the CI ledger and the
 * slot runner already write, and each counts in the window it ended in.
 *
 * A head (`ci_runs.head_sha`) spans its runs' first attempts (attempt 1, as the ledger stored it): from the first counted start to
 * the last counted finish (`counted`: the runs every CI figure counts). A run whose attempt 1 is not stored is not in its head,
 * so a rerun never times one. A rerun (an attempt above 1) is not in the head's time: it is `reruns`, counted in the window
 * it ended in. Left out: scheduled and hand-started runs (they run an old head again, hours or days later); a
 * head with a cancelled run (not all of its runs finished: what is left is often a side workflow of seconds); and a head
 * whose workflow only stood in for another head's green run. The ledger holds finished runs only, so a head with a run
 * still going reads short until that run ends.
 *
 * A check is the consecutive steps of one directory on one head revision, each asked for (its end less its run and its
 * wait for a slot; `step_costs.at` is the step's end) less than `CHECK_GAP` after the steps before it ended. It spans
 * the first step's wait to the last step's end. A step with no directory or no revision belongs to none.
 *
 * `until` is the asked window's end: an earlier window reads up to it too, so a head or a check that went on after that
 * window counts once, in the window it ended in.
 */
export async function readHeadsAndChecks(
  tx: SQL,
  window: Window,
  options: { until: Date; counted: string; floor: Date | null },
): Promise<Map<string, HeadsAndChecks>> {
  const { until, counted, floor } = options
  const since = floor ?? new Date(0)
  const stepsSince = countedFrom(new Date(window.from.getTime() - CHECK_LOOKBACK_MS), floor)
  const heads: unknown[] = await tx`
      WITH heads AS (
        SELECT repo, min(started_at) FILTER (WHERE ${tx.unsafe(counted)}) AS s,
          max(finished_at) FILTER (WHERE ${tx.unsafe(counted)}) AS e
        FROM factory.ci_runs
        WHERE event NOT IN ('schedule', 'workflow_dispatch') AND finished_at >= ${since} AND finished_at < ${until}
          AND run_attempt = 1
        GROUP BY repo, head_sha
        HAVING NOT bool_or(conclusion = 'cancelled')
          AND coalesce(array_agg(workflow) FILTER (WHERE coalesce(stood_in, false)), '{}')
            <@ coalesce(array_agg(workflow) FILTER (WHERE ${tx.unsafe(counted)}), '{}'))
      SELECT repo, count(*) AS n,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e - s) / 60)::float8 AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM e - s) / 60)::float8 AS p90
      FROM heads WHERE e >= ${window.from} AND e < ${window.to} GROUP BY repo`
  const reruns: unknown[] = await tx`
      SELECT repo, count(*) AS n FROM factory.ci_runs
      WHERE run_attempt > 1 AND event NOT IN ('schedule', 'workflow_dispatch') AND finished_at >= ${since} AND finished_at < ${until}
        AND finished_at >= ${window.from} AND finished_at < ${window.to} AND ${tx.unsafe(counted)}
      GROUP BY repo`
  const checks: unknown[] = await tx`
      WITH steps AS (
        SELECT ${tx.unsafe(REPO_OF_STEP)} AS repo, cwd, vcs_ref_head_revision AS rev, id, at AS done,
          at - (duration_ms + wait_ms) * interval '1 millisecond' AS asked
        FROM factory.step_costs
        WHERE repo IS NOT NULL AND cwd IS NOT NULL AND vcs_ref_head_revision IS NOT NULL
          AND at >= ${stepsSince} AND at < ${until}),
      marked AS (
        SELECT *, CASE WHEN asked - max(done) OVER (PARTITION BY repo, cwd, rev ORDER BY asked, id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) < ${CHECK_GAP}::interval THEN 0 ELSE 1 END AS opens
        FROM steps),
      numbered AS (
        SELECT *, sum(opens) OVER (PARTITION BY repo, cwd, rev ORDER BY asked, id) AS check_no FROM marked),
      checks AS (
        SELECT repo, min(asked) AS s, max(done) AS e FROM numbered GROUP BY repo, cwd, rev, check_no)
      SELECT repo, count(*) AS n,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM e - s) * 1000)::float8 AS p50,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM e - s) * 1000)::float8 AS p90
      FROM checks WHERE e >= ${window.from} AND e < ${window.to} GROUP BY repo`

  const byRepo = new Map<string, HeadsAndChecks>()
  const of = (repo: string) => byRepo.get(repo) ?? NO_HEADS_OR_CHECKS
  for (const raw of heads) {
    const row = Figure.parse(raw)
    byRepo.set(row.repo, { ...of(row.repo), heads: row.n, headP50Minutes: row.p50, headP90Minutes: row.p90 })
  }
  for (const raw of reruns) {
    const row = Count.parse(raw)
    byRepo.set(row.repo, { ...of(row.repo), reruns: row.n })
  }
  for (const raw of checks) {
    const row = Figure.parse(raw)
    byRepo.set(row.repo, { ...of(row.repo), checkRuns: row.n, checkP50Ms: row.p50, checkP90Ms: row.p90 })
  }
  return byRepo
}
