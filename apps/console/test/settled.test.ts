import { describe, expect, test } from 'bun:test'
import { byDay, byWhom } from '../src/lib/settled.ts'
import { reachesWords } from '../src/lib/yours.ts'

const load = (shipped: number, neededHim: number | null) => ({
  days: 7,
  ownerActs: { per100: null, acts: 0, shipped, neededHim },
  errandsReached: { perDay: 0, errands: 0 },
})

describe('what was settled', () => {
  test('counted by the reader’s day, a day with none standing at zero', () => {
    const now = new Date(2026, 11, 30, 12)
    const at = (day: number) => new Date(2026, 11, day, 9).toISOString()
    const counts = byDay(
      [
        { at: at(30), by: 'answer' },
        { at: at(30), by: 'check' },
        { at: at(28), by: 'answer' },
        { at: at(1), by: 'answer' },
      ],
      3,
      now,
    )
    expect(counts.map((one) => [one.day.getDate(), one.settled])).toEqual([
      [28, 1],
      [29, 0],
      [30, 2],
    ])
  })

  test('by whom, the most first', () => {
    expect(
      byWhom([
        { at: '', by: 'check' },
        { at: '', by: 'answer' },
        { at: '', by: 'answer' },
      ]),
    ).toEqual([
      { label: 'The proposed answer', value: 2 },
      { label: 'A check', value: 1 },
    ])
  })
})

test('what reaches him, as a sentence', () => {
  expect(reachesWords(load(3091, 60 / 3091))).toBe(
    'Of 3,091 changes in seven days, 60 needed a word of yours: 2 in 100.',
  )
  expect(reachesWords(load(500, 1 / 500))).toBe(
    'Of 500 changes in seven days, 1 needed a word of yours: fewer than 1 in 100.',
  )
  expect(reachesWords(load(2, null))).toBe('Too few changes to say yet.')
})
