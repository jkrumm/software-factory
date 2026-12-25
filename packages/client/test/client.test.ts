import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createServer } from 'node:net'
import { freePort } from '../../../tests/support/ports.ts'
import { send, sendPatient } from '../src/transport.ts'

let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.pathname === '/echo') {
        return Response.json({ method: request.method, q: url.searchParams.get('q'), body: await request.text() })
      }
      return new Response('plain text', { status: 500 })
    },
  })
})

afterAll(async () => {
  await server.stop(true)
})

test('send carries query and JSON body and decodes JSON', async () => {
  const answer = await send({
    base: server.url.href,
    method: 'POST',
    path: '/echo',
    query: { q: 'x y' },
    body: { a: 1 },
  })
  expect(answer).toEqual({
    reached: true,
    status: 200,
    json: { method: 'POST', q: 'x y', body: '{"a":1}' },
    text: '{"method":"POST","q":"x y","body":"{\\"a\\":1}"}',
  })
})

test('send keeps a body that is not JSON as text', async () => {
  const answer = await send({ base: server.url.href, method: 'GET', path: '/other' })
  expect(answer).toEqual({ reached: true, status: 500, json: null, text: 'plain text' })
})

test('send reports an unreachable server instead of throwing', async () => {
  const answer = await send({ base: 'http://127.0.0.1:9', method: 'GET', path: '/health', timeoutMs: 2_000 })
  expect(answer.reached).toBe(false)
})

/** A clock the test drives: `sleep` advances it, and `onTick` can bring a server up at a chosen moment. */
function virtualClock(onTick: (nowMs: number) => void = () => {}) {
  let nowMs = 0
  const sleeps: number[] = []
  return {
    sleeps,
    now: () => nowMs,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      nowMs += ms
      onTick(nowMs)
    },
  }
}

describe('sendPatient', () => {
  test('a refused connection is retried for a write until the server is back, then answers', async () => {
    const port = await freePort()
    let back: ReturnType<typeof Bun.serve> | undefined
    const clock = virtualClock((nowMs) => {
      if (!back && nowMs >= 20_000) {
        back = Bun.serve({ hostname: '127.0.0.1', port, fetch: async (r) => Response.json({ got: await r.text() }) })
      }
    })
    let waits = 0
    const answer = await sendPatient(
      { base: `http://127.0.0.1:${port}`, method: 'POST', path: '/x', body: { a: 1 } },
      { limitMs: () => 90_000, onWait: () => waits++, ...clock },
    )
    await back?.stop(true)
    expect(answer).toMatchObject({ reached: true, status: 200, json: { got: '{"a":1}' } })
    expect(waits).toBe(1)
    expect(clock.sleeps.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(20_000)
    expect(Math.max(...clock.sleeps)).toBeLessThanOrEqual(5_000)
  })

  test('a server that stays away past the limit is unreachable, and the limit is the one asked for', async () => {
    const port = await freePort()
    const clock = virtualClock()
    const answer = await sendPatient(
      { base: `http://127.0.0.1:${port}`, method: 'POST', path: '/x', body: {} },
      { limitMs: () => 90_000, ...clock },
    )
    expect(answer).toMatchObject({ reached: false, nothingSent: true })
    expect(clock.now()).toBeLessThanOrEqual(90_000)
    expect(clock.now()).toBeGreaterThan(80_000)
  })

  test('the limit is asked again before every wait, so a deploy that begins stretches the wait', async () => {
    const port = await freePort()
    let limit = 10_000
    const clock = virtualClock((nowMs) => {
      if (nowMs >= 3_000) limit = 30_000
    })
    await sendPatient(
      { base: `http://127.0.0.1:${port}`, method: 'GET', path: '/x' },
      { limitMs: () => limit, ...clock },
    )
    expect(clock.now()).toBeGreaterThan(25_000)
    expect(clock.now()).toBeLessThanOrEqual(30_000)
  })

  test('a connection that was accepted and then closed is retried for a read and never for a write', async () => {
    let connections = 0
    const closing = createServer((socket) => {
      connections++
      socket.on('data', () => socket.destroy())
    })
    await new Promise<void>((resolve) => closing.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(closing.address() as { port: number }).port}`
    const patience = { limitMs: () => 3_000, ...virtualClock() }
    const read = await sendPatient({ base, method: 'GET', path: '/x' }, patience)
    const readConnections = connections
    const write = await sendPatient({ base, method: 'POST', path: '/x', body: {} }, patience)
    closing.close()
    expect(read).toMatchObject({ reached: false, nothingSent: false })
    expect(readConnections).toBeGreaterThan(1)
    expect(write).toMatchObject({ reached: false, nothingSent: false })
    expect(connections - readConnections).toBe(1)
  })

  test('a write that names its call or key is sent again after a closed connection; `replayable` overrules that', async () => {
    let connections = 0
    const closing = createServer((socket) => {
      connections++
      socket.on('data', () => socket.destroy())
    })
    await new Promise<void>((resolve) => closing.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(closing.address() as { port: number }).port}`
    const sentFor = async (call: { body: unknown; replayable?: boolean }) => {
      const before = connections
      await sendPatient({ base, method: 'POST', path: '/x', ...call }, { limitMs: () => 3_000, ...virtualClock() })
      return connections - before
    }
    expect(await sentFor({ body: { call: 'c-1' } })).toBeGreaterThan(1)
    expect(await sentFor({ body: { key: 'k-1' } })).toBeGreaterThan(1)
    expect(await sentFor({ body: { text: 'x' } })).toBe(1)
    expect(await sentFor({ body: { call: 'c-1' }, replayable: false })).toBe(1)
    expect(await sentFor({ body: {}, replayable: true })).toBeGreaterThan(1)
    closing.close()
  })

  test('a deadline that passes is told as a timeout, with the time waited', async () => {
    const slow = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => Bun.sleep(1_000).then(() => new Response('late')),
    })
    const causes: unknown[] = []
    await sendPatient(
      { base: slow.url.href, method: 'GET', path: '/x', timeoutMs: 50 },
      { limitMs: () => 2_000, onWait: (cause) => causes.push(cause), ...virtualClock() },
    )
    await slow.stop(true)
    expect(causes).toEqual([{ kind: 'timeout', afterMs: 50 }])
  })

  test('a read that timed out is asked again once, however much patience is left', async () => {
    let calls = 0
    const hung = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => {
        calls++
        return Bun.sleep(1_000).then(() => new Response('late'))
      },
    })
    const answer = await sendPatient(
      { base: hung.url.href, method: 'GET', path: '/x', timeoutMs: 50 },
      { limitMs: () => 90_000, ...virtualClock() },
    )
    await hung.stop(true)
    expect(answer).toMatchObject({ reached: false, timedOutMs: 50 })
    expect(calls).toBe(2)
  })

  test('a refused connection is waited for as long as the patience lasts, a read too', async () => {
    const clock = virtualClock()
    const answer = await sendPatient(
      { base: `http://127.0.0.1:${await freePort()}`, method: 'GET', path: '/x' },
      { limitMs: () => 90_000, ...clock },
    )
    expect(answer).toMatchObject({ reached: false, nothingSent: true })
    expect(clock.now()).toBeGreaterThan(80_000)
  })

  test('an answer is never retried, whatever its status', async () => {
    let calls = 0
    const failing = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => {
        calls++
        return new Response('no', { status: 503 })
      },
    })
    const answer = await sendPatient(
      { base: failing.url.href, method: 'GET', path: '/x' },
      { limitMs: () => 60_000, ...virtualClock() },
    )
    await failing.stop(true)
    expect(answer).toMatchObject({ reached: true, status: 503 })
    expect(calls).toBe(1)
  })

  test('a version_conflict is asked again, a write included, and the answer that follows comes back', async () => {
    let calls = 0
    const racing = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => {
        calls++
        if (calls < 3) return Response.json({ error: 'moved; try again', code: 'version_conflict' }, { status: 409 })
        return Response.json({ ok: true })
      },
    })
    const answer = await sendPatient(
      { base: racing.url.href, method: 'POST', path: '/x', body: {} },
      { limitMs: () => 60_000, ...virtualClock() },
    )
    await racing.stop(true)
    expect(answer).toMatchObject({ reached: true, status: 200, json: { ok: true } })
    expect(calls).toBe(3)
  })

  test('a version_conflict that keeps coming ends after a few asks, and another 409 is not asked again', async () => {
    const counts = { conflict: 0, other: 0 }
    const racing = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        const code = new URL(request.url).pathname === '/conflict' ? 'version_conflict' : 'refused'
        counts[code === 'refused' ? 'other' : 'conflict']++
        return Response.json({ error: 'no', code }, { status: 409 })
      },
    })
    const patience = { limitMs: () => 60_000, ...virtualClock() }
    const stuck = await sendPatient({ base: racing.url.href, method: 'POST', path: '/conflict', body: {} }, patience)
    const refused = await sendPatient({ base: racing.url.href, method: 'POST', path: '/other', body: {} }, patience)
    await racing.stop(true)
    expect(stuck).toMatchObject({ reached: true, status: 409, json: { code: 'version_conflict' } })
    expect(counts.conflict).toBe(4)
    expect(refused).toMatchObject({ reached: true, status: 409, json: { code: 'refused' } })
    expect(counts.other).toBe(1)
  })
})
