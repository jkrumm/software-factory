import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { packetReader } from '../../src/compose-packet.ts'
import { teamShifts } from '../../src/app/team-shifts.ts'
import { teamWakes } from '../../src/app/team-wakes.ts'
import { teamUses } from '../../src/app/team.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import { nextWeekStart } from '../../src/domains/team/budget.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { pausedBy, pauseState } from '../../src/domains/team/record.ts'
import { fixedClock, weekStart } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { readTeamSpend } from '../../src/read/team-spend.ts'
import { fakeTerminals } from '../support/member-terminals.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBER = 'queue-manager'
const BUDGET_USD = 40
/** Host-local times: the week is the host's, so a test never names a zone. 2026-12-07 is a Monday. */
const local = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute)
const NOW = local(9, 12)

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})

/** One record of the usage side: what it cost, whose session it was and when. */
async function spent(
  cost: number,
  over: { at?: Date; raw?: string | null; role?: string | null; model?: string; billing?: string } = {},
) {
  const { at = local(8, 10), raw = 'team-queue-manager', role = 'member-queue-manager' } = over
  await db.sql`INSERT INTO usage.records_unique (ts, cost_usd, model, billing, lane_detail)
    VALUES (${at}, ${cost}, ${over.model ?? 'claude-sonnet-5-5'}, ${over.billing ?? 'max'}, ${{ raw, role }})`
}

function world() {
  const store = memoryTeamStore()
  const clock = fixedClock(NOW)
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const wakes = teamWakes({
    uow,
    clock,
    wakesPerDay: 12,
    budget: {
      weeklyUsd: { [MEMBER]: BUDGET_USD },
      spend: async (member, now) => (await readTeamSpend(db.sql, now))?.[member] ?? null,
    },
  })
  let sent = 0
  const wake = async () => {
    const out = await wakes.enqueue({ member: MEMBER, wake: `w${++sent}`, reason: 'a referral' })
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const written = () => store.rows.flatMap((row) => (row.kind.startsWith('budget_') ? [row.kind] : []))
  return { store, clock, uow, wakes, wake, written }
}

describe('an unreadable usage record', () => {
  test('parks nobody and prices nobody', async () => {
    const w = world()
    expect(await readTeamSpend(db.sql, NOW)).toBeNull()
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual([])
  })
})

describe('the weekly budget', () => {
  beforeAll(async () => {
    await db.sql`CREATE SCHEMA usage`
    await db.sql`CREATE TABLE usage.records_unique (ts timestamptz, cost_usd numeric, model text, billing text, lane_detail jsonb)`
  })
  const fresh = async () => {
    await db.sql`TRUNCATE usage.records_unique`
    return world()
  }

  test('79 percent writes nothing', async () => {
    const w = await fresh()
    await spent(31.6)
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual([])
  })

  test('81 percent warns once', async () => {
    const w = await fresh()
    await spent(32.4)
    expect(await w.wake()).toBe('queued')
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual(['budget_warned'])
  })

  test('100 percent parks until Monday 00:00 and the queue queues nothing', async () => {
    const w = await fresh()
    await spent(32.4)
    await w.wake()
    await spent(7.6)
    expect(await w.wake()).toBe('refused')
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
    expect(pausedBy(pauseState(w.store.rows, w.clock.now()), MEMBER)).toMatchObject({
      by: 'budget',
      reason: 'weekly budget spent: 40 of 40 list dollars; parked until 2026-12-14 00:00',
    })
    w.clock.set(local(13, 23, 59))
    expect(await w.wake()).toBe('refused')
    expect(await w.wakes.next(MEMBER)).toEqual(ok(null))
    w.clock.set(local(14))
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
  })

  test("a resumed member stays resumed for the week; a pause someone set outlasts the park's end", async () => {
    const w = await fresh()
    await spent(50)
    await w.wake()
    const set = (kind: 'paused' | 'resumed', n: number) =>
      w.store.append({
        key: key(kind, n),
        member: 'planner',
        at: w.clock.now(),
        ...(kind === 'paused'
          ? { kind, payload: { target: MEMBER, by: 'owner', reason: 'noisy' } }
          : { kind, payload: { target: MEMBER, by: 'owner' } }),
      })
    await set('resumed', 1)
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
    w.clock.advance(1_000)
    await set('paused', 2)
    expect(pausedBy(pauseState(w.store.rows, local(14)), MEMBER)?.by).toBe('owner')
  })

  test('a referral to a member over its budget parks it and wakes no one', async () => {
    const w = await fresh()
    await spent(41)
    const uses = teamUses({
      uow: w.uow,
      clock: w.clock,
      ids: sequentialIds(),
      wakesPerDay: 12,
      checkBudget: (member) => w.wakes.checkBudget(member),
    })
    const referred = await uses.refer({
      from: 'planner',
      to: MEMBER,
      about: 'issue_1',
      ask: 'note',
      by: '2026-12-31',
      evidence: undefined,
    })
    expect(referred).toMatchObject({ ok: true, value: { woke: null } })
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
    expect(w.store.rows.filter((row) => row.kind === 'wake_queued')).toEqual([])
  })

  test('a running shift past the budget is closed by the next pass', async () => {
    const w = await fresh()
    const uses = teamUses({ uow: w.uow, clock: w.clock, ids: sequentialIds(), wakesPerDay: 12 })
    const shifts = teamShifts({
      clock: w.clock,
      wakes: w.wakes,
      log: uses.log,
      terminals: fakeTerminals(),
      uow: w.uow,
      clearAboveTokens: 175_000,
      role: async () => ok({ tier: 'opus', effort: 'high' }),
      home: async () => ok('/factory'),
      folder: async () => ok('/member'),
      account: async () => ok('max-1'),
      token: () => 'token',
    })
    await w.wake()
    expect(await shifts.pass(MEMBER)).toMatchObject({ ok: true, value: { did: 'sent' } })
    await spent(41)
    // the spend is read again after five minutes, not on every pass
    expect(await shifts.pass(MEMBER)).toMatchObject({ ok: true, value: { did: 'running' } })
    w.clock.advance(5 * 60_000)
    expect(await shifts.pass(MEMBER)).toMatchObject({ ok: true, value: { did: 'failed' } })
  })

  test("a week's spend is the lane's and its subagents', without Fable, API credit, other lanes or last week", async () => {
    await db.sql`TRUNCATE usage.records_unique`
    await spent(1, { at: local(7, 0, 1) })
    await spent(2, { at: local(9, 1), raw: null })
    await spent(4, { at: local(9, 2), role: null })
    await spent(8, { at: local(6, 23, 59) })
    await spent(16, { model: 'claude-fable-5-2' })
    await spent(32, { billing: 'api_credit' })
    await spent(64, { raw: null, role: 'lead' })
    await spent(0.5, { raw: 'team-basalt-maintainer', role: 'member-basalt-maintainer' })
    expect(await readTeamSpend(db.sql, NOW)).toEqual({
      'queue-manager': { week: 7, today: 6 },
      'basalt-maintainer': { week: 0.5, today: 0 },
    })
  })

  test("the Queue Manager's packet says what of the budget the week used", async () => {
    await db.sql`TRUNCATE usage.records_unique`
    await spent(12)
    const packet = await packetReader({
      sql: db.sql,
      now: () => NOW,
      cap: 12,
      weeklyBudgetUsd: { [MEMBER]: BUDGET_USD },
    })({ member: MEMBER })
    expect(packet.ok && packet.value.text).toContain('budget used: 12.00 of 40 list dollars this week')
  })

  test('the week starts on Monday 00:00, a Sunday included', () => {
    expect(weekStart(local(13, 23))).toEqual(local(7))
    expect(weekStart(local(7))).toEqual(local(7))
    expect(nextWeekStart(local(13, 23))).toEqual(local(14))
  })
})
