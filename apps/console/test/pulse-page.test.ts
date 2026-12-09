import { expect, test } from 'bun:test'
import { type FlowModel, limitName, QUEUE_REASONS } from '@software-factory/contract'
import { headlineOf } from '../../server/src/read/headline.ts'
import { ageShort, countPoints, shippedPoints } from '../src/lib/pulse-page.ts'
import { limitHeadline } from '../src/lib/capacity.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

test('an Issue being filed is named where a limit is named', () => {
  expect(limitHeadline({ reasons: ['settling'], issues: 1, ready: 1, evidence: [] })).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('the headline names every limit, and each reason has a name of its own', () => {
  const cases = [...[...QUEUE_REASONS, 'settling'].map((reason) => [reason]), ['aim', 'tests', 'load']]
  for (const reasons of cases) {
    const limit = { reasons, issues: 1, ready: 1, evidence: [] }
    const headline = headlineOf({ shipped24: 0, planned24: 0, yours: 0, supplyDays: null, limit })
    expect(headline.parts.at(-1)?.text).toMatch(/^the engine is limited by /)
    // every reason has a name of its own, never the stored key
    for (const reason of reasons) expect(limitName(reason)).not.toBe(reason)
  }
  // the words a limit is named by, as the owner reads them
  const tests = headlineOf({
    shipped24: 0,
    planned24: 0,
    yours: 0,
    supplyDays: null,
    limit: { reasons: ['tests'], issues: 1, ready: 1, evidence: [] },
  })
  expect(tests.parts.at(-1)?.text).toBe('the engine is limited by the test line')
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
  }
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
