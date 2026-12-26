import { expect, test } from 'bun:test'
import { daysOf, hoursOf, overviewSearch, windowOfDays, windowOfHours } from '../src/lib/filters.ts'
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

test('an old address with an invalid state keeps its valid filters', () => {
  const valid = (input: Record<string, unknown>) => {
    const result = overviewSearch['~standard'].validate(input)
    expect(result.issues).toBeUndefined()
    return result.value
  }
  expect(valid({ project: 'argo', state: 123 })).toMatchObject({ project: 'argo', state: undefined })
  expect(valid({ origin: 'you', state: 'nope' })).toMatchObject({ origin: 'you', state: undefined })
  expect(valid({ project: 'argo', state: 'running' })).toMatchObject({ project: 'argo', state: 'inWork' })
})
