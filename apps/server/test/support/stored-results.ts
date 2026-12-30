import type { SQL } from 'bun'
import { storeTestResults, type TestRun } from '../../src/adapters/postgres/test-results.ts'
import type { TestResultRow } from '../../src/domains/capacity/ports.ts'

/** How a fixture's results are stored: a row each (before migration 1262), as today, or one run so and the next so. */
export const STORED_AS = ['rows', 'lists', 'mixed'] as const
export type StoredAs = (typeof STORED_AS)[number]

/** Stores a run's results in that form; its `step_costs` row, with their number, is the caller's. */
export async function storeAs(sql: SQL, form: StoredAs, run: TestRun, tests: readonly TestResultRow[]): Promise<void> {
  if (form === 'lists' || (form === 'mixed' && run.id % 2 === 0)) return storeTestResults(sql, run, tests)
  for (const t of tests)
    await sql`
      INSERT INTO factory.test_results (step_cost_id, at, repo, vcs_ref_head_revision, dirty, test_suite_name, test_case_name,
        test_case_result_status, duration_ms, test_case_file, attempts)
      VALUES (${run.id}, ${run.at}, ${run.repo}, ${run.commit}, ${run.dirty}, ${t.suite}, ${t.name}, ${t.status}, ${t.durationMs},
        ${t.file ?? null}, ${t.attempts ?? 1})`
}
