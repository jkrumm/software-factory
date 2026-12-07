import { TEST_FAILURE_NAMED, TEST_FAILURE_RUNS, type TestFailuresModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { MINI } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'

const TIMEOUT_MS = 5_000

/** A run of `factory.step_costs s` that did not pass cleanly: it exited non-zero, or a test of it failed or was flaky. */
const BAD_RUN = `(s.exit_code <> 0 OR EXISTS (SELECT 1 FROM factory.test_results t
  WHERE t.step_cost_id = s.id AND t.test_case_result_status IN ('fail', 'flaky')))`

const StepRow = z.object({ step: z.string(), red: z.coerce.number().int(), flaky: z.coerce.number().int() })

/** The steps of one repo with the most red or flaky runs of the days before `now`: `red` exited non-zero, `flaky` the rest. */
export async function readRedSteps(
  sql: SQL,
  options: { now: Date; repo: string; days: number; limit: number },
): Promise<z.infer<typeof StepRow>[]> {
  const from = new Date(options.now.getTime() - options.days * 86_400_000)
  const found: unknown[] = await boundedRead(
    sql,
    TIMEOUT_MS,
    (tx) => tx`
      SELECT s.name AS step, count(*) FILTER (WHERE s.exit_code <> 0) AS red,
        count(*) FILTER (WHERE s.exit_code IS NULL OR s.exit_code = 0) AS flaky
      FROM factory.step_costs s
      JOIN factory.planning_projects p ON p.repo = s.repo AND p.name = ${options.repo}
      WHERE s.at >= ${from} AND s.at < ${options.now} AND ${tx.unsafe(BAD_RUN)}
      GROUP BY s.name ORDER BY count(*) DESC, s.name LIMIT ${options.limit}`,
  )
  return z.array(StepRow).parse(found)
}

const Row = z.object({
  id: z.coerce.number(),
  at: z.date(),
  name: z.string(),
  exit_code: z.number().nullable(),
  vcs_ref_head_revision: z.string().nullable(),
  dirty: z.boolean().nullable(),
  branch: z.string().nullable(),
  host: z.string().nullable(),
  total_runs: z.coerce.number(),
  results: z.coerce.number(),
  bad: z.coerce.number(),
  status: z.enum(['fail', 'flaky']).nullable(),
  test_suite_name: z.string().nullable(),
  test_case_name: z.string().nullable(),
  test_case_file: z.string().nullable(),
  attempts: z.number().nullable(),
})

/** The red runs and the failed and flaky tests of one repo's slot steps; one statement, so runs and tests agree. */
export async function readTestFailures(
  sql: SQL,
  options: { now: Date; repo: string; hours: number },
): Promise<TestFailuresModel> {
  const { now, repo, hours } = options
  const from = new Date(now.getTime() - hours * 3_600_000)
  const found: unknown[] = await boundedRead(
    sql,
    TIMEOUT_MS,
    (tx) => tx`
      WITH runs AS (
        SELECT s.id, s.at, s.name, s.exit_code, s.vcs_ref_head_revision, s.dirty, s.branch, s.host,
          count(*) OVER () AS total_runs
        FROM factory.step_costs s
        -- the project's name, not the directory's: a second directory of a name goes by <name>~<hash>
        JOIN factory.planning_projects p ON p.repo = s.repo AND p.name = ${repo}
        WHERE s.at >= ${from} AND ${tx.unsafe(BAD_RUN)}
        ORDER BY s.at DESC, s.id DESC LIMIT ${TEST_FAILURE_RUNS})
      SELECT runs.*, n.results, n.bad, t.status, t.test_suite_name, t.test_case_name, t.test_case_file, t.attempts
      FROM runs
      CROSS JOIN LATERAL (
        SELECT count(*) AS results, count(*) FILTER (WHERE test_case_result_status IN ('fail', 'flaky')) AS bad
        FROM factory.test_results WHERE step_cost_id = runs.id) n
      LEFT JOIN LATERAL (
        SELECT id, test_case_result_status AS status, test_suite_name, test_case_name, test_case_file, attempts
        FROM factory.test_results
        WHERE step_cost_id = runs.id AND test_case_result_status IN ('fail', 'flaky')
        ORDER BY test_case_result_status, id LIMIT ${TEST_FAILURE_NAMED}) t ON true
      ORDER BY runs.at DESC, runs.id DESC, t.status, t.id`,
  )
  const rows = z.array(Row).parse(found)
  const runs = new Map<number, TestFailuresModel['runs'][number]>()
  for (const row of rows) {
    const run = runs.get(row.id) ?? {
      at: row.at.toISOString(),
      step: row.name,
      exitCode: row.exit_code,
      commit: row.vcs_ref_head_revision,
      dirty: row.dirty,
      branch: row.branch,
      host: row.host ?? MINI,
      results: row.results,
      tests: [],
      omitted: Math.max(0, row.bad - TEST_FAILURE_NAMED),
    }
    runs.set(row.id, run)
    if (row.status !== null && row.test_suite_name !== null && row.test_case_name !== null)
      run.tests.push({
        status: row.status,
        suite: row.test_suite_name,
        name: row.test_case_name,
        file: row.test_case_file,
        attempts: row.attempts ?? 1,
      })
  }
  return { at: now.toISOString(), repo, hours, totalRuns: rows[0]?.total_runs ?? 0, runs: [...runs.values()] }
}
