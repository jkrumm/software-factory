import { expect, test } from 'bun:test'
import { createShutdown, drainServer } from '../src/shutdown.ts'

const forever = () => new Promise<never>(() => {})

test('the steps run in order and a clean stop exits 0', async () => {
  const ran: string[] = []
  const exits: number[] = []
  await createShutdown({
    deadlineMs: 1_000,
    exit: (code) => exits.push(code),
    steps: [
      { name: 'a', run: async () => ran.push('a') },
      { name: 'b', run: async () => ran.push('b') },
    ],
  })('SIGTERM')
  expect(ran).toEqual(['a', 'b'])
  expect(exits).toEqual([0])
})

test('a step that throws is logged, the later steps still run (the lock is let go), and the exit is 1', async () => {
  const ran: string[] = []
  const lines: string[] = []
  const exits: number[] = []
  await createShutdown({
    deadlineMs: 1_000,
    log: (line) => lines.push(line),
    exit: (code) => exits.push(code),
    steps: [
      {
        name: 'loops.stop',
        run: async () => {
          throw new Error('boom')
        },
      },
      { name: 'lock.release', run: async () => ran.push('lock') },
    ],
  })('SIGTERM')
  expect(ran).toEqual(['lock'])
  expect(lines).toEqual(['shutdown: loops.stop failed: boom'])
  expect(exits).toEqual([1])
})

test('an exit code the caller names stands, however the stop goes', async () => {
  const exits: number[] = []
  await createShutdown({ deadlineMs: 1_000, exit: (code) => exits.push(code), steps: [] })('watchdog', 0)
  const cut = new Promise<number>((resolve) => {
    void createShutdown({
      deadlineMs: 30,
      log: () => {},
      exit: resolve,
      steps: [{ name: 'server.stop', run: forever }],
    })('watchdog', 0)
  })
  expect([...exits, await cut]).toEqual([0, 0])
})

test('a stuck step is cut off by the deadline: the line names it and the exit is 1', async () => {
  const lines: string[] = []
  const exited = new Promise<number>((resolve) => {
    void createShutdown({
      deadlineMs: 30,
      log: (line) => lines.push(line),
      exit: resolve,
      steps: [
        { name: 'draining', run: async () => undefined },
        { name: 'server.stop', run: forever },
      ],
    })('SIGTERM')
  })
  expect(await exited).toBe(1)
  expect(lines).toEqual(['shutdown took too long (still in: server.stop), exiting'])
})

test('a second signal does nothing', async () => {
  const exits: number[] = []
  let runs = 0
  const stop = createShutdown({
    deadlineMs: 1_000,
    exit: (code) => exits.push(code),
    steps: [{ name: 'a', run: async () => runs++ }],
  })
  await Promise.all([stop('SIGTERM'), stop('SIGINT')])
  expect([runs, exits]).toEqual([1, [0]])
})

test('the stop says how long it took and names the steps that took a while', async () => {
  let clock = 0
  const lines: string[] = []
  await createShutdown({
    deadlineMs: 1_000,
    exit: () => undefined,
    report: (line) => lines.push(line),
    now: () => clock,
    steps: [
      { name: 'draining', run: async () => void (clock += 10) },
      { name: 'loops.stop', run: async () => void (clock += 9_800) },
      { name: 'lock.release', run: async () => void (clock += 90) },
    ],
  })('SIGTERM')
  expect(lines).toEqual(['stopped in 9.9s (loops.stop 9.8s)'])
})

test('a stop with no slow step says only the total', async () => {
  let clock = 0
  const lines: string[] = []
  await createShutdown({
    deadlineMs: 1_000,
    exit: () => undefined,
    report: (line) => lines.push(line),
    now: () => clock,
    steps: [{ name: 'a', run: async () => void (clock += 120) }],
  })('SIGTERM')
  expect(lines).toEqual(['stopped in 0.1s'])
})

test('a step past its bound is named as failed and the later steps still run', async () => {
  const ran: string[] = []
  const lines: string[] = []
  const exits: number[] = []
  await createShutdown({
    deadlineMs: 5_000,
    log: (line) => lines.push(line),
    exit: (code) => exits.push(code),
    steps: [
      { name: 'hook socket.stop', boundMs: 30, run: forever },
      { name: 'lock.release', run: async () => ran.push('lock') },
    ],
  })('SIGTERM')
  expect(ran).toEqual(['lock'])
  expect(lines).toEqual(['shutdown: hook socket.stop failed: did not end within 0.0s'])
  expect(exits).toEqual([1])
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

test('a drain refuses new connections and lets a request in flight get its answer', async () => {
  const { server, ask, waitFor, release } = drainable()
  const inFlight = ask('/slow')
  await waitFor(1)
  const drained = drainServer(server, 5_000)
  await Bun.sleep(50)
  expect(await ask('/late')).toBe('cut')
  release()
  expect(await inFlight).toBe('answered')
  const started = Date.now()
  await drained
  expect(Date.now() - started).toBeLessThan(1_000)
})

test('a drain closes the connection of a request that does not answer within the grace', async () => {
  const { server, ask, waitFor } = drainable()
  const inFlight = ask('/never')
  await waitFor(1)
  await drainServer(server, 100)
  expect(await inFlight).toBe('cut')
})
