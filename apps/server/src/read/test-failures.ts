import {
  TEST_FAILURE_BRANCHES,
  TEST_FAILURE_ISSUE_PART,
  TEST_FAILURE_NAMED,
  TEST_FAILURE_RUNS,
  type TestFailuresModel,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { repoTextOf } from '../kernel/project-of.ts'
import { MINI } from '../kernel/step-hosts.ts'
import { boundedRead } from './bounded.ts'

const TIMEOUT_MS = 5_000

/** A run of `factory.step_costs s` that did not pass cleanly: it exited non-zero, or a test of it failed or was flaky. */
const BAD_RUN = `(s.exit_code <> 0 OR EXISTS (SELECT 1 FROM factory.test_result_rows t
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

const TotalRow = z.object({ step: z.string().nullable(), host: z.string().nullable(), runs: z.coerce.number().int() })

const TestRow = z.object({
  suite: z.string(),
  name: z.string(),
  file: z.string().nullable(),
  runs: z.coerce.number().int(),
  branches: z.coerce.number().int(),
  failedRuns: z.coerce.number().int(),
  failedBranches: z.coerce.number().int(),
  tests: z.coerce.number().int(),
})

const Row = z.object({
  id: z.coerce.number(),
  at: z.date(),
  name: z.string(),
  exit_code: z.number().nullable(),
  vcs_ref_head_revision: z.string().nullable(),
  dirty: z.boolean().nullable(),
  branch: z.string().nullable(),
  host: z.string().nullable(),
  results: z.coerce.number(),
  bad: z.coerce.number(),
  status: z.enum(['fail', 'flaky']).nullable(),
  test_suite_name: z.string().nullable(),
  test_case_name: z.string().nullable(),
  test_case_file: z.string().nullable(),
  attempts: z.number().nullable(),
})

const ProjectRow = z.object({ name: z.string(), repo: z.string() })

const CiReadRow = z.object({ readUntil: z.date().nullable(), unread: z.coerce.number().int() })

const CiTestRow = z.object({
  file: z.string(),
  name: z.string(),
  runs: z.coerce.number().int(),
  branches: z.coerce.number().int(),
  /** one entry per failed job's run, newest first: a branch stands as often as it was red */
  on: z.array(z.string().nullable()),
  since: z.date(),
  last: z.date(),
  greenOnRerun: z.coerce.number().int(),
  issue: z.string().nullable(),
})

/** The `ci` part of the answer: the tests the red CI runs of one repo failed on between `from` and `to`. */
async function readCiReds(
  tx: SQL,
  { project, from, to, test }: { project: string; from: Date; to: Date; test: string | undefined },
): Promise<TestFailuresModel['ci']> {
  // the CI ledger and the Issues key a second directory of a name by its path, not by its project name
  const found: unknown[] = await tx`SELECT name, repo FROM factory.planning_projects WHERE name = ${project}`
  const repo = found[0] === undefined ? project : repoTextOf(ProjectRow.parse(found[0]))
  const read: unknown[] = await tx`
    SELECT
      (SELECT max(finished_at) FROM factory.ci_runs
        WHERE repo = ${repo} AND conclusion = 'failure' AND tests_read_at IS NOT NULL) AS "readUntil",
      (SELECT count(*) FROM factory.ci_runs
        WHERE repo = ${repo} AND conclusion = 'failure' AND finished_at >= ${from} AND finished_at < ${to}
          AND (tests_read_at IS NULL OR tests_unread IS NOT NULL)) AS unread`
  const tests: unknown[] = await tx`
    WITH red AS (
      SELECT r.repo, r.run_id, r.run_attempt, r.head_branch, r.finished_at,
        EXISTS (SELECT 1 FROM factory.ci_runs later WHERE later.repo = r.repo AND later.run_id = r.run_id
          AND later.run_attempt > r.run_attempt AND later.conclusion = 'success') AS rerun
      FROM factory.ci_runs r
      WHERE r.repo = ${repo} AND r.conclusion = 'failure' AND r.finished_at >= ${from} AND r.finished_at < ${to}),
    named AS (
      SELECT f.file, f.name, count(DISTINCT red.run_id) AS runs, count(DISTINCT red.head_branch) AS branches,
        array_agg(red.head_branch ORDER BY red.finished_at DESC, red.head_branch) AS "on",
        min(red.finished_at) AS since, max(red.finished_at) AS last,
        count(DISTINCT red.run_id) FILTER (WHERE red.rerun) AS "greenOnRerun",
        regexp_replace(f.name, '^.*\\s[›>]\\s', '') AS part
      FROM red
      JOIN factory.ci_failed_tests f USING (repo, run_id, run_attempt)
      WHERE NOT EXISTS (SELECT 1 FROM regexp_split_to_table(lower(${test ?? ''}), '\\s+') w
        WHERE position(w IN lower(concat_ws(' ', f.name, f.file))) = 0)
      GROUP BY f.file, f.name
      ORDER BY branches DESC, runs DESC, last DESC, f.file, f.name LIMIT ${TEST_FAILURE_NAMED})
    SELECT named.*, i.id AS issue
    FROM named
    LEFT JOIN LATERAL (
      SELECT i.id FROM factory.issues i
      WHERE i.repo = ${repo} AND i.state <> 'closed' AND char_length(named.part) >= ${TEST_FAILURE_ISSUE_PART}
        AND position(lower(named.part) IN lower(i.title)) > 0
      ORDER BY length(i.id), i.id LIMIT 1) i ON true
    ORDER BY named.branches DESC, named.runs DESC, named.last DESC, named.file, named.name`
  const { readUntil, unread } = CiReadRow.parse(read[0])
  return {
    readUntil: readUntil?.toISOString() ?? null,
    unread,
    tests: z
      .array(CiTestRow)
      .parse(tests)
      .map((row) => ({
        file: row.file,
        name: row.name,
        runs: row.runs,
        branches: row.branches,
        on: [...new Set(row.on.filter((branch) => branch !== null))].slice(0, TEST_FAILURE_BRANCHES),
        since: row.since.toISOString(),
        last: row.last.toISOString(),
        greenOnRerun: row.greenOnRerun,
        issue: row.issue,
      })),
  }
}

/**
 * The red runs and the failed and flaky tests of one repo's slot steps: the newest runs and their tests in one statement,
 * so the two agree, then the counts by step, host and test over every run of the window. `totalRuns` is the sum by step;
 * the counts are read last, so they hold a run recorded between the statements and never miss a listed one.
 */
export async function readTestFailures(
  sql: SQL,
  options: { now: Date; repo: string; hours: number; test?: string },
): Promise<TestFailuresModel> {
  const { now, repo, hours, test } = options
  const from = new Date(now.getTime() - hours * 3_600_000)
  type Found = [unknown[], unknown[], unknown[], TestFailuresModel['ci']]
  const [found, counted, tested, ci]: Found = await boundedRead(sql, TIMEOUT_MS, async (tx): Promise<Found> => {
    // a failed or flaky result of `t` with every word of `test`; no words match each one
    const hit = tx`t.test_case_result_status IN ('fail', 'flaky') AND NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(lower(${test ?? ''}), '\\s+') w
      WHERE position(w IN lower(concat_ws(' ', t.test_suite_name, t.test_case_name, t.test_case_file))) = 0)`
    const wanted =
      test === undefined
        ? tx.unsafe(BAD_RUN)
        : tx`EXISTS (SELECT 1 FROM factory.test_result_rows t WHERE t.step_cost_id = s.id AND ${hit})`
    // the project's name, not the directory's: a second directory of a name goes by <name>~<hash>
    const steps = tx`
      FROM factory.step_costs s
      JOIN factory.planning_projects p ON p.repo = s.repo AND p.name = ${repo}`
    const matching = tx`${steps} WHERE s.at >= ${from} AND ${wanted}`
    const listed: unknown[] = await tx`
      WITH runs AS (
        SELECT s.id, s.at, s.name, s.exit_code, s.vcs_ref_head_revision, s.dirty, s.branch, s.host,
          s.test_results AS results
        ${matching}
        ORDER BY s.at DESC, s.id DESC LIMIT ${TEST_FAILURE_RUNS})
      SELECT runs.*, n.bad, t.status, t.test_suite_name, t.test_case_name, t.test_case_file, t.attempts
      FROM runs
      CROSS JOIN LATERAL (
        SELECT count(*) AS bad FROM factory.test_result_rows t WHERE step_cost_id = runs.id AND ${hit}) n
      LEFT JOIN LATERAL (
        SELECT id, test_case_result_status AS status, test_suite_name, test_case_name, test_case_file, attempts
        FROM factory.test_result_rows t
        WHERE step_cost_id = runs.id AND ${hit}
        ORDER BY test_case_result_status, id LIMIT ${TEST_FAILURE_NAMED}) t ON true
      ORDER BY runs.at DESC, runs.id DESC, t.status, t.id`
    // a row of one grouping set leaves the other column null
    const totals: unknown[] = await tx`
      SELECT s.name AS step, COALESCE(s.host, ${MINI}) AS host, count(*) AS runs
      ${matching}
      GROUP BY GROUPING SETS (1, 2)
      ORDER BY 3 DESC, 1, 2`
    const perTest: unknown[] = await tx`
      SELECT t.test_suite_name AS suite, t.test_case_name AS name, t.test_case_file AS file,
        count(DISTINCT s.id) AS runs, count(DISTINCT s.branch) AS branches,
        count(DISTINCT s.id) FILTER (WHERE t.test_case_result_status = 'fail') AS "failedRuns",
        count(DISTINCT s.branch) FILTER (WHERE t.test_case_result_status = 'fail') AS "failedBranches",
        count(*) OVER () AS tests
      ${steps}
      JOIN factory.test_result_rows t ON t.step_cost_id = s.id
      WHERE s.at >= ${from} AND ${hit}
      GROUP BY 1, 2, 3
      ORDER BY branches DESC, runs DESC, 1, 2, 3 LIMIT ${TEST_FAILURE_NAMED}`
    return [listed, totals, perTest, await readCiReds(tx, { project: repo, from, to: now, test })]
  })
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
  const totals = z.array(TotalRow).parse(counted)
  const byStep = totals.flatMap(({ step, runs }) => (step === null ? [] : [{ step, runs }]))
  const byHost = totals.flatMap(({ host, runs }) => (host === null ? [] : [{ host, runs }]))
  const totalRuns = byStep.reduce((sum, row) => sum + row.runs, 0)
  const perTest = z.array(TestRow).parse(tested)
  const byTest = perTest.map(({ suite, name, file, runs, branches, failedRuns, failedBranches }) => ({
    suite,
    name,
    file,
    runs,
    branches,
    failedRuns,
    failedBranches,
  }))
  return {
    at: now.toISOString(),
    repo,
    hours,
    test: test ?? null,
    totalRuns,
    byStep,
    byHost,
    totalTests: perTest[0]?.tests ?? 0,
    byTest,
    runs: [...runs.values()],
    ci,
  }
}
