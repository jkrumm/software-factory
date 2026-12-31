import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { TEST_FAILURE_NAMED, TEST_FAILURE_RUNS, TestFailuresModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { STORED_AS, storeAs, type StoredAs } from '../support/stored-results.ts'
import { readTestFailures } from '../../src/read/test-failures.ts'

let db: TestCluster
let sql: SQL
let stored: StoredAs
const NOW = new Date('2026-11-07T12:00:00Z')

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
afterAll(() => db.stop())

type Status = 'pass' | 'fail' | 'skip' | 'flaky'

async function seed() {
  for (const [name, repo] of [
    ['app', '/src/app'],
    ['app~1a2b3c4d', '/elsewhere/app'],
    ['other', '/src/other'],
    ['big', '/src/big'],
    ['many', '/src/many'],
  ] as const)
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES (${name}, ${repo}, 'defaults', '{}')`
  const results = (n: number, status: Status) =>
    Array.from({ length: n }, (_, i): [string, Status] => [`case ${i}`, status])
  await run('2026-11-07T09:00:00Z', '/src/app', 1, [
    ['ok', 'pass'],
    ['broke', 'fail'],
  ])
  // green with a retried test, red without JUnit, green and clean, another repo's red, a red before the window
  await run('2026-11-07T10:00:00Z', '/src/app', 0, [['wobbly', 'flaky']])
  await run('2026-11-07T11:00:00Z', '/src/app', 2, [])
  await run('2026-11-07T11:10:00Z', '/src/app', 0, [['ok', 'pass']])
  await run('2026-11-07T11:20:00Z', '/src/other', 1, [['theirs', 'fail']])
  await run('2026-11-05T09:00:00Z', '/src/app', 1, [['old', 'fail']])
  await run('2026-11-07T11:25:00Z', '/elsewhere/app', 1, [['second', 'fail']])
  await run('2026-11-07T11:30:00Z', '/src/big', 1, results(TEST_FAILURE_NAMED + 3, 'fail'))
}

async function run(at: string, repo: string, exit: number, tests: [name: string, status: Status][]) {
  const [row] = await sql`
    INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, vcs_ref_head_revision, dirty, branch, test_results)
    VALUES (${new Date(at)}, 'app check', ${repo}, 1000, 0, ${exit}, 'c1', true, 'factory/1-1', ${tests.length})
    RETURNING id`
  await storeAs(
    sql,
    stored,
    { id: Number(row.id), at: new Date(at), repo, commit: 'c1', dirty: true },
    tests.map(([name, status]) => ({ suite: 'suite', name, status, durationMs: 5, file: 'a.test.ts' })),
  )
}

async function ciRun(run: {
  id: number
  attempt: number
  branch: string
  at: string
  conclusion?: 'success' | 'failure'
  read?: boolean
  unread?: string
  tests?: string[]
}) {
  const at = new Date(run.at)
  await sql`
    INSERT INTO factory.ci_runs (repo, run_id, run_attempt, workflow, event, head_branch, head_sha, queued_at, started_at,
      finished_at, conclusion, tests_read_at, tests_unread)
    VALUES ('app', ${run.id}, ${run.attempt}, 'ci', 'pull_request', ${run.branch}, 'c1', ${at}, ${at}, ${at},
      ${run.conclusion ?? 'failure'}, ${run.read === false || run.conclusion === 'success' ? null : at}, ${run.unread ?? null})`
  for (const name of run.tests ?? [])
    await sql`INSERT INTO factory.ci_failed_tests (repo, run_id, run_attempt, job, file, name)
      VALUES ('app', ${run.id}, ${run.attempt}, 'unit', 'queue.test.ts', ${name})`
}

describe.each([...STORED_AS])('readTestFailures, results stored as %s', (form) => {
  beforeAll(async () => {
    stored = form
    await resetMigrated(sql)
    await seed()
  })

  test("one repo's red and flaky runs, newest first, with the tests that failed", async () => {
    const model = TestFailuresModel.parse(await readTestFailures(sql, { now: NOW, repo: 'app', hours: 24 }))
    expect(model.totalRuns).toBe(3)
    expect(model.runs.map((r) => [r.exitCode, r.results, r.tests.map((t) => `${t.status} ${t.name}`)])).toEqual([
      [2, 0, []],
      [0, 1, ['flaky wobbly']],
      [1, 2, ['fail broke']],
    ])
    expect(model.runs[2]).toMatchObject({
      step: 'app check',
      commit: 'c1',
      dirty: true,
      branch: 'factory/1-1',
      host: 'mini',
      omitted: 0,
      tests: [{ suite: 'suite', file: 'a.test.ts', attempts: 1 }],
    })
  })

  test('names a capped number of tests and counts the rest', async () => {
    const model = await readTestFailures(sql, { now: NOW, repo: 'big', hours: 24 })
    expect(model.runs[0]?.tests).toHaveLength(TEST_FAILURE_NAMED)
    expect(model.runs[0]?.omitted).toBe(3)
  })

  test('counts every run of the window by step and by host, past the listed ones', async () => {
    await sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, host)
      SELECT ${new Date('2026-11-07T11:40:00Z')}, CASE WHEN i <= 2 THEN 'app lint' ELSE 'app unit' END, '/src/many', 1000, 0, 1,
        CASE WHEN i <= 3 THEN 'vps' END
      FROM generate_series(1, ${TEST_FAILURE_RUNS + 5}::int) i`
    const model = TestFailuresModel.parse(await readTestFailures(sql, { now: NOW, repo: 'many', hours: 24 }))
    expect(model.runs).toHaveLength(TEST_FAILURE_RUNS)
    expect(model.totalRuns).toBe(TEST_FAILURE_RUNS + 5)
    expect(model.byStep).toEqual([
      { step: 'app unit', runs: TEST_FAILURE_RUNS + 3 },
      { step: 'app lint', runs: 2 },
    ])
    expect(model.byHost).toEqual([
      { host: 'mini', runs: TEST_FAILURE_RUNS + 2 },
      { host: 'vps', runs: 3 },
    ])
  })

  test('counts each test by runs and branches, past the listed runs, and narrows to the words asked for', async () => {
    const flood = TEST_FAILURE_RUNS + 2
    const at = new Date('2026-11-07T11:50:00Z')
    const runs: { id: string }[] = await sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, branch, test_results)
      SELECT ${at}, 'app unit', '/src/flood', 1000, 0, 1, 'factory/' || (i % 3), 1
      FROM generate_series(1, ${flood}::int) i
      RETURNING id`
    const drains = {
      suite: 'Queue',
      name: 'drains in order',
      status: 'fail',
      durationMs: 5,
      file: 'queue.test.ts',
    } as const
    for (const { id } of runs)
      await storeAs(sql, stored, { id: Number(id), at, repo: '/src/flood', commit: null, dirty: null }, [drains])
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('flood', '/src/flood', 'defaults', '{}')`
    // older than every run of the flood, so none of the newest
    await run('2026-11-07T06:00:00Z', '/src/flood', 0, [
      ['holds the lock', 'flaky'],
      ['ok', 'pass'],
    ])

    const all = TestFailuresModel.parse(await readTestFailures(sql, { now: NOW, repo: 'flood', hours: 24 }))
    expect(all).toMatchObject({ test: null, totalRuns: flood + 1, totalTests: 2 })
    expect(all.byTest.map((t) => [t.name, t.runs, t.branches, t.failedRuns, t.failedBranches])).toEqual([
      ['drains in order', flood, 3, flood, 3],
      ['holds the lock', 1, 1, 0, 0],
    ])

    const one = TestFailuresModel.parse(
      await readTestFailures(sql, { now: NOW, repo: 'flood', hours: 24, test: 'LOCK  a.test' }),
    )
    expect(one).toMatchObject({ test: 'LOCK  a.test', totalRuns: 1, totalTests: 1 })
    expect(one.byStep).toEqual([{ step: 'app check', runs: 1 }])
    expect(one.runs.map((r) => [r.results, r.omitted, r.tests.map((t) => t.name)])).toEqual([
      [2, 0, ['holds the lock']],
    ])
  })

  test('names the tests red in CI, with their branches, the green reruns and the open Issue about one', async () => {
    const flaps = 'Queue > drains in order after a restart'
    await ciRun({ id: 1, attempt: 1, branch: 'factory/1-1', at: '2026-11-07T08:00:00Z', tests: [flaps, 'short'] })
    await ciRun({ id: 1, attempt: 2, branch: 'factory/1-1', at: '2026-11-07T08:30:00Z', conclusion: 'success' })
    await ciRun({ id: 2, attempt: 1, branch: 'factory/2-1', at: '2026-11-07T09:00:00Z', tests: [flaps] })
    await ciRun({ id: 3, attempt: 1, branch: 'factory/2-1', at: '2026-11-07T10:00:00Z', unread: 'no test named' })
    await ciRun({ id: 4, attempt: 1, branch: 'factory/3-1', at: '2026-11-07T11:00:00Z', read: false })
    await ciRun({ id: 5, attempt: 1, branch: 'factory/4-1', at: '2026-11-05T11:00:00Z', tests: [flaps] })
    const title = 'Red on master: drains in order after a restart, and short'
    for (const [id, repo, state] of [
      ['issue_7', 'app', 'closed'],
      ['issue_8', 'other', 'queued'],
      ['issue_12', 'app', 'queued'],
      ['issue_9', 'app', 'working'],
    ])
      await sql`INSERT INTO factory.issues (id, repo, state, outcome, version, title)
        VALUES (${id}, ${repo}, ${state}, ${state === 'closed' ? 'done' : null}, 1, ${title})`

    const { ci, totalRuns } = TestFailuresModel.parse(await readTestFailures(sql, { now: NOW, repo: 'app', hours: 24 }))
    expect(totalRuns).toBe(3)
    expect(ci).toMatchObject({ readUntil: '2026-11-07T10:00:00.000Z', unread: 2 })
    expect(ci.tests).toEqual([
      {
        file: 'queue.test.ts',
        name: flaps,
        runs: 2,
        branches: 2,
        on: ['factory/2-1', 'factory/1-1'],
        since: '2026-11-07T08:00:00.000Z',
        last: '2026-11-07T09:00:00.000Z',
        greenOnRerun: 1,
        issue: 'issue_9',
      },
      expect.objectContaining({ name: 'short', branches: 1, greenOnRerun: 1, issue: null }),
    ])

    const one = await readTestFailures(sql, { now: NOW, repo: 'app', hours: 24, test: 'RESTART queue' })
    expect(one.ci.tests.map((t) => t.name)).toEqual([flaps])
    // the ledger keys a second directory of a name by its path
    await sql`UPDATE factory.ci_runs SET repo = '/elsewhere/app' WHERE run_id = 3`
    expect((await readTestFailures(sql, { now: NOW, repo: 'app~1a2b3c4d', hours: 24 })).ci.unread).toBe(1)
    expect((await readTestFailures(sql, { now: NOW, repo: 'other', hours: 24 })).ci).toEqual({
      readUntil: null,
      unread: 0,
      tests: [],
    })
  })

  test('a second directory of a name is read by its own project name', async () => {
    const model = await readTestFailures(sql, { now: NOW, repo: 'app~1a2b3c4d', hours: 24 })
    expect(model.runs.map((r) => r.tests.map((t) => t.name))).toEqual([['second']])
  })

  test('an unknown repo has no run', async () => {
    expect(await readTestFailures(sql, { now: NOW, repo: 'nope', hours: 24 })).toMatchObject({
      totalRuns: 0,
      byStep: [],
      byHost: [],
      totalTests: 0,
      byTest: [],
      runs: [],
    })
  })
})
