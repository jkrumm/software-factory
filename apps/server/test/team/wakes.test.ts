import { describe, expect, test } from 'bun:test'
import { teamWakes } from '../../src/app/team-wakes.ts'
import { loadTeamConfig } from '../../src/adapters/team/config.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { TeamStore } from '../../src/domains/team/ports.ts'
import { decideWake, parseTeamConfig } from '../../src/domains/team/wakes.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { memoryTeamStore } from '../support/team-memory-store.ts'

const MEMBER = 'queue-manager'
/** A host-local time: the cap's day is the host's, so a test never names a zone. */
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)

function world(options: { cap?: number; ownerKeyAt?: Date | null } = {}) {
  const store = memoryTeamStore()
  const clock = fixedClock(local(7, 9))
  const state = { ownerKeyAt: options.ownerKeyAt ?? null }
  const uow: UnitOfWork<{ team: TeamStore }> = {
    run: async (work) => work({ team: store }),
    inTransaction: () => false,
  }
  const wakes = teamWakes({
    uow,
    clock,
    wakesPerDay: options.cap ?? 12,
    ownerKeyAt: async () => state.ownerKeyAt,
  })
  const must = async <T>(result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> => {
    const out = await result
    if (!out.ok) throw new Error(`not ok: ${JSON.stringify(out.error)}`)
    return out.value
  }
  const log = (shift: string, endState: 'acted' | 'nothing' = 'nothing') =>
    store.append({
      key: key('logged', shift),
      member: MEMBER,
      at: clock.now(),
      kind: 'shift_logged',
      payload: { shift, endState, line: 'done', issues: [] },
    })
  return { store, clock, state, wakes, must, log }
}

describe('enqueue', () => {
  test('the same key twice is one wake', async () => {
    const w = world()
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'errand:5110:raised-2', reason: 'an errand' }))).toBe(
      'queued',
    )
    expect(
      await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'errand:5110:raised-2', reason: 'an errand again' })),
    ).toBe('duplicate')
    expect(w.store.rows).toHaveLength(1)
    const next = await w.must(w.wakes.next(MEMBER))
    expect(next?.map((wake) => wake.reason)).toEqual(['an errand'])
  })

  test('the same key for two members is two wakes', async () => {
    const w = world()
    await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'sweep:stale-72h:2026-12-07', reason: 'a sweep' }))
    expect(
      await w.must(
        w.wakes.enqueue({ member: 'basalt-maintainer', wake: 'sweep:stale-72h:2026-12-07', reason: 'a sweep' }),
      ),
    ).toBe('queued')
  })

  test('a kept wake is taken during a budget park and refused during a pause', () => {
    const now = local(7, 9)
    const park = {
      key: key('day-parked', 1),
      member: MEMBER,
      at: now,
      kind: 'day_parked' as const,
      payload: { day: '2026-12-07', spent: 6, allowance: 5, until: local(8, 0).toISOString() },
    }
    const input = { member: MEMBER, wake: 'drift:1:0', reason: 'r', now, cap: 12, ownerTyping: false }
    expect(decideWake([park], input)).toEqual({ outcome: 'refused', why: 'parked' })
    expect(decideWake([park], { ...input, keptWhileParked: true }).outcome).toBe('folded')
    const pause = {
      key: key('pause', 2),
      member: 'planner',
      at: now,
      kind: 'paused' as const,
      payload: { target: MEMBER, reason: 'noisy', by: 'owner' },
    }
    expect(decideWake([park, pause], { ...input, keptWhileParked: true })).toEqual({
      outcome: 'refused',
      why: 'paused',
    })
  })

  test('a paused member queues nothing; resumed, it queues again', async () => {
    const w = world()
    await w.store.append({
      key: key('pause', 1),
      member: 'planner',
      at: w.clock.now(),
      kind: 'paused',
      payload: { target: MEMBER, reason: 'noisy', by: 'owner' },
    })
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'referral:1', reason: 'r' }))).toBe('refused')
    expect(w.store.rows.filter((row) => row.kind.startsWith('wake_'))).toEqual([])
    expect(await w.must(w.wakes.next(MEMBER))).toBeNull()
    await w.store.append({
      key: key('resume', 1),
      member: 'planner',
      at: w.clock.now(),
      kind: 'resumed',
      payload: { target: 'all', by: 'owner' },
    })
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'referral:1', reason: 'r' }))).toBe('queued')
  })

  test('the whole team paused queues nothing for any member', async () => {
    const w = world()
    await w.store.append({
      key: key('pause', 'all'),
      member: 'planner',
      at: w.clock.now(),
      kind: 'paused',
      payload: { target: 'all', reason: 'stop', by: 'owner' },
    })
    expect(await w.must(w.wakes.enqueue({ member: 'basalt-maintainer', wake: 'x', reason: 'r' }))).toBe('refused')
  })
})

describe('a wake stored without its key', () => {
  test('is pending under its event key, and a shift takes it once', async () => {
    const w = world()
    await w.store.append({
      key: key('wake', key('referral', 1)),
      member: MEMBER,
      at: w.clock.now(),
      kind: 'wake_queued',
      payload: { reason: 'referral' },
    })
    expect((await w.must(w.wakes.begin({ member: MEMBER, shift: 's1' })))?.map((wake) => wake.reason)).toEqual([
      'referral',
    ])
    await w.log('s1')
    expect(await w.must(w.wakes.next(MEMBER))).toBeNull()
  })
})

describe('folding', () => {
  test('wakes during a running shift fold, and the next shift lists them together', async () => {
    const w = world()
    await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'a', reason: 'first' }))
    const first = await w.must(w.wakes.begin({ member: MEMBER, shift: 's1' }))
    expect(first?.map((wake) => wake.key)).toEqual(['a'])

    w.clock.advance(60_000)
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'b', reason: 'second' }))).toBe('folded')
    w.clock.advance(60_000)
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'c', reason: 'third' }))).toBe('folded')
    // nothing starts a shift while one runs
    expect(await w.must(w.wakes.next(MEMBER))).toBeNull()
    expect(await w.must(w.wakes.begin({ member: MEMBER, shift: 's2' }))).toBeNull()

    await w.log('s1')
    const second = await w.must(w.wakes.begin({ member: MEMBER, shift: 's2' }))
    expect(second?.map((wake) => wake.reason)).toEqual(['second', 'third'])
  })

  test('a shift takes what is pending once: the next has nothing until a new wake', async () => {
    const w = world()
    await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'a', reason: 'first' }))
    await w.must(w.wakes.begin({ member: MEMBER, shift: 's1' }))
    await w.log('s1')
    expect(await w.must(w.wakes.next(MEMBER))).toBeNull()
  })

  test("a wake within a minute of the owner's last key folds; later it queues", async () => {
    const w = world({ ownerKeyAt: local(7, 8, 59) })
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'a', reason: 'typing' }))).toBe('queued')
    w.state.ownerKeyAt = new Date(w.clock.now().getTime() - 30_000)
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'b', reason: 'typing' }))).toBe('folded')
    expect((await w.must(w.wakes.next(MEMBER)))?.map((wake) => wake.key)).toEqual(['a', 'b'])
  })
})

describe('begin', () => {
  test('a shift id used before takes nothing, and the wake stays pending', async () => {
    const w = world()
    await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'a', reason: 'first' }))
    await w.must(w.wakes.begin({ member: MEMBER, shift: 's1' }))
    await w.log('s1')
    await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'b', reason: 'second' }))
    expect(await w.must(w.wakes.begin({ member: MEMBER, shift: 's1' }))).toBeNull()
    expect((await w.must(w.wakes.next(MEMBER)))?.map((wake) => wake.key)).toEqual(['b'])
  })
})

describe('the daily cap', () => {
  /** begins and closes `n` shifts on one day, each woken by its own wake */
  async function runShifts(w: ReturnType<typeof world>, n: number) {
    for (let i = 1; i <= n; i++) {
      await w.must(w.wakes.enqueue({ member: MEMBER, wake: `w${i}`, reason: `reason ${i}` }))
      w.clock.advance(60_000)
      expect(await w.must(w.wakes.begin({ member: MEMBER, shift: `s${i}` }))).not.toBeNull()
      await w.log(`s${i}`)
      w.clock.advance(60_000)
    }
  }

  test("a 13th shift is capped and its reason is listed in the next day's first shift", async () => {
    const w = world()
    await runShifts(w, 12)
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'w13', reason: 'reason 13' }))).toBe('capped')
    expect(w.store.rows.filter((row) => row.kind === 'wake_capped')).toHaveLength(1)
    expect(await w.must(w.wakes.next(MEMBER))).toBeNull()
    expect(await w.must(w.wakes.begin({ member: MEMBER, shift: 's13' }))).toBeNull()

    // a second capped wake folds with the first
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'w14', reason: 'reason 14' }))).toBe('capped')

    w.clock.set(local(8, 0, 5))
    const first = await w.must(w.wakes.begin({ member: MEMBER, shift: 's-next-day' }))
    expect(first?.map((wake) => wake.reason)).toEqual(['reason 13', 'reason 14'])
  })

  test('the cap is a setting', async () => {
    const w = world({ cap: 2 })
    await runShifts(w, 2)
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'w3', reason: 'r' }))).toBe('capped')
  })

  test('the day ends at host-local midnight', async () => {
    const w = world({ cap: 1 })
    w.clock.set(local(7, 23, 30))
    await runShifts(w, 1)
    w.clock.set(local(7, 23, 59))
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'late', reason: 'late' }))).toBe('capped')
    w.clock.set(local(8, 0, 1))
    expect(await w.must(w.wakes.enqueue({ member: MEMBER, wake: 'early', reason: 'early' }))).toBe('queued')
    expect((await w.must(w.wakes.next(MEMBER)))?.map((wake) => wake.key)).toEqual(['late', 'early'])
  })

  test("another member's shifts do not count", async () => {
    const w = world({ cap: 1 })
    await runShifts(w, 1)
    expect(await w.must(w.wakes.enqueue({ member: 'basalt-maintainer', wake: 'x', reason: 'r' }))).toBe('queued')
  })
})

describe('the config', () => {
  test('the tracked file says 12 shifts a day', async () => {
    expect(await loadTeamConfig()).toEqual({
      wakesPerDay: 12,
      clearAboveTokens: 175_000,
      clearAboveTokensOf: { 'queue-manager': 80_000 },
      weeklyBudgetUsd: { 'basalt-maintainer': 30, 'throughput-manager': 60 },
      dailyBudgetUsd: { 'basalt-maintainer': 6, 'throughput-manager': 12 },
    })
  })

  test('a cap below one, a fraction or an unknown key is refused; a missing file names itself', async () => {
    expect(() => parseTeamConfig('{"wakesPerDay":0}')).toThrow()
    expect(() => parseTeamConfig('{"wakesPerDay":1.5}')).toThrow()
    expect(() => parseTeamConfig('{"wakesPerDay":12,"budget":1}')).toThrow()
    await expect(loadTeamConfig('/nonexistent/team.json')).rejects.toThrow('/nonexistent/team.json')
  })
})
