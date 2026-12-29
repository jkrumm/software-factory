import { describe, expect, test } from 'bun:test'
import { type GroupPlanState, groupStateOf, type PlanStateRow, planStateOf } from '../../src/kernel/plan-state.ts'

const now = new Date('2026-12-24T12:00:00Z')
const row = (over: Partial<PlanStateRow> = {}): PlanStateRow => ({
  open: true,
  measurement: false,
  underway: false,
  holder: null,
  why: null,
  since: null,
  date: null,
  closedAt: null,
  ...over,
})
const closed = (at: string) => row({ open: false, closedAt: new Date(at) })

describe('planStateOf', () => {
  test('a plan with no row is waiting for nobody', () => {
    expect(planStateOf({ now, parked: null, rows: [] })).toMatchObject({ state: 'waiting', holder: null })
  })

  test('over: every row closed, dated by the last close', () => {
    const rows = [closed('2026-12-20T10:00:00Z'), closed('2026-12-01T10:00:00Z')]
    expect(planStateOf({ now, parked: null, rows })).toEqual({
      state: 'over',
      holder: null,
      since: '2026-12-20T10:00:00.000Z',
      until: null,
      sentence: 'All 2 shipped. Finished on 20 December.',
    })
  })

  test('parked comes before over', () => {
    const rows = [closed('2026-12-20T10:00:00Z')]
    expect(planStateOf({ now, parked: { kind: 'paused' }, rows })).toMatchObject({ state: 'later', holder: 'you' })
    const later = { kind: 'later' as const, after: [], when: 'the gate passes' }
    expect(planStateOf({ now, parked: later, rows }).sentence).toBe('Later: the gate passes')
  })

  test('proving until the latest date of its measurements', () => {
    const rows = [
      row({ measurement: true, date: new Date('2027-01-02T00:00:00Z') }),
      row({ measurement: true, date: new Date('2027-03-03T00:00:00Z') }),
    ]
    expect(planStateOf({ now, parked: null, rows })).toMatchObject({
      state: 'proving',
      until: '2027-03-03T00:00:00.000Z',
      sentence: 'Measuring until 3 March 2027.',
    })
  })

  test('a sentence is cut to 160 characters', () => {
    const rows = [row({ holder: 'stopped', why: 'x'.repeat(300) })]
    expect(planStateOf({ now, parked: null, rows }).sentence).toHaveLength(160)
  })
})

describe('groupStateOf', () => {
  const plan = (state: GroupPlanState['state'], over: Partial<GroupPlanState> = {}): GroupPlanState => ({
    state,
    holder: null,
    since: null,
    until: null,
    built: 1,
    total: 2,
    at: null,
    ...over,
  })

  test('one building plan makes the group building, and the sentence counts steps and plans', () => {
    const plans = [plan('over', { built: 2 }), plan('building'), plan('waiting', { holder: 'you' })]
    expect(groupStateOf(plans)).toMatchObject({
      state: 'building',
      holder: null,
      sentence: '4 of 6 steps, 1 of 3 plans over.',
    })
  })

  test('over when every plan is over, since the last close; a plan nobody wrote keeps it open', () => {
    const plans = [
      plan('over', { at: new Date('2026-12-01T00:00:00Z') }),
      plan('over', { at: new Date('2026-12-20T00:00:00Z') }),
    ]
    expect(groupStateOf(plans)).toMatchObject({ state: 'over', since: '2026-12-20T00:00:00.000Z' })
    expect(groupStateOf([...plans, plan('later', { built: 0, total: 0 })])).toMatchObject({ state: 'later' })
    expect(groupStateOf([])).toMatchObject({ state: 'later' })
  })

  test('waiting before proving, for the owner if any of its plans is, else the first holder', () => {
    const proving = plan('proving', { until: new Date('2027-01-02T00:00:00Z') })
    const date = plan('waiting', { holder: 'date' })
    expect(groupStateOf([proving, date, plan('waiting', { holder: 'release' })])).toMatchObject({
      state: 'waiting',
      holder: 'release',
    })
    expect(groupStateOf([date, plan('waiting', { holder: 'you' })])).toMatchObject({ holder: 'you' })
    expect(groupStateOf([proving, plan('over')])).toMatchObject({ state: 'proving', until: '2027-01-02T00:00:00.000Z' })
  })
})
