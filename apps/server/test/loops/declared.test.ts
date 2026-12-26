import { expect, test } from 'bun:test'
import { LOOP_NAMES } from '@software-factory/contract'
import { DECLARED_LOOPS } from '../../src/app/loops/declared.ts'
import { loadLoopSettings } from '../../src/app/loops/settings.ts'

test("the declared loops are the contract's LOOP_NAMES: none missing, none extra, none twice", () => {
  const declared = DECLARED_LOOPS.map((loop) => loop.name)
  expect(new Set(declared).size).toBe(declared.length)
  expect([...declared].sort()).toEqual([...LOOP_NAMES].sort())
})

test('the default intervals, read from the declarations, are the ones the loops always ran on', () => {
  const minute = 60_000
  const hour = 60 * minute
  expect(loadLoopSettings({}).intervalMs).toEqual({
    leads: 10_000,
    planning: 10_000,
    watch: 10_000,
    checkpoints: 10_000,
    send: 10_000,
    steward: 10_000,
    triage: 10_000,
    friction: 15 * minute,
    hygiene: 15 * minute,
    screen: 10 * minute,
    'fix-causes': 6 * hour,
    selfwatch: 5 * minute,
    'ci-ledger': 15 * minute,
    host: minute,
    reaper: 5 * minute,
    digest: 3 * hour,
    errands: hour,
    reviews: 15 * minute,
    desk: 15 * minute,
    throughput: 24 * hour,
    'basalt-drift': hour,
    'telemetry-review': 24 * hour,
    team: 45_000,
    shifts: 10_000,
    letter: 5 * minute,
    asks: 15_000,
    pin: 5 * minute,
    'mark-crops': 30_000,
    'product-live': hour,
    worth: 24 * hour,
    threads: 2_000,
  })
})

test('a tick of 0 turns every loop off; a shorter tick moves no fixed interval and no loop below its least', () => {
  expect(Object.values(loadLoopSettings({ FACTORY_TICK_MS: '0' }).intervalMs).every((ms) => ms === 0)).toBe(true)
  const fast = loadLoopSettings({ FACTORY_TICK_MS: '1000' }).intervalMs
  expect(fast.leads).toBe(1000)
  expect(fast.hygiene).toBe(15 * 60_000)
  expect(fast.host).toBe(60_000)
})
