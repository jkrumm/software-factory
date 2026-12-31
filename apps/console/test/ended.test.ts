import type { EndedRow } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { endedDay, endedDaySummary, endedSearch, endedWords, workedWords } from '../src/lib/ended.ts'

const now = new Date(2026, 11, 30, 11, 30).getTime()
const row = (hour: number, day: number, outcome: EndedRow['outcome'] = 'shipped') =>
  ({ endedAt: new Date(2026, 11, day, hour).toISOString(), outcome }) as EndedRow

describe('ended', () => {
  test('today starts at local midnight', () => {
    expect(endedDay(row(0, 30).endedAt, now)).toBe('Today')
    expect(endedDay(row(23, 29).endedAt, now)).toBe('Yesterday')
    expect(endedDay(row(23, 28).endedAt, now)).toBe('Mon 28 Dec')
  })

  test('a day is counted whole, by its own date', () => {
    const days = [{ day: '2026-12-30', ended: 130, dropped: 1 }]
    expect(endedDaySummary(days, row(10, 30).endedAt, 50)).toBe('of 130, 1 dropped')
    expect(endedDaySummary(days, row(10, 30).endedAt, 130)).toBe('1 dropped')
    expect(endedDaySummary(days, row(10, 29).endedAt, 4)).toBeNull()
  })

  test('a page asks only for what is picked', () => {
    expect(endedSearch({ outcome: '', product: '', q: '' }, '', 'UTC')).toBe('zone=UTC')
    expect(endedSearch({ outcome: 'dropped', product: 'argo', q: 'a b' }, '5_1', 'UTC')).toBe(
      'zone=UTC&outcome=dropped&product=argo&q=a+b&cursor=5_1',
    )
  })

  test('the head counts today, the fact the 24 hours', () => {
    expect(endedWords([row(11, 30), row(10, 30, 'dropped'), row(23, 29)], now)).toEqual({
      sentence: '2 agents ended today',
      fact: '3 in 24 hours: 2 shipped, 1 dropped',
    })
    expect(endedWords([row(23, 29)], now).sentence).toBe('No agent ended today')
    expect(endedWords([], now).fact).toBeNull()
  })

  test('worked keeps the minutes past an hour', () => {
    expect(workedWords(28 * 60_000)).toBe('28 min')
    expect(workedWords(65 * 60_000)).toBe('1 h 5 min')
    expect(workedWords(120 * 60_000)).toBe('2 h')
  })
})
