import { expect, test } from 'bun:test'
import { type FlowModel, limitName, QUEUE_REASONS } from '@software-factory/contract'
import { ageShort, shippedPoints } from '../src/lib/pulse-page.ts'
import { REASON_WORDS } from '../src/lib/work.ts'

test('an Issue being filed is named where a limit is named', () => {
  expect(limitName('settling')).toBe(REASON_WORDS.settling)
  expect(REASON_WORDS.settling).toBe('Being filed')
})

test('every limit has a name of its own, never the stored key', () => {
  for (const reason of [...QUEUE_REASONS, 'settling']) expect(limitName(reason)).not.toBe(reason)
})

test('how long since is said short', () => {
  expect(ageShort('2026-11-22T00:00:00Z', Date.parse('2026-12-04T00:00:00Z'))).toBe('12 d')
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
