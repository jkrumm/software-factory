import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { STORED_AS, storeAs, type StoredAs } from '../support/stored-results.ts'
import type { SQL } from 'bun'
import { readThroughput } from '../../src/read/throughput.ts'
import { redactThroughput } from '../../src/read/throughput-redact.ts'

/**
 * Test runs per project, failed-run minutes and flaky tests, over seeded `step_costs` and their results in each stored form. A flake is a
 * test with both results at one commit in clean-tree runs; the failed-run minutes are restated in plain SQL over `step_costs`.
 */
let db: TestCluster
let sql: SQL
let stored: StoredAs
const NOW = new Date('2026-11-07T12:00:00Z')
const at = (hhmm: string, day = '11-07'): Date => new Date(`2026-${day}T${hhmm}:00Z`)

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
afterAll(() => db.stop())

type Status = 'pass' | 'fail' | 'skip' | 'flaky'

async function run(input: {
  at: Date
  repo: string | null
  exit: number | null
  ms: number
  commit?: string
  dirty?: boolean
  host?: string | null
  wait?: number
  disagreed?: boolean
  results?: [suite: string, name: string, status: Status][]
}): Promise<void> {
  const [row] = await sql`
    INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, vcs_ref_head_revision, dirty, host, disagreed, test_results)
    VALUES (${input.at}, 'app check', ${input.repo}, ${input.ms}, ${input.wait ?? 0}, ${input.exit}, ${input.commit ?? null}, ${input.dirty ?? null},
      ${input.host ?? null}, ${input.disagreed ?? null}, ${input.results?.length ?? 0})
    RETURNING id`
  const { at, repo, commit = null, dirty = null } = input
  const results = (input.results ?? []).map(([suite, name, status]) => ({ suite, name, status, durationMs: 5 }))
  await storeAs(sql, stored, { id: Number(row.id), at, repo, commit, dirty }, results)
}

async function seed() {
  // commit c1: T fails then passes (a flake), V passes twice, W fails twice (broken, not flaky)
  await run({
    at: at('09:00'),
    repo: 'app',
    exit: 1,
    ms: 600_000,
    commit: 'c1',
    dirty: false,
    results: [
      ['t.test.ts', 'T', 'fail'],
      ['t.test.ts', 'V', 'pass'],
      ['t.test.ts', 'W', 'fail'],
    ],
  })
  await run({
    at: at('09:30'),
    repo: 'app',
    exit: 1,
    ms: 300_000,
    commit: 'c1',
    dirty: false,
    results: [
      ['t.test.ts', 'T', 'pass'],
      ['t.test.ts', 'V', 'pass'],
      ['t.test.ts', 'W', 'fail'],
      // a test twice in one run with both results is one failed result of that run, not a flake by itself
      ['u.test.ts', 'X', 'pass'],
      ['u.test.ts', 'X', 'fail'],
    ],
  })
  // commit c2: single runs: no pair
  await run({
    at: at('10:00'),
    repo: 'app',
    exit: 0,
    ms: 300_000,
    commit: 'c2',
    dirty: false,
    results: [
      ['t.test.ts', 'T', 'pass'],
      ['u.test.ts', 'Y', 'skip'],
    ],
  })
  // a dirty tree is not the same code: no flake evidence
  await run({
    at: at('10:30'),
    repo: 'app',
    exit: 1,
    ms: 120_000,
    commit: 'c3',
    dirty: true,
    results: [['t.test.ts', 'Z', 'fail']],
  })
  await run({
    at: at('10:45'),
    repo: 'app',
    exit: 0,
    ms: 60_000,
    commit: 'c3',
    dirty: true,
    results: [['t.test.ts', 'Z', 'pass']],
  })
  // not failed: no exit code read; another project; no project; outside the window and at its end
  await run({ at: at('11:00'), repo: 'app', exit: null, ms: 60_000 })
  await run({ at: at('11:10'), repo: 'lib', exit: 0, ms: 90_000 })
  await run({ at: at('11:15'), repo: null, exit: 1, ms: 45_000 })
  await run({
    at: at('11:00', '11-05'),
    repo: 'app',
    exit: 1,
    ms: 999_000,
    commit: 'c0',
    dirty: false,
    results: [['t.test.ts', 'T', 'fail']],
  })
  await run({ at: NOW, repo: 'app', exit: 1, ms: 888_000 })
  // the VPS: two runs, one red; one mini run found a VPS red green
  await run({ at: at('11:20'), repo: null, exit: 0, ms: 120_000, host: 'vps', wait: 1_000 })
  await run({ at: at('11:25'), repo: null, exit: 1, ms: 240_000, host: 'vps', wait: 3_000 })
  await run({ at: at('11:30'), repo: null, exit: 0, ms: 60_000, host: 'mini', disagreed: true })
}

const read = (hours = 24) => readThroughput(sql, { now: NOW, hours })

describe.each([...STORED_AS])('readThroughput tests, results stored as %s', (form) => {
  beforeAll(async () => {
    stored = form
    await resetMigrated(sql)
    await seed()
  })

  test("a run the caller's signal ended is no failed run, and its minutes are read apart", async () => {
    const [row] = await sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, stopped)
      VALUES (${at('11:40')}, 'halt check', 'halt', 120000, 0, NULL, true) RETURNING id`
    const halt = (await read()).tests.byProject.find((p) => p.repo === 'halt')
    await sql`DELETE FROM factory.step_costs WHERE id = ${row.id}`
    expect(halt).toMatchObject({ runs: 1, failedRuns: 0, failedRunMinutes: 0, stoppedRuns: 1, stoppedRunMinutes: 2 })
  })

  test('runs and failed-run minutes per project match step_costs', async () => {
    const { byProject } = (await read()).tests
    expect(byProject.map((p) => p.repo)).toEqual(['app', 'lib'])
    const app = byProject[0]
    expect(app).toMatchObject({ runs: 6, failedRuns: 3, runMinutes: 24, failedRunMinutes: 17, testResults: 12 })
    expect(byProject[1]).toMatchObject({
      runs: 1,
      failedRuns: 0,
      runMinutes: 1.5,
      failedRunMinutes: 0,
      testResults: 0,
      flakyTests: 0,
      flakeRate: null,
    })
    // restated in plain SQL, another shape
    for (const p of byProject) {
      const [row] = await sql`
        SELECT (SELECT coalesce(sum(duration_ms), 0) / 60000.0 FROM factory.step_costs s
                WHERE s.repo = ${p.repo} AND s.at >= ${new Date(NOW.getTime() - 86_400_000)} AND s.at < ${NOW}
                  AND s.exit_code IS DISTINCT FROM 0 AND s.exit_code IS NOT NULL)::float8 AS failed_minutes`
      expect(p.failedRunMinutes).toBeCloseTo(Number(row.failed_minutes), 1)
    }
  })

  test('a lead sees the work repos as one row: runs, minutes and results summed, no flake rate', async () => {
    // no open project of its own: both repos are work repos
    const { byProject } = redactThroughput(await read(), []).tests
    expect(byProject).toEqual([
      {
        repo: 'private',
        runs: 7,
        failedRuns: 3,
        runMinutes: 25.5,
        failedRunMinutes: 17,
        stoppedRuns: 0,
        stoppedRunMinutes: 0,
        testResults: 12,
        flakyTests: 1,
        flakeRate: null,
      },
    ])
  })

  test('an open project keeps its own row; only the work repos merge under private', async () => {
    const { byProject } = redactThroughput(await read(), [{ name: 'app', repo: 'app' }]).tests
    expect(byProject.map((row) => row.repo)).toEqual(['app', 'private'])
    expect(byProject[0]).toMatchObject({ runs: 6, failedRuns: 3, runMinutes: 24, failedRunMinutes: 17, flakyTests: 1 })
    expect(byProject[1]).toMatchObject({ runs: 1, failedRuns: 0, runMinutes: 1.5, testResults: 0, flakeRate: null })
  })

  test('a lead loses the peak step of a work repo; an open project keeps its own', async () => {
    const model = await read()
    const peak = (repo: string) => ({
      name: `${repo} check`,
      host: 'mini',
      branch: 'marked-branch',
      commit: 'marked-commit',
      at: NOW.toISOString(),
    })
    const marked = {
      ...model,
      project: model.project.map((row) => ({ ...row, slot: { ...row.slot, peakStep: peak(row.repo) } })),
    }
    const { project } = redactThroughput(marked, [{ name: 'app', repo: 'app' }])
    expect(project.find((row) => row.repo === 'app')?.slot.peakStep).toEqual(peak('app'))
    const rest = project.filter((row) => row.repo !== 'app')
    expect(rest.length).toBeGreaterThan(0)
    expect(rest.every((row) => row.slot.peakStep === null)).toBe(true)
    expect(JSON.stringify(rest)).not.toContain('marked')
  })

  test('a test is flaky with a pass and a fail on one clean commit; no flake rate is read', async () => {
    const [app] = (await read()).tests.byProject
    // T is flaky on c1; V passes twice, W fails twice, X has one run only, Z ran on a dirty tree
    expect(app).toMatchObject({ flakyTests: 1, flakeRate: null })
  })

  test('a window over a day counts the flaky tests', async () => {
    const [week] = (await read(168)).tests.byProject
    expect(week).toMatchObject({ repo: 'app', flakyTests: 1 })
    expect((await read(168)).tests.flaky.map((row) => row.name)).toEqual(
      (await read()).tests.flaky.map((row) => row.name),
    )
  })

  test('a seeded flaky test is named, with when it first showed both results; a broken one is not', async () => {
    const { flaky } = (await read()).tests
    expect(flaky).toEqual([
      {
        repo: 'app',
        file: null,
        suite: 't.test.ts',
        name: 'T',
        flakyCommits: 1,
        runs: 2,
        failures: 1,
        firstFlakeAt: at('09:30').toISOString(),
        lastFlakeAt: at('09:30').toISOString(),
      },
    ])
  })

  test('a pass on retry is a flake of its commit, even from one run; two files with one suite and name are two tests', async () => {
    const repo = 'retry'
    const seeded = async (at_: Date, results: [file: string, status: Status][]) => {
      const [row] = await sql`
        INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, vcs_ref_head_revision, dirty, test_results)
        VALUES (${at_}, 'retry check', ${repo}, 1000, 0, 0, 'r1', false, ${results.length}) RETURNING id`
      await storeAs(
        sql,
        stored,
        { id: Number(row.id), at: at_, repo, commit: 'r1', dirty: false },
        results.map(([path, status]) => ({ suite: 's', name: 'N', status, durationMs: 5, file: path })),
      )
    }
    // a.ts retried in its first run, passed in the second; b.ts and c.ts passed once
    await seeded(at('11:40'), [
      ['a.ts', 'flaky'],
      ['b.ts', 'pass'],
      ['c.ts', 'pass'],
    ])
    await seeded(at('11:50'), [['a.ts', 'pass']])
    try {
      const { byProject, flaky } = (await read()).tests
      const project = byProject.find((row) => row.repo === repo)
      expect(project).toMatchObject({ flakyTests: 1, testResults: 4, flakeRate: null })
      expect(flaky.filter((row) => row.repo === repo)).toEqual([
        {
          repo,
          file: 'a.ts',
          suite: 's',
          name: 'N',
          flakyCommits: 1,
          runs: 2,
          failures: 1,
          firstFlakeAt: at('11:40').toISOString(),
          lastFlakeAt: at('11:40').toISOString(),
        },
      ])
    } finally {
      await sql`DELETE FROM factory.step_costs WHERE repo = ${repo}`
    }
  })

  test('steps per host: the mini is the host a row names none, with its waits and disagreements', async () => {
    const { byHost } = (await read()).tests
    expect(byHost.map((h) => h.host)).toEqual(['mini', 'vps'])
    const [mini, vps] = byHost
    // 6 app + 1 lib + 1 no-project (the window's end and the older run are out) + the disagreed one
    expect(mini).toMatchObject({ runs: 9, failed: 4, disagreed: 1, waitP50Ms: 0, waitP90Ms: 0 })
    expect(mini?.minutes).toBe(27.3)
    expect(vps).toEqual({
      host: 'vps',
      runs: 2,
      failed: 1,
      minutes: 6,
      waitP50Ms: 2000,
      waitP90Ms: 2800,
      durationP50Ms: 180_000,
      disagreed: 0,
    })
  })

  test('a window that holds no run is empty', async () => {
    const empty = await readThroughput(sql, { now: new Date('2026-10-01T00:00:00Z'), hours: 24 })
    expect(empty.tests).toEqual({
      byProject: [],
      byHost: [],
      remote: { projects: [], pressure: { memoryPct: 1, ioPct: 1, from: 'default', baseline: null }, steps: [] },
      flaky: [],
    })
  })

  test('a checkout path counts under its project name, the key the throughput loop files on', async () => {
    const path = '/Users/someone/SourceRoot/lib'
    await run({ at: at('11:40'), repo: path, exit: 1, ms: 60_000 })
    try {
      const { byProject } = (await read()).tests
      expect(byProject.map((p) => p.repo)).toEqual(['app', 'lib'])
      expect(byProject[1]).toMatchObject({ runs: 2, failedRuns: 1, runMinutes: 2.5, failedRunMinutes: 1 })
    } finally {
      await sql`DELETE FROM factory.step_costs WHERE repo = ${path}`
    }
  })
})
