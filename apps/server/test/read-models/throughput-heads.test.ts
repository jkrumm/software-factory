import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ThroughputModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { windowsOf } from '../../src/read/throughput-heads.ts'
import { readThroughput } from '../../src/read/throughput.ts'

/** The CI of one head commit and one whole lead check, per project, in the asked window and the ones before it. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const HOURS = 24
const t = (hhmm: string, day = '11-07'): Date => new Date(`2026-${day}T${hhmm}Z`)
const MIN = 60_000

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await seed()
})
afterAll(() => db.stop())

let runId = 0
async function run(
  repo: string,
  sha: string,
  started: Date,
  finished: Date,
  options: { workflow?: string; event?: string; conclusion?: string; stoodIn?: boolean } = {},
) {
  runId++
  await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at,
      conclusion, stood_in)
    VALUES (${repo}, ${runId}, ${options.workflow ?? 'CI'}, ${options.event ?? 'pull_request'}, 'b', ${sha}, ${started}, ${started},
      ${finished}, ${options.conclusion ?? 'success'}, ${options.stoodIn ?? false})`
}

/** A step that ended at `end` after `runSeconds`, having waited `waitSeconds` for its slot. */
async function step(repo: string, cwd: string | null, rev: string, end: Date, runSeconds: number, waitSeconds = 0) {
  await sql`INSERT INTO factory.step_costs (at, name, repo, cpu_seconds, duration_ms, wait_ms, exit_code, cwd, vcs_ref_head_revision)
    VALUES (${end}, 'step', ${`/src/${repo}`}, 1, ${runSeconds * 1000}, ${waitSeconds * 1000}, 0, ${cwd}, ${rev})`
}

async function seed() {
  // two runs of one head, one after the other: one head of 25 minutes, from the first start to the last finish
  await run('app', 'one', t('08:00:00'), t('08:10:00'))
  await run('app', 'one', t('08:15:00'), t('08:25:00'), { workflow: 'e2e', conclusion: 'failure' })
  // a second head of 5 minutes; its skipped run, its scheduled run hours later and its hand-started run do not stretch it
  await run('app', 'two', t('09:00:00'), t('09:05:00'))
  await run('app', 'two', t('09:30:00'), t('09:31:00'), { conclusion: 'skipped' })
  await run('app', 'two', t('11:00:00'), t('11:30:00'), { event: 'schedule' })
  await run('app', 'two', t('11:40:00'), t('11:50:00'), { event: 'workflow_dispatch', conclusion: 'cancelled' })
  // a head whose CI was cancelled by the next push: only a side workflow of seconds is left, so the head is left out
  await run('app', 'dropped', t('09:00:00'), t('09:09:00'), { conclusion: 'cancelled' })
  await run('app', 'dropped', t('09:00:00'), t('09:00:20'), { workflow: 'comment' })
  // the default branch's CI only stood in: the side workflow left over is not this head's CI
  await run('app', 'merged', t('10:00:00'), t('10:00:30'), { event: 'push', stoodIn: true })
  await run('app', 'merged', t('10:00:00'), t('10:02:00'), { event: 'push', workflow: 'pages' })
  // the head ran its CI itself and a later stand-in of the same workflow rests on it: counted without the stand-in
  await run('app', 'forwarded', t('07:00:00'), t('07:15:00'))
  await run('app', 'forwarded', t('11:00:00'), t('11:00:30'), { event: 'push', stoodIn: true })
  // a head that began before the window and ended in it counts whole; the one a window earlier is history
  await run('app', 'over', t('11:00:00', '11-06'), t('11:30:00', '11-06'))
  await run('app', 'over', t('12:10:00', '11-06'), t('12:15:00', '11-06'), { workflow: 'e2e' })
  await run('app', 'old', t('08:00:00', '11-05'), t('08:08:00', '11-05'))

  // four steps seconds apart (two of them at once) are one check: asked 09:00:00, the last ends 09:05:00
  await step('app', '/w/a', 'r1', t('09:01:00'), 30, 30)
  await step('app', '/w/a', 'r1', t('09:02:00'), 55)
  await step('app', '/w/a', 'r1', t('09:04:00'), 115)
  await step('app', '/w/a', 'r1', t('09:05:00'), 150)
  // ten minutes later a second check of the same head starts: 60 s
  await step('app', '/w/a', 'r1', t('09:16:00'), 60)
  // the same seconds in another worktree and on another head are their own checks
  await step('app', '/w/b', 'r1', t('09:03:00'), 120)
  await step('app', '/w/a', 'r2', t('09:17:00'), 30)
  // a step with no directory belongs to no check
  await step('app', null, 'r1', t('09:18:00'), 5)
  // the window before: one check of 10 minutes
  await step('app', '/w/a', 'r0', t('10:00:00', '11-06'), 600)

  // `lib` has steps and no CI
  await step('lib', '/w/c', 'r1', t('09:00:00'), 60)

  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_1', 'app', 'closed', 'done', 1)`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES ('ev_1', 'issue_1', 'key_1', 'seeded', '{}'::jsonb, 'factory', ${t('09:00:00', '11-06')}, 'applied', 1, 'closed', 'done')`
}

const read = async (epoch: Date | null = null) =>
  ThroughputModel.parse(await readThroughput(sql, { now: NOW, hours: HOURS, epoch }))
const projectOf = (model: ThroughputModel, repo: string) => {
  const found = model.project.find((p) => p.repo === repo)
  if (!found) throw new Error(`no project ${repo}`)
  return found
}

describe('one head and one check per project', () => {
  test('a head spans its first start to its last finish; a head that does not say what its CI took is left out', async () => {
    const { ci } = projectOf(await read(), 'app')
    // one 25, two 5, forwarded 15, over 75 minutes
    expect(ci.heads).toBe(4)
    expect(ci.headP50Minutes).toBeCloseTo(20, 6)
    expect(ci.headP90Minutes).toBeCloseTo(60, 6)
  })

  test('steps seconds apart are one check, a step ten minutes later starts a second', async () => {
    const { check } = projectOf(await read(), 'app')
    // /w/a r1: 300 s and 60 s; /w/b r1: 120 s; /w/a r2: 30 s
    expect(check.run.runs).toBe(4)
    expect(check.run.p50Ms).toBeCloseTo(1.5 * MIN, 3)
    expect(check.run.p90Ms).toBeCloseTo(4.1 * MIN, 3)
  })

  test('a project with no CI shows null', async () => {
    const lib = projectOf(await read(), 'lib')
    expect(lib.ci).toMatchObject({ heads: 0, headP50Minutes: null, headP90Minutes: null })
    expect(lib.check.run).toEqual({ runs: 1, p50Ms: MIN, p90Ms: MIN })
  })

  test('the three windows before carry the same figures, newest first', async () => {
    const { history } = projectOf(await read(), 'app')
    expect(history.map((w) => [w.from, w.to])).toEqual(
      [1, 2, 3].map((k) => [
        new Date(NOW.getTime() - (k + 1) * HOURS * 60 * MIN).toISOString(),
        new Date(NOW.getTime() - k * HOURS * 60 * MIN).toISOString(),
      ]),
    )
    expect(history[0]).toMatchObject({ closedIssues: 1, checkRuns: 1, checkP50Ms: 10 * MIN, heads: 0 })
    expect(history[1]).toMatchObject({ closedIssues: 0, checkRuns: 0, checkP50Ms: null, heads: 1, headP50Minutes: 8 })
    expect(history[2]).toMatchObject({ checkRuns: 0, heads: 0, headP90Minutes: null })
  })

  test('the counting epoch cuts a window and leaves out the ones before it', async () => {
    const epoch = t('09:00:00', '11-05')
    const { history } = projectOf(await read(epoch), 'app')
    expect(history.map((w) => w.from)).toEqual([t('12:00:00', '11-05').toISOString(), epoch.toISOString()])
    // the head of 11-05 ended before the epoch
    expect(history[1]?.heads).toBe(0)
  })

  test('a window that ends at the epoch is left out', () => {
    const current = { from: t('12:00:00', '11-06'), to: NOW }
    expect(windowsOf(current, HOURS, current.from)).toEqual([current])
  })
})

describe('a head whose run was run again', () => {
  afterAll(async () => {
    await sql`DELETE FROM factory.ci_runs WHERE repo = 'rerun'`
  })

  test('a head is timed by its first attempt; a rerun 20 hours later is one rerun, not part of the head', async () => {
    const attempt = (n: number, start: string, end: string, conclusion: string, day: string) =>
      sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at, finished_at, conclusion)
        VALUES ('rerun', 777, 'CI', 'pull_request', 'b', 'sha777', ${n}, ${t(start, day)}, ${t(start, day)}, ${t(end, day)}, ${conclusion})`
    await attempt(1, '14:00:00', '14:30:00', 'failure', '11-06')
    // 20 hours after the first attempt started, and it ran 10 minutes
    await attempt(2, '10:00:00', '10:10:00', 'success', '11-07')
    try {
      const { ci } = projectOf(await read(), 'rerun')
      expect(ci.heads).toBe(1)
      expect(ci.headP50Minutes).toBeCloseTo(30, 6)
      expect(ci.reruns).toBe(1)
    } finally {
      await sql`DELETE FROM factory.ci_runs WHERE repo = 'rerun'`
    }
  })

  test('a head whose first attempt the ledger never stored is left out; its rerun is not its time', async () => {
    await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at, finished_at, conclusion)
      VALUES ('rerun', 778, 'CI', 'pull_request', 'b', 'sha778', 2, ${t('10:00:00', '11-07')}, ${t('10:00:00', '11-07')}, ${t('10:10:00', '11-07')}, 'success')`
    try {
      const { ci } = projectOf(await read(), 'rerun')
      expect(ci.heads).toBe(0)
      expect(ci.headP50Minutes).toBeNull()
      expect(ci.reruns).toBe(1)
    } finally {
      await sql`DELETE FROM factory.ci_runs WHERE repo = 'rerun'`
    }
  })
})
