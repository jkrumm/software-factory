import type { SQL } from 'bun'
import * as z from 'zod'
import type { TestResultRow } from '../../domains/capacity/ports.ts'

/** The run a list of results belongs to: its `step_costs` row and what that row says of it. */
export interface TestRun {
  id: number
  at: Date
  repo: string | null
  commit: string | null
  dirty: boolean | null
}

/** Days a case stays in the dictionary past the oldest list kept: `last_seen` is a day, a list has a time. */
const CASE_SPARE_DAYS = 2

const EmptiedRow = z.object({ emptied: z.boolean() })

const passedAtOnce = (t: TestResultRow): boolean => t.status === 'pass' && (t.attempts ?? 1) === 1

/**
 * Stores what a run's tests did: a pass at the first try as an id in the run's list, every other result as a row
 * (`migrations/1262_test_pass_lists.sql`). How many there were is `step_costs.test_results`, the caller's.
 */
export async function storeTestResults(tx: SQL, run: TestRun, tests: readonly TestResultRow[]): Promise<void> {
  await storeRows(
    tx,
    run,
    tests.filter((t) => !passedAtOnce(t)),
  )
  await storePasses(tx, run, tests.filter(passedAtOnce))
}

/** One statement for the whole list: the arrays are unnested into rows. */
async function storeRows(tx: SQL, run: TestRun, tests: readonly TestResultRow[]): Promise<void> {
  if (tests.length === 0) return
  const texts = (of: (t: TestResultRow) => string) => tx.array(tests.map(of), 'TEXT')
  const integers = (of: (t: TestResultRow) => number) => tx.array(tests.map(of), 'INTEGER')
  await tx`
    INSERT INTO factory.test_notable (step_cost_id, at, repo, vcs_ref_head_revision, dirty, test_suite_name,
       test_case_name, test_case_result_status, duration_ms, test_case_file, attempts)
    SELECT ${run.id}::bigint, ${run.at}::timestamptz, ${run.repo}::text, ${run.commit}::text, ${run.dirty}::boolean,
           u.suite, u.name, u.status, u.duration, NULLIF(u.file, ''), u.attempts
    FROM unnest(${texts((t) => t.suite)}, ${texts((t) => t.name)}, ${texts((t) => t.status)},
      ${integers((t) => t.durationMs)}, ${texts((t) => t.file ?? '')}, ${integers((t) => t.attempts ?? 1)}
    ) AS u(suite, name, status, duration, file, attempts)`
}

/**
 * Three statements, so each sees what the one before waited for: the known cases not seen this day are dated (a case the
 * prune is deleting is waited for, then missing), the missing ones added, and the list written from the dictionary. Runs
 * recorded side by side lock the cases in one order.
 */
async function storePasses(tx: SQL, run: TestRun, tests: readonly TestResultRow[]): Promise<void> {
  if (tests.length === 0) return
  const texts = (of: (t: TestResultRow) => string) => tx.array(tests.map(of), 'TEXT')
  const given = tx`(
    SELECT DISTINCT ON (key) key, suite, name, file FROM (
      SELECT factory.test_case_key(${run.repo}::text, u.file, u.suite, u.name) AS key, u.suite, u.name,
        NULLIF(u.file, '') AS file
      FROM unnest(${texts((t) => t.suite)}, ${texts((t) => t.name)}, ${texts((t) => t.file ?? '')}) AS u(suite, name, file)
    ) k ORDER BY key) g`
  const day = tx`(${run.at}::timestamptz AT TIME ZONE 'UTC')::date`
  await tx`
    UPDATE factory.test_cases SET last_seen = ${day} WHERE id IN (
      SELECT c.id FROM ${given} JOIN factory.test_cases c USING (key)
      WHERE c.last_seen < ${day} ORDER BY c.id FOR UPDATE OF c)`
  await tx`
    INSERT INTO factory.test_cases (key, repo, test_case_file, test_suite_name, test_case_name, last_seen)
    SELECT g.key, ${run.repo}::text, g.file, g.suite, g.name, ${day} FROM ${given}
    WHERE NOT EXISTS (SELECT 1 FROM factory.test_cases c WHERE c.key = g.key)
    ORDER BY g.key
    ON CONFLICT (key) DO UPDATE SET last_seen = greatest(test_cases.last_seen, EXCLUDED.last_seen)`
  await tx`
    INSERT INTO factory.test_passes (step_cost_id, at, vcs_ref_head_revision, dirty, passed)
    SELECT ${run.id}::bigint, ${run.at}::timestamptz, ${run.commit}::text, ${run.dirty}::boolean, array_agg(c.id ORDER BY c.id)
    FROM ${given} JOIN factory.test_cases c USING (key)`
}

/**
 * Drops the results older than `before`, and the cases no list kept can name; how many rows. It runs every minute and
 * opens no list: a case is as old as its `last_seen`. `test_results` gets no new row, so once its last one is gone it is
 * truncated, which gives back the pages a DELETE leaves; an empty file is never truncated again.
 */
export async function pruneTestResults(tx: SQL, before: Date): Promise<number> {
  const old: unknown[] = await tx`DELETE FROM factory.test_results WHERE at < ${before} RETURNING id`
  const rows: unknown[] = await tx`DELETE FROM factory.test_notable WHERE at < ${before} RETURNING id`
  const lists: unknown[] = await tx`DELETE FROM factory.test_passes WHERE at < ${before} RETURNING step_cost_id`
  // a case a run is dating at this moment is left to it
  const cases: unknown[] = await tx`
    DELETE FROM factory.test_cases WHERE id IN (
      SELECT id FROM factory.test_cases
      WHERE last_seen < (${before}::timestamptz AT TIME ZONE 'UTC')::date - ${CASE_SPARE_DAYS}::int
      FOR UPDATE SKIP LOCKED)
    RETURNING id`
  // max(at) reads the index from its newest end: a plain EXISTS would walk the deleted rows at the front of the file
  const [left] = await tx`
    SELECT pg_relation_size('factory.test_results') > 0 AND (SELECT max(at) FROM factory.test_results) IS NULL AS emptied`
  if (EmptiedRow.parse(left).emptied) await tx`TRUNCATE factory.test_results`
  return old.length + rows.length + lists.length + cases.length
}
