import type { EndedRow } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { endedDay, endedWords, workedWords } from '../src/lib/ended.ts'

const now = new Date(2026, 11, 30, 11, 30).getTime()
const row = (hour: number, day: number, outcome: EndedRow['outcome'] = 'shipped') =>
  ({ endedAt: new Date(2026, 11, day, hour).toISOString(), outcome }) as EndedRow

describe('ended', () => {
  test('today starts at local midnight', () => {
    expect(endedDay(row(0, 30).endedAt, now)).toBe('Today')
    expect(endedDay(row(23, 29).endedAt, now)).toBe('Yesterday')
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
