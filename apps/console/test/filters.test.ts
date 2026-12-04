import { expect, test } from 'bun:test'
import { daysOf, hoursOf, windowOfDays, windowOfHours } from '../src/lib/filters.ts'
import { WINDOW_DAYS } from '../src/lib/improve.ts'
import { THROUGHPUT_WINDOWS } from '../src/lib/throughput.ts'

test('every window the keys step through has a word in the address, and the word reads back', () => {
  expect(WINDOW_DAYS.map(windowOfDays)).toEqual(['7d', '30d', '90d'])
  expect(WINDOW_DAYS.map((days) => daysOf(windowOfDays(days)))).toEqual([...WINDOW_DAYS])
  expect(THROUGHPUT_WINDOWS.map(windowOfHours)).toEqual(['24h', '7d', '14d'])
  expect(THROUGHPUT_WINDOWS.map((hours) => hoursOf(windowOfHours(hours)))).toEqual([...THROUGHPUT_WINDOWS])
})

test('a word that names no window is the default one', () => {
  expect(daysOf('12d')).toBe(7)
  expect(hoursOf('5h')).toBe(24)
})
