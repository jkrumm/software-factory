import { expect, test } from 'bun:test'
import type { WayRow } from '@software-factory/contract'
import { byProduct, headSentences, liveAxis, longestOf, longestWords, shippedWords } from '../src/lib/fast.ts'

const row = (product: string | null, ships: number, live: number): WayRow => ({
  product,
  ships,
  live,
  parts: null,
  sum: null,
  median: null,
  toLive: null,
  minutes: Array.from({ length: live }, (_, i) => 10 + i),
  points:
    product === null
      ? []
      : Array.from({ length: live }, (_, i) => ({ issue: `issue_${i}`, name: 'A change', toLive: 10 + i, worked: 5 })),
  quartiles: null,
  gate: null,
  list: [],
})

const parts = [
  { part: 'start' as const, minutes: 600, changes: 8, median: 40 },
  { part: 'agent' as const, minutes: 200, changes: 9, median: 12 },
  { part: 'review' as const, minutes: 10, changes: 3, median: 2 },
]

test('products with under five changes seen live fold into one row, one alone keeps its name', () => {
  const two = byProduct({ products: [row('a', 9, 8), row('b', 3, 2), row('c', 4, 4)], other: null })
  expect(two.rows).toEqual(['a', '2 products with under five'])
  expect(two.end['2 products with under five']).toBe('6 of 7 live')
  expect(two.dots).toHaveLength(14)
  expect(byProduct({ products: [row('a', 9, 8), row('b', 3, 2)], other: null }).rows).toEqual(['a', 'b'])
})

test('a change of a work repo is a dot with no name to open', () => {
  const { dots } = byProduct({ products: [], other: row(null, 6, 6) })
  expect(dots[0]).toEqual({ row: 'Other work', issue: null, name: 'Other work', minutes: 10, worked: null })
})

test('the head says the median, what of it waited and the time before', () => {
  const times = { median: 75, waited: 38, worked: 37, slowest: 517 }
  const before = { ships: 3, live: 3, toLive: { ...times, median: 581 }, minutes: [], quartiles: null }
  expect(
    headSentences({ head: { ...before, ships: 230, live: 153, toLive: times }, before, parts, window: '24h' }),
  ).toEqual({
    title: 'Half of all changes are live within 1 h 15 min',
    facts:
      'The median change waits 51 % of its time, all hours together 74 %. The day before half took 9 h 41 min, the slowest tenth takes more than 8 h 37 min.',
  })
  expect(shippedWords({ ships: 230, live: 153 })).toBe('230 changes, 77 not checked live yet')
})

test('what takes longest leaves out a part of a few minutes and counts all hours', () => {
  expect(longestOf(parts).map((line) => [line.name, line.waits, line.detail])).toEqual([
    ['Waits for a start', true, 'median 40 min in 8 changes'],
    ['The agent writes', false, 'median 12 min in 9 changes'],
  ])
  expect(longestWords({ head: { ships: 9, live: 9 } as never, parts })).toBe(
    '14 hours in 9 changes, 74 % of them waited',
  )
})

test('the axis draws no tick past its end, and a week once a change took that long', () => {
  expect(liveAxis([12, 1290])).toEqual({ domain: [7, 1440], ticks: [10, 60, 360, 1440] })
  expect(liveAxis([3, 20_000])).toEqual({ domain: [3, 20_000], ticks: [10, 60, 360, 1440, 10_080] })
})
