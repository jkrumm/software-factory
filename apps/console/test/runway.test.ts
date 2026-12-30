import { expect, test } from 'bun:test'
import { runwayRangeWords } from '@software-factory/contract'
import { hoursWords } from '../src/lib/runway.ts'

test('a range is in hours under a day, in days from there, whole from ten', () => {
  expect(runwayRangeWords({ low: 0.08, high: 0.125 })).toBe('2–3 h')
  expect(runwayRangeWords({ low: 0.09, high: 0.09 })).toBe('2 h')
  expect(runwayRangeWords({ low: 1.24, high: 2 })).toBe('1.2–2 days')
  expect(runwayRangeWords({ low: 1, high: 1 })).toBe('1 day')
  expect(runwayRangeWords({ low: 0.5, high: null })).toBe('at least 12 h')
  expect(runwayRangeWords({ low: 0.1, high: 18.4 })).toBe('2 h to 18 days')
  // work that rounds to nothing is still work, never "0 h"
  expect(runwayRangeWords({ low: 0, high: 0.01 })).toBe('under 1 h')
  expect(runwayRangeWords({ low: 0, high: 3.7 })).toBe('under 1 h to 3.7 days')
  expect(runwayRangeWords({ low: 0, high: 0.05 })).toBe('up to 1 h')
})

test('hours in words: under an hour, hours, then days; just under a day never reads as a whole one', () => {
  expect(hoursWords(0.5)).toBe('under 1 h')
  expect(hoursWords(3)).toBe('3 h')
  expect(hoursWords(23.8)).toBe('23 h')
  expect(hoursWords(96)).toBe('4 d')
})
