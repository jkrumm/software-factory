import { describe, expect, test } from 'bun:test'
import type { PlanRoadmapDone, PlanRoadmapEntry, PlanRoadmapModel } from '@software-factory/contract'
import { broughtWords, movingFirst, plansHead, plansOfProduct, targetsWords } from '../src/lib/product-plans.ts'

const entry = (name: string, over: Partial<PlanRoadmapEntry> = {}) =>
  ({ plan: `argo/${name}`, name, product: 'Argo', phase: 'building', steps: [], ...over }) as PlanRoadmapEntry
const atWork = { issue: 1, key: 'a', kind: 'at_work' } as const
const figure = (verdict: 'met' | 'missed') => ({ verdict }) as PlanRoadmapDone['card']['figures'][number]
const done = (figures: PlanRoadmapDone['card']['figures'], verdict: PlanRoadmapDone['card']['verdict'] = 'met') =>
  ({ product: 'Argo', card: { figures, verdict, notReached: [] } }) as unknown as PlanRoadmapDone

describe("a product's plans", () => {
  const model = {
    entries: [
      entry('Mail', { steps: [atWork, atWork] }),
      entry('Sites'),
      entry('Sweep', { paused: true }),
      entry('Other', { product: 'Factory' }),
    ],
    recent: [done([figure('met'), figure('missed')], 'missed'), done([], 'not_measured')],
    later: [],
  } as unknown as PlanRoadmapModel

  test('are its own, the paused ones apart', () => {
    const plans = plansOfProduct(model, 'Argo')
    expect(plans.open.map((one) => one.name)).toEqual(['Mail', 'Sites'])
    expect(plans.paused.map((one) => one.name)).toEqual(['Sweep'])
    expect(plans.done).toHaveLength(2)
  })

  test('stand with the ones at work first, then ready, waiting and all built', () => {
    const step = (kind: 'at_work' | 'stuck' | 'can_start' | 'cannot_yet') => ({ issue: 1, key: 'a', kind })
    const left = (name: string, ...steps: ReturnType<typeof step>[]) => entry(name, { steps, built: 1, buildTotal: 9 })
    const plans = [
      entry('Built', { built: 9, buildTotal: 9 }),
      left('Waiting', step('cannot_yet')),
      left('Ready', step('can_start')),
      left('Stuck', step('stuck')),
      left('Working', step('at_work'), step('at_work')),
    ]
    expect(movingFirst(plans, plans).map((one) => one.name)).toEqual(['Working', 'Stuck', 'Ready', 'Waiting', 'Built'])
    expect(movingFirst(plans, undefined)).toEqual(plans)
  })

  test('are summed up in a sentence and what moves', () => {
    expect(plansHead(plansOfProduct(model, 'Argo'))).toEqual({
      sentence: '2 plans are open, one of them moves',
      facts: ['Mail has 2 steps at work', '1 of 2 finished ones were never read against their targets'],
    })
    expect(plansHead(plansOfProduct(model, 'Nothing')).sentence).toBe('No plan is open')
  })

  test('that ended say their targets and what they missed', () => {
    const [missed, unread] = model.recent as [PlanRoadmapDone, PlanRoadmapDone]
    expect([targetsWords(missed), broughtWords(missed)]).toEqual(['1 of 2', '1 missed'])
    expect([targetsWords(unread), broughtWords(unread)]).toEqual(['', ''])
  })
})
