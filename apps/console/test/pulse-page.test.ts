import { expect, test } from 'bun:test'
import { type FlowModel, limitName, QUEUE_REASONS } from '@software-factory/contract'
import {
  activityPoints,
  wholeTicks,
  ageShort,
  countPoints,
  meanOfFullDays,
  percentAgainst,
  planMoreWords,
  shippedPoints,
} from '../src/lib/pulse-page.ts'
import { limitHeadline } from '../src/lib/capacity.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

test('an Issue being filed is named where a limit is named', () => {
  expect(limitHeadline({ reasons: ['settling'], issues: 1, ready: 1, evidence: [] })).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('every limit has a name of its own, never the stored key', () => {
  for (const reason of [...QUEUE_REASONS, 'settling']) expect(limitName(reason)).not.toBe(reason)
})

test('how long since is said short', () => {
  expect(ageShort('2026-11-22T00:00:00Z', Date.parse('2026-12-04T00:00:00Z'))).toBe('12 d')
})

test('Running over time counts the watch', () => {
  const point = (peak: number) => ({ peak, avg: peak })
  const bucket = {
    at: '2026-12-04T10:00:00.000Z',
    running: point(1),
    withLead: point(3),
    waiting: point(0),
    notStarted: point(0),
    checking: point(2),
    inWork: point(1),
    shipped: 4,
  }
  expect(activityPoints({ at: bucket.at, window: '24h', bucket: '20m', buckets: [bucket] })[0]).toEqual({
    at: new Date(bucket.at),
    running: 3,
    notStarted: 0,
    shipped: 4,
  })
  expect(countPoints({ at: bucket.at, window: '24h', bucket: 'hour', buckets: [bucket] }, 'running')[0]?.peak).toBe(3)
})

test('shipped per hour or day from the flow read’s windows, ending at its time', () => {
  const read = {
    at: '2026-12-04T12:00:00.000Z',
    trend: {
      shippedHourly: Array.from({ length: 168 }, (_, i) => i),
      shippedDaily30: Array.from({ length: 30 }, () => 2),
    },
  } as unknown as FlowModel
  const day = shippedPoints(read, '24h')
  expect(day).toHaveLength(24)
  expect(day.at(-1)).toEqual({ at: Date.parse('2026-12-04T11:00:00.000Z'), shipped: 167 })
  expect(shippedPoints(read, '7d')).toHaveLength(168)
  expect(shippedPoints(read, '30d')).toHaveLength(30)
})

test('a figure against its base: signed percent, none against zero', () => {
  expect(percentAgainst(292, 236)).toBe('+24 %')
  expect(percentAgainst(200, 250)).toBe('−20 %')
  expect(percentAgainst(10, 10)).toBe('±0 %')
  expect(percentAgainst(5, 0)).toBeNull()
  // today so far is not a full day
  expect(meanOfFullDays([{ count: 10 }, { count: 20 }, { count: 3 }])).toBe(15)
  expect(meanOfFullDays([{ count: 3 }])).toBe(0)
})

test('plan more names the empty products, the busiest first, and how a plan starts', () => {
  const products = [
    { product: 'Draw', supply: 0, shipped7d: 81 },
    { product: 'basalt', supply: 0, shipped7d: 398 },
    { product: 'Argo', supply: 0, shipped7d: 257 },
    { product: 'Iris', supply: 3, shipped7d: 500 },
    { product: 'Infra', supply: 0, shipped7d: 92 },
  ]
  expect(planMoreWords(products)).toBe(
    "Nothing is ready to start for the products basalt, Argo, Infra and 1 more, the busiest this week first. Start a planning session with /plan and the product's name.",
  )
  expect(planMoreWords(products.slice(0, 2))).toBe(
    "Nothing is ready to start for the products basalt and Draw, the busiest this week first. Start a planning session with /plan and the product's name.",
  )
  expect(planMoreWords([])).toBe(
    "The filed work lasts under a day. Start a planning session with /plan and the product's name.",
  )
})

test('the shipped axis ticks whole numbers', () => {
  expect(wholeTicks(0)).toEqual([0, 1])
  expect(wholeTicks(1)).toEqual([0, 1])
  expect(wholeTicks(3)).toEqual([0, 1, 2, 3])
  expect(wholeTicks(17)).toEqual([0, 5, 10, 15, 20])
})
