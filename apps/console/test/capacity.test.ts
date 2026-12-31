import { describe, expect, test } from 'bun:test'
import type { AccountRow } from '@software-factory/contract'
import { fullRange, miniSeries } from '../src/lib/capacity.ts'

const NOW = new Date('2026-12-04T12:00:00Z')

describe('the subscriptions as a resource', () => {})

const forecast = (
  full_at: string | null,
  full_at_week: string | null,
  weekly_at_reset = 38,
): AccountRow['forecast'] => ({
  method: 'burn-rate-24h-v1',
  weekly_at_reset,
  full_at,
  full_at_week,
  waste_percent: 100 - weekly_at_reset,
  waste_units: 0,
  burn_per_hour: 1,
  basis_hours: 24,
})

describe('likely full', () => {
  const at = (day: string) => `2026-12-${day}T14:00:00Z`
  test('two paces give a range, earliest first', () => {
    expect(fullRange({ forecast: forecast(at('07'), at('06')) }, NOW).text).toMatch(/^Sun \d\d:\d\d to Mon \d\d:\d\d$/)
  })
  test('one pace only says so', () => {
    expect(fullRange({ forecast: forecast(at('06'), null) }, NOW).sub).toBe('at the faster pace only')
  })
  test('neither says what the week ends at', () => {
    expect(fullRange({ forecast: forecast(null, null, 52.4) }, NOW)).toEqual({
      text: 'Not before reset',
      sub: 'ends at 52 %',
    })
  })
  test('an account already full, or with no forecast', () => {
    expect(fullRange({ forecast: forecast(at('01'), at('01'), 100) }, NOW).text).toBe('At its limit')
    expect(fullRange({ forecast: null }, NOW).text).toBe('No forecast')
  })
})

describe('the likely limit', () => {})

test('the mini series pairs CPU and memory as percents, and a missing reading stays missing', () => {
  const model = {
    host: {
      now: { ramBytes: 200 },
      timeline: {
        points: [
          { at: NOW.toISOString(), cpuBusyPct: 10, memoryUsedBytes: 50 },
          { at: NOW.toISOString(), cpuBusyPct: null, memoryUsedBytes: null },
        ],
      },
    },
  } as unknown as Parameters<typeof miniSeries>[0]
  expect(miniSeries(model).map((p) => [p.cpu, p.memory])).toEqual([
    [10, 25],
    [null, null],
  ])
})
