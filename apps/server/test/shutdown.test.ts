import { expect, test } from 'bun:test'
import { createLifecycle, drainListener } from 'basalt-server/lifecycle'
import { type DrainStep, type DrainOptions, OPEN_GRACE_MS, onDrainSteps, REQUEST_GRACE_MS } from '../src/shutdown.ts'

const forever = () => new Promise<never>(() => {})

/** The package's lifecycle with a signal the test sends itself, the steps registered, and what it said and exited with. */
function drained(steps: readonly DrainStep[], options: DrainOptions & { deadlineMs?: number } = {}) {
  const handlers = new Map<string, (cause: unknown) => void>()
  const lines: string[] = []
  const exit = Promise.withResolvers<number>()
  const lifecycle = createLifecycle({
    version: 'abc',
    deadlineMs: options.deadlineMs ?? 5_000,
    process: { on: (event, listener) => handlers.set(event, listener) },
    exit: (code) => exit.resolve(code),
    console: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  })
  onDrainSteps(lifecycle, steps, { log: (line) => lines.push(line), ...options })
  return { lifecycle, lines, code: exit.promise, signal: () => handlers.get('SIGTERM')?.('SIGTERM') }
}

test('the steps run in order, health says draining and a clean stop exits 0', async () => {
  const ran: string[] = []
  const stop = drained([
    { name: 'a', run: async () => ran.push('a') },
    { name: 'b', run: () => ran.push('b') },
  ])
  stop.signal()
  expect(stop.lifecycle.health.report().status).toBe('draining')
  expect(await stop.code).toBe(0)
  expect(ran).toEqual(['a', 'b'])
})

test('a step past its timeout fails, the later steps still run and the exit is 1', async () => {
  const ran: string[] = []
  const stop = drained([
    { name: 'hook socket.stop', timeoutMs: 30, run: forever },
    { name: 'lock.release', run: () => ran.push('lock') },
  ])
  stop.signal()
  expect(await stop.code).toBe(1)
  expect(ran).toEqual(['lock'])
  expect(stop.lines).toContain('drain: step "hook socket.stop" failed: timed out after 30 ms')
})

test('a step that took a while is named with its seconds, a quick one is not', async () => {
  let clock = 0
  const stop = drained(
    [
      { name: 'draining', run: () => (clock += 10) },
      { name: 'passes.stop', run: () => (clock += 9_800) },
    ],
    { now: () => clock },
  )
  stop.signal()
  await stop.code
  expect(stop.lines.filter((line) => line.includes('took'))).toEqual(['drain: step "passes.stop" took 9.8s'])
})

test('a last step runs after the ordinary ones, also when it was registered first', async () => {
  const ran: string[] = []
  const stop = drained([
    { name: 'telemetry.shutdown', last: true, run: () => ran.push('telemetry') },
    { name: 'a', run: () => ran.push('a') },
  ])
  stop.signal()
  expect(await stop.code).toBe(0)
  expect(ran).toEqual(['a', 'telemetry'])
})

/** A server whose `/slow` answers once `release` is called and whose `/never` never does. */
function drainable() {
  const gate = Promise.withResolvers<void>()
  const arrived: string[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname
      arrived.push(path)
      if (path === '/never') await forever()
      await gate.promise
      return new Response('answered')
    },
  })
  const ask = (path: string) =>
    fetch(`http://127.0.0.1:${server.port}${path}`).then(
      (response) => response.text(),
      () => 'cut',
    )
  const waitFor = async (count: number) => {
    while (arrived.length < count) await Bun.sleep(5)
  }
  return { server, ask, waitFor, release: () => gate.resolve() }
}

test('draining the listener lets a request in flight get its answer and then refuses new connections', async () => {
  const { server, ask, waitFor, release } = drainable()
  const inFlight = ask('/slow')
  await waitFor(1)
  const closed = drainListener(server, OPEN_GRACE_MS, REQUEST_GRACE_MS - OPEN_GRACE_MS)
  await Bun.sleep(30)
  release()
  expect(await inFlight).toBe('answered')
  const started = Date.now()
  await closed
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(await ask('/late')).toBe('cut')
})

test('draining the listener cuts a request that does not answer within the grace', async () => {
  const { server, ask, waitFor } = drainable()
  const inFlight = ask('/never')
  await waitFor(1)
  const started = Date.now()
  await drainListener(server, 0, 100)
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(await inFlight).toBe('cut')
})

test('an idle kept-alive connection does not hold the drain', async () => {
  const { server, release } = drainable()
  release()
  const answered = Promise.withResolvers<void>()
  const kept = await Bun.connect({
    hostname: '127.0.0.1',
    port: server.port as number,
    socket: { data: () => answered.resolve() },
  })
  kept.write('GET /fast HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n')
  await answered.promise
  // the answer is in and the socket is open and idle: nothing is in flight for the drain to wait on
  expect(server.pendingRequests).toBe(0)
  const started = Date.now()
  await drainListener(server, OPEN_GRACE_MS, REQUEST_GRACE_MS - OPEN_GRACE_MS)
  expect(Date.now() - started).toBeLessThan(2_000)
  kept.end()
})
