// The forecast of the whole pool (packages/accounts/docs/accounts.md §Pool) and the dated factors it reads.
import { describe, expect, test } from 'bun:test'
import { type Factors, factorAt, parseFactors, shippedFactors } from '../src/factors.ts'
import type { SampleLine } from '../src/history.ts'
import { type PoolAccount, dailyUse, forecastPool, poolLines, simulatePool } from '../src/pool.ts'
import { type Cache, type Registry } from '../src/policy.ts'
import { resolveModes } from '../src/modes.ts'
import { buildStatus } from '../src/status.ts'

const HOUR = 3600_000
const DAY = 24 * HOUR
const NOW = Date.parse('2027-03-15T12:00:00Z')
const NONE: Factors = { list: [], warning: null }

/** One account that gained `perDay` weekly points a day for the last `days` days, a sample every six hours. */
const lines = (id: string, days: number, perDay: number): SampleLine[] =>
  Array.from({ length: days * 4 + 1 }, (_, k): SampleLine => {
    const ts = NOW - days * DAY + k * 6 * HOUR
    const week = Math.floor((ts - (NOW - 28 * DAY)) / (7 * DAY))
    const since = ts - (NOW - 28 * DAY + week * 7 * DAY)
    return {
      v: 1,
      ts,
      id,
      s: null,
      s_reset: null,
      w: (since / DAY) * perDay,
      w_reset: (NOW - 28 * DAY + (week + 1) * 7 * DAY) / 1000,
      scoped: null,
      src: 'statusline',
      mode: null,
      rule: null,
    }
  })

const account = (id: string, o: Partial<PoolAccount> = {}): PoolAccount => ({
  id,
  units: 1,
  w: 0,
  wReset: (NOW + 3 * DAY) / 1000,
  ...o,
})

describe('factors', () => {
  test('the shipped file is read, and its holiday line halves until 4 January 00:00 UTC', () => {
    const f = shippedFactors()
    expect(f.warning).toBeNull()
    expect(factorAt(f.list, Date.parse('2026-12-25T00:00:00Z'))).toBe(0.5)
    expect(factorAt(f.list, Date.parse('2027-01-04T00:00:00Z'))).toBe(1)
  })

  test.each([
    ['not JSON', '[{'],
    ['not a list', '{"factor": 0.5}'],
    ['a factor of 0', '[{"from":"2027-01-01","to":"2027-01-02","factor":0,"note":"n"}]'],
    ['an end before its start', '[{"from":"2027-01-02","to":"2027-01-01","factor":2,"note":"n"}]'],
    [
      'two that overlap',
      '[{"from":"2027-01-01","to":"2027-01-03","factor":2,"note":"a"},{"from":"2027-01-02","to":"2027-01-04","factor":2,"note":"b"}]',
    ],
  ])('a wrong file (%s) is factor 1 and a warning', (_, text) => {
    const f = parseFactors(text)
    expect(f.list).toEqual([])
    expect(f.warning).toContain('factor 1')
    const r = forecastPool({
      nowMs: NOW,
      accounts: [account('a')],
      lines: lines('a', 14, 5),
      factors: f,
    })
    expect(r.pool?.warning).toBe(f.warning)
    expect(r.pool?.days[0]?.factor).toBe(1)
  })
})

describe('forecastPool', () => {
  test('a day of use is taken to factor 1', () => {
    const halved: Factors = { list: [{ from: NOW - 30 * DAY, to: NOW, factor: 0.5, note: 'n' }], warning: null }
    const input = { nowMs: NOW, accounts: [account('a', { units: 2 })], lines: lines('a', 14, 5) }
    const plain = dailyUse({ ...input, factors: [], days: 3 })
    const taken = dailyUse({ ...input, factors: halved.list, days: 3 })
    expect(plain[1]).toBeCloseTo(0.1, 6)
    expect(taken[1]).toBeCloseTo(0.2, 6)
  })

  test('a factor that ends inside the window: the days after it take twice as much', () => {
    const factors: Factors = { list: [{ from: NOW - DAY, to: NOW + 2 * DAY, factor: 0.5, note: 'n' }], warning: null }
    const r = forecastPool({
      nowMs: NOW,
      accounts: [account('a', { wReset: (NOW + 6.5 * DAY) / 1000 })],
      lines: lines('a', 14, 5),
      factors,
    })
    const days = r.pool!.days
    expect(days.slice(0, 4).map((d) => d.factor)).toEqual([0.5, 0.5, 1, 1])
    const spent = (k: number) => days[k - 1].left.usual - days[k].left.usual
    expect(spent(3)).toBeCloseTo(2 * spent(1), 1)
  })

  test('an account that expires unused: its reset throws away what nothing took', () => {
    const r = simulatePool({
      nowMs: NOW,
      accounts: [account('late', { wReset: (NOW + 6 * DAY) / 1000 }), account('soon', { wReset: (NOW + DAY) / 1000 })],
      factors: [],
      perDay: 0.1,
      days: 7,
    })
    // the soonest reset is served first, and what one day did not take expires there
    expect(r.expired[0]).toEqual({ at: NOW + DAY, units: expect.closeTo(0.9, 6) })
    expect(r.expired[1]).toEqual({ at: NOW + 6 * DAY, units: expect.closeTo(0.5, 6) })
    expect(r.runsOut).toBeNull()
  })

  test('a pool that runs out names the hour, in the busy case before the usual one', () => {
    const r = forecastPool({
      nowMs: NOW,
      accounts: [account('a', { w: 70, wReset: (NOW + 5 * DAY) / 1000 })],
      lines: lines('a', 14, 20),
      factors: NONE,
    })
    // 30 points left, 0.2 units a day: empty on the second day, filled again at the reset
    const out = Date.parse(r.pool!.runs_out.usual!)
    expect(out).toBeGreaterThan(NOW + DAY)
    expect(out).toBeLessThan(NOW + 2 * DAY)
    expect(Date.parse(r.pool!.runs_out.busy!)).toBeLessThanOrEqual(out)
    expect(r.pool!.days[2].left.usual).toBe(0)
    expect(r.pool!.days[5].left.usual).toBeGreaterThan(0)
    expect(r.pool!.week_percent).toBe(140)
  })

  test('what a page draws: the days behind, each account at its reset, and the dated changes ahead', () => {
    const factors: Factors = { list: [{ from: NOW - DAY, to: NOW + 2 * DAY, factor: 0.5, note: 'n' }], warning: null }
    const { pool } = forecastPool({
      nowMs: NOW,
      accounts: [account('a', { w: 10 }), account('b', { units: 2, w: 100 })],
      lines: [...lines('a', 14, 5), ...lines('b', 14, 5)],
      factors,
    })
    expect(pool!.past.length).toBeGreaterThan(50)
    expect(pool!.past.at(-1)).toEqual({ at: new Date(NOW).toISOString(), left: pool!.left_now })
    expect(pool!.changes).toEqual([{ at: new Date(NOW + 2 * DAY).toISOString(), factor: 1 }])
    const [a, b] = pool!.each
    expect(a).toMatchObject({ id: 'a', used: 10, full_at: null, reset: new Date(NOW + 3 * DAY).toISOString() })
    expect(b).toMatchObject({ id: 'b', used: 100, full_at: new Date(NOW).toISOString(), unused: 0 })
    // the rows add up to the pool
    expect(pool!.each.reduce((sum, e) => sum + (e.units * (100 - e.used)) / 100, 0)).toBeCloseTo(pool!.left_now, 6)
  })

  test('a week that ended since the sample was taken counts as full', () => {
    const r = forecastPool({
      nowMs: NOW,
      accounts: [account('a', { w: 90, wReset: (NOW - DAY) / 1000 })],
      lines: lines('a', 14, 1),
      factors: NONE,
    })
    expect(r.pool!.left_now).toBe(1)
  })

  test('fewer than seven days of samples: no forecast, and why', () => {
    const r = forecastPool({ nowMs: NOW, accounts: [account('a')], lines: lines('a', 6, 5), factors: NONE })
    expect(r).toEqual({ pool: null, reason: '6 whole days of samples, 7 are needed' })
    expect(forecastPool({ nowMs: NOW, accounts: [account('a')], lines: [], factors: NONE }).pool).toBeNull()
  })
})

test('status counts only accounts that could be given work: a dead login and one without a sample stay out', () => {
  const ids = ['ok', 'dead', 'unseen']
  const reg: Registry = {
    accounts: Object.fromEntries(
      ids.map((id) => [id, { dir: `/tmp/${id}`, plan: 'max', homeLanes: [], enabled: true }]),
    ),
  }
  const sample = { s: null, s_reset: null, s_ts: null, w: 0, w_reset: null, w_ts: NOW, src: 'statusline' }
  const cache: Cache = {
    samples: { ok: sample, dead: sample },
    exhausted: {},
    auth_failed: { dead: true },
    auth_failed_at: {},
  }
  const status = buildStatus({
    reg,
    cache,
    views: resolveModes(reg, { version: 1, accounts: {} }, cache, NOW),
    history: { ok: { week: [], resets: [], lines: lines('ok', 14, 5) } },
    nowMs: NOW,
    machine: 'mini',
  })
  expect(status.pool).toMatchObject({ accounts: 1, units: 1 })
})

describe('poolLines', () => {
  const HOURS = 14 * 24
  /** noon now; the week of `a` ended at 17:00 the day before, after a last sample of 60 percent */
  const reset = NOW - 19 * HOUR
  const stored = (): SampleLine[] => [
    ...lines('a', 14, 5).filter((l) => l.ts < reset - 6 * HOUR),
    { ...lines('a', 0, 0)[0], ts: reset - HOUR, w: 60, w_reset: reset / 1000 },
    { ...lines('a', 0, 0)[0], ts: reset + HOUR, w: 2, w_reset: (reset + 7 * DAY) / 1000 },
    ...lines('b', 14, 3),
  ]
  const input = {
    nowMs: NOW,
    accounts: [account('a', { units: 2, w: 2, wReset: (reset + 7 * DAY) / 1000 }), account('b', { w: 9 })],
    others: ['out'],
    lines: [...stored(), ...lines('out', 14, 1)],
    factors: NONE,
  }
  const read = poolLines(input)
  const at = (ms: number) => (ms - Date.parse(read.start)) / HOUR
  const own = (id: string) => read.accounts.find((a) => a.id === id)!

  test('a reset at 17:00 falls from its last value to 0 between two points at 17:00', () => {
    expect(own('a').resets).toContainEqual({ at: new Date(reset).toISOString(), before: 60 })
    expect(own('a').used[at(reset) - 1]).toBe(60)
    expect(own('a').used[at(reset)]).toBe(0)
    const ahead = own('a').resets.find((r) => r.at === new Date(reset + 7 * DAY).toISOString())!
    expect(ahead.before).toBeGreaterThan(0)
    expect(own('a').used[at(reset + 7 * DAY)]).toBe(0)
  })

  test('all together is 100 less pool.left as a percent of pool.units, at every time of pool.past and at now', () => {
    const { pool } = forecastPool({ ...input, lines: stored() })
    for (const p of pool!.past)
      expect(read.all!.used[at(Date.parse(p.at))]).toBeCloseTo(100 - (p.left * 100) / pool!.units, 2)
    expect(at(NOW)).toBe(read.now)
    for (const [d, day] of pool!.days.slice(0, 14).entries())
      expect(read.all!.used[read.now + (d + 1) * 24]).toBeCloseTo(100 - (day.left.usual * 100) / pool!.units, 2)
  })

  test('two resets in one hour, and two at one time, follow on in the order of their times', () => {
    const resets = (second: number) =>
      simulatePool({
        nowMs: NOW,
        accounts: [
          account('a', { w: 50, wReset: (NOW + 45 * 60_000) / 1000 }),
          account('b', { w: 30, wReset: (NOW + second) / 1000 }),
        ],
        factors: [],
        perDay: 0,
        days: 1,
      }).refills.map((r) => ({ at: (r.at - NOW) / 60_000, before: r.before, after: r.after }))
    expect(resets(15 * 60_000)).toEqual([
      { at: 15, before: 1.2, after: 1.5 },
      { at: 45, before: 1.5, after: 2 },
    ])
    expect(resets(45 * 60_000)).toEqual([{ at: 45, before: 1.2, after: 2 }])
  })

  test('an account outside the pool has its past only', () => {
    expect(own('out').used).toHaveLength(HOURS + 1)
    expect(own('a').used).toHaveLength(2 * HOURS + 1)
    expect(read.all!.used).toHaveLength(2 * HOURS + 1)
  })

  test('with too few days there is a past and no forecast', () => {
    const short = poolLines({ ...input, others: [], lines: [...lines('a', 3, 5), ...lines('b', 3, 5)] })
    expect(short.reason).toContain('7 are needed')
    expect(short.accounts[0].used).toHaveLength(HOURS + 1)
    expect(short.accounts[0].used[0]).toBeNull()
  })

  test('the answer for six accounts is under 60 KB', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const many = poolLines({
      ...input,
      accounts: ids.map((id) => account(id, { w: 33 })),
      others: [],
      lines: ids.flatMap((id) => lines(id, 14, 7.3)),
    })
    expect(JSON.stringify(many).length).toBeLessThan(60_000)
  })
})
