import { once } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, expect, test } from 'bun:test'
import { portPicker } from '../support/ports.ts'
import { freePort } from './harness.ts'

const realRandom = Math.random
const realWorker = process.env.BUN_TEST_WORKER_ID
afterEach(() => {
  Math.random = realRandom
  if (realWorker === undefined) delete process.env.BUN_TEST_WORKER_ID
  else process.env.BUN_TEST_WORKER_ID = realWorker
})

test('freePort hands out ports below the kernel ephemeral range, each free when returned', async () => {
  for (let i = 0; i < 5; i++) {
    const port = await freePort()
    expect(port).toBeGreaterThanOrEqual(20_000)
    expect(port).toBeLessThan(30_000)
    const probe = createServer().listen(port, '127.0.0.1')
    await once(probe, 'listening')
    probe.close()
    await once(probe, 'close')
  }
})

test('two workers of one parallel run never draw the same port', async () => {
  // the same draw in both workers, before either server has bound its port
  Math.random = () => 0.5
  process.env.BUN_TEST_WORKER_ID = '1'
  const first = await freePort()
  process.env.BUN_TEST_WORKER_ID = '2'
  const second = await freePort()
  expect(first).toBeLessThan(21_250)
  expect(second).toBeGreaterThanOrEqual(21_250)
  expect(second).toBeLessThan(22_500)
})

test('freePort finds the one free port when most of its slice is taken', async () => {
  // a constant draw starts the scan at the bottom of the slice: it must walk past the taken run to the free one. The probe
  // is a stand-in, because a real slice is shared with the whole host: any of its ports may already have a listener
  process.env.BUN_TEST_WORKER_ID = '3'
  const low = 20_000 + 2 * 1_250
  Math.random = () => 0
  const probed: number[] = []
  const pick = portPicker(async (port) => {
    probed.push(port)
    return port === low + 1_249
  })
  expect(await pick()).toBe(low + 1_249)
  expect(probed).toEqual(Array.from({ length: 1_250 }, (_, step) => low + step))
})

test('freePort never returns a port this process already handed out', async () => {
  // the first two draws land on the same port: the second call must skip it and take the next draw
  const draws = [0.5, 0.5, 0.9]
  Math.random = () => draws.shift() ?? 0.3
  const first = await freePort()
  const second = await freePort()
  expect(second).not.toBe(first)
})
