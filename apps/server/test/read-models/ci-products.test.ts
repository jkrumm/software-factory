import { afterAll, beforeAll, expect, test } from 'bun:test'
import { CiModel, CiProductsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { readCiProducts } from '../../src/read/ci-products.ts'
import { readCi } from '../../src/read/ci-window.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `readCiProducts`: its figures are `readCi`'s of the same window, work repos are one row, and a product's jobs and steps. */
const NOW = new Date('2026-12-28T12:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const OPEN = ['alpha', 'beta', 'gamma', 'pusher', 'both'].map((name) => ({ name, repo: `/work/${name}` }))

let db: TestCluster
let id = 0

async function run(
  repo: string,
  hoursAgo: number,
  minutes: number,
  extra: { red?: boolean; event?: string; sha?: string; branch?: string; job?: string } = {},
) {
  const at = new Date(NOW.getTime() - hoursAgo * HOUR)
  const end = new Date(at.getTime() + minutes * 60_000)
  const jobs = [
    { name: 'test', minutes: minutes - 1 },
    { name: extra.job ?? 'lint', minutes: 1 },
  ]
  id += 1
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at,
      started_at, finished_at, conclusion, jobs_read_at, job_minutes, slowest_job, slowest_job_minutes, jobs)
    VALUES (${repo}, ${id}, 'ci', ${extra.event ?? 'pull_request'}, ${extra.branch ?? 'b'}, ${extra.sha ?? `s${id}`}, 1, ${at}, ${at}, ${end},
      ${extra.red ? 'failure' : 'success'}, ${end}, ${minutes}, 'test', ${minutes - 1}, ${JSON.stringify(jobs)}::text::jsonb)`
}

async function step(name: string, host: string | null, minutes: number, exit = 0) {
  await db.sql`INSERT INTO factory.step_costs (at, name, duration_ms, wait_ms, exit_code, host)
    VALUES (${new Date(NOW.getTime() - HOUR)}, ${name}, ${minutes * 60_000}, 0, ${exit}, ${host})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  // alpha got slower (4 -> 8), beta got faster (20 -> 12), gamma has no earlier day
  await run('alpha', 2, 8)
  await run('alpha', 30, 4)
  await run('alpha', 54, 4)
  await run('beta', 3, 12)
  await run('beta', 27, 20)
  await run('gamma', 4, 5)
  await run('gamma', 5, 5, { red: true })
  await run('secret-one', 2, 6)
  await run('secret-two', 3, 10)
  await step('alpha unit', null, 2)
  await step('alpha unit', 'vps', 6)
  await step('alpha unit', 'vps', 1, 1)
  await step('beta unit', null, 9)
})

afterAll(async () => {
  await db.stop()
})

const read = async (repo?: string) =>
  CiProductsModel.parse(await readCiProducts(db.sql, { now: NOW, open: OPEN, repo }))

test("three products' figures are those of read ci for the same window", async () => {
  const ci = CiModel.parse(
    await readCi(db.sql, { now: NOW, from: new Date(NOW.getTime() - DAY), to: NOW, before: 3, open: null }),
  )
  const { rows } = await read()
  for (const repo of ['alpha', 'beta', 'gamma']) {
    const window = ci.repos.find((one) => one.repo === repo)?.windows[0]
    expect(rows.find((row) => row.repo === repo)).toMatchObject({
      medianMinutes: window?.greenPr.medianMinutes,
      runs: window?.runs,
      red: window?.red,
      minutesPerShipped: window?.minutesPerShipped,
      slowestJob: {
        name: window?.greenPr.usualSlowestJob?.name,
        minutes: window?.greenPr.usualSlowestJob?.medianMinutes,
      },
    })
  }
})

test('the slowest change stands first and is named, and work repos are one row', async () => {
  const { rows, named } = await read()
  expect(rows.map((row) => [row.repo, row.changeMinutes])).toEqual([
    ['alpha', 4],
    ['beta', -8],
    ['private', null],
    ['gamma', null],
  ])
  expect(named).toBe('alpha')
  expect(rows.find((row) => row.repo === 'private')).toMatchObject({ medianMinutes: 8, greenRuns: 2, slowestJob: null })
})

test('a repo with push runs only takes its green time from its pushes, one with both from its pull requests', async () => {
  const push = { event: 'push', branch: 'master' }
  // two workflows of one push: the push stands for the longer one
  await run('pusher', 2, 9, { ...push, sha: 'one' })
  await run('pusher', 2, 3, { ...push, sha: 'one', job: 'short' })
  await run('pusher', 6, 7, push)
  await run('pusher', 1, 90, { event: 'push', branch: 'v1.0' })
  await run('pusher', 1, 90, { event: 'schedule', branch: 'master' })
  await run('pusher', 30, 6, push)
  // two repos of the work row with one commit between them are two pushes
  await run('mirror-one', 2, 6, { ...push, sha: 'shared' })
  await run('mirror-two', 2, 8, { ...push, sha: 'shared' })
  await run('both', 2, 5)
  await run('both', 2, 40, push)

  const { rows } = await read()
  expect(rows.find((row) => row.repo === 'private')).toMatchObject({ greenRuns: 4 })
  expect(rows.find((row) => row.repo === 'pusher')).toMatchObject({
    greenRuns: 2,
    medianMinutes: 8,
    usualMinutes: 6,
    slowestJob: { name: 'test', minutes: 7 },
  })
  expect(rows.find((row) => row.repo === 'both')).toMatchObject({ greenRuns: 1, medianMinutes: 5 })
  // a red pull request run chooses pull requests for the row and for its jobs alike
  await run('both', 3, 5, { red: true })
  await db.sql`DELETE FROM factory.ci_runs WHERE repo = 'both' AND event = 'pull_request' AND conclusion = 'success'`
  expect((await read()).rows.find((row) => row.repo === 'both')).toMatchObject({ greenRuns: 0 })
  expect((await read('both')).detail?.jobs).toEqual([])
  const { detail } = await read('pusher')
  expect(detail?.jobs.find((job) => job.name === 'test')).toMatchObject({ runs: 3 })
  // the shorter workflow of a push lends the jobs nothing
  expect(detail?.jobs.map((job) => job.name)).toEqual(['test', 'lint'])
  await db.sql`DELETE FROM factory.ci_runs WHERE repo IN ('pusher', 'both', 'mirror-one', 'mirror-two')`
})

test("a product's jobs by day and its steps by machine; the work row opens nothing", async () => {
  const { detail } = await read('alpha')
  expect(detail?.jobs.map((job) => [job.name, job.medianMinutes, job.runs])).toEqual([
    ['test', 3, 3],
    ['lint', 1, 3],
  ])
  expect(detail?.jobs[0]?.days.slice(-3)).toEqual([3, 3, 7])
  expect(detail?.steps).toEqual([
    {
      step: 'alpha unit',
      machines: [
        { host: 'mini', medianMinutes: 2, runs: 1 },
        { host: 'vps', medianMinutes: 6, runs: 1 },
      ],
    },
  ])
  expect((await read('private')).detail).toBeNull()
  expect((await read('secret-one')).detail).toBeNull()
})
