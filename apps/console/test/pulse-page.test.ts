import { expect, test } from 'bun:test'
import {
  type AccountHealthRow,
  type AccountsView,
  type FlowModel,
  limitName,
  type MachinesModel,
  type PulseModel,
  QUEUE_REASONS,
} from '@software-factory/contract'
import { headlineOf } from '../../server/src/read/headline.ts'
import { ageShort, countPoints, engineLine, shippedPoints } from '../src/lib/pulse-page.ts'
import { limitHeadline } from '../src/lib/capacity.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

const states = {
  running: { count: 2, issues: ['issue_1', 'issue_2'], reasons: {} },
  waiting: { count: 2, issues: ['issue_3', 'issue_4'], reasons: { timer: 2 } },
  ready: { count: 1, issues: ['issue_5'], reasons: { none: 1 } },
  held: { count: 3, issues: ['issue_6', 'issue_7', 'issue_8'], reasons: { drain: 2, chain: 1 } },
} satisfies PulseModel['states']

test('an Issue being filed is named where a limit is named', () => {
  expect(limitHeadline({ reasons: ['settling'], issues: 1, ready: 1, evidence: [] })).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('the headline and the Engine card name every limit alike', () => {
  const cases = [...[...QUEUE_REASONS, 'settling'].map((reason) => [reason]), ['aim', 'tests', 'load']]
  for (const reasons of cases) {
    const limit = { reasons, issues: 1, ready: 1, evidence: [] }
    const headline = headlineOf({ shipped24: 0, planned24: 0, yours: 0, supplyDays: null, limit })
    const named = engineLine({ pulse: { flow: engineFlow(), states, limit }, now: NOW }).limit.word
    expect(headline.parts.at(-1)?.text).toBe(`the engine is limited by ${named}`)
    // every reason has a name of its own, never the stored key
    for (const reason of reasons) expect(limitName(reason)).not.toBe(reason)
  }
})

test('how long since is said short', () => {
  expect(ageShort('2026-11-22T00:00:00Z', Date.parse('2026-12-04T00:00:00Z'))).toBe('12 d')
})

test('Running over time counts the watch', () => {
  const point = (peak: number) => ({ peak, avg: peak })
  const bucket = {
    at: '2026-12-04T10:00:00.000Z',
    running: point(1),
    withLead: point(3),
    waiting: point(0),
    notStarted: point(0),
    checking: point(2),
    inWork: point(1),
  }
  expect(countPoints({ at: bucket.at, window: '24h', bucket: 'hour', buckets: [bucket] }, 'running')[0]?.peak).toBe(3)
})

test('shipped per hour or day from the flow read’s windows, ending at its time', () => {
  const read = {
    at: '2026-12-04T12:00:00.000Z',
    trend: {
      shippedHourly: Array.from({ length: 168 }, (_, i) => i),
      shippedDaily30: Array.from({ length: 30 }, () => 2),
    },
  } as unknown as FlowModel
  const day = shippedPoints(read, '24h')
  expect(day).toHaveLength(24)
  expect(day.at(-1)).toEqual({ at: Date.parse('2026-12-04T11:00:00.000Z'), shipped: 167 })
  expect(shippedPoints(read, '7d')).toHaveLength(168)
  expect(shippedPoints(read, '30d')).toHaveLength(30)
})

const engineFlow = (extra: Partial<PulseModel['flow']> = {}) =>
  ({
    shippedLastHour: 3,
    medianHour: 7.04,
    shippedLast24h: 90,
    hoursSinceShip: 0,
    pace: 'under',
    line: 'under recent pace',
    trend: null,
    ...extra,
  }) satisfies PulseModel['flow']

const NOW = new Date('2026-12-06T12:00:00.000Z')
const login = (id: string, ends_at: string, machine = 'mini') =>
  ({ machine, id, check: 'login', state: 'ok', detail: '', fix: null, ends_at }) satisfies AccountHealthRow
const account = (id: string, enabled = true) => ({ id, enabled }) as AccountsView['accounts'][number]
const machines = {
  machines: [
    { name: 'laptop', role: 'runner-mode', usage: { cpuBusyPct: 5, memoryUsedPct: 40, memoryPressure: 'normal' } },
    { name: 'mini', role: 'factory', usage: { cpuBusyPct: 104.2, memoryUsedPct: 71, memoryPressure: 'warning' } },
  ],
} as unknown as MachinesModel

test('the engine card: a limit with the pace against the median hour and the host pair', () => {
  const words = engineLine({
    pulse: {
      flow: engineFlow(),
      states,
      limit: { reasons: ['tests'], issues: 2, ready: 3, evidence: [] },
    },
    machines,
    now: NOW,
  })
  expect(words.pace).toMatchObject({ word: 'Under recent pace', tone: 'neutral', hour: 3, median: 7 })
  expect(words.pace.line).toBe('3 shipped in the last hour, median 7 an hour')
  expect(words.limit.word).toBe('the test line')
  expect(words.limit.holds).toBe('2 of 3 ready Issues wait on it.')
  // the mini, not the laptop; CPU is never above all of the host
  expect(words.host).toEqual({ name: 'mini', cpu: 100, memory: 71, pressure: 'warning' })
  expect(words.loginNote).toBe('Logins not read')
})

test('the engine card: no limit says so, and a stalled pace is marked', () => {
  const words = engineLine({
    pulse: {
      flow: engineFlow({ pace: 'idle', shippedLastHour: 0, hoursSinceShip: 5 }),
      states: { ...states, ready: { count: 0, issues: [], reasons: {} } },
      limit: null,
    },
    now: NOW,
  })
  expect(words.limit).toEqual({ word: 'no limit', holds: 'No ready work waits on a resource.' })
  expect(words.pace).toMatchObject({ word: 'Nothing shipped for 5 h', tone: 'warn' })
  expect(words.host).toBeNull()
})

test('the engine card: a login under 14 days is the note, the soonest machine counts, and a closed account is left out', () => {
  const pulse = { flow: engineFlow(), states, limit: null }
  const accounts = {
    accounts: [account('a'), account('b'), account('c', false)],
    health: {
      at: NOW.toISOString(),
      rows: [
        login('a', '2026-12-13T00:00:00.000Z'),
        login('a', '2026-12-30T00:00:00.000Z', 'macbook'),
        login('b', '2027-01-20T00:00:00.000Z'),
        login('c', '2026-12-07T00:00:00.000Z'),
      ],
    },
  }
  const words = engineLine({ pulse, accounts, now: NOW })
  expect(words.logins.map((l) => [l.id, l.days, l.soon])).toEqual([
    ['a', 6.5, true],
    ['b', 44.5, false],
  ])
  expect(words.loginNote).toBe('Login of a ends in 6.5 d')
  const later = engineLine({
    pulse,
    accounts: { ...accounts, health: { at: accounts.health.at, rows: [login('b', '2027-01-20T00:00:00.000Z')] } },
    now: NOW,
  })
  expect(later.loginNote).toBe('All logins valid 14 d or more')
  const ended = engineLine({
    pulse,
    accounts: { ...accounts, health: { at: accounts.health.at, rows: [login('a', '2026-12-05T00:00:00.000Z')] } },
    now: NOW,
  })
  expect(ended.logins[0]).toMatchObject({ ended: true, days: 0 })
  expect(ended.loginNote).toContain('ended')
  const closed = engineLine({ pulse, accounts: { ...accounts, accounts: [account('a', false)] }, now: NOW })
  expect(closed.logins).toEqual([])
  // a login the package grades without a date is the note, ahead of any date; a graded date counts as soon
  const loggedOut = engineLine({
    pulse,
    accounts: {
      ...accounts,
      health: {
        at: accounts.health.at,
        rows: [
          { machine: 'mini', id: 'a', check: 'login', state: 'fail', detail: 'logged out', fix: null },
          login('a', '2027-02-01T00:00:00.000Z', 'macbook'),
          login('b', '2027-01-20T00:00:00.000Z'),
        ],
      },
    },
    now: NOW,
  })
  expect(loggedOut.logins.map((l) => [l.id, l.days, l.soon, l.tone, l.text])).toEqual([
    ['a', null, true, 'bad', 'Logged out'],
    ['b', 44.5, false, 'neutral', 'ends Wed 20 Jan'],
  ])
  expect(loggedOut.loginNote).toBe('Login of a: logged out')
})
