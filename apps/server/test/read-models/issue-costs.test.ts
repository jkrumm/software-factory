import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { installTelemetry, type LogRecord } from '../../src/kernel/telemetry.ts'
import { issueCosts } from '../../src/read/issue-costs.ts'
import { forgetCauses } from '../../src/read/report-cause.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** The dollars of groups of Issues over a real Postgres, where one Claude session belongs to two Issues. */
let db: TestCluster
let sql: SQL
const AT = new Date('2026-11-17T12:00:00Z')

async function reported(issue: string, attempt: number, claude: string) {
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
    VALUES (${`h-${issue}-${attempt}-${claude}`}, ${`lead-${issue}-${attempt}`}, ${issue}, ${attempt}, 'session_started', ${AT}, ${AT},
      ${{ claudeSessionId: claude }})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (const issue of ['issue_1', 'issue_2', 'issue_3', 'issue_4']) {
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'working', 1)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`e-${issue}`}, ${issue}, ${`k-${issue}`}, 'lead_started', ${{ attempt: 1 }}, 'factory', ${AT}, 'applied', 1, 'queued', 'working')`
  }
  await reported('issue_1', 1, 'own-1')
  await reported('issue_1', 1, 'both')
  await reported('issue_2', 1, 'both')
  await reported('issue_3', 1, 'own-3')
})

afterAll(async () => {
  await db.stop()
})

test('without the usage schema a figure is null, never zero, and no Issue costs nothing', async () => {
  const costs = issueCosts(sql, 5_000)
  expect(await costs.ofIssues(['issue_1'])).toBeNull()
  expect(await costs.ofAttempts([{ issue_id: 'issue_1', attempt: 1 }])).toBeNull()
  expect(await costs.ofIssues([])).toBe(0)
})

test('a session two Issues share counts in full for each and once for a group of both, asked first or after all of them', async () => {
  await sql`CREATE SCHEMA usage`
  await sql`CREATE TABLE usage.sessions (id bigint PRIMARY KEY, source_session_id text, issue_id text)`
  await sql`CREATE TABLE usage.records_unique (session_id bigint, cost_usd numeric, source text, lane_detail jsonb)`
  // both: with a subagent; tagged-4: reported by a hook of Issue 3, tagged by usage with Issue 4
  await sql`INSERT INTO usage.sessions VALUES (1, 'own-1', '1'), (2, 'both', NULL), (3, 'both:agent', NULL), (4, 'own-3', '4')`
  await sql`INSERT INTO usage.records_unique VALUES (1, 1, NULL, NULL), (2, 2, NULL, NULL), (2, 2, NULL, NULL),
    (3, 4, NULL, NULL), (4, 8, NULL, NULL), (NULL, 16, 'gateway', ${{ session: 'lead-2-1' }}), (NULL, 32, 'gateway', ${{ session: 'lead-99-1' }})`
  const groups: [string[], number][] = [
    [['issue_1'], 9],
    [['issue_2'], 24],
    [['issue_1', 'issue_2'], 25],
    [['issue_3'], 8],
    [['issue_4'], 8],
    [['issue_3', 'issue_4'], 8],
    [['issue_1', 'issue_2', 'issue_3', 'issue_4', 'issue_1'], 33],
  ]
  const primed = issueCosts(sql, 5_000)
  expect(await primed.ofIssues(['issue_1', 'issue_2', 'issue_3', 'issue_4'])).toBe(33)
  const inTurn = issueCosts(sql, 5_000)
  for (const [issues, dollars] of groups) {
    expect(await issueCosts(sql, 5_000).ofIssues(issues)).toBe(dollars)
    expect(await primed.ofIssues(issues)).toBe(dollars)
    expect(await inTurn.ofIssues(issues)).toBe(dollars)
  }
})

test('once it asked for all Issues, no group is read again', async () => {
  const costs = issueCosts(sql, 5_000)
  await costs.ofIssues(['issue_1', 'issue_2', 'issue_3'])
  await sql`UPDATE usage.records_unique SET cost_usd = cost_usd + 100 WHERE session_id = 1`
  try {
    expect(await costs.ofIssues(['issue_1', 'issue_3'])).toBe(17)
    expect(await issueCosts(sql, 5_000).ofIssues(['issue_1', 'issue_3'])).toBe(117)
  } finally {
    await sql`UPDATE usage.records_unique SET cost_usd = cost_usd - 100 WHERE session_id = 1`
  }
})

test('an attempt has the sessions its hooks reported and its spawn ids, not one usage only tagged', async () => {
  const attempts = ['issue_1', 'issue_3', 'issue_4'].map((issue_id) => ({ issue_id, attempt: 1 }))
  const cost = await issueCosts(sql, 5_000).ofAttempts(attempts)
  expect([...(cost ?? [])]).toEqual([
    ['issue_1#1', 9],
    ['issue_3#1', 8],
    ['issue_4#1', 0],
  ])
  expect((await issueCosts(sql, 5_000).ofAttempts([{ issue_id: 'issue_2', attempt: 1 }]))?.get('issue_2#1')).toBe(24)
})

test('a broken usage query answers null and reports its cause in one line for two reads', async () => {
  const lines: LogRecord[] = []
  forgetCauses()
  const restore = installTelemetry({
    open: () => ({ end: () => {}, traceparent: () => '' }),
    log: (line) => void lines.push(line),
  })
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  await sql`ALTER TABLE usage.records_unique RENAME COLUMN cost_usd TO cost_gone`
  try {
    expect(await issueCosts(sql, 5_000).ofIssues(['issue_1'])).toBeNull()
    expect(await issueCosts(sql, 5_000).ofIssues(['issue_1'])).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  } finally {
    warn.mockRestore()
    restore()
    await sql`ALTER TABLE usage.records_unique RENAME COLUMN cost_gone TO cost_usd`
  }
  expect(lines.map((line) => [line.event, line.attrs])).toEqual([
    [
      'read.not_measured',
      { ref: 'issue.costs', 'error.type': 'PostgresError', 'error.code': '42703', 'limit.ms': 5000 },
    ],
  ])
})
