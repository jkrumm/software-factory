import { describe, expect, test } from 'bun:test'
import { foldWords, isSeenAnswer, numberMarks, stackMarks, tapOpens } from '../src/lib/doc-marks.ts'
import type { ReviewItem } from '../src/lib/review.ts'

const answer = (disposition: 'applied' | 'deferred', at: string) => ({ disposition, note: 'x', at })

describe('stackMarks', () => {
  const card = (id: string, want: number, height = 100) => ({ id, want, height })

  test('a card stands at its place, and two on one line are pushed apart in their order', () => {
    const tops = stackMarks([card('a', 40), card('b', 40), card('c', 600)], null, 8)
    expect(Object.fromEntries(tops)).toEqual({ a: 40, b: 148, c: 600 })
  })

  test('the held card keeps its height and the ones above move up out of its way', () => {
    const tops = stackMarks([card('a', 300), card('b', 320), card('c', 330)], 'b', 8)
    expect(Object.fromEntries(tops)).toEqual({ a: 212, b: 320, c: 428 })
  })

  test('nothing stands above the top of the column: there the held card gives way', () => {
    const tops = stackMarks([card('a', 0), card('b', 10)], 'b', 8)
    expect(Object.fromEntries(tops)).toEqual({ a: 0, b: 108 })
  })
})

describe('numbers, seen answers and the fold', () => {
  const item = (id: string, at: string, more: Partial<ReviewItem> = {}) =>
    ({ id, at, anchored: true, path: 'A', disposition: null, delivery: null, ...more }) as ReviewItem

  test('placed marks are numbered in the order he wrote them', () => {
    const numbers = numberMarks([
      item('later', '2026-12-02T10:00:00Z'),
      item('whole', '2026-12-01T09:00:00Z', { path: 'global' }),
      item('lost', '2026-12-01T09:30:00Z', { anchored: false }),
      item('first', '2026-12-01T10:00:00Z'),
    ])
    expect(Object.fromEntries(numbers)).toEqual({ first: 1, later: 2 })
  })

  test('a number opens only a mark that has a place, is shown in the text and did not fail to send', () => {
    const tops = new Map([['shown', 10]])
    const at = '2026-12-01T10:00:00Z'
    expect(tapOpens(item('shown', at), tops)).toBe(true)
    expect(tapOpens(item('folded-away', at), tops)).toBe(false)
    expect(tapOpens(item('not-measured-yet', at), null)).toBe(true)
    expect(tapOpens(item('shown', at, { anchored: false }), tops)).toBe(false)
    expect(tapOpens(item('shown', at, { delivery: { state: 'failed' } as ReviewItem['delivery'] }), tops)).toBe(false)
    expect(tapOpens(item('shown', at, { delivery: { state: 'sending' } as ReviewItem['delivery'] }), tops)).toBe(true)
  })

  test('only an answer older than his last look is seen', () => {
    const answered = item('a', '2026-12-01T10:00:00Z', { disposition: answer('applied', '2026-12-02T10:00:00Z') })
    expect(isSeenAnswer(answered, '2026-12-03T00:00:00Z')).toBe(true)
    expect(isSeenAnswer(answered, '2026-12-01T00:00:00Z')).toBe(false)
    expect(isSeenAnswer(answered, null)).toBe(false)
    expect(isSeenAnswer(item('open', '2026-12-01T10:00:00Z'), '2026-12-03T00:00:00Z')).toBe(false)
  })

  test('the fold says where its marks ended up', () => {
    const applied = { disposition: answer('applied', '2026-12-02T10:00:00Z') }
    expect(foldWords([applied, applied])).toBe('2 more, all in the text')
    expect(foldWords([applied, { disposition: answer('deferred', '2026-12-02T10:00:00Z') }])).toBe(
      '2 more, all answered',
    )
  })
})
