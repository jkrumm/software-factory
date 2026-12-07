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
import {
  ageShort,
  engineLine,
  limitWords,
  countPoints,
  nightVisit,
  oldestRows,
  openTotal,
  runwayWords,
  shippedPoints,
  shippedWords,
  stateReasons,
  statesLine,
} from '../src/lib/pulse-page.ts'
import { limitHeadline } from '../src/lib/capacity.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

const hold = (
  issue: string,
  kind: 'drain' | 'chain',
  since: string,
  extra: Partial<PulseModel['holds'][number]> = {},
) =>
  ({
    issue,
    kind,
    since,
    setBy: null,
    reason: null,
    project: null,
    release: null,
    until: null,
    after: null,
    ...extra,
  }) satisfies PulseModel['holds'][number]

const states = {
  running: { count: 2, issues: ['issue_1', 'issue_2'], reasons: {} },
  waiting: { count: 2, issues: ['issue_3', 'issue_4'], reasons: { timer: 2 } },
  ready: { count: 1, issues: ['issue_5'], reasons: { none: 1 } },
  held: { count: 3, issues: ['issue_6', 'issue_7', 'issue_8'], reasons: { drain: 2, chain: 1 } },
} satisfies PulseModel['states']

const issue = (id: string, since: string, waitReason: string | null = null) => ({
  id,
  repo: 'argo',
  title: `Title ${id}`,
  since,
  waitReason,
})

const flow = {
  states: {
    settling: { issues: [] },
    queued: { issues: [issue('issue_8', '2026-12-01T00:00:00Z')] },
    working: { issues: [] },
    waiting: {
      issues: [issue('issue_3', '2026-12-02T00:00:00Z', 'timer'), issue('issue_4', '2026-12-04T00:00:00Z', 'timer')],
    },
    watching: { issues: [] },
  },
} as unknown as FlowModel

test('the four states add up, in words with their reasons', () => {
  expect(openTotal({ states })).toBe(8)
  expect(statesLine({ states })).toBe('2 running · 2 waiting · 1 ready · 3 held')
  expect(stateReasons({ states }, 'waiting')).toBe('on a timer 2')
  expect(stateReasons({ states }, 'ready')).toBe('next in line 1')
})

test('an Issue being filed reads the same in the reasons and where a limit is named', () => {
  const ready = { ...states.ready, reasons: { settling: 1 } }
  expect(stateReasons({ states: { ...states, ready } }, 'ready')).toBe('being filed 1')
  expect(limitHeadline({ reasons: ['settling'], issues: 1, ready: 1, evidence: [] })).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('the headline and the Engine card name every limit alike', () => {
  const cases = [...[...QUEUE_REASONS, 'settling'].map((reason) => [reason]), ['aim', 'tests', 'load']]
  for (const reasons of cases) {
    const limit = { reasons, issues: 1, ready: 1, evidence: [] }
    const headline = headlineOf({ shipped24: 0, planned24: 0, yours: 0, supplyDays: null, limit })
    const named = limitWords({ states, notLimits: [], limit }).title.replace('Likely limit: ', '')
    expect(headline.parts.at(-1)?.text).toBe(`the engine is limited by ${named}`)
    // every reason has a name of its own, never the stored key
    for (const reason of reasons) expect(limitName(reason)).not.toBe(reason)
  }
})

test('a drain is one row for all it holds, beside single holds and waits, the oldest first', () => {
  const rows = oldestRows(
    {
      states,
      holds: [
        hold('issue_6', 'drain', '2026-11-22T00:00:00Z', { project: 'orb', release: 'release it' }),
        hold('issue_7', 'drain', '2026-11-23T00:00:00Z', { project: 'orb' }),
        hold('issue_8', 'chain', '2026-12-01T00:00:00Z', { after: 'issue_3' }),
      ],
    },
    flow,
  )
  expect(rows.map((row) => row.key)).toEqual(['drain:orb', 'issue_8', 'issue_3'])
  expect(rows[0]).toMatchObject({
    title: '2 Issues held by a drain',
    repo: 'orb',
    noSetter: true,
    release: 'release it',
  })
  expect(rows[1]).toMatchObject({ number: 8, detail: 'Held until Issue 3 closes' })
  expect(rows[2]).toMatchObject({ number: 3, detail: 'On a timer' })
  expect(ageShort('2026-11-22T00:00:00Z', Date.parse('2026-12-04T00:00:00Z'))).toBe('12 d')
})

test('the limit says the reason, what it holds, what is not it and what would help', () => {
  const words = limitWords({
    states,
    notLimits: [{ reason: 'memory', words: 'swap low', figures: {} }],
    limit: {
      reasons: ['tests'],
      issues: 1,
      ready: 1,
      evidence: [
        {
          reason: 'tests',
          words: '3 of 3 test slots busy',
          figures: { slotsBusy: 3, slotsTotal: 3, stepsWaiting: 7, medianWaitMs: 216_000, medianStepMs: 24_000 },
        },
      ],
    },
  })
  expect(words.title).toBe('Likely limit: the test line')
  expect(words.holds).toBe('1 of 1 ready Issues wait on it')
  expect(words.not).toBe('host memory')
  expect(words.clear).toEqual([])
  expect(words.help).toContain('test slots')
  expect(words.evidence[0]?.figures.map((f) => f.text)).toEqual(['3 of 3', '7', '3.6 min against a 0.4 min step'])
  expect(limitWords({ states, notLimits: [], limit: null }).title).toBe('No limit')
})

test('the memory limit reads both ceilings that refuse a lead, and Running over time counts the watch', () => {
  const words = limitWords({
    states,
    notLimits: [],
    limit: {
      reasons: ['memory'],
      issues: 1,
      ready: 1,
      evidence: [
        {
          reason: 'memory',
          words: 'swapouts 3000 MiB/300 s (ceiling 2048)',
          figures: { swapoutMbPer300s: 3000, swapoutCeiling: 2048, swapUsedPct: 10, swapUsedCeiling: 40 },
        },
      ],
    },
  })
  expect(words.evidence[0]?.figures.map((f) => f.text)).toEqual(['3000 of 2048 MiB', '10 % of 40 %'])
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

test('the runway hints to plan only under a day of ready work while fewer arrive than ship', () => {
  const runway = {
    ready: 59,
    shippedLast24h: 172,
    hours: 8.2,
    basis: 'before new arrivals' as const,
    filedPerDay: [100, 100, 100, 100, 100, 100, 100],
    shippedPerDay: [150, 150, 150, 150, 150, 150, 150],
  }
  expect(runwayWords({ runway })).toMatchObject({ value: '8.2', unit: 'h', plan: true })
  expect(runwayWords({ runway: { ...runway, filedPerDay: runway.shippedPerDay } }).plan).toBe(false)
  expect(runwayWords({ runway: { ...runway, hours: 96 } })).toMatchObject({ value: '4', unit: 'days', plan: false })
  expect(runwayWords({ runway: { ...runway, hours: null } }).value).toBeNull()
})

test('shipped: the week against the one before and the projects that shipped most', () => {
  const closed = (repo: string, outcome: string) => ({ repo, outcome })
  const words = shippedWords(
    { flow: { shippedLast24h: 3 } } as PulseModel,
    {
      trend: { shipped: [1, 1, 1, 1, 1, 1, 3], shippedBefore: 5 },
      closedRecently: [closed('a', 'done'), closed('a', 'healed'), closed('b', 'done'), closed('c', 'dropped')],
    } as unknown as FlowModel,
  )
  expect(words).toMatchObject({ day: 3, week: 9, delta: '+4', more: 0 })
  expect(words.projects).toEqual([
    { project: 'a', count: 2 },
    { project: 'b', count: 1 },
  ])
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

test('the night shows on the first morning visit after a night and for half an hour', () => {
  const at = (hour: number, minute = 0) => new Date(2026, 11, 4, hour, minute)
  expect(nightVisit(at(8), null).show).toBe(true)
  expect(nightVisit(at(8), at(8).getTime() - 24 * 3_600_000).show).toBe(true)
  const first = nightVisit(at(8), null)
  expect(nightVisit(at(8, 20), first.shownAt).show).toBe(true)
  expect(nightVisit(at(9, 5), first.shownAt).show).toBe(false)
  expect(nightVisit(at(13), null).show).toBe(false)
  expect(nightVisit(at(3), null).show).toBe(false)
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
      notLimits: [],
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
      notLimits: [],
      limit: null,
    },
    now: NOW,
  })
  expect(words.limit).toEqual({ word: 'no limit', holds: 'No ready work waits on a resource.' })
  expect(words.pace).toMatchObject({ word: 'Nothing shipped for 5 h', tone: 'warn' })
  expect(words.host).toBeNull()
})

test('the engine card: a login under 14 days is the note, the soonest machine counts, and a closed account is left out', () => {
  const pulse = { flow: engineFlow(), states, notLimits: [], limit: null }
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
