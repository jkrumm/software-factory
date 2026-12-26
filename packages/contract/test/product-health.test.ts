import { describe, expect, test } from 'bun:test'
import { horizonOf } from '../src/horizon.ts'
import { healthOf, PRODUCT_HEALTH, type ProductFacts } from '../src/product-health.ts'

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

describe('horizonOf', () => {
  test('supply over the Issues shipped a day', () => {
    expect(horizonOf({ supply: 2, shipped7d: 35, criticalPathDays: 0 })).toBe(0.4)
  })

  test('nothing shipped reads as one Issue in the window, not infinity', () => {
    expect(horizonOf({ supply: 6, shipped7d: 0, criticalPathDays: 0 })).toBe(42)
  })

  test('the critical path floors it', () => {
    expect(horizonOf({ supply: 2, shipped7d: 35, criticalPathDays: 1.5 })).toBe(1.5)
  })
})
