import { once } from 'node:events'
import { createServer } from 'node:net'
import { afterEach, expect, test } from 'bun:test'
import { freePort } from './harness.ts'

const realRandom = Math.random
afterEach(() => {
  Math.random = realRandom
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

test('freePort never returns a port this process already handed out', async () => {
  // the first two draws land on the same port: the second call must skip it and take the next draw
  const draws = [0.5, 0.5, 0.9]
  Math.random = () => draws.shift() ?? 0.3
  const first = await freePort()
  const second = await freePort()
  expect(second).not.toBe(first)
})
