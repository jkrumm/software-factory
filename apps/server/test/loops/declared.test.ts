import { expect, test } from 'bun:test'
import { LOOP_NAMES } from '@software-factory/contract'
import { DECLARED_LOOPS } from '../../src/app/loops/declared.ts'
import { loadLoopSettings } from '../../src/app/loops/settings.ts'

test("the declared loops are the contract's LOOP_NAMES: none missing, none extra, none twice", () => {
  const declared = DECLARED_LOOPS.map((loop) => loop.name)
  expect(new Set(declared).size).toBe(declared.length)
  expect([...declared].sort()).toEqual([...LOOP_NAMES].sort())
})

test('a tick of 0 turns every loop off; a shorter tick moves no fixed interval and no loop below its least', () => {
  expect(Object.values(loadLoopSettings({ FACTORY_TICK_MS: '0' }).intervalMs).every((ms) => ms === 0)).toBe(true)
  const fast = loadLoopSettings({ FACTORY_TICK_MS: '1000' }).intervalMs
  expect(fast.leads).toBe(1000)
  expect(fast.hygiene).toBe(15 * 60_000)
  expect(fast.host).toBe(60_000)
})
