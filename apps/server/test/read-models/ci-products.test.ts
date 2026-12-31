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
const OPEN = ['alpha', 'beta', 'gamma'].map((name) => ({ name, repo: `/work/${name}` }))

let db: TestCluster
let id = 0

async function run(repo: string, hoursAgo: number, minutes: number, extra: { red?: boolean; event?: string } = {}) {
  const at = new Date(NOW.getTime() - hoursAgo * HOUR)
  const end = new Date(at.getTime() + minutes * 60_000)
  const jobs = [
    { name: 'test', minutes: minutes - 1 },
    { name: 'lint', minutes: 1 },
  ]
  id += 1
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at,
      started_at, finished_at, conclusion, jobs_read_at, job_minutes, slowest_job, slowest_job_minutes, jobs)
    VALUES (${repo}, ${id}, 'ci', ${extra.event ?? 'pull_request'}, 'b', 's', 1, ${at}, ${at}, ${end},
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
