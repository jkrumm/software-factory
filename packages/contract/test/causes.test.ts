import { describe, expect, test } from 'bun:test'
import { CAUSE_KEYS, CAUSE_NAMES, causeOf, checkName, countByCause } from '../src/causes.ts'
import { LIMIT_KINDS, limitNowWords } from '../src/limits.ts'
import { REASONS } from '../src/reasons.ts'

const KINDS = [...Object.keys(REASONS), ...LIMIT_KINDS]

describe('one word and one filter for each cause of waiting', () => {
  test('every queue, wait and limit kind has one of each', () => {
    for (const kind of KINDS) {
      const { filter, word } = causeOf(kind as keyof typeof REASONS)
      expect(CAUSE_KEYS).toContain(filter)
      expect(word).toBe(CAUSE_NAMES[filter])
    }
  })

  test('no two causes share a word', () => {
    const words = CAUSE_KEYS.map((key) => CAUSE_NAMES[key])
    expect(new Set(words).size).toBe(words.length)
  })

  test('a product is named only where the cause is its own', () => {
    expect(causeOf('claim', 'Argo').word).toBe('Agents at once in Argo')
    expect(causeOf('merge', 'Argo').word).toBe('Waiting to land in Argo')
    expect(causeOf('window', 'Argo').word).toBe('Subscriptions')
  })

  test('kinds of one cause are counted together', () => {
    const rows = [
      { kind: 'window', count: 2 },
      { kind: 'cap', count: 3 },
      { kind: 'date', count: 1 },
    ]
    expect(countByCause(rows)).toEqual([
      { kind: 'window', count: 5 },
      { kind: 'date', count: 1 },
    ])
  })

  test('one place of his rule is one agent', () => {
    expect(
      [1, 2].map((places) => limitNowWords('places', { product: 'Argo', count: { places, ruled: true } })),
    ).toEqual(['your rule: 1 agent at once in Argo', 'your rule: 2 agents at once in Argo'])
  })

  test('a check says what it does', () => {
    expect(['make check-fast', 'e2e', 'check-static-steps', 'software-factory tsc'].map(checkName)).toEqual([
      'quick check',
      'browser tests',
      'code checks',
      'software-factory tsc',
    ])
  })
})
