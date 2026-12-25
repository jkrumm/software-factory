import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { issueCosts } from '../../src/read/issue-costs.ts'
import { costOfIssueAttempts, readOpenGate, readSeatKpis } from '../../src/read/kpis-seats.ts'

/**
 * The open seat over a real Postgres: ten Issues the light rule seated on the open row and ten on the light row, all
 * passed on their first watch. The open seat's gateway rows bind to the spawn key (`lead-<n>-<attempt>`, or its OpenCode
 * session `ses_lead-<n>-<attempt>`), never to a Claude session a hook reported.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-17T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const W = { from: ago(7 * 24), to: NOW }

let events = 0
async function event(issue: string, version: number, kind: string, at: Date, payload: Record<string, unknown>) {
  events += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${events}`}, ${issue}, ${`key_${events}`}, ${kind}, ${payload}, 'factory', ${at}, 'applied', ${version},
      ${kind === 'filed' ? null : 'working'}, ${kind === 'filed' ? 'settling' : 'working'})`
}

type Kind = 'open' | 'light' | 'open-lead' | 'lead' | 'open-strong' | 'strong'

/** the seat a first lead started on, as `lead_started` stores it; `open` is the light rung's row before the ladder */
const SEATS: Record<Kind, Record<string, unknown>> = {
  open: { tier: 'open', effort: 'high', role: 'open', rule: 'kind:docs', program: 'opencode' },
  light: { tier: 'haiku', effort: 'high', role: 'light', rule: 'kind:docs' },
  'open-lead': { tier: 'open-lead', effort: 'high', role: 'open-lead', program: 'opencode', moveUp: true },
  lead: { tier: 'sonnet', effort: 'high', role: 'lead' },
  'open-strong': { tier: 'open-strong', effort: 'high', role: 'open-strong', program: 'opencode' },
  strong: { tier: 'opus', effort: 'high', role: 'strong' },
}

async function lead(n: number, kind: Kind) {
  const issue = `issue_${n}`
  const seat = SEATS[kind]
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'working', 3)`
  // a filed strong seat is what the strong row's Issues start on
  await event(
    issue,
    1,
    'filed',
    ago(10),
    kind === 'strong' || kind === 'open-strong' ? { seat: { role: 'strong' } } : {},
  )
  await event(issue, 2, 'lead_started', ago(9), { attempt: 1, terminal: 't', seat })
  await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, started_at, tier, effort, program)
    VALUES (${issue}, 1, ${`b-${n}`}, ${ago(9)}, ${ago(9)}, ${seat.tier}, 'high', ${seat.program ?? null})`
  await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
    VALUES (${`w:${issue}`}, ${issue}, 1, 1, ${ago(2)}, 0, 'passed', ${ago(1)})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (let n = 1; n <= 10; n += 1) await lead(n, 'open')
  for (let n = 11; n <= 20; n += 1) await lead(n, 'light')
  for (let n = 21; n <= 30; n += 1) await lead(n, 'open-lead')
  for (let n = 31; n <= 40; n += 1) await lead(n, 'lead')
  for (let n = 41; n <= 50; n += 1) await lead(n, 'open-strong')
  for (let n = 51; n <= 60; n += 1) await lead(n, 'strong')
  await sql`CREATE SCHEMA usage`
  await sql`CREATE TABLE usage.sessions (id bigint PRIMARY KEY, source_session_id text, issue_id text)`
  await sql`CREATE TABLE usage.records_unique (session_id bigint, cost_usd numeric, source text, lane_detail jsonb)`
  // the gateway's rows of two open leads: one under the spawn key, one under the OpenCode session of the key
  await sql`INSERT INTO usage.sessions VALUES (1, 'lead-1-1', NULL), (2, 'ses_lead-2-1', NULL)`
  await sql`INSERT INTO usage.records_unique VALUES (1, 2.5), (2, 1.5)`
})

afterAll(async () => {
  await db.stop()
})

const costs = () => issueCosts(sql, 5_000)

describe('the open seat', () => {
  test('is its own row with dollars per Issue from the gateway rows of its spawn keys; its Issues leave the light row', async () => {
    const { rows, delivery } = await readSeatKpis(sql, W, { now: NOW, cost: costs() })
    expect(rows.map((row) => row.seat)).toEqual(['light', 'open-light', 'open-lead', 'open-strong', 'lead', 'filed'])
    // the light rung's row before the ladder (role open) reads as open-light
    const open = rows.find((row) => row.seat === 'open-light')
    expect(open).toMatchObject({ tier: null, issues: 10, firstWatches: 10, firstPassRate: 1, movedUp: 0 })
    expect(open?.costPerIssue).toBeCloseTo(0.4)
    expect(rows.find((row) => row.seat === 'light')).toMatchObject({ issues: 10 })
    expect(rows.find((row) => row.seat === 'open-lead')).toMatchObject({ issues: 10, movedUp: 0 })
    expect(rows.find((row) => row.seat === 'open-strong')).toMatchObject({ issues: 10 })
    expect(rows.find((row) => row.seat === 'lead')).toMatchObject({ issues: 10 })
    expect(delivery.light.issues).toBe(10)
    expect(delivery.lead.issues).toBe(10)
  })

  test("an open lead's records the usage side has not linked to a session yet count too", async () => {
    await sql`INSERT INTO usage.records_unique VALUES
      (NULL, 0.5, 'gateway', ${{ session: 'lead-1-1' }}), (NULL, 0.25, 'gateway', ${{ session: 'ses_lead-3-1' }}),
      (NULL, 9, 'gateway', ${{ session: 'lead-99-1' }})`
    try {
      expect(await costs().ofIssues(['issue_1', 'issue_2', 'issue_3'])).toBeCloseTo(4.75)
      const attempts = await costOfIssueAttempts(sql, ['issue_1', 'issue_2', 'issue_3'])
      expect([...(attempts ?? [])].toSorted()).toEqual([
        ['issue_1', 3],
        ['issue_2', 1.5],
        ['issue_3', 0.25],
      ])
    } finally {
      await sql`DELETE FROM usage.records_unique WHERE source = 'gateway'`
    }
  })

  test("the gate is open while unmeasured or not shown worse, closed once a measured pass rate is far under light's", async () => {
    expect(await readOpenGate(sql, { now: NOW, cost: costs() })).toBe(true)
    await sql`UPDATE factory.quality_watches SET answer = 'regressed' WHERE issue_id IN ('issue_1', 'issue_2', 'issue_3', 'issue_4', 'issue_5')`
    expect(await readOpenGate(sql, { now: NOW, cost: costs() })).toBe(false)
    // too few finished first watches on the open seat is no reading
    await sql`DELETE FROM factory.quality_watches WHERE issue_id IN ('issue_6', 'issue_7')`
    expect(await readOpenGate(sql, { now: NOW, cost: costs() })).toBe(true)
  })

  test.each([
    ['lead', ['issue_21', 'issue_22', 'issue_23', 'issue_24', 'issue_25'], ['issue_26', 'issue_27']],
    ['strong', ['issue_41', 'issue_42', 'issue_43', 'issue_44', 'issue_45'], ['issue_46', 'issue_47']],
  ] as const)(
    'the %s rung is read against its own Claude row, and the light rung is not touched',
    async (rung, worse, rest) => {
      expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung })).toBe(true)
      await sql`UPDATE factory.quality_watches SET answer = 'regressed' WHERE issue_id IN ${sql([...worse])}`
      expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung })).toBe(false)
      // the other rung's gate reads its own figures
      expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung: rung === 'lead' ? 'strong' : 'lead' })).toBe(true)
      // too few finished first watches on the open seat is no reading
      await sql`DELETE FROM factory.quality_watches WHERE issue_id IN ${sql([...rest])}`
      expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung })).toBe(true)
    },
  )

  test("an Issue the open lead handed up is a failed pass, and a Claude lead's first watch after the move is not the open seat's", async () => {
    const openLead = async () =>
      (await readSeatKpis(sql, W, { now: NOW, cost: costs() })).rows.find((row) => row.seat === 'open-lead')
    const before = await openLead()
    // the open rung's own first watches are too few to measure: unmeasured is not worse
    expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung: 'lead' })).toBe(true)
    const moved = Array.from({ length: 10 }, (_, i) => 61 + i)
    for (const n of moved) {
      const issue = `issue_${n}`
      await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'working', 3)`
      await event(issue, 1, 'filed', ago(10), {})
      await event(issue, 2, 'lead_started', ago(9), { attempt: 1, terminal: 't', seat: SEATS['open-lead'] })
      await event(issue, 3, 'moved_up', ago(8), { attempt: 1, why: 'the lead stalled 2 times', to: 'strong' })
      await event(issue, 4, 'lead_started', ago(7), { attempt: 2, terminal: 't', seat: SEATS.strong })
      await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
        VALUES (${`w:${issue}`}, ${issue}, 2, 1, ${ago(2)}, 0, 'passed', ${ago(1)})`
    }
    const after = await openLead()
    expect(after?.issues).toBe((before?.issues ?? 0) + 10)
    expect(after?.firstWatches).toBe(before?.firstWatches ?? 0)
    expect(after?.movedUp).toBe(10)
    // ten Issues the open lead handed up are ten failed passes, however well the strong lead did after them
    expect(await readOpenGate(sql, { now: NOW, cost: costs(), rung: 'lead' })).toBe(false)
    const ids = moved.map((n) => `issue_${n}`)
    await sql`DELETE FROM factory.quality_watches WHERE issue_id IN ${sql(ids)}`
    await sql`DELETE FROM factory.issue_events WHERE issue_id IN ${sql(ids)}`
    await sql`DELETE FROM factory.issues WHERE id IN ${sql(ids)}`
  })
})
