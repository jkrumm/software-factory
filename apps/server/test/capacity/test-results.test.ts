import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { pruneTestResults, storeTestResults } from '../../src/adapters/postgres/test-results.ts'
import type { TestResultRow } from '../../src/domains/capacity/ports.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { storeAs } from '../support/stored-results.ts'

let db: TestCluster
let sql: SQL
beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
afterAll(() => db.stop())
beforeEach(() => resetMigrated(sql))

const at = (day: string, time = '12:00'): Date => new Date(`2026-11-${day}T${time}:00Z`)
const pass = (name: string, more: Partial<TestResultRow> = {}): TestResultRow => ({
  suite: 's',
  name,
  status: 'pass',
  durationMs: 5,
  ...more,
})

async function runAt(when: Date) {
  const [row] = await sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
    VALUES (${when}, 'app check', 'app', 1000, 0, 0) RETURNING id`
  return { id: Number(row.id), at: when, repo: 'app', commit: 'c1', dirty: false }
}
const store = async (when: Date, tests: TestResultRow[]) => storeTestResults(sql, await runAt(when), tests)

const cases = async () =>
  (await sql`SELECT test_case_name AS name, last_seen::text AS seen FROM factory.test_cases ORDER BY 1, 2 DESC`).map(
    (r: { name: string; seen: string }) => [r.name, r.seen],
  )
const lists = async () =>
  (
    await sql`SELECT array(SELECT test_case_name FROM factory.test_cases c WHERE c.id = ANY(p.passed) ORDER BY 1)::text AS names,
      cardinality(p.passed) AS n FROM factory.test_passes p ORDER BY at`
  ).map((r: { names: string; n: number }) => [r.names, r.n])

test('a pass at the first try is an id in the list, once; anything else keeps its row', async () => {
  await store(at('07'), [
    pass('a'),
    pass('a'),
    pass('b', { attempts: 2 }),
    pass('c', { status: 'skip' }),
    pass('d', { status: 'fail' }),
  ])
  expect(await lists()).toEqual([['{a}', 1]])
  const rows = await sql`SELECT test_case_name AS name, attempts FROM factory.test_notable ORDER BY id`
  expect([...rows]).toEqual([
    { name: 'b', attempts: 2 },
    { name: 'c', attempts: 1 },
    { name: 'd', attempts: 1 },
  ])
})

test('a case is one entry over runs, a file apart is another, and its day is the newest', async () => {
  await store(at('07'), [pass('a'), pass('a', { file: 'x.ts' })])
  await store(at('08'), [pass('a')])
  await store(at('06'), [pass('a')])
  expect(await cases()).toEqual([
    ['a', '2026-11-08'],
    ['a', '2026-11-07'],
  ])
})

test('a second run of the day writes no case', async () => {
  await store(at('07', '08:00'), [pass('a')])
  const [before] = await sql`SELECT xmin::text, xmax::text FROM factory.test_cases`
  await store(at('07', '09:00'), [pass('a')])
  const [after] = await sql`SELECT xmin::text, xmax::text FROM factory.test_cases`
  expect(after).toEqual(before)
})

test('runs recorded side by side share the cases', async () => {
  await store(at('06'), [pass('a'), pass('b')])
  const runs = await Promise.all([at('07'), at('07'), at('07'), at('07')].map(runAt))
  await Promise.all(
    runs.map((run, i) =>
      sql.begin((tx) =>
        storeTestResults(
          tx,
          run,
          i % 2 ? ['a', 'b', 'c', 'd'].map((n) => pass(n)) : ['d', 'c', 'b', 'a'].map((n) => pass(n)),
        ),
      ),
    ),
  )
  expect((await cases()).map(([name]: string[]) => name)).toEqual(['a', 'b', 'c', 'd'])
  expect((await lists()).slice(1)).toEqual(Array.from({ length: 4 }, () => ['{a,b,c,d}', 4]))
})

test('the prune drops old lists and rows; a case goes only when no list can name it', async () => {
  await store(at('01'), [pass('gone'), pass('red', { status: 'fail' })])
  await store(at('04', '23:00'), [pass('spare')])
  await store(at('05', '13:00'), [pass('listed')])
  await pruneTestResults(sql, at('05'))
  expect(await lists()).toEqual([['{listed}', 1]])
  expect(await sql`SELECT 1 FROM factory.test_notable`).toHaveLength(0)
  expect((await cases()).map(([name]: string[]) => name)).toEqual(['listed', 'spare'])
})

test('results go with their step cost', async () => {
  await store(at('07'), [pass('a'), pass('b', { status: 'fail' })])
  await sql`DELETE FROM factory.step_costs`
  expect(await lists()).toEqual([])
  expect(await sql`SELECT 1 FROM factory.test_notable`).toHaveLength(0)
})

test('test_results is truncated once, when its last row is gone', async () => {
  const file = async () => {
    const [row] =
      await sql`SELECT pg_relation_filenode('factory.test_results') AS node, pg_relation_size('factory.test_results')::int AS size`
    return row as { node: number; size: number }
  }
  await storeAs(sql, 'rows', await runAt(at('01')), [pass('a')])
  await storeAs(sql, 'rows', await runAt(at('07')), [pass('a')])
  const full = await file()
  await pruneTestResults(sql, at('05'))
  expect(await file()).toEqual(full)
  await pruneTestResults(sql, at('08'))
  const empty = await file()
  expect(empty.size).toBe(0)
  expect(empty.node).not.toBe(full.node)
  await pruneTestResults(sql, at('08'))
  expect(await file()).toEqual(empty)
})
