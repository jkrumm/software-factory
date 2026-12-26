import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Cache,
  type Cell,
  type Registry,
  type ResetEntry,
  type Sample,
  type SampleLine,
  BASELINE_POLICY,
  DEFAULT_POLICY,
  buildStatus,
  emptyOverrides,
  resolveModes,
  MEASURED,
  POLICY_NAMES,
  compare,
  compareText,
  emptyCache,
  liveResults,
  loadRegistry,
  measureLoad,
  mixedPool,
  pick,
  pickWith,
  policyOfRule,
  recordedStates,
  replay,
  ruleTag,
  saveSample,
  simulate,
  verdicts,
} from '../src/index.ts'

// The policy lab (packages/accounts/docs/accounts.md §The policy lab): the measured load model, the named policies,
// the simulation and the verdict, and the live ledger rows. Nothing here asserts a candidate's result.

const H = 3600_000
const NOW = Date.UTC(2026, 10, 19, 12)
const tmp = () => mkdtempSync(join(tmpdir(), 'lab-'))

const REG: Registry = {
  accounts: {
    iu: {
      dir: null,
      plan: 'ultra',
      units: { session: 4, weekly: 2 },
      homeLanes: ['interactive', 'headless'],
      enabled: true,
    },
    me: { dir: '/x/.claude-me', plan: 'max', homeLanes: ['bulk'], enabled: true },
    me2: { dir: '/x/.claude-me2', plan: 'max', homeLanes: ['bulk'], enabled: true },
  },
}
const sample = (s: number | null, w: number, resetH: number): Sample => ({
  s,
  w,
  s_reset: s === null ? null : Math.round((NOW + 3 * H) / 1000),
  w_reset: Math.round((NOW + resetH * H) / 1000),
  s_ts: s === null ? null : NOW - 60_000,
  w_ts: NOW - 60_000,
  src: 'oauth',
})
const cacheOf = (samples: Record<string, Sample>): Cache => ({ ...emptyCache(), samples })

describe('the measured load model', () => {
  test('load-model.json has the shape the simulation reads, with its date range', () => {
    const m = MEASURED
    expect(Date.parse(m.range.from)).toBeLessThan(Date.parse(m.range.to))
    expect(Date.parse(m.measured_at)).toBeGreaterThanOrEqual(Date.parse(m.range.from))
    expect(m.session_hours[0][0]).toBe(0)
    expect(m.session_hours.at(-1)![0]).toBe(1)
    for (let i = 1; i < m.session_hours.length; i++) {
      expect(m.session_hours[i][0]).toBeGreaterThan(m.session_hours[i - 1][0])
      expect(m.session_hours[i][1]).toBeGreaterThanOrEqual(m.session_hours[i - 1][1])
    }
    expect(m.units_per_session_hour).toBeGreaterThan(0)
    expect(m.weekly_per_session_point.max).toBeGreaterThan(0)
    expect(m.weekly_per_session_point.max).toBeLessThan(1)
    expect(m.demand).toBeGreaterThan(0)
    expect(m.curve.hour_of_day_utc).toHaveLength(24)
    expect(m.curve.day_of_week).toHaveLength(7)
    expect(Object.values(m.mix).reduce((s, x) => s + x, 0)).toBeCloseTo(1, 2)
  })

  test('measureLoad reads consumption, the 5 h ratio, the curve, the lane mix and the session length from the records', () => {
    const t0 = Date.UTC(2026, 10, 2) // Monday
    const wReset = Math.round((t0 + 5 * 24 * H) / 1000)
    const line = (
      id: string,
      h: number,
      s: number | null,
      w: number,
      sReset: number | null,
      wr = wReset,
    ): SampleLine => ({
      v: 1,
      ts: t0 + h * H,
      id,
      s,
      s_reset: sReset,
      w,
      w_reset: wr,
      scoped: null,
      src: 't',
      mode: null,
      rule: null,
    })
    const win = Math.round((t0 + 15 * H) / 1000)
    const lines = [
      // me: 0 → 30 % s and 0 → 6 % w inside one window at 10:00-12:00 UTC (ratio 0.2)
      line('me', 10, 0, 0, win),
      line('me', 11, 15, 3, win),
      line('me', 12, 30, 6, win),
      // a late line still on the previous week neither resets nor adds
      line('me', 12.5, 30, 90, win, wReset - 7 * 24 * 3600),
      // iu (Ultra, 2 units): 10 → 20 % = 0.2 units at 10:00-11:00 UTC; a feed's echo a point lower adds nothing
      line('iu', 10, null, 10, null),
      line('iu', 11, null, 20, null),
      line('iu', 11.2, null, 19, null),
      line('iu', 11.4, null, 20, null),
    ]
    const m = measureLoad({
      reg: REG,
      lines,
      picks: [
        { ts: new Date(t0 + H).toISOString(), lane: 'interactive' },
        { ts: new Date(t0 + H).toISOString(), lane: 'lead' },
        { ts: new Date(t0 + H).toISOString(), lane: 'bulk' },
        { ts: new Date(t0 + H).toISOString(), lane: 'headless' },
      ],
      sessions: [
        [t0 + H, t0 + 2 * H],
        [t0 + H, t0 + 3 * H],
        [t0 + H, t0 + 1.5 * H],
      ],
      fromMs: t0,
      toMs: t0 + 7 * 24 * H,
      nowMs: t0 + 7 * 24 * H,
      sources: {},
    })
    expect(m.weekly_per_session_point).toEqual({ ultra: null, max: 0.2 })
    // 0.06 (me) + 0.2 (iu) units in a week over a pool of 4 units
    expect(m.demand).toBeCloseTo(0.26 / 4, 3)
    // session hours 0.5, 1 and 2, cut at the 95th percentile (here the middle one): 0.5 + 1 + 1
    expect(m.units_per_session_hour).toBeCloseTo(0.26 / 2.5, 4)
    expect(m.mix).toEqual({ interactive: 0.25, headless: 0.25, bulk: 0.25, homeless: 0.25 })
    expect(m.session_hours.at(-1)).toEqual([1, 1])
    const hod = m.curve.hour_of_day_utc
    expect(hod[10]).toBeGreaterThan(hod[11])
    expect(hod[3]).toBe(0)
    expect(m.curve.day_of_week[0]).toBe(7) // all of it on the Monday
  })
})

describe('policies', () => {
  test('a registry names its live policy; an unknown one is refused at load; none means v1.11', () => {
    const dir = tmp()
    const write = (body: unknown) => {
      const p = join(dir, `r-${Math.random().toString(36).slice(2)}.json`)
      writeFileSync(p, JSON.stringify(body))
      return p
    }
    expect(loadRegistry(write({ ...REG, policy: 'v1.9' })).policy).toBe('v1.9')
    expect(loadRegistry(write(REG)).policy).toBeUndefined()
    expect(() => loadRegistry(write({ ...REG, policy: 'v9' }))).toThrow(/policy "v9" is not one of v1.9, v1.11$/)
    expect(DEFAULT_POLICY).toBe('v1.11')
  })

  test('the default is v1.11 by name; v1.9 differs from it on the interactive lane only', () => {
    const caches = [
      cacheOf({ iu: sample(null, 20, 100), me: sample(10, 30, 50), me2: sample(5, 60, 150) }),
      cacheOf({ iu: sample(null, 80, 20), me: sample(85, 40, 40), me2: sample(10, 95, 30) }),
    ]
    for (const cache of caches)
      for (const lane of ['interactive', 'headless', 'bulk', 'lead']) {
        expect(pickWith('v1.11', { reg: REG, cache, lane, nowMs: NOW })).toEqual(pick(REG, cache, lane, NOW))
        if (lane !== 'interactive')
          expect(pickWith('v1.9', { reg: REG, cache, lane, nowMs: NOW })).toEqual(pick(REG, cache, lane, NOW))
      }
  })

  test('the rule tag names a non-default policy, and the ledger reads it back', () => {
    expect(policyOfRule(ruleTag('v1.9'))).toBe('v1.9')
    expect(policyOfRule(null)).toBeNull()
    expect(policyOfRule('v1.10+nope')).toBeNull()
    // a bare older rule ran v1.9
    expect(policyOfRule('v1.10')).toBe('v1.9')
    expect(policyOfRule('v1.11')).toBe('v1.11')
    const cache = cacheOf({ iu: sample(null, 20, 100), me: sample(10, 30, 50), me2: sample(5, 60, 150) })
    const statusRule = (reg: Registry) =>
      buildStatus({
        reg,
        cache,
        views: resolveModes(reg, emptyOverrides(), cache, NOW),
        history: {},
        nowMs: NOW,
        machine: 'mini',
      }).rule
    expect(statusRule(REG)).toBe('v1.11')
    expect(statusRule({ ...REG, policy: 'v1.9' })).toBe('v1.11+v1.9')
  })
})

describe('simulation and compare', () => {
  test('a run is reproducible and accounts for every reset after the warm-up week', () => {
    const sc = { accts: mixedPool(3), demand: 1, model: MEASURED, policy: 'v1.9' as const, weeks: 2 }
    const a = simulate(sc)
    expect(simulate(sc)).toEqual(a)
    expect(Object.values(a.atReset).every((ws) => ws.length === 1)).toBe(true)
    expect(a.used).toBeGreaterThan(0)
    expect(a.used).toBeLessThanOrEqual(1)
  })

  test('compare runs every policy over the grid it is given and judges each candidate against v1.9', () => {
    const c = compare({ model: MEASURED, weeks: 2, demands: [1], pools: [2], seeds: [7, 11] })
    expect(c.cells).toHaveLength(POLICY_NAMES.length)
    expect(c.verdicts.map((v) => v.policy)).toEqual(POLICY_NAMES.filter((p) => p !== BASELINE_POLICY))
    expect(compareText(c, MEASURED, [])).toContain('verdict against v1.9')
  })

  test('the verdict: more used beyond two standard errors, no more moved sessions, no more blocked at demand <= 1.0', () => {
    const cell = (policy: Cell['policy'], demand: number, usedBySeed: number[], moved: number, blocked = 0): Cell => ({
      policy,
      demand,
      accounts: 3,
      used: usedBySeed.reduce((s, u) => s + u, 0) / usedBySeed.length,
      usedBySeed,
      moved,
      blocked,
    })
    const judge = (used1: number[], used12: number[], moved: number, blocked1 = 0, blocked12 = 0) =>
      verdicts([
        cell('v1.9', 1, [0.9, 0.91, 0.92], 10),
        cell('v1.9', 1.2, [0.95, 0.96, 0.97], 10, 0.05),
        cell('v1.11', 1, used1, moved, blocked1),
        cell('v1.11', 1.2, used12, moved, blocked12),
      ])[0]
    // a clear gain, fewer moves, more blocked only above demand 1.0
    expect(judge([0.95, 0.96, 0.97], [0.99, 0.99, 1], 5, 0, 0.08)?.beats).toBe(true)
    // a gain inside the noise
    expect(judge([0.8, 0.99, 0.93], [0.97, 0.9, 1], 5)).toMatchObject({
      beats: false,
      why: 'no more quota used at reset beyond the noise',
    })
    // a gain, but more blocked at demand 1.0
    expect(judge([0.95, 0.96, 0.97], [0.99, 0.99, 1], 5, 0.01)).toMatchObject({
      beats: false,
      why: 'more work blocked at demand 1.0 or below',
    })
  })
})

describe('replay from the sample log', () => {
  const line = (id: string, ts: number, w: number, resetH: number) => ({
    id,
    ts,
    w,
    w_reset: (NOW + resetH * H) / 1000,
  })
  const lines = ['iu', 'me', 'me2'].map((id, i) => line(id, NOW - 30 * H, 20 + i, 40 + i * 24))

  test('a state needs every enabled account in the last 48 h; a window already reset starts at 0', () => {
    expect(recordedStates(REG, lines.slice(1), NOW)).toEqual([])
    const states = recordedStates(REG, lines, NOW)
    expect(states.map((s) => s.t0)).toEqual([NOW - 24 * H, NOW - 12 * H, NOW])
    expect(states[0].start).toEqual({ iu: 20, me: 21, me2: 22 })
    const rolled = recordedStates(REG, [...lines.slice(1), line('iu', NOW - 30 * H, 20, -28)], NOW)
    expect(rolled[0].start.iu).toBe(0)
  })

  test('every policy runs one week from each state, over the same demand and seeds', () => {
    const states = recordedStates(REG, lines, NOW)
    const rows = replay({ reg: REG, states, model: MEASURED, demands: [1], seeds: [7] })
    expect(rows.map((r) => r.policy)).toEqual(POLICY_NAMES)
    for (const r of rows) {
      expect(r.used).toBeGreaterThan(0)
      expect(r.waste).toBeGreaterThanOrEqual(0)
    }
    expect(replay({ reg: REG, states: [], model: MEASURED })).toEqual([])
  })
})

describe('the live ledger and the CLI', () => {
  test('the ledger is grouped by the policy each week ran under, capacity-weighted', () => {
    const e = (id: string, weekly: number, rule: string | null): ResetEntry => ({
      v: 1,
      id,
      key: `${id}:${weekly}`,
      at: NOW,
      reset_at: null,
      weekly,
      scoped: null,
      modes: [],
      rule,
      closed_hours: 2,
      manual: false,
    })
    const rows = liveResults(
      [e('iu', 100, null), e('me', 70, null), e('me', 90, 'v1.10'), e('me2', 80, 'v1.10+v1.11')],
      REG,
    )
    expect(rows).toEqual([
      { policy: 'unrecorded', resets: 2, used: (2 * 1 + 0.7) / 3, closedHours: 2 },
      { policy: 'v1.9', resets: 1, used: 0.9, closedHours: 2 },
      { policy: 'v1.11', resets: 1, used: 0.8, closedHours: 2 },
    ])
  })

  test('a live pick appends to picks.jsonl and nothing beside it; --dry writes nothing', () => {
    const home = tmp()
    const bin = join(home, 'bin')
    mkdirSync(bin)
    for (const [name, body] of [
      ['claude', 'exit 0'],
      ['security', 'exit 44'],
      ['ssh', 'exit 255'],
    ]) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
      chmodSync(join(bin, name), 0o755)
    }
    const registry = join(home, 'registry.json')
    writeFileSync(registry, JSON.stringify(REG))
    const cache = join(home, 'cache')
    const now = Date.now()
    const fresh = (s: number | null, w: number, resetH: number): Sample => ({
      s,
      w,
      s_reset: s === null ? null : Math.round((now + 3 * H) / 1000),
      w_reset: Math.round((now + resetH * H) / 1000),
      s_ts: s === null ? null : now - 60_000,
      w_ts: now - 60_000,
      src: 't',
    })
    saveSample('iu', fresh(null, 20, 150), cache)
    saveSample('me', fresh(0, 0, 30), cache)
    saveSample('me2', fresh(0, 90, 20), cache)
    const env = {
      ...(process.env as Record<string, string>),
      HOME: home,
      CLAUDE_ACCOUNTS_REGISTRY: registry,
      CLAUDE_ACCOUNTS_CACHE_DIR: cache,
      CLAUDE_ACCOUNTS_PICKS: join(home, 'picks.jsonl'),
      CLAUDE_ACCOUNTS_SECURITY_BIN: join(bin, 'security'),
      CLAUDE_ACCOUNTS_SSH: join(bin, 'ssh'),
      PATH: `${bin}:${process.env.PATH}`,
    }
    delete (env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR
    const CLI = join(import.meta.dir, '..', 'bin', 'claude-account.ts')
    const r = Bun.spawnSync(['bun', CLI, 'pick', '--lane', 'lead'], { env, stdout: 'pipe', stderr: 'pipe' })
    expect(r.exitCode).toBe(0)
    const pickLine = JSON.parse(readFileSync(join(home, 'picks.jsonl'), 'utf8'))
    expect(Object.keys(pickLine)).toEqual(['ts', 'lane', 'picked', 'reason', 'stale', 'iu', 'me', 'me2'])
    // --dry adds no line
    Bun.spawnSync(['bun', CLI, 'pick', '--lane', 'lead', '--dry'], { env, stdout: 'pipe', stderr: 'pipe' })
    expect(readFileSync(join(home, 'picks.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
    expect(existsSync(join(home, 'shadow.jsonl'))).toBe(false)
    // simulate answers on the measured model
    const sim = Bun.spawnSync(['bun', CLI, 'simulate', '--accounts', '2', '--weeks', '2', '--json'], {
      env,
      stdout: 'pipe',
    })
    expect(sim.exitCode).toBe(0)
    expect(JSON.parse(sim.stdout.toString())).toMatchObject({
      policy: 'v1.11',
      demand: 1,
      result: { blocked: expect.any(Number) },
    })
  })
})
