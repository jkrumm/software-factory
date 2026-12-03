import { expect, test } from 'bun:test'
import { createLifecycle } from 'basalt-server/lifecycle'
import { closeListener, type DrainStep, type DrainOptions, onDrainSteps } from '../src/shutdown.ts'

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

test('a step past its bound fails, the later steps still run and the exit is 1', async () => {
  const ran: string[] = []
  const stop = drained([
    { name: 'hook socket.stop', boundMs: 30, run: forever },
    { name: 'lock.release', run: () => ran.push('lock') },
  ])
  stop.signal()
  expect(await stop.code).toBe(1)
  expect(ran).toEqual(['lock'])
  expect(stop.lines).toContain('drain: step "hook socket.stop" failed: did not end within 0.0s')
})

test("the watchdog's own restart ends 0 over a step that fails or is cut off", async () => {
  const stop = drained(
    [
      {
        name: 'passes.stop',
        run: () => {
          throw new Error('boom')
        },
      },
      { name: 'database.close', boundMs: 30, run: forever },
    ],
    { forgiving: () => true },
  )
  stop.signal()
  expect(await stop.code).toBe(0)
  expect(stop.lines).toContain('drain: step "passes.stop" failed: boom')
  expect(stop.lines).toContain('drain: step "database.close" failed: did not end within 0.0s')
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

test('closing the listener lets a request in flight get its answer and then refuses new connections', async () => {
  const { server, ask, waitFor, release } = drainable()
  const inFlight = ask('/slow')
  await waitFor(1)
  const closed = closeListener(server, 5_000)
  await Bun.sleep(30)
  release()
  expect(await inFlight).toBe('answered')
  const started = Date.now()
  await closed
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(await ask('/late')).toBe('cut')
})

test('closing the listener cuts a request that does not answer within the grace', async () => {
  const { server, ask, waitFor } = drainable()
  const inFlight = ask('/never')
  await waitFor(1)
  const started = Date.now()
  await closeListener(server, 100)
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(await inFlight).toBe('cut')
})
