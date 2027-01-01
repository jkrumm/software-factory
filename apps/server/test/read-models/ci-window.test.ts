import { afterAll, beforeAll, expect, test } from 'bun:test'
import { CiModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { readCi } from '../../src/read/ci-window.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `readCi`: each run counts once in the window it was created in, every failed attempt is red, and what is not stored is said. */
const FROM = new Date('2026-12-27T21:00:00Z')
const TO = new Date('2026-12-28T07:00:00Z')
const HOUR = 3_600_000

let db: TestCluster

async function run(input: {
  id: number
  at: Date
  minutes: number
  event?: string
  conclusion?: string
  attempt?: number
  jobs?: number | null
  slowest?: [string, number]
  /** its jobs are to be read once more: the minutes stored stay */
  unmarked?: boolean
}) {
  const jobs = input.jobs === undefined ? input.minutes * 2 : input.jobs
  const end = new Date(input.at.getTime() + input.minutes * 60_000)
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at,
      started_at, finished_at, conclusion, jobs_read_at, job_minutes, slowest_job, slowest_job_minutes)
    VALUES ('app', ${input.id}, 'ci', ${input.event ?? 'pull_request'}, 'b', 's', ${input.attempt ?? 1}, ${input.at},
      ${input.at}, ${end}, ${input.conclusion ?? 'success'}, ${jobs === null || input.unmarked ? null : end}, ${jobs},
      ${input.slowest?.[0] ?? null}, ${input.slowest?.[1] ?? null})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const night = (hours: number) => new Date(FROM.getTime() + hours * HOUR)
  await run({ id: 1, at: night(1), minutes: 6, slowest: ['e2e', 5], unmarked: true })
  await run({ id: 2, at: night(2), minutes: 10, slowest: ['e2e', 9] })
  await run({ id: 3, at: night(3), minutes: 4, event: 'push', jobs: null })
  await run({ id: 4, at: night(4), minutes: 3, conclusion: 'failure', jobs: null })
  await run({ id: 4, at: night(5), minutes: 3, attempt: 2 })
  await run({ id: 5, at: new Date(night(1).getTime() - 24 * HOUR), minutes: 8, conclusion: 'cancelled' })
})

afterAll(async () => {
  await db.stop()
})

test('the asked window and the same hours of the day before', async () => {
  const model = CiModel.parse(await readCi(db.sql, { now: TO, from: FROM, to: TO, before: 1, open: null }))
  const [night, before] = model.repos[0]?.windows ?? []
  expect(night).toMatchObject({
    runs: 4,
    red: 1,
    cancelled: 0,
    prRuns: 3,
    prRed: 1,
    runnerMinutes: 38,
    runsWithoutJobs: 1,
  })
  expect(night?.greenPr).toEqual({
    runs: 3,
    medianMinutes: 6,
    slowest: { runId: 2, minutes: 10, job: 'e2e', jobMinutes: 9 },
    usualSlowestJob: { name: 'e2e', runs: 2, medianMinutes: 7 },
  })
  expect(before).toMatchObject({ from: '2026-12-26T21:00:00.000Z', runs: 1, cancelled: 1, runnerMinutes: 16 })
  expect(model.notes.join(' ')).toContain('the job minutes of 1 run(s)')
})

test('the full runs of the window are listed with the commit each tested, not the tip it is filed under', async () => {
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, workflow_file, event, head_branch, head_sha, tested_sha,
      queued_at, started_at, finished_at, conclusion)
    VALUES ('batched', 90, 'full', 'full.yml', 'workflow_dispatch', 'master', 'tip', 'tested', ${FROM}, ${FROM},
      ${new Date(FROM.getTime() + 8 * 60_000)}, 'failure')`
  const model = CiModel.parse(await readCi(db.sql, { now: TO, from: FROM, to: TO, before: 0, open: null }))
  const batches = (name: string) => model.repos.find((repo) => repo.repo === name)?.batches
  expect(batches('batched')).toEqual([
    { sha: 'tested', runId: 90, startedAt: FROM.toISOString(), minutes: 8, conclusion: 'failure' },
  ])
  expect(batches('app')).toBeUndefined()
  await db.sql`DELETE FROM factory.ci_runs WHERE repo = 'batched'`
})

test('a run rerun later stays in the window it was created in', async () => {
  const later = new Date(TO.getTime() + 24 * HOUR)
  await run({ id: 5, at: new Date(FROM.getTime() + HOUR), minutes: 2, attempt: 2 })
  const model = await readCi(db.sql, { now: later, from: FROM, to: TO, before: 1, open: null })
  const [night, before] = model.repos[0]?.windows ?? []
  expect(night?.runs).toBe(4)
  expect(before).toMatchObject({ runs: 1, cancelled: 0 })
})

test('a caller with no open project hears no repo', async () => {
  const model = await readCi(db.sql, { now: TO, from: FROM, to: TO, before: 0, open: [] })
  expect(model.repos).toEqual([])
})
