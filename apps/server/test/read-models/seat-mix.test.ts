import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { SeatsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { readSeats } from '../../src/read/seats-model.ts'

/**
 * The seat mix over a real Postgres. This week: two small Issues on the light row (one moved up) and one on the lead row
 * that shipped and drew a fix a day later. A week earlier: one lead Issue whose watch regressed. And one Issue from
 * before the counting epoch, inside the window the epoch cuts.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-29T12:00:00Z')
const ago = (days: number): Date => new Date(NOW.getTime() - days * 24 * 3_600_000)
const EPOCH = ago(20)

let events = 0
async function event(issue: string, version: number, kind: string, at: Date, payload: Record<string, unknown>) {
  events += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${events}`}, ${issue}, ${`key_${events}`}, ${kind}, ${payload}, 'factory', ${at}, 'applied', ${version},
      ${version === 1 ? null : 'working'}, 'working')`
}

/** An Issue filed, sized by triage when `size` is given, and started at `at` on the light or the lead row. */
async function started(issue: string, at: Date, row: 'light' | 'lead', size: string | null = null) {
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'working', 3)`
  await event(issue, 1, 'filed', at, {})
  if (size !== null) await event(issue, 2, 'settled', at, { size })
  const seat =
    row === 'light'
      ? { tier: 'haiku', effort: 'high', role: 'light', rule: 'size:small' }
      : { tier: 'sonnet', effort: 'high', role: 'lead' }
  await event(issue, 3, 'lead_started', at, { attempt: 1, terminal: 't', seat })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`

  await started('issue_1', ago(2), 'light', 'small')
  await started('issue_2', ago(2), 'light', 'small')
  await event('issue_2', 4, 'moved_up', ago(1), { attempt: 1, why: 'beyond its seat' })

  await started('issue_3', ago(5), 'lead')
  await sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
    VALUES ('ev_3', 'issue_3', 1, 'ship_3', 'commits', ${ago(4.5)},
      ${{ landedAt: ago(4.5).toISOString(), landedRange: { base: 'a', head: 'b' }, commits: ['shipped'], paths: ['x.ts'] }})`
  await sql`INSERT INTO factory.landed_commits (evidence_id, repo, sha, landed_at) VALUES ('ev_3', 'app', 'shipped', ${ago(4.5)})`
  await sql`INSERT INTO factory.fix_scans (repo, sha, committed_at, code_lines, scanned_at)
    VALUES ('app', 'fix', ${ago(3.5)}, 10, ${NOW})`
  await sql`INSERT INTO factory.fix_links (repo, fix_sha, blamed_sha, lines, share) VALUES ('app', 'fix', 'shipped', 5, 0.5)`

  await started('issue_4', ago(10), 'lead')
  await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
    VALUES ('w4', 'issue_4', 1, 1, ${ago(9)}, 0, 'regressed', ${ago(9)})`

  // 20.5 days ago: inside the third window back, before the epoch
  await started('issue_5', ago(20.5), 'light', 'small')
})

afterAll(async () => {
  await db.stop()
})

describe('the seat mix over time', () => {
  const read = async (epoch: Date | null) =>
    SeatsModel.parse(await readSeats(sql, { now: NOW, days: 7, epoch, usageTimeoutMs: 5_000 }))

  test('shares the window by tier and gives the light row’s move-up share by size', async () => {
    const { mix } = await read(EPOCH)
    expect(mix.tiers.map((t) => [t.tier, t.issues])).toEqual([
      ['haiku', 2],
      ['sonnet', 1],
    ])
    expect(mix.tiers[0]?.share).toBeCloseTo(2 / 3)
    expect(mix.lightBySize).toEqual([
      { size: 'small', issues: 2, movedUp: 1, movedUpShare: 0.5 },
      { size: 'medium', issues: 0, movedUp: 0, movedUpShare: null },
      { size: 'large', issues: 0, movedUp: 0, movedUpShare: null },
      { size: 'none', issues: 0, movedUp: 0, movedUpShare: null },
    ])
  })

  test('leaves out what lies before the counting epoch', async () => {
    const { history } = await read(EPOCH)
    expect(history.map((h) => h.window.from)).toEqual([EPOCH.toISOString(), ago(14).toISOString()])
    expect(history[0]?.tiers).toEqual([])
    expect(history[0]?.light).toEqual({ issues: 0, movedUp: 0, movedUpShare: null })
    expect(history[1]?.tiers).toEqual([{ tier: 'sonnet', issues: 1, share: 1 }])
    expect(history[1]?.seats.find((row) => row.seat === 'lead')).toMatchObject({
      issues: 1,
      regressions: 1,
      regressionsPerIssue: 1,
    })
    // without an epoch: the five windows before, the early Issue in the third back
    const uncut = await read(null)
    expect(uncut.history).toHaveLength(5)
    expect(uncut.history[3]?.light.issues).toBe(1)
  })

  test('starts the current window at the epoch when it falls inside it', async () => {
    // 30 days back is before the epoch: the mix, the seat rows and the window start at it, so issue_5 is left out
    const cut = SeatsModel.parse(await readSeats(sql, { now: NOW, days: 30, epoch: EPOCH, usageTimeoutMs: 5_000 }))
    expect(cut.window.from).toBe(EPOCH.toISOString())
    expect(cut.history).toEqual([])
    expect(cut.mix.lightBySize[0]?.issues).toBe(2)
    expect(cut.seats.rows.reduce((sum, row) => sum + row.issues, 0)).toBe(4)
  })

  test('gives each seat row the share of its shipped Issues that drew a fix', async () => {
    const { seats } = await read(EPOCH)
    expect(seats.rows.map((row) => [row.seat, row.fixFollow])).toEqual([
      ['light', null],
      ['open-light', null],
      ['open-lead', null],
      ['open-strong', null],
      ['lead', 1],
    ])
  })
})
