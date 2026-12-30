import { describe, expect, test } from 'bun:test'
import { usualOf } from '../src/read/now-means.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOON = Date.parse('2026-12-10T12:00:00Z')
const bucket = { from: NOON, to: NOON + HOUR / 2, running: true }
const daysBefore = (day: number, minutes: number) => NOON - day * DAY + minutes * 60_000

describe('the usual day', () => {
  test('is the median of the same whole hour over the seven days before', () => {
    // five of seven days ship in that hour: 1, 2, 3, 4, 5 and two days of nothing
    const shipped = [1, 2, 3, 4, 5].flatMap((day) => Array.from({ length: day }, (_, i) => daysBefore(day, i)))
    // today's ships and another hour's do not count
    const other = [NOON, NOON + 1, daysBefore(1, 61), daysBefore(8, 0)]
    const working = [1, 2, 3, 4].map((day) => ({
      from: new Date(daysBefore(day, 0)),
      to: new Date(daysBefore(day, 60)),
    }))
    expect(usualOf([bucket], working, [...shipped, ...other])).toEqual([{ shipped: 2, atWork: 1 }])
  })

  test('is zero where those days hold nothing', () => {
    expect(usualOf([bucket], [], [])).toEqual([{ shipped: 0, atWork: 0 }])
  })
})
