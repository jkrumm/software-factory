import { describe, expect, test } from 'bun:test'
import { type PlanStateRow, planStateOf } from '../../src/kernel/plan-state.ts'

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
      sentence: 'All 2 built. Finished on 20 December.',
    })
  })

  test('parked comes before over', () => {
    const rows = [closed('2026-12-20T10:00:00Z')]
    expect(planStateOf({ now, parked: { kind: 'shelved' }, rows })).toMatchObject({ state: 'later', holder: 'you' })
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
