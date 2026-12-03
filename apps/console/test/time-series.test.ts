import { expect, test } from 'bun:test'
import { isolatedOrLast, runsOf, timeCeiling } from '../src/components/kit/time-series.ts'

test('runsOf breaks a series at its gaps instead of drawing them as zero', () => {
  expect(runsOf([1, 2, null, 3, null, null, 4, 5])).toEqual([
    [0, 1],
    [3, 3],
    [6, 7],
  ])
  expect(runsOf([null, null])).toEqual([])
  expect(runsOf([])).toEqual([])
  expect(runsOf([1, 2, 3])).toEqual([[0, 2]])
})

test('isolatedOrLast marks a reading between two gaps and the latest one', () => {
  expect(isolatedOrLast([1, 2, null, 3, null, 4, 5])).toEqual([3, 6])
  expect(isolatedOrLast([1, null, 2])).toEqual([0, 2])
  expect(isolatedOrLast([1, 2, null])).toEqual([])
  expect(isolatedOrLast([])).toEqual([])
})

test('timeCeiling keeps a near reference in the range and drops one that would flatten the data', () => {
  expect(timeCeiling([10, null, 20], 30)).toEqual({ ceiling: 30 * 1.08, line: 30 })
  expect(timeCeiling([10, 20], 200)).toEqual({ ceiling: 20 * 1.08, line: undefined })
  expect(timeCeiling([0, 0])).toEqual({ ceiling: 1, line: undefined })
})
