import { describe, expect, test } from 'bun:test'
import { liveStatus, type StatusInput } from '../src/lib/live-status.ts'

const MINUTE = 60_000
const NOW = 100 * MINUTE
const base: StatusInput = {
  offline: false,
  restarting: false,
  live: true,
  lateness: null,
  lastEventAt: NOW,
  oldestPolledAt: NOW - MINUTE,
  stale: [],
  readings: [],
  now: NOW,
}
const status = (over: Partial<StatusInput>) => liveStatus({ ...base, ...over }, (at) => `t${(NOW - at) / MINUTE}`)

describe('the status at the top right', () => {
  test("on time it says the stream's last word; polling, the time of the oldest reading of the screen", () => {
    expect(status({}).words).toBe('Live t0')
    expect(status({ readings: [{ at: NOW - 3 * MINUTE, old: false }] }).words).toBe('Live t0')
    expect(status({ live: false }).words).toBe('Polling t1')
    expect(status({ live: false, readings: [{ at: NOW - 3 * MINUTE, old: false }] }).words).toBe('Polling t3')
    expect(status({ live: false, oldestPolledAt: 0 }).words).toBe('Polling')
  })

  test('a late stream and a silent one say by how much', () => {
    expect(status({ live: false, lateness: { ms: 14_000, silent: false } }).way).toContain('behind by')
    expect(status({ live: false, lateness: { ms: 20_000, silent: true } }).way).toContain('silent for')
  })

  test('says old with the age of the oldest old reading, a read that is behind or one the server read long ago', () => {
    expect(status({ readings: [{ at: NOW - 6 * MINUTE, old: true }] }).words).toBe('t6, 6 min old')
    const behind = status({ stale: [{ label: 'Needs you', ageMs: 2 * MINUTE }] })
    expect(behind.words).toBe('t2, 2 min old')
    expect(behind.age).toContain('Needs you')
  })

  test('a read that is behind is named with its own age, apart from the oldest reading', () => {
    const { age } = status({
      live: false,
      oldestPolledAt: NOW - 4 * MINUTE,
      stale: [{ label: 'Needs you', ageMs: 2 * MINUTE }],
    })
    expect(age).toBe('Oldest reading 4 min old. Needs you: 2 min old.')
  })

  test('offline and a restarting server outrank old', () => {
    const old = { readings: [{ at: NOW - 6 * MINUTE, old: true }] }
    expect(status({ ...old, offline: true }).words).toBe('Offline since t0')
    expect(status({ offline: true, lastEventAt: null, oldestPolledAt: 0 }).words).toBe('Offline')
    expect(status({ ...old, offline: true, restarting: true }).words).toBe('Reconnecting')
  })
})
