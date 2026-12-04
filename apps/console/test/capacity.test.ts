import { describe, expect, test } from 'bun:test'
import type { AccountRow, AccountsView, MachineEntry, PulseModel } from '@software-factory/contract'
import {
  accountsOpen,
  fullRange,
  limitHeadline,
  limitHolds,
  limitSeries,
  machineFigure,
  machineMeaning,
  resourceReasons,
  runwayWords,
  stuckWords,
  weekTone,
  miniSeries,
  routingWords,
  subscriptionMeaning,
  subscriptionState,
} from '../src/lib/capacity.ts'

const NOW = new Date('2026-12-04T12:00:00Z')

const machine = (patch: Partial<MachineEntry> = {}): MachineEntry => ({
  name: 'vps',
  role: 'step-host',
  state: 'available',
  reason: null,
  usage: { cpuBusyPct: 3, memoryUsedPct: 17, memoryPressure: 'normal' },
  load: 1,
  loadCeiling: 12,
  swapUsedPct: 4,
  steps: { running: [], waiting: [], slots: null },
  lastContactAt: NOW.toISOString(),
  ...patch,
})

describe('a machine as a resource', () => {
  test('the factory host says whether new work waits', () => {
    expect(machineMeaning(machine({ role: 'factory' }))).toBe('Takes new work.')
    expect(
      machineMeaning(machine({ role: 'factory', state: 'constrained', reason: 'load 40 is over its ceiling of 36' })),
    ).toBe('New work waits.')
  })
  test('an off host says whether anything waits for it', () => {
    expect(machineMeaning(machine({ role: 'runner-mode', state: 'off', reason: 'no answer for 40 min' }))).toBe(
      'No step goes there.',
    )
    expect(
      machineMeaning(machine({ state: 'off', reason: null, steps: { running: [], waiting: ['a'], slots: 0 } })),
    ).toBe('1 step waits for it.')
  })
})

const lane = (open: boolean, position: number | null, why: string | null = null) => ({
  open,
  position,
  reason: open ? 'drain' : null,
  closed: null,
  why,
  opens_at: null,
})

const account = (id: string, open: boolean): AccountRow =>
  ({
    id,
    enabled: true,
    lanes: { bulk: lane(open, open ? 1 : null, open ? null : 'weekly window full') },
    closed: null,
  }) as unknown as AccountRow

test('a machine row ends in two short lines', () => {
  expect(machineFigure(machine({ role: 'factory', load: 27.24, loadCeiling: 36 }), 'now')).toEqual({
    value: 'load 27.2',
    detail: 'of 36',
  })
  expect(machineFigure(machine(), 'now')).toEqual({ value: 'CPU 3 %', detail: 'mem 17 %' })
  expect(machineFigure(machine({ role: 'runner-mode' }), '4 min ago')).toEqual({
    value: '4 min ago',
    detail: 'last contact',
  })
})

describe('the subscriptions as a resource', () => {
  const view = (...accounts: AccountRow[]): Pick<AccountsView, 'accounts'> => ({ accounts })
  test('all, some or none take work', () => {
    expect(subscriptionState(view(account('a', true), account('b', true)), 'bulk')).toBe('available')
    expect(subscriptionState(view(account('a', true), account('b', false)), 'bulk')).toBe('constrained')
    expect(subscriptionState(view(account('a', false)), 'bulk')).toBe('off')
    expect(accountsOpen(view(account('a', true), account('b', false)), 'bulk')).toEqual({ open: 1, total: 2 })
  })
  test('names the closed ones with why', () => {
    expect(subscriptionMeaning(view(account('a', true), account('b', false)), 'bulk')).toBe('Fewer take new leads.')
    expect(resourceReasons([], view(account('a', true), account('b', false)), 'bulk')).toEqual([
      { label: 'Closed accounts', value: 'b (weekly window full)' },
    ])
    expect(
      resourceReasons([machine({ state: 'constrained', reason: 'memory pressure is warning' })], undefined, 'bulk'),
    ).toEqual([{ label: 'vps', value: 'memory pressure is warning' }])
    expect(subscriptionMeaning(view(), 'bulk')).toBe('No account in service.')
  })
  test('routing is the place with its reason, or why it takes none', () => {
    expect(routingWords(account('a', true), 'bulk')).toEqual({ text: 'Place 1', sub: 'fills first' })
    expect(routingWords(account('b', false), 'bulk')).toEqual({ text: 'Closed', sub: 'weekly window full' })
  })
})

const forecast = (
  full_at: string | null,
  full_at_week: string | null,
  weekly_at_reset = 38,
): AccountRow['forecast'] => ({
  method: 'burn-rate-24h-v1',
  weekly_at_reset,
  full_at,
  full_at_week,
  waste_percent: 100 - weekly_at_reset,
  waste_units: 0,
  burn_per_hour: 1,
  basis_hours: 24,
})

describe('likely full', () => {
  const at = (day: string) => `2026-12-${day}T14:00:00Z`
  test('two paces give a range, earliest first', () => {
    expect(fullRange({ forecast: forecast(at('07'), at('06')) }, NOW).text).toMatch(/^Sun \d\d:\d\d to Mon \d\d:\d\d$/)
  })
  test('one pace only says so', () => {
    expect(fullRange({ forecast: forecast(at('06'), null) }, NOW).sub).toBe('at the faster pace only')
  })
  test('neither says what the week ends at', () => {
    expect(fullRange({ forecast: forecast(null, null, 52.4) }, NOW)).toEqual({
      text: 'Not before reset',
      sub: 'ends at 52 %',
    })
  })
  test('an account already full, or with no forecast', () => {
    expect(fullRange({ forecast: forecast(at('01'), at('01'), 100) }, NOW).text).toBe('At its limit')
    expect(fullRange({ forecast: null }, NOW).text).toBe('No forecast')
  })
})

const limit = (reasons: string[]): PulseModel['limit'] => ({ reasons, issues: 3, ready: 4, evidence: [] })

describe('the likely limit', () => {
  test('is named, says what it holds, and draws its own series', () => {
    expect(limitHeadline(limit(['tests']))).toBe('The test line')
    expect(limitHeadline(limit(['aim', 'load']))).toBe('The lead aim and Host load')
    expect(limitHolds(limit(['aim']))).toBe('3 of 4 ready Issues wait on it.')
    expect(limitSeries(limit(['aim', 'tests']))).toBe('tests')
    expect(limitSeries(limit(['load']))).toBe('load')
    expect(limitSeries(limit(['memory']))).toBe('memory')
    expect(limitSeries(limit(['drain']))).toBe('running')
  })
  test('no limit says no ready Issue waits', () => {
    expect(limitHeadline(null)).toBe('No limit')
    expect(limitHolds(null)).toBe('No ready Issue waits on a resource.')
    expect(limitSeries(null)).toBe('running')
  })
})

test('the mini series pairs CPU and memory as percents, and a missing reading stays missing', () => {
  const model = {
    host: {
      now: { ramBytes: 200 },
      timeline: {
        points: [
          { at: NOW.toISOString(), cpuBusyPct: 10, memoryUsedBytes: 50 },
          { at: NOW.toISOString(), cpuBusyPct: null, memoryUsedBytes: null },
        ],
      },
    },
  } as unknown as Parameters<typeof miniSeries>[0]
  expect(miniSeries(model).map((p) => [p.cpu, p.memory])).toEqual([
    [10, 25],
    [null, null],
  ])
})

test('the work left and the stuck work read as counts, and no pace is said', () => {
  const runway = {
    ready: 3,
    shippedLast24h: 24,
    hours: 3,
    basis: 'before new arrivals' as const,
    filedPerDay: [],
    shippedPerDay: [],
  }
  expect(runwayWords(runway)).toBe('3 Issues can start, 3.0 h of work')
  expect(runwayWords({ ...runway, hours: null })).toBe('3 Issues can start, no pace: nothing shipped in 24 h')
  const count = (n: number) => ({ count: n, issues: [], reasons: {} })
  expect(stuckWords({ running: count(1), waiting: count(4), ready: count(3), held: count(26) })).toBe(
    '4 in work on a wait, 26 cannot start',
  )
  expect([weekTone(20), weekTone(75), weekTone(92)]).toEqual(['neutral', 'warn', 'bad'])
})
