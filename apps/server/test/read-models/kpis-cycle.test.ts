import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { KpiModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { readKpis } from '../../src/read/kpis.ts'
import { dollarsBySeat } from '../../src/read/kpis-cycle.ts'
import { boundedRead } from '../../src/read/bounded.ts'
import { readAccount } from '../../src/read/throughput-account.ts'
import type { Fact } from '../../src/read/kpis-seats.ts'

/** The cycle figures count Issues that shipped; the figures beside them say what the median hides. */
let db: TestCluster
let sql: SQL
const statementTimeout = async (tx: SQL): Promise<string> => {
  const rows: { v: string }[] = await tx`SELECT current_setting('statement_timeout') AS v`
  const value = rows[0]?.v
  if (value === undefined) throw new Error('statement_timeout cannot be read')
  return value
}
const NOW = new Date('2026-11-07T12:00:00Z')
const H = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * H)

let seq = 0
async function filed(id: string, at: Date) {
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${++seq}`}, ${id}, ${`key_${seq}`}, 'filed', '{}'::jsonb, 'factory', ${at}, 'applied', 1, NULL, 'settling')`
}

async function closed(id: string, filedAt: Date, closedAt: Date, outcome: string) {
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', ${outcome}, 2)`
  await filed(id, filedAt)
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${++seq}`}, ${id}, ${`key_${seq}`}, 'closed', '{}'::jsonb, 'lead', ${closedAt}, 'applied', 2, 'working', 'closed', ${outcome})`
}

async function open(id: string, state: string, filedAt: Date, waitReason: string | null) {
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, 'app', ${state}, ${waitReason}, 1)`
  await filed(id, filedAt)
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  // shipped: cycles of 1 h, 2 h and 4 h
  await closed('issue_1', ago(10), ago(9), 'done')
  await closed('issue_2', ago(20), ago(18), 'done')
  await closed('issue_3', ago(30), ago(26), 'healed')
  // closed without shipping: no cycle
  await closed('issue_4', ago(100), ago(1), 'dropped')
  await closed('issue_5', ago(50), ago(2), 'cancelled')
  // open: issue_6 is the oldest
  await open('issue_6', 'waiting', ago(40), 'dependency')
  await open('issue_7', 'working', ago(5), null)
})

afterAll(() => db.stop())

const read = async () => {
  const model = KpiModel.parse(await readKpis(sql, { now: NOW, days: 7 }))
  const cycle = model.kpis.find((k) => k.key === 'cycle_p50')
  if (!cycle) throw new Error('no cycle_p50')
  return cycle
}

describe('the cycle counts shipped Issues only', () => {
  test('the median, its p90 and the oldest open Issue stand over done and healed closes', async () => {
    const cycle = await read()
    expect(cycle).toMatchObject({ value: 2 * H, n: 3 })
    const beside = new Map(cycle.beside.map((p) => [p.key, p]))
    // 2 h + 0.8 of the way to 4 h
    expect(beside.get('cycle_p90')?.value).toBeCloseTo(3.6 * H, -3)
    expect(beside.get('oldest_open')).toMatchObject({ value: 40 * H, unit: 'ms' })
    expect(beside.get('oldest_open')?.label).toContain('issue_6')
    expect(beside.get('oldest_open')?.label).toContain('waiting: dependency')
    expect(beside.get('closed_dropped_cancelled')).toMatchObject({ value: 2, unit: 'count' })
  })

  test('CI runs and failed runs per closed Issue come from the throughput scorecard', async () => {
    await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at, conclusion)
      VALUES ('app', 1, 'CI', 'pull_request', 'b', 'a', ${ago(5)}, ${ago(5)}, ${ago(4.9)}, 'success'),
        ('app', 2, 'CI', 'pull_request', 'b', 'c', ${ago(4)}, ${ago(4)}, ${ago(3.9)}, 'failure')`
    const beside = new Map((await read()).beside.map((p) => [p.key, p]))
    const runs = beside.get('ci_runs:app')
    const failed = beside.get('ci_failed:app')
    // the five Issues of the fixture closed in the window: runs and failed runs divide by them
    expect(runs).toMatchObject({ count: 2, n: 5, unit: 'per_issue' })
    expect(runs?.value).toBeCloseTo(2 / 5, 6)
    expect(failed).toMatchObject({ count: 1, n: 5 })
    const window = { from: ago(7 * 24), to: NOW }
    const { project } = await boundedRead(sql, 5_000, (tx) =>
      readAccount(tx, window.from, window.to, { hours: 7 * 24, epoch: window.from, ciCapJobs: 40 }),
    )
    const card = project.find((p) => p.repo === 'app')
    expect([runs?.count, failed?.count, runs?.n]).toEqual([card?.ci.runs, card?.ci.failedRuns, card?.closedIssues])
  })

  test('the CI parts are read when the cycle read runs inside a caller transaction', async () => {
    const cycle = await sql.begin(async (tx) => {
      const model = KpiModel.parse(await readKpis(tx, { now: NOW, days: 7 }))
      return model.kpis.find((k) => k.key === 'cycle_p50')
    })
    expect(cycle?.beside.find((p) => p.key === 'ci_runs:app')).toMatchObject({ count: 2, n: 5 })
  })

  test('a read inside a caller transaction gives the caller its statement timeout back', async () => {
    const [before, after] = await sql.begin(async (tx) => {
      const start = await statementTimeout(tx)
      await readKpis(tx, { now: NOW, days: 7 })
      return [start, await statementTimeout(tx)]
    })
    expect(after).toBe(before)
  })

  test('a dropped Issue changes no cycle figure', async () => {
    const before = await read()
    await closed('issue_8', ago(60), ago(3), 'dropped')
    const after = await read()
    expect(after.value).toBe(before.value)
    expect(after.n).toBe(before.n)
    const p90 = (k: typeof before) => k.beside.find((p) => p.key === 'cycle_p90')?.value
    expect(p90(after)).toBe(p90(before))
    // only the count of closes it is counted in moves
    expect(after.beside.find((p) => p.key === 'closed_dropped_cancelled')?.value).toBe(3)
  })
})

const fact = (id: string, seat: Fact['seat'], tier: string): Fact => ({
  issue_id: id,
  seat,
  tier,
  effort: 'high',
  role: null,
  first_watch_role: null,
  size: null,
  moved_up: false,
  lead_move_up: false,
  started_at: NOW,
  first_watch: null,
  first_watch_light: null,
  first_watch_move_up: null,
  regressions: 0,
  refusals: 0,
  cycle_ms: null,
  working_ms: 0,
})

describe('dollars per done Issue by seat', () => {
  test('a seat’s dollars divide by its Issues, and the strong tier’s share is over all lead dollars', () => {
    const facts = [
      fact('issue_1', 'lead', 'sonnet'),
      fact('issue_2', 'lead', 'sonnet'),
      fact('issue_3', 'filed', 'opus'),
      fact('issue_4', 'light', 'haiku'),
    ]
    const dollars = new Map([
      ['issue_1', 2],
      ['issue_2', 4],
      ['issue_3', 24],
      ['issue_4', 0],
    ])
    const parts = dollarsBySeat(facts, dollars)
    const byKey = new Map(parts.map((p) => [p.key, p.value]))
    expect(byKey.get('done_cost:lead')).toBe(3)
    expect(byKey.get('done_cost:filed:opus:high')).toBe(24)
    expect(byKey.get('done_cost:light')).toBe(0)
    expect(byKey.get('strong_dollar_share')).toBeCloseTo(0.8, 6)
  })
})
