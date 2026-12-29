import { describe, expect, test } from 'bun:test'
import { PACE_TAIL, type PlanEndFacts, planEndOf, planNextOf } from '../src/kernel/plan-end.ts'

const NOW = new Date('2026-12-09T12:00:00Z')
const HOUR = 3_600_000
const at = (hours: number) => NOW.getTime() + hours * HOUR
const step = (id: string, over: Partial<PlanEndFacts['open'][number]> = {}): PlanEndFacts['open'][number] => ({
  id,
  minutes: 60,
  notBefore: null,
  after: [],
  ...over,
})
const facts = (over: Partial<PlanEndFacts> = {}): PlanEndFacts => ({
  now: NOW,
  unknown: null,
  open: [step('a'), step('b', { after: [{ id: 'a', days: 0 }] }), step('c')],
  paced: new Set(['a', 'b', 'c']),
  shipped: null,
  atOnce: 2,
  ...over,
})

describe('planEndOf', () => {
  test('with nothing shipped the longest chain says it, and its steps decide', () => {
    const { end, decides } = planEndOf(facts())
    expect(end).toEqual({ endsAt: new Date(at(2)).toISOString(), hoursLeft: 2, by: 'chain', why: null })
    expect([...decides].sort()).toEqual(['a', 'b'])
  })

  test('its own pace says it once that is later, and marks no step', () => {
    const { end, decides } = planEndOf(facts({ shipped: { steps: 4, since: at(-8), until: at(0) } }))
    expect(end).toMatchObject({ hoursLeft: PACE_TAIL * 3 * 2, by: 'pace' })
    expect(decides.size).toBe(0)
  })

  test('more work than the agents at once can take beside the chain marks no step', () => {
    const open = [step('a'), step('b'), step('c'), step('d')]
    const { end, decides } = planEndOf(facts({ open, paced: new Set(['a', 'b', 'c', 'd']), atOnce: 1 }))
    expect(end).toMatchObject({ hoursLeft: 4, by: 'pace' })
    expect(decides.size).toBe(0)
  })

  test('a plan that waits for a date never ends before it', () => {
    const open = [step('a'), step('read', { notBefore: at(336) })]
    const shipped = { steps: 9, since: at(-9), until: at(0) }
    const { end, decides } = planEndOf(facts({ open, paced: new Set(['a']), shipped }))
    expect(end).toMatchObject({ hoursLeft: 337, by: 'date' })
    expect([...decides]).toEqual(['read'])
  })

  test('days after an open step are waited out behind it', () => {
    const open = [step('a'), step('read', { after: [{ id: 'a', days: 14 }] })]
    expect(planEndOf(facts({ open, paced: new Set(['a']) })).end).toMatchObject({ hoursLeft: 338, by: 'date' })
  })

  test('an unknown end names why and marks no step', () => {
    const { end, decides } = planEndOf(facts({ unknown: 'A step is stopped' }))
    expect(end).toEqual({ endsAt: null, hoursLeft: null, by: 'unknown', why: 'A step is stopped' })
    expect(decides.size).toBe(0)
  })
})

describe('planNextOf', () => {
  const next = (over: Partial<Parameters<typeof planNextOf>[0]>) =>
    planNextOf({ now: NOW, steps: [], paused: false, waits: null, read: null, ...over })
  const work = (count: number) => Array.from({ length: count }, () => 'at_work' as const)
  const later = (count: number) => Array.from({ length: count }, () => 'cannot_yet' as const)

  test('what is at work, then what is left', () => {
    expect(next({ steps: [...work(6), ...later(3)] })).toBe('6 at work, then the last 3')
    expect(next({ steps: [...work(2), ...later(9)] })).toBe('2 at work, 9 after them')
    expect(next({ steps: ['shipped', 'at_work'] })).toBe('1 at work, the last one')
  })

  test('what holds it while nothing is at work, and the read of what shipped', () => {
    expect(next({ steps: ['can_start', 'cannot_yet'] })).toBe('1 can start')
    expect(next({ steps: later(2), waits: 'Waits for your answer' })).toBe('Waits for your answer')
    expect(next({ steps: ['shipped'], read: new Date('2027-01-06T00:00:00Z') })).toBe(
      'What shipped is read on 6 January 2027',
    )
    expect(next({ paused: true })).toBe('Paused')
  })
})
