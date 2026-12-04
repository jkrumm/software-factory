import { describe, expect, test } from 'bun:test'
import type { PulseModel } from '@software-factory/contract'
import { connectionView } from '../src/lib/connection-view.ts'
import { flowWords } from '../src/lib/pulse.ts'

const clock = () => '14:02'

const pulse = (over: Partial<PulseModel['flow']> = {}, stale = false) =>
  ({
    stale,
    readingAt: '2026-12-04T13:02:00.000Z',
    flow: { line: 'shipping at the recent pace', pace: 'level', hoursSinceShip: 1, trend: null, ...over },
  }) as PulseModel

describe('the header flow line', () => {
  test("is the server's line, with the trend it names, and the pace alone for a phone", () => {
    const words = flowWords(
      pulse({ pace: 'under', trend: { reason: 'tests', words: 'tests wait longer', ratio: 2 } }),
      clock,
    )
    expect(words.line).toBe('Shipping at the recent pace · test waits rising')
    expect(words.short).toBe('Under recent pace')
    expect(words.full).toContain('Shipping at the recent pace')
  })

  test('says a stale reading is stale instead of repeating an old line', () => {
    const words = flowWords(pulse({}, true), clock)
    expect(words.line).toBe('Stale: the last reading is from 14:02')
    expect(words.short).toBe('Stale reading')
  })
})

describe('the connection the header shows', () => {
  const base = { live: true, offline: false, restarting: false, lastEventAt: 1, newestDataAt: 2 }

  test('is live on an open stream, polling without one and offline without a network', () => {
    const at = (over: Partial<typeof base>) => connectionView({ ...base, ...over } as never)
    expect(at({}).state).toBe('live')
    expect(at({ live: false }).state).toBe('polling')
    expect(at({ offline: true }).state).toBe('offline')
    expect(at({ live: false, restarting: true }).stream).toBe('retrying')
  })
})
