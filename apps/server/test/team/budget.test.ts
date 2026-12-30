import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { SQL } from 'bun'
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

/** A database handle of its own, so no test is answered with another's kept sum; `reads` counts its transactions. */
function handle() {
  const seen = { reads: 0 }
  const sql = new Proxy(db.sql, {
    get: (target, name) => {
      if (name !== 'begin') return Reflect.get(target, name)
      return (mode: string, work: (tx: SQL) => Promise<unknown>) => {
        seen.reads++
        return target.begin(mode, work)
      }
    },
  })
  return { sql, seen }
}

let sessions = 0

/** One record of the usage side and its session: what it cost, whose it was and when. */
async function spent(
  cost: number,
  over: { at?: Date; role?: string; recordRole?: string | null; model?: string; billing?: string } = {},
) {
  const { at = local(8, 10), role = 'member-queue-manager', recordRole = role } = over
  const session = ++sessions
  await db.sql`INSERT INTO usage.sessions VALUES (${session}, ${{ role }}, ${at})`
  await db.sql`INSERT INTO usage.records_unique (session_id, ts, cost_usd, model, billing, lane_detail)
    VALUES (${session}, ${at}, ${cost}, ${over.model ?? 'claude-sonnet-5-5'}, ${over.billing ?? 'max'}, ${{ role: recordRole }})`
}

function world() {
  const store = memoryTeamStore()
  const clock = fixedClock(NOW)
  const { sql } = handle()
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
      spend: async (member, now) => (await readTeamSpend(sql, now))?.[member] ?? null,
    },
  })
  let sent = 0
  const wake = async () => {
    const out = await wakes.enqueue({ member: MEMBER, wake: `w${++sent}`, reason: 'a referral' })
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }
  const written = () => store.rows.flatMap((row) => (row.kind.startsWith('budget_') ? [row.kind] : []))
  /** The kept sum has run out. */
  const later = () => clock.advance(5 * 60_000)
  return { store, clock, uow, wakes, wake, written, later }
}

describe('an unreadable usage record', () => {
  test('parks nobody and prices nobody', async () => {
    const w = world()
    expect(await readTeamSpend(handle().sql, NOW)).toBeNull()
    expect(await w.wake()).toBe('queued')
    expect(w.written()).toEqual([])
  })
})

describe('the weekly budget', () => {
  beforeAll(async () => {
    await db.sql`CREATE SCHEMA usage`
    await db.sql`CREATE TABLE usage.sessions (id bigint PRIMARY KEY, lane_detail jsonb, last_ts timestamptz)`
    await db.sql`CREATE TABLE usage.records_unique (session_id bigint, ts timestamptz, cost_usd numeric, model text, billing text, lane_detail jsonb)`
  })
  const fresh = async () => {
    await db.sql`TRUNCATE usage.sessions, usage.records_unique`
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
    w.later()
    expect(await w.wake()).toBe('refused')
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
    expect(pausedBy(pauseState(w.store.rows, w.clock.now()), MEMBER)).toMatchObject({
      by: 'budget',
      reason: `weekly budget spent: 40 of 40 list dollars; parked until Mon 14 Dec, 00:00`,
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

  test('a referral to a member over its budget parks it, and the first shift after the park has the wake', async () => {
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
    expect(referred).toMatchObject({ ok: true, value: { woke: MEMBER, wakesAt: local(14).toISOString() } })
    expect(w.written()).toEqual(['budget_warned', 'budget_parked'])
    expect(await w.wakes.next(MEMBER)).toMatchObject({ ok: true, value: null })
    w.clock.set(local(14, 8))
    const referral = referred.ok ? referred.value.referral : ''
    expect(await w.wakes.next(MEMBER)).toMatchObject({ ok: true, value: [{ key: referral }] })
  })

  test('a referral to a member a person paused, parked or not, wakes no one and names no time', async () => {
    const w = await fresh()
    await spent(41)
    const uses = teamUses({
      uow: w.uow,
      clock: w.clock,
      ids: sequentialIds(),
      wakesPerDay: 12,
      checkBudget: (member) => w.wakes.checkBudget(member),
    })
    await uses.pause({ member: 'owner', target: MEMBER, reason: 'noisy', by: 'owner' })
    const referred = await uses.refer({
      from: 'planner',
      to: MEMBER,
      about: 'issue_1',
      ask: 'note',
      by: '2026-12-31',
      evidence: undefined,
    })
    expect(referred).toMatchObject({ ok: true, value: { woke: null } })
    expect(referred.ok && 'wakesAt' in referred.value).toBe(false)
    expect(w.store.rows.filter((row) => row.kind.startsWith('wake_'))).toEqual([])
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

  test("a week's spend is that of the member's sessions, without Fable, API credit, other roles or last week", async () => {
    await db.sql`TRUNCATE usage.sessions, usage.records_unique`
    await spent(1, { at: local(7, 0, 1) })
    // a subagent's own session, with only the role
    await spent(2, { at: local(9, 1) })
    // a record without a role counts through its session's
    await spent(4, { at: local(9, 2), recordRole: null })
    await spent(8, { at: local(6, 23, 59) })
    await spent(16, { model: 'claude-fable-5-2' })
    await spent(32, { billing: 'api_credit' })
    await spent(64, { role: 'lead' })
    await spent(0.5, { role: 'member-basalt-maintainer' })
    expect(await readTeamSpend(handle().sql, NOW)).toEqual({
      'queue-manager': { week: 7, today: 6 },
      'basalt-maintainer': { week: 0.5, today: 0 },
      'throughput-manager': { week: 0, today: 0 },
    })
  })

  test("the Queue Manager's packet says what of the budget the week used", async () => {
    await db.sql`TRUNCATE usage.sessions, usage.records_unique`
    await spent(12)
    const packet = await packetReader({
      sql: handle().sql,
      now: () => NOW,
      cap: 12,
      weeklyBudgetUsd: { [MEMBER]: BUDGET_USD },
    })({ member: MEMBER })
    expect(packet.ok && packet.value.text).toContain('budget used: 12.00 of 40 list dollars this week')
  })

  test('a sum is read once in 5 minutes, and again for a new day or week', async () => {
    await db.sql`TRUNCATE usage.sessions, usage.records_unique`
    const { sql, seen } = handle()
    const at = (now: Date) => readTeamSpend(sql, now)
    await spent(1)
    for (let ask = 0; ask < 10; ask++) await at(new Date(NOW.getTime() + ask * 30_000))
    expect(seen.reads).toBe(1)
    await spent(2)
    expect((await at(new Date(NOW.getTime() + 5 * 60_000 - 1)))?.[MEMBER].week).toBe(1)
    expect((await at(new Date(NOW.getTime() + 5 * 60_000)))?.[MEMBER].week).toBe(3)
    expect(seen.reads).toBe(2)
    await at(local(9, 23, 59))
    await at(local(10))
    expect(seen.reads).toBe(4)
    await at(local(13, 23, 59))
    expect((await at(local(14)))?.[MEMBER].week).toBe(0)
    expect(seen.reads).toBe(6)
  })

  test('two asks at once run one read, and after a failed one the next ask reads', async () => {
    const { sql, seen } = handle()
    await db.sql`ALTER TABLE usage.records_unique RENAME TO records_gone`
    try {
      expect(await Promise.all([readTeamSpend(sql, NOW), readTeamSpend(sql, NOW)])).toEqual([null, null])
      expect(seen.reads).toBe(1)
    } finally {
      await db.sql`ALTER TABLE usage.records_gone RENAME TO records_unique`
    }
    expect(await readTeamSpend(sql, NOW)).not.toBeNull()
    expect(seen.reads).toBe(2)
  })

  test('the week starts on Monday 00:00, a Sunday included', () => {
    expect(weekStart(local(13, 23))).toEqual(local(7))
    expect(weekStart(local(7))).toEqual(local(7))
    expect(nextWeekStart(local(13, 23))).toEqual(local(14))
  })
})
