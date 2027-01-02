import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { readCiTargetFigures, readCiTargetJobs } from '../../src/read/ci-targets.ts'
import { loadOpenProjects } from '../../src/read/work.ts'

let db: TestCluster
const NOW = new Date('2027-01-02T08:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)

beforeAll(async () => {
  db = await startTestCluster()
  const { sql } = db
  await migrate(sql, await loadMigrations())
  for (const [name, work] of [
    ['software-factory', false],
    ['new-repo', false],
    ['client', true],
  ] as const)
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/w/${name}`}, 'file', ${JSON.stringify({ work })}::text::jsonb)`
  for (const [repo, id, hours, conclusion, unit] of [
    ['software-factory', 1, 2, 'success', 30],
    ['software-factory', 2, 3, 'failure', 20],
    ['software-factory', 3, 60, 'success', 500],
    ['client', 4, 2, 'success', 900],
    ['new-repo', 5, 2, 'success', 4],
    ['nowhere', 6, 2, 'success', 700],
  ] as const) {
    const jobs = [
      { name: 'unit', minutes: unit },
      { name: 'lint', minutes: 1 },
    ]
    await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at,
        conclusion, job_minutes, jobs)
      VALUES (${repo}, ${id}, 'ci', 'push', 'x', ${ago(hours)}, ${ago(hours)}, ${ago(hours - 0.5)}, ${conclusion},
        ${unit + 1}, ${JSON.stringify(jobs)}::text::jsonb)`
  }
})
afterAll(() => db.stop())

test('every repo of the 48 hours with its target, and never a work repo or an unknown one', async () => {
  const figures = await readCiTargetFigures(db.sql, NOW, await loadOpenProjects(db.sql))
  expect(figures.repos.map((r) => [r.repo, r.runnerMinutes, r.target])).toEqual([
    ['software-factory', 52, 13.3],
    ['new-repo', 5, 8],
  ])
})

test('the most expensive jobs of a repo with their runs, and how many runs landed nothing', async () => {
  expect(await readCiTargetJobs(db.sql, NOW, 'software-factory')).toEqual({
    jobs: [
      { name: 'unit', minutes: 50, runs: 2 },
      { name: 'lint', minutes: 2, runs: 2 },
    ],
    landedNothing: 1,
  })
})
