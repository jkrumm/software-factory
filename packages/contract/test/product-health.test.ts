import { describe, expect, test } from 'bun:test'
import { healthOf, horizonDaysOf, PRODUCT_HEALTH, type ProductFacts } from '../src/product-health.ts'

const HOME = 2

const facts = (over: Partial<ProductFacts> = {}): ProductFacts => ({
  pausedByOwner: false,
  rootEndsWithYou: false,
  openRows: 10,
  readyOrInWork: 4,
  horizonDays: 5,
  targetDays: HOME,
  plannedEver: true,
  ...over,
})

describe('the six words', () => {
  test('each has a word and a meaning, and only the first two carry a warn tone', () => {
    for (const [kind, entry] of Object.entries(PRODUCT_HEALTH)) {
      expect(entry.word).not.toBe('')
      expect(entry.meaning.endsWith('.')).toBe(true)
      expect(entry.tone).toBe(kind === 'pausedByOwner' || kind === 'blockedOnYou' ? 'warn' : 'none')
    }
  })
})

describe('the rule, one case per row of its order', () => {
  test('paused by you when a switch or pause he set covers the plan', () => {
    expect(healthOf(facts({ pausedByOwner: true }))).toBe('pausedByOwner')
  })

  test('blocked on you when the root of the most-held rows ends with him', () => {
    expect(healthOf(facts({ rootEndsWithYou: true }))).toBe('blockedOnYou')
  })

  test('runs dry when the horizon is under the target', () => {
    expect(healthOf(facts({ horizonDays: 1 }))).toBe('runsDry')
  })

  test('runs dry when there is no supply row to count', () => {
    expect(healthOf(facts({ horizonDays: null, readyOrInWork: 0 }))).toBe('runsDry')
  })

  test('on track when ready or in work rows cover the horizon target', () => {
    expect(healthOf(facts({ horizonDays: HOME }))).toBe('onTrack')
  })

  test('nothing ready or in work is not on track, even with the days on paper', () => {
    expect(healthOf(facts({ horizonDays: 9, readyOrInWork: 0 }))).toBe('runsDry')
  })

  test('no plan when every row of a plan that existed is closed', () => {
    expect(healthOf(facts({ openRows: 0, horizonDays: null, readyOrInWork: 0 }))).toBe('noPlan')
  })

  test('upkeep when no plan has ever existed', () => {
    expect(healthOf(facts({ openRows: 0, horizonDays: null, readyOrInWork: 0, plannedEver: false }))).toBe('upkeep')
  })
})

describe('the order where two rules could both hold', () => {
  test('paused beats blocked', () => {
    expect(healthOf(facts({ pausedByOwner: true, rootEndsWithYou: true }))).toBe('pausedByOwner')
  })

  test('blocked beats runs dry', () => {
    expect(healthOf(facts({ rootEndsWithYou: true, horizonDays: 0 }))).toBe('blockedOnYou')
  })

  test('paused beats runs dry', () => {
    expect(healthOf(facts({ pausedByOwner: true, horizonDays: 0 }))).toBe('pausedByOwner')
  })
})

describe('horizonDaysOf', () => {
  test('supply over the planned ships a day', () => {
    expect(horizonDaysOf({ supplyRows: 2, plannedPerDay: 5 })).toBeCloseTo(0.4)
  })

  test('a plan with no shipped row yet reads as days, not infinity', () => {
    expect(horizonDaysOf({ supplyRows: 6, plannedPerDay: 0 })).toBe(6)
  })

  test('no supply row is null', () => {
    expect(horizonDaysOf({ supplyRows: 0, plannedPerDay: 3 })).toBeNull()
  })
})

describe('the 6 December figures', () => {
  test('free-planning-poker: a root that ends with him, 17 rows', () => {
    expect(healthOf(facts({ openRows: 17, rootEndsWithYou: true }))).toBe('blockedOnYou')
  })

  test('weatherorb: a drain he did not set counts as his, 49 rows', () => {
    expect(healthOf(facts({ openRows: 49, pausedByOwner: true }))).toBe('pausedByOwner')
  })

  test('basalt-ui: 522 of 522 done, 365 shipped', () => {
    expect(healthOf(facts({ openRows: 0, readyOrInWork: 0, horizonDays: null }))).toBe('noPlan')
  })

  test('argo: 2 rows at 5 a day is 0.4 days', () => {
    const horizonDays = horizonDaysOf({ supplyRows: 2, plannedPerDay: 5 })
    expect(healthOf(facts({ openRows: 2, readyOrInWork: 2, horizonDays, targetDays: HOME }))).toBe('runsDry')
  })

  test('dotfiles: no plan ever, 120 shipped', () => {
    expect(healthOf(facts({ openRows: 0, readyOrInWork: 0, horizonDays: null, plannedEver: false }))).toBe('upkeep')
  })
})
