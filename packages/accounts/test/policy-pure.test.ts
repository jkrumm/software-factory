import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_SHORT_ORDER,
  SPILL,
  emptyCache,
  pick,
  poolState,
  rank,
  shortHold,
  shortWeek,
  type PoolState,
  type Registry,
  type ShortState,
} from '../src/index.ts'

// The policy decides over a snapshot handed in: nothing in these files may reach a file, a process, the network or the clock.
const PURE = [
  'policy.ts',
  'health.ts',
  'modes.ts',
  'load-model.ts',
  'measure.ts',
  'sim.ts',
  'lab.ts',
  'factors.ts',
  'pool.ts',
]
const FORBIDDEN: [string, RegExp][] = [
  ['a node: or bun import', /from\s+["'](node:|bun)/],
  ['a process or Bun global', /\b(process|Bun)\./],
  ['the clock', /\bDate\.now\(|new Date\(\)/],
  ['a random source', /\bMath\.random\(/],
  ['the network', /\bfetch\(/],
]

for (const f of PURE) {
  test(`src/${f} is pure: ${FORBIDDEN.map(([n]) => n).join(', ')} stay out`, () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    for (const [what, re] of FORBIDDEN) expect(re.test(src), `${f} reaches ${what}`).toBe(false)
  })
}

// The order for short weeks: the gate over a pool state, and pick under it.
const NOW = Date.UTC(2026, 11, 26, 12)
const DAY = 86_400_000
const REG: Registry = {
  accounts: {
    iu: { dir: null, plan: 'max', homeLanes: ['interactive'], enabled: true },
    me: { dir: '/x/.claude-me', plan: 'max', homeLanes: ['bulk'], enabled: true },
  },
}
const cacheOf = (short: ShortState) => {
  const sample = { s: 0, w: 50, s_reset: null, w_reset: (NOW + 3 * DAY) / 1000, s_ts: NOW, w_ts: NOW, src: 'oauth' }
  return { ...emptyCache(), samples: { iu: sample, me: sample }, short }
}
/** short: the pool is empty in a day, the next reset is in three */
const pool = (usedPercent: number, over: Partial<PoolState> = {}): PoolState => ({
  usedPercent,
  runsOut: NOW + DAY,
  nextReset: NOW + 3 * DAY,
  ...over,
})
const state = (p: PoolState | null, on = true): ShortState => ({ order: { ...DEFAULT_SHORT_ORDER, on }, pool: p })
const held = (s: ShortState) => (['research', 'building', 'you'] as const).filter((p) => shortHold(s, p) !== null)

test('the order holds nothing when it is off, when the week is enough, and with no forecast', () => {
  expect(held(state(pool(100), false))).toEqual([])
  expect(held(state(pool(95, { runsOut: null })))).toEqual([])
  expect(held(state(pool(95, { runsOut: NOW + 4 * DAY })))).toEqual([])
  expect(held(state(null))).toEqual([])
})

test('in a short week research stops at 80, building at 90 and he at 100 percent of the pool', () => {
  expect(held(state(pool(79)))).toEqual([])
  expect(held(state(pool(80)))).toEqual(['research'])
  expect(held(state(pool(90)))).toEqual(['research', 'building'])
  expect(held(state(pool(100)))).toEqual(['research', 'building', 'you'])
})

test('a reset ends it: the pool is filled and no longer runs out before the next one', () => {
  expect(shortWeek(state(pool(92)))).toBe(true)
  expect(shortWeek(state(pool(30, { runsOut: NOW + 12 * DAY, nextReset: NOW + 5 * DAY })))).toBe(false)
})

test('the forecast as the gate reads it: used percent, the run out at the usual pace, the next reset', () => {
  const each = [2, 1].map((d) => ({ reset: new Date(NOW + d * DAY).toISOString() }))
  const forecast = { units: 4, left_now: 0.4, each, runs_out: { usual: new Date(NOW + DAY / 2).toISOString() } }
  expect(poolState(forecast as never)).toEqual({ usedPercent: 90, runsOut: NOW + DAY / 2, nextReset: NOW + DAY })
})

test('pick refuses the held purpose: spill for a lead, the default account for him, rank empty for the held lane', () => {
  const cache = cacheOf(state(pool(92)))
  expect(pick(REG, cache, 'bulk', NOW)).toMatchObject({ picked: SPILL, reason: 'short-order' })
  expect(pick(REG, cache, 'bulk', NOW, undefined, undefined, 'research').reason).toBe('short-order')
  expect(pick(REG, cache, 'interactive', NOW).reason).not.toBe('short-order')
  // a sweep started from a terminal is still research: no fallback for it
  expect(pick(REG, cache, 'interactive', NOW, undefined, undefined, 'research').picked).toBe(SPILL)
  expect(rank({ reg: REG, cache, lane: 'bulk', nowMs: NOW })).toEqual([])
  expect(rank({ reg: REG, cache, lane: 'interactive', nowMs: NOW }).length).toBeGreaterThan(0)
  // at 80 percent only research is refused, on the lane a lead uses
  const at80 = cacheOf(state(pool(80)))
  expect(pick(REG, at80, 'bulk', NOW).picked).not.toBe(SPILL)
  expect(pick(REG, at80, 'bulk', NOW, undefined, undefined, 'research').picked).toBe(SPILL)
  // moved to the front, he is held first; his lane still lands somewhere
  const you: ShortState = { order: { on: true, order: ['you', 'research', 'building'] }, pool: pool(85) }
  expect(pick(REG, cacheOf(you), 'interactive', NOW)).toMatchObject({ picked: 'iu', reason: 'short-order' })
})
