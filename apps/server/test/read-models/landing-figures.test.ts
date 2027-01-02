import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LandingModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { readLandingFigures } from '../../src/read/landing-figures.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `readLandingFigures`: one invented day of one repo, every figure worked out by hand beside it. */
const FROM = new Date('2026-12-31T00:00:00Z')
const TO = new Date('2027-01-01T00:00:00Z')

let db: TestCluster
let dataDir: string

const at = (clock: string, day = '2026-12-31') => new Date(`${day}T${clock}:00Z`)

async function run(input: {
  id: number
  at: Date
  minutes: number
  event?: string
  branch?: string
  sha?: string
  conclusion?: string
  attempt?: number
  jobs?: number
  file?: string
}) {
  const end = new Date(input.at.getTime() + input.minutes * 60_000)
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, workflow_file, event, head_branch, head_sha, run_attempt,
      queued_at, started_at, finished_at, conclusion, job_minutes)
    VALUES ('app', ${input.id}, 'ci', ${input.file ?? 'ci.yml'}, ${input.event ?? 'pull_request'}, ${input.branch ?? 'a'},
      ${input.sha ?? `s${input.id}`}, ${input.attempt ?? 1}, ${input.at}, ${input.at}, ${end}, ${input.conclusion ?? 'success'},
      ${input.jobs ?? null})`
}

const failed = (id: number, name: string) =>
  db.sql`INSERT INTO factory.ci_failed_tests (repo, run_id, run_attempt, job, file, name)
    VALUES ('app', ${id}, 1, 'test', 'x.test.ts', ${name})`

beforeAll(async () => {
  db = await startMigratedCluster()
  dataDir = await mkdtemp(join(tmpdir(), 'landing-'))
  // green pull request runs of 2, 4 and 10 minutes: median 4, p90 8.8
  await run({ id: 1, at: at('01:00'), minutes: 2, jobs: 10 })
  await run({ id: 2, at: at('02:00'), minutes: 4, jobs: 20 })
  await run({ id: 3, at: at('03:00'), minutes: 10, jobs: 30 })
  // red, then green on the same commit: not the change's own
  await run({ id: 4, at: at('04:00'), minutes: 1, conclusion: 'failure', sha: 'same' })
  await run({ id: 4, at: at('04:10'), minutes: 6, attempt: 2, sha: 'same' })
  // one test red on two branches, and one red on one branch alone
  await run({ id: 5, at: at('05:00'), minutes: 1, conclusion: 'failure', branch: 'b' })
  await run({ id: 6, at: at('06:00'), minutes: 1, conclusion: 'failure', branch: 'c' })
  await run({ id: 7, at: at('07:00'), minutes: 1, conclusion: 'failure', branch: 'd' })
  await failed(5, 'shared')
  await failed(6, 'shared')
  await failed(7, 'mine')
  // master red 08:05 to 08:35 by a push; 10:10 to 11:10 by a full run, which a green push does not end
  const master = { event: 'push', branch: 'master' }
  await run({ ...master, id: 8, at: at('08:00'), minutes: 5, conclusion: 'failure' })
  await run({ ...master, id: 9, at: at('08:30'), minutes: 5 })
  const full = { event: 'workflow_dispatch', branch: 'master', file: 'full.yml' }
  await run({ ...full, id: 10, at: at('10:00'), minutes: 10, conclusion: 'failure' })
  await run({ ...master, id: 11, at: at('10:30'), minutes: 5 })
  await run({ ...full, id: 12, at: at('11:00'), minutes: 10 })
  await run({ ...master, id: 13, at: at('12:00'), minutes: 3, file: 'release.yml' })
  await db.sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, host)
    VALUES (${at('09:00')}, 'test', '/src/app', 120000, 0, NULL), (${at('09:05')}, 'test', '/src/app', 60000, 0, 'vps')`
  // two leads for one minute each, one of them sampled twice in it
  for (const [second, worktree] of [
    ['00', 'one'],
    ['30', 'one'],
    ['00', 'two'],
  ] as const)
    await db.sql`INSERT INTO factory.lead_samples (at, worktree, repo, rss_mib, procs)
      VALUES (${new Date(`2026-12-31T09:00:${second}Z`)}, ${worktree}, 'app', 1, 1)`
  await writeFile(
    join(dataDir, 'deploys.log'),
    [
      '2026-12-31T13:00:00Z end pid=1 rc=0 unreachable_s=2',
      '2026-12-31T13:10:00Z end pid=2 rc=0 skipped=live',
      '2026-12-31T13:20:00Z end pid=3 rc=1',
    ].join('\n'),
  )
})

afterAll(async () => {
  await db.stop()
  await rm(dataDir, { recursive: true, force: true })
})

const read = async (from = FROM, to = TO) =>
  LandingModel.parse(
    await readLandingFigures(db.sql, { now: TO, from, to, open: null, self: { repo: 'app', dataDir } }),
  )

test('each figure of a day', async () => {
  const model = await read()
  expect(model.repos.map((repo) => repo.repo)).toEqual(['app'])
  const [app] = model.repos
  expect(app?.window).toMatchObject({
    ciMinutes: 60,
    quickRuns: 4,
    quickMedianMinutes: 5,
    redMinutes: 90,
    redRuns: 4,
    redNotOwn: 3,
    redNotOwnShare: 0.75,
    releases: 2,
    miniTestMinutes: 2,
    agentHours: 0.03,
  })
  expect(app?.days.map((day) => day.day)).toEqual(['2026-12-31'])
  expect(model.all.window).toEqual(app?.window as NonNullable<typeof app>['window'])
})

test('how it ships counts the same releases: the release workflow and this server deploys', async () => {
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', 'app', 'file', '{"deploy":{"mode":"none"}}')`
  const model = await read()
  await db.sql`DELETE FROM factory.planning_projects`
  expect(model.shipping[0]?.releases).toMatchObject({ way: 'each', figure: model.all.window.releases })
})

test('a red default branch is counted on into a window that starts after it turned red', async () => {
  const model = await read(at('10:30'), at('10:40'))
  expect(model.repos[0]?.window.redMinutes).toBe(10)
  expect(model.repos[0]?.before?.redMinutes).toBe(30 + 20)
})
