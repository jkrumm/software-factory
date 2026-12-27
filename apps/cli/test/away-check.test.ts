// scans: scripts/gameday/drill.sh
import { describe, expect, test } from 'bun:test'
import { type AwayCheckContext, type AwayLine, checkAway, DRILL_CASES, exitOf, lineText } from '../src/away-check.ts'
import { run } from '../src/run.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const LEAVE = new Date('2026-12-20T08:00:00Z')
const UNTIL = new Date('2026-12-27T08:00:00Z')

type Bodies = Record<string, unknown>

const awayRecord = (over: Record<string, unknown> = {}) => ({
  from: LEAVE.toISOString(),
  until: UNTIL.toISOString(),
  reach: 'letter',
  workRepos: 'park',
  creditCapUsd: 50,
  endedAt: null,
  ...over,
})

/** The reads a factory with every line done answers; a test overrides what it needs. */
const BODIES: Bodies = {
  '/v1/away': { state: 'scheduled', record: awayRecord() },
  '/v1/accounts': {
    health: {
      rows: [
        { machine: 'mini', id: 'iu', check: 'login', ends_at: '2027-01-20T00:00:00Z', fix: null },
        { machine: 'mini', id: 'me', check: 'login', ends_at: '2027-01-05T00:00:00Z', fix: null },
        // the MacBook's logins are not the mini's: this one would fail the line if it counted
        { machine: 'macbook', id: 'me', check: 'login', ends_at: '2026-12-10T00:00:00Z', fix: null },
      ],
    },
  },
  '/v1/errands': { errands: [{ id: 'errand_a', need: 'hands', raisedAt: '2026-12-01T00:00:00Z' }] },
  '/v1/decisions': { decisions: [] },
  '/v1/needs': { items: [{ kind: 'review', id: 'artifact_a', summary: 'A concept waits for your verdict.' }] },
  '/queue': {
    switches: { queue: null, projects: { weatherorb: { state: 'drain', reason: 'retired', lapsed: false } } },
  },
  '/projects': {
    projects: [
      { name: 'a', plan: { rows: [...Array(300)].map(() => ({ state: 'open' })).concat([{ state: 'done' }]) } },
      { name: 'b', plan: null },
    ],
  },
  '/v1/capacity-loop': {
    window: { from: '2026-12-02T12:00:00Z', to: '2026-12-09T12:00:00Z' },
    throughput: { total: 140 },
  },
}

const GREEN = DRILL_CASES.map((title) => `GREEN ${title}: proven`)
const drillState = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ rc: 0, last_ok: '2026-12-19T10:00:00Z', tail: GREEN, ...over })
const DRILL_OK = drillState()

function context(over: { bodies?: Bodies; drill?: string | null; leave?: Date; until?: Date } = {}): AwayCheckContext {
  const bodies = { ...BODIES, ...over.bodies }
  return {
    read: async (path) => {
      if (!(path in bodies)) throw new Error(`${path} answered 503`)
      return bodies[path]
    },
    readFile: async () => {
      const drill = over.drill === undefined ? DRILL_OK : over.drill
      if (drill === null) throw Object.assign(new Error('no such file'), { code: 'ENOENT' })
      if (drill === 'denied') throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      return drill
    },
    now: NOW,
    leave: over.leave ?? LEAVE,
    until: over.until ?? UNTIL,
    home: '/home/owner',
  }
}

const one = async (line: AwayLine, over: Parameters<typeof context>[0] = {}) => {
  const [result] = await checkAway(context(over), [line])
  if (!result) throw new Error('no result')
  return result
}

describe('factory away check', () => {
  test('every line is done on a factory that is ready, and exits 1', async () => {
    const results = await checkAway(context(), ['logins', 'signed', 'gates', 'drains', 'supply', 'switch', 'drill'])
    expect(results.map((r) => [r.line, r.state])).toEqual([
      ['logins', 'done'],
      ['signed', 'done'],
      ['gates', 'done'],
      ['drains', 'done'],
      ['supply', 'done'],
      ['switch', 'done'],
      ['drill', 'done'],
    ])
    expect(exitOf(results)).toBe(1)
  })

  describe('logins', () => {
    test('needed while a mini login ends before until plus seven days', async () => {
      const result = await one('logins', {
        bodies: {
          '/v1/accounts': {
            health: {
              rows: [
                {
                  machine: 'mini',
                  id: 'me',
                  check: 'login',
                  ends_at: '2027-01-02T00:00:00Z',
                  fix: 'claude-relogin me --machine mini',
                },
              ],
            },
          },
        },
      })
      expect(result.state).toBe('needed')
      expect(result.why).toContain('me ends 2027-01-02')
      expect(result.command).toBe('claude-relogin me --machine mini')
    })
    test('a login with no end read is needed', async () => {
      const result = await one('logins', {
        bodies: {
          '/v1/accounts': { health: { rows: [{ machine: 'mini', id: 'me', check: 'login', detail: 'logged out' }] } },
        },
      })
      expect(result).toMatchObject({ state: 'needed', command: 'claude-relogin me --machine mini' })
    })
    test('a login health not read yet is unreadable, not judged', async () => {
      const result = await one('logins', { bodies: { '/v1/accounts': { health: null } } })
      expect(result.state).toBe('unreadable')
      expect(result.why).toContain('no login health yet')
    })
    test('takes its until from the away record when no flag is given', async () => {
      const base = context()
      const result = await checkAway({ ...base, leave: undefined, until: undefined }, ['logins'])
      expect(result[0]?.state).toBe('done')
    })
  })

  describe('an ended absence', () => {
    const later = new Date('2027-02-01T00:00:00Z')
    test('is not used without dates: the lines judge against now', async () => {
      for (const record of [
        awayRecord({ endedAt: NOW.toISOString() }),
        awayRecord({ from: '2026-11-01T00:00:00Z', until: '2026-11-20T00:00:00Z' }),
      ]) {
        const base = context({ bodies: { '/v1/away': { state: 'ended', record } } })
        // the drill's last green is fresh for the record's from, not for a leave of now
        const [drill] = await checkAway({ ...base, now: later, leave: undefined, until: undefined }, ['drill'])
        expect(drill?.state).toBe('needed')
        const [set] = await checkAway({ ...base, now: later, leave: undefined, until: undefined }, ['switch'])
        expect(set).toMatchObject({ state: 'needed', why: 'the away record is ended' })
        expect(set?.command).toContain(`--from ${later.toISOString()}`)
      }
    })
  })

  describe('signed', () => {
    const errand = (need: string, raisedAt: string) => ({ errands: [{ id: 'errand_x', need, raisedAt }] })
    test('needed for a secret Errand older than 24 hours', async () => {
      const result = await one('signed', { bodies: { '/v1/errands': errand('secret', '2026-12-08T11:00:00Z') } })
      expect(result).toMatchObject({ state: 'needed', command: 'factory errand list --open yes' })
      expect(result.why).toContain('errand_x (secret)')
    })
    test('an approval Errand of the last day does not count', async () => {
      expect(
        (await one('signed', { bodies: { '/v1/errands': errand('approval', '2026-12-09T01:00:00Z') } })).state,
      ).toBe('done')
    })
  })

  describe('gates', () => {
    test('needed for an open Decision', async () => {
      const result = await one('gates', {
        bodies: { '/v1/decisions': { decisions: [{ id: 'decision_s', class: 'security' }] } },
      })
      expect(result.state).toBe('needed')
      expect(result.why).toContain('decision_s security')
    })
    test('needed for a gate Spec waiting for him', async () => {
      const result = await one('gates', {
        bodies: {
          '/v1/needs': {
            items: [{ kind: 'review', id: 'artifact_g', summary: 'A spec. An owner gate: no default is taken.' }],
          },
        },
      })
      expect(result.state).toBe('needed')
      expect(result.why).toContain('artifact_g')
    })
    test('an owner gate item is needed too', async () => {
      expect((await one('gates', { bodies: { '/v1/needs': { items: [{ kind: 'gate', id: 'gate_1' }] } } })).state).toBe(
        'needed',
      )
    })
  })

  describe('drains', () => {
    test('needed for a drain with no reason', async () => {
      const result = await one('drains', {
        bodies: { '/queue': { switches: { queue: null, projects: { weatherorb: { state: 'drain', reason: null } } } } },
      })
      expect(result.state).toBe('needed')
      expect(result.command).toContain('factory queue set run --project weatherorb')
      expect(result.command).toContain('factory queue set drain --project weatherorb --reason')
    })
    test('a drain with a reason, such as the away own, is done', async () => {
      const result = await one('drains', {
        bodies: {
          '/queue': { switches: { queue: { state: 'drain', reason: 'away until 2026-12-27' }, projects: {} } },
        },
      })
      expect(result.state).toBe('done')
    })
  })

  describe('supply', () => {
    test('needed under 14 days of rows at the last week pace', async () => {
      const result = await one('supply', {
        bodies: {
          '/projects': { projects: [{ name: 'a', plan: { rows: [{ state: 'open' }, { state: 'waiting' }] } }] },
        },
      })
      expect(result.state).toBe('needed')
      expect(result.why).toBe('2 rows not done, 20 shipped per day: 0.1 days of 14')
    })
    test('divides by the counted window, not the days asked or the rounded days', async () => {
      const result = await one('supply', {
        bodies: {
          // the epoch cut the window to 1.5 days; the server's rounded days would say 2
          '/v1/capacity-loop': {
            days: 2,
            window: { from: '2026-12-08T00:00:00Z', to: '2026-12-09T12:00:00Z' },
            throughput: { total: 30 },
          },
          '/projects': { projects: [{ name: 'a', plan: { rows: [...Array(100)].map(() => ({ state: 'open' })) } }] },
        },
      })
      expect(result).toMatchObject({ state: 'needed', why: '100 rows not done, 20 shipped per day: 5.0 days of 14' })
    })
    test('nothing shipped is needed, not unreadable', async () => {
      const result = await one('supply', {
        bodies: {
          '/v1/capacity-loop': {
            window: { from: '2026-12-02T12:00:00Z', to: '2026-12-09T12:00:00Z' },
            throughput: { total: 0 },
          },
        },
      })
      expect(result.state).toBe('needed')
      expect(result.why).toContain('nothing shipped')
    })
    test('done from 14 days: 280 rows at 20 a day', async () => {
      const result = await one('supply', {
        bodies: {
          '/projects': { projects: [{ name: 'a', plan: { rows: [...Array(280)].map(() => ({ state: 'waiting' })) } }] },
        },
      })
      expect(result).toMatchObject({ state: 'done', why: '280 rows not done, 20 shipped per day: 14.0 days of 14' })
    })
  })

  describe('switch', () => {
    test('needed with no record, naming the command', async () => {
      const result = await one('switch', { bodies: { '/v1/away': { state: null, record: null } } })
      expect(result.state).toBe('needed')
      expect(result.command).toContain(
        'factory away set --from 2026-12-20T08:00:00.000Z --until 2026-12-27T08:00:00.000Z',
      )
    })
    test('needed while the record holds no credit cap', async () => {
      const result = await one('switch', {
        bodies: { '/v1/away': { state: 'scheduled', record: awayRecord({ creditCapUsd: null }) } },
      })
      expect(result).toMatchObject({ state: 'needed' })
      expect(result.why).toContain('a credit cap')
    })
    test('needed when the record ends on another day than --until', async () => {
      const result = await one('switch', { until: new Date('2026-12-30T08:00:00Z') })
      expect(result.state).toBe('needed')
      expect(result.why).toContain('its until is 2026-12-27, not 2026-12-30')
    })
  })

  describe('drill', () => {
    test('needed with no state file', async () => {
      expect((await one('drill', { drill: null })).state).toBe('needed')
    })
    test('holds the titles of drill.sh', async () => {
      const script = await Bun.file(new URL('../../../scripts/gameday/drill.sh', import.meta.url)).text()
      const block = script.slice(script.indexOf('title_of() {'), script.indexOf('plan_of() {'))
      expect([...block.matchAll(/echo "([^"]+)"/g)].map((m) => m[1])).toEqual([...DRILL_CASES])
    })
    test('needed when the last run failed, naming the case', async () => {
      const tail = [...GREEN.slice(1), 'NOT GREEN killed server: no verdict (exit 1)']
      expect((await one('drill', { drill: drillState({ rc: 1, tail }) })).why).toBe(
        'the last drill run ended rc 1; killed server: not green, no verdict (exit 1)',
      )
    })
    test('needed when the last green is older than 36 hours before leave', async () => {
      const result = await one('drill', { drill: drillState({ last_ok: '2026-12-18T19:00:00Z' }) })
      expect(result.state).toBe('needed')
      expect(result.command).toContain('make drill')
    })
    test('a state file that cannot be read is unreadable, not never ran', async () => {
      const result = await one('drill', { drill: 'denied' })
      expect(result).toMatchObject({ state: 'unreadable', why: 'permission denied' })
    })
    test('a state with no tail has no case on record', async () => {
      const result = await one('drill', { drill: JSON.stringify({ rc: 0, last_ok: '2026-12-19T10:00:00Z' }) })
      expect(result.state).toBe('needed')
      expect(result.why).toBe(DRILL_CASES.map((title) => `${title}: not in the output`).join('; '))
    })
    test('one skipped rollback is needed, named, with the way out', async () => {
      const tail = [...GREEN.slice(0, 4), 'SKIPPED rollback: the releases differ in migrations (0099_x.sql)']
      expect(await one('drill', { drill: drillState({ tail }) })).toMatchObject({
        state: 'needed',
        why: 'rollback: the releases differ in migrations (0099_x.sql) (deploy a commit without a migration, then run the drill again)',
      })
    })
    test('a case missing from the output is needed', async () => {
      const result = await one('drill', { drill: drillState({ tail: GREEN.filter((l) => !l.includes('hung pass')) }) })
      expect(result).toMatchObject({ state: 'needed', why: 'hung pass: not in the output' })
    })
    test('needed when the run exited 0 with every case skipped, naming each', async () => {
      const tail = DRILL_CASES.map((title) => `SKIPPED ${title}: a deploy holds its lock`)
      const result = await one('drill', { drill: drillState({ tail }) })
      expect(result.why).toBe(DRILL_CASES.map((title) => `${title}: a deploy holds its lock`).join('; '))
    })
    test('done at exactly 36 hours before leave', async () => {
      expect((await one('drill', { drill: drillState({ last_ok: '2026-12-18T20:00:00Z' }) })).state).toBe('done')
    })
  })

  test('a line whose read fails is unreadable and the others still answer; the exit is 2', async () => {
    const bodies = { ...BODIES }
    delete bodies['/v1/accounts']
    const base = context()
    const results = await checkAway(
      {
        ...base,
        read: async (path) => (path in bodies ? bodies[path] : Promise.reject(new Error(`${path} answered 503`))),
      },
      ['logins', 'signed'],
    )
    expect(results.map((r) => r.state)).toEqual(['unreadable', 'done'])
    expect(results[0]?.why).toBe('/v1/accounts answered 503')
    expect(exitOf(results)).toBe(2)
  })

  test('exit 0 while any line is needed, and the line reads as the spec says', async () => {
    const result = await one('signed', {
      bodies: { '/v1/errands': { errands: [{ id: 'errand_x', need: 'secret', raisedAt: '2026-12-01T00:00:00Z' }] } },
    })
    expect(exitOf([result])).toBe(0)
    expect(lineText(result)).toBe(
      'signed: needed, 1 open Errand older than 24 hours: errand_x (secret), run: factory errand list --open yes',
    )
  })

  test('help and a bad line are answered before any read', async () => {
    const out: string[] = []
    const err: string[] = []
    const io = {
      env: { HOME: '/home/owner' },
      out: (t: string) => out.push(t),
      err: (t: string) => err.push(t),
      stdin: async () => '',
      readFile: async () => '',
    }
    expect(await run(['away', 'check', '--help'], io)).toBe(0)
    expect(out.join('')).toContain('away check <logins|signed|gates|drains|supply|switch|drill|all>')
    expect(await run(['away', 'check', 'nope'], io)).toBe(2)
    expect(await run(['away', 'check', 'all', '--until', 'soon'], io)).toBe(2)
  })
})
