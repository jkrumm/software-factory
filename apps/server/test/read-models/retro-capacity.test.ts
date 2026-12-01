import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { RetroModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { capacityFigures, OVER_HIGH_PER_DAY, tuneConstant, WAIT_HIGH_MS } from '../../src/read/capacity-tuning.ts'
import { seedFinding } from '../seed-ledger.ts'
import { readRetro } from '../../src/read/retro.ts'

/** The retro's capacity half: the figures against plain SQL, the ledger resolving a capacity key, the fixed tuning rules. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const DAYS = 7
const FROM = new Date(NOW.getTime() - DAYS * 24 * 3_600_000)
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const constants = {
  leadsPerAccount: 3,
  accountLeads: {},
  loadCeiling: 8,
  slots: 2,
  slotExtraLoad: 12,
  allowanceMaxBonus: 2,
  reaperGraceMs: 300_000,
  swapoutCeilingMb: 2048,
  swapCeilingPct: 80,
  loadPerCore: 3,
  processCap: 1800,
  cores: 12,
}

let keys = 0
const event = (issue: string, version: number, kind: string, at: Date, to: string, from: string | null) => sql`
  INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
  VALUES (${`event_${++keys}`}, ${issue}, ${`key_${keys}`}, ${kind}, '{}'::jsonb, 'factory', ${at}, 'applied', ${version}, ${from}, ${to})`

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  // two Issues closed in the window; issue_9 closed and shipped before it (its retro signal is measured after the ship)
  for (const [id, closed] of [
    ['issue_1', ago(48)],
    ['issue_2', ago(24)],
  ] as const) {
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', 'done', 2)`
    await event(id, 1, 'filed', ago(100), 'settling', null)
    await event(id, 2, 'closed', closed, 'closed', 'working')
  }
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_9', 'app', 'closed', 'done', 3)`
  await event('issue_9', 1, 'filed', ago(400), 'settling', null)
  await event('issue_9', 2, 'shipped', ago(300), 'watching', 'working')
  await event('issue_9', 3, 'closed', ago(290), 'closed', 'watching')
  // 30 host minutes, 12 of them over the ceiling of 8
  for (let m = 0; m < 30; m++)
    await sql`INSERT INTO factory.host_samples (at, load, leads, queued, seats, load_ceiling)
      VALUES (${new Date(ago(10).getTime() + m * 60_000)}, ${m < 12 ? 9 : 3}, 1, 2, 3, 8)`
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES ('signal_c1', 'agent:software-factory', 'request', 'factory', 'agent', 'app', 'c1', 'Fewer minutes over the ceiling',
      ${'Retro: 2026-10-20 kpi=minutes_over_ceiling_per_day before=9 direction=down'}, ${ago(400)}, 'filed', 'issue_9')`
})
afterAll(() => db.stop())

describe('the retro bundle carries the capacity loop', () => {
  test('without settings the capacity is null and a capacity marker has no number', async () => {
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: DAYS }))
    expect(model.capacity).toBeNull()
    expect(model.ledger[0]).toMatchObject({ kpi: 'minutes_over_ceiling_per_day', now: null, moved: null })
  })

  test('the throughput part follows the window up to 14 days, drops the lead list and survives the redaction', async () => {
    await seedFinding(sql, {
      id: 'finding_1',
      project: 'app',
      kpi: 'failed_run_minutes',
      before: 60,
      target: 30,
      unit: 'minutes',
      costMinutes: 120,
      filedAt: ago(30),
      status: 'open',
    })
    const week = RetroModel.parse(await readRetro(sql, { now: NOW, days: DAYS }))
    expect(week.throughput.hours).toBe(168)
    const month = RetroModel.parse(await readRetro(sql, { now: NOW, days: 30, redact: true }))
    expect(month.throughput.hours).toBe(336)
    expect(month.throughput.lead).not.toHaveProperty('issues')
    expect(month.throughput.improvements.map((f) => [f.id, f.project, f.status])).toEqual([
      ['finding_1', 'app', 'open'],
    ])
    // the two Issues closed inside the week are the project's closed Issues, with or without a lead
    expect(week.throughput.project.find((p) => p.repo === 'app')?.closedIssues).toBe(2)
    expect(week.throughput.host.byCause).toHaveLength(7)
  })

  test('the figures are per day and match SQL; the ledger measures a capacity key against the window', async () => {
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: DAYS, capacityConstants: constants }))
    const figure = (key: string) => model.capacity?.figures.find((f) => f.key === key)?.value

    const [closed] = await sql`SELECT count(*)::float8 / ${DAYS} AS v FROM factory.issue_events
      WHERE result = 'applied' AND to_state = 'closed' AND at >= ${FROM} AND at < ${NOW}`
    const [over] = await sql`SELECT count(*)::float8 / ${DAYS} AS v FROM factory.host_samples
      WHERE load > load_ceiling AND at >= ${FROM} AND at < ${NOW}`
    expect(figure('closed_per_day')).toBeCloseTo(Number(closed.v), 9)
    expect(figure('closed_per_day')).toBeCloseTo(2 / DAYS, 9)
    expect(figure('minutes_over_ceiling_per_day')).toBeCloseTo(Number(over.v), 9)
    expect(figure('minutes_over_ceiling_per_day')).toBeCloseTo(12 / DAYS, 9)
    expect(figure('slot_wait_p90_ms')).toBeNull()

    // 12 / 7 = 1.7 minutes a day against 9 before: the whole window is after the ship
    expect(model.ledger[0]).toMatchObject({
      kpi: 'minutes_over_ceiling_per_day',
      before: 9,
      measured: 'after',
      moved: 'better',
    })
    expect(model.ledger[0]?.now).toBeCloseTo(12 / DAYS, 9)
    // nothing is out of range at 1.7 minutes a day
    expect(model.capacity?.tune).toBeNull()
  })
})

describe('the fixed tuning rules', () => {
  const loop = (over: number, p90: number | null) =>
    capacityFigures({
      days: 1,
      throughput: { total: 5, perDay: [] },
      minutesOverCeiling: { total: over, perDay: [] },
      slotWait: {
        n: p90 === null ? 0 : 3,
        p50Ms: p90,
        p90Ms: p90,
        perDayP50: [],
        byReason: [],
        byRepo: [],
      },
    })

  test('too long over the ceiling lowers the allowance bonus first, then the leads per account, and nothing after', () => {
    const figures = loop(OVER_HIGH_PER_DAY, null)
    expect(tuneConstant(figures, constants)).toMatchObject({ constant: 'allowanceMaxBonus', direction: 'down' })
    expect(tuneConstant(figures, { ...constants, allowanceMaxBonus: 0 })).toMatchObject({
      constant: 'leadsPerAccount',
      direction: 'down',
    })
    expect(tuneConstant(figures, { ...constants, allowanceMaxBonus: 0, leadsPerAccount: 1 })).toBeNull()
  })

  test('no wait on a quiet machine, or a long one on a loaded one, names no setting', () => {
    expect(tuneConstant(loop(5, null), constants)).toBeNull()
    expect(tuneConstant(loop(OVER_HIGH_PER_DAY / 2, WAIT_HIGH_MS), constants)).toBeNull()
  })

  test('a long slot wait on a quiet machine raises the base slots', () => {
    const figures = loop(0, WAIT_HIGH_MS)
    expect(tuneConstant(figures, constants)).toMatchObject({ constant: 'slots', direction: 'up' })
    expect(tuneConstant(loop(0, WAIT_HIGH_MS - 1), constants)).toBeNull()
  })
})
