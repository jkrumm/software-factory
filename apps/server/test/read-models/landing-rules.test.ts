import { afterAll, beforeAll, expect, test } from 'bun:test'
import { LandingModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { landingPlain } from '../../../cli/src/plain-forms.ts'
import { readLandingFigures } from '../../src/read/landing-figures.ts'
import { brokenRules, readRuleRows } from '../../src/read/landing-rules.ts'
import { readLandingMemberFigure, readLandingWatch } from '../../src/read/landing-watch.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * The figures that show where a landing rule breaks: one invented day of two repos with a batch and a 2 h cadence,
 * `bad` breaking each rule and `good` keeping it.
 */
const FROM = new Date('2026-12-31T00:00:00Z')
const TO = new Date('2027-01-01T00:00:00Z')

let db: TestCluster

const at = (clock: string) => new Date(`2026-12-31T${clock}:00Z`)
const sha = (letter: string) => letter.repeat(40)

let runId = 0
async function batch(repo: string, queued: string, finished: string, tested: string, conclusion = 'success') {
  runId++
  await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, workflow_file, event, head_branch, head_sha, tested_sha,
      run_attempt, queued_at, started_at, finished_at, conclusion)
    VALUES (${repo}, ${runId}, ${`CI full run of ${tested}`}, 'full.yml', 'workflow_dispatch', 'master', ${tested}, ${tested},
      1, ${at(queued)}, ${at(queued)}, ${at(finished)}, ${conclusion})`
}

const landed = (repo: string, clock: string) =>
  db.sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
    VALUES (${repo}, ${at(clock)}, ${at(clock)}, ${at(clock)}, 0)`

const verdict = (repo: string, tested: string, decided: string, culprits: string[]) =>
  db.sql`INSERT INTO factory.batch_verdicts (repo, slug, sha, branch, base_green, changes, targets, red_jobs, unchecked,
      opened_at, verdict, decided_at, culprits)
    VALUES (${repo}, ${`o/${repo}`}, ${tested}, 'master', true, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
      ${at(decided)}, 'red', ${at(decided)}, ${culprits.map((culprit) => ({ sha: culprit }))}::jsonb)`

let release = 0
const released = (repo: string, clock: string, tested: string, reason = 'timer') =>
  db.sql`INSERT INTO factory.releases (key, repo, sha, reason, started_at, ended_at, outcome)
    VALUES (${`release:${repo}:${++release}`}, ${repo}, ${tested}, ${reason}, ${at(clock)}, ${at(clock)}, 'live')`

/** A check on the mini; `reason`: why it was placed there. */
async function step(repo: string, reason: string) {
  const name = `${repo} unit`
  await db.sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, host, cpu_seconds)
    VALUES (${at('09:00')}, ${name}, ${`/src/${repo}`}, 60000, 0, NULL, 7200)`
  await db.sql`INSERT INTO factory.step_placements (at, name, host, reason) VALUES (${at('09:00')}, ${name}, 'mini', ${reason})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  for (const name of ['bad', 'good'])
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, 'file', ${{ batch: { paths: [] }, deploy: { cadence: '2h' } }}::jsonb)`

  // good: a change is tested within the hour, a red run is named in 10 minutes with no change of its own, one release
  await landed('good', '01:00')
  await batch('good', '01:10', '01:40', sha('a'))
  await released('good', '02:00', sha('a'))

  // bad: a change waits three hours for its run, which is red and named 90 minutes later
  await landed('bad', '01:00')
  await released('bad', '01:30', sha('b'))
  await batch('bad', '03:30', '04:00', sha('c'), 'failure')
  await verdict('bad', sha('c'), '05:30', [sha('d')])
  // green from 06:00 on, never released; and 13 releases in a day that takes 12, beside one that may not wait
  await batch('bad', '05:40', '06:00', sha('e'))
  for (let i = 0; i < 12; i++) await released('bad', '00:10', sha('b'))
  await released('bad', '00:20', sha('b'), 'incident')
  await step('bad', 'no_room')
  await step('good', 'free')
})

afterAll(async () => {
  await db.stop()
})

test('each rule figure is zero where the rule is kept and counts where it breaks', async () => {
  const model = LandingModel.parse(await readLandingFigures(db.sql, { now: TO, from: FROM, to: TO, open: null }))
  const of = (name: string) => model.repos.find((repo) => repo.repo === name)?.window
  expect(of('good')).toMatchObject({
    landings: 1,
    batchOverdue: 0,
    redUnnamedMinutes: 0,
    letThrough: 0,
    letThroughShare: 0,
    releases: 1,
    releasesOverCadence: 0,
    liveBehindGreenMinutes: 0,
    movableMiniHours: 0,
  })
  expect(of('bad')).toMatchObject({
    landings: 1,
    batchOverdue: 1,
    redUnnamedMinutes: 90,
    letThrough: 1,
    letThroughShare: 1,
    releases: 14,
    releasesOverCadence: 1,
    liveBehindGreenMinutes: 18 * 60,
    movableMiniHours: 2,
  })
  expect(model.all.window).toMatchObject({ batchOverdue: 1, liveBehindGreenMinutes: 18 * 60, letThroughShare: 0.5 })
})

test("the Throughput Manager's view: where each rule breaks, and the member's figure", async () => {
  const watch = await readLandingWatch(db.sql, TO)
  const bad = watch.find((one) => one.repo === 'bad')
  expect(watch.map((one) => one.repo).toSorted()).toEqual(['bad', 'good'])
  expect(bad?.overdue).toEqual([at('03:00')])
  expect(bad?.red).toEqual([{ from: at('04:00').getTime(), to: at('06:00').getTime() }])
  expect(bad?.unnamed).toEqual([{ from: at('04:00').getTime(), to: at('05:30').getTime() }])
  expect(bad?.days.at(-1)).toMatchObject({ day: '2026-12-31', redMinutes: 120, releasesOverCadence: 1 })
  expect(bad?.letThroughShare).toBe(1)
  expect(await readLandingMemberFigure(db.sql, TO)).toMatchObject({
    redMinutes: 120,
    before: { redMinutes: 0, ciMinutesPerChange: null },
  })
})

test('every project that is no work repo says how it ships, one line each', async () => {
  const model = LandingModel.parse(await readLandingFigures(db.sql, { now: TO, from: FROM, to: TO, open: null }))
  expect(model.shipping.map((one) => [one.repo, one.tests.way])).toContainEqual(['good', 'together'])
  const plain = landingPlain(model)
  for (const one of model.shipping) expect(plain).toContain(`\n${one.repo}\t${one.tests.sentence}\t`)
})

// last: it adds a repo, which the reads above would list
test("a change is overdue after the repo's own batch wait and one run, not after a fixed time", async () => {
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('slow', '/src/slow', 'file', ${{ batch: { after: '3h', paths: [] } }}::jsonb)`
  await landed('slow', '01:00')
  const rows = await db.sql.begin((tx) => readRuleRows(tx, { since: FROM, until: TO }))
  expect(brokenRules('slow', rows, [], at('05:00').getTime()).overdue).toEqual([])
  expect(brokenRules('slow', rows, [], at('05:15').getTime()).overdue).toEqual([at('01:00')])
})

test('a change of a plan released together is overdue a day later than any other, and its release waited as it should', () => {
  const landing = { repo: 'app', at: at('01:00') }
  const overdueAfter = (hours: number, together: boolean) =>
    brokenRules(
      'app',
      {
        rules: new Map([['app', { dueMs: 2 * 3_600_000, paths: false, cadenceMs: 7_200_000 }]]),
        landings: [{ ...landing, together }],
        verdicts: [],
        releases: [{ repo: 'app', sha: sha('a'), reason: 'plan', started_at: at('02:00'), ended_at: at('02:00') }],
      },
      [],
      landing.at.getTime() + hours * 3_600_000,
    )
  expect(overdueAfter(3, false).overdue).toHaveLength(1)
  expect(overdueAfter(3, true).overdue).toHaveLength(0)
  expect(overdueAfter(27, true).overdue).toHaveLength(1)
  expect(overdueAfter(3, true).atOnce).toEqual([])
})

// a second directory of a name: both are `good` on disk, and each keeps its own check's time
test('two checkouts of one directory name keep their own check time', async () => {
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('good~1a2b3c4d', '/other/good', 'file', ${{}}::jsonb)`
  const check = (repo: string, ms: number) =>
    db.sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      VALUES (${at('09:00')}, 'factory-1-1 check', ${repo}, ${ms}, 0, 0)`
  await check('/other/good', 420000)
  await check('/src/good', 60000)
  const model = LandingModel.parse(await readLandingFigures(db.sql, { now: TO, from: FROM, to: TO, open: null }))
  const figureOf = (name: string) => model.shipping.find((one) => one.repo === name)?.tests.figure
  expect(figureOf('good~1a2b3c4d')).toBe(7)
  expect(figureOf('good')).toBe(1)
})
