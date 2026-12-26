import { afterEach, expect, test } from 'bun:test'
import { QueryObserver, type QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { createQueryClient, liveQuery, type Freshness, type Transport } from 'basalt-ui/data'
import { encodeFrame } from '../../server/src/read/stream.ts'
import { ApiError } from '../src/lib/api.ts'
import { createLive, createNowPacer, streamFed, streamFedUnlessMissing, streamInvalidated } from '../src/lib/live.ts'
import { NOW_AFTER_MS } from '../src/lib/policy.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function until(done: () => boolean, ms = 4_000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error('timed out')
    await Bun.sleep(10)
  }
}

/** A watched pushed query that counts its fetches: the stream's part in the cache. */
function watched(client: QueryClient, root = 'needs') {
  const count = { fetches: 0 }
  const observer = new QueryObserver(
    client,
    liveQuery(
      { queryKey: [root], queryFn: () => Promise.resolve((count.fetches += 1)) },
      { class: 'pushed', fallback: 15_000, safety: 60_000 },
    ),
  )
  cleanups.push(observer.subscribe(() => undefined))
  return count
}

function recorded(client: QueryClient, options: Parameters<typeof createLive>[2]) {
  const seen = { greeted: 0, dropped: 0 }
  const live = createLive(client, { greeted: () => (seen.greeted += 1), dropped: () => (seen.dropped += 1) }, options)
  cleanups.push(live.start())
  return seen
}

/** A server that answers the stream as the factory does: it greets with the cursor the connection starts from. */
function streamServer(port: number, since: (string | null)[]) {
  return Bun.serve({
    port,
    hostname: '127.0.0.1',
    fetch(request) {
      const asked = new URL(request.url).searchParams.get('since')
      since.push(asked)
      const hello = encodeFrame({ type: 'hello', cursor: asked ?? '7.1' })
      return new Response(
        new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode(hello)) }),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
  })
}

test('after a server restart the stream is live again, resumes from its cursor and refetches', async () => {
  const since: (string | null)[] = []
  let server = streamServer(0, since)
  const port = server.port ?? 0
  cleanups.push(() => server.stop(true))
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const needs = watched(client)
  const seen = recorded(client, { url: `http://127.0.0.1:${port}/v1/stream` })

  await until(() => seen.greeted === 1)
  await Bun.sleep(50)
  const before = needs.fetches

  await server.stop(true)
  await until(() => seen.dropped === 1)
  server = streamServer(port, since)

  await until(() => seen.greeted === 2)
  await until(() => needs.fetches > before)
  expect(since).toEqual([null, '7.1'])
  expect(seen.dropped).toBe(1)
})

/** The channel's and the binding's clock, moved by hand. */
function fakeClock() {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  const scheduler: Scheduler = {
    set(run, ms) {
      timers.set(++next, { at: now + ms, run })
      return next
    },
    clear: (handle) => void timers.delete(handle as number),
    now: () => now,
  }
  const advance = (ms: number) => {
    now += ms
    for (const [id, timer] of Array.from(timers)) {
      if (timer.at > now) continue
      timers.delete(id)
      timer.run()
    }
  }
  return { scheduler, advance }
}

const hello = { kind: 'frame', event: 'hello', id: '7.1', data: '{}' } as const
const silent = (signal: AbortSignal) =>
  new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))

test('a connection silent since the machine slept is replaced and goes live again', async () => {
  const cursors: (string | undefined)[] = []
  const transport: Transport = async function* ({ cursor, signal }) {
    cursors.push(cursor)
    yield hello
    await silent(signal)
  }
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  await until(() => seen.greeted === 1)

  clock.advance(44_000)
  await Bun.sleep(20)
  expect(cursors).toHaveLength(1)

  // the machine slept: the first timer to run afterwards finds the connection without a byte
  clock.advance(60 * 60_000)
  await until(() => seen.greeted === 2)
  expect(cursors).toEqual([undefined, '7.1'])
  // a silent socket is replaced at once; nothing says the server is restarting
  expect(seen.dropped).toBe(0)
})

test('a 410 cursor_gone starts over without the cursor and refetches', async () => {
  const cursors: (string | undefined)[] = []
  const transport: Transport = async function* ({ cursor, signal }) {
    cursors.push(cursor)
    if (cursor !== undefined) throw { status: 410 }
    yield hello
    if (cursors.length === 1) return
    await silent(signal)
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const needs = watched(client)
  const seen = recorded(client, { transport })
  await until(() => seen.greeted === 1)
  const before = needs.fetches

  await until(() => seen.greeted === 2)
  await until(() => needs.fetches > before)
  expect(cursors).toEqual([undefined, '7.1', undefined])
})

test('a change refetches the queries it can alter and no other', async () => {
  const data = JSON.stringify({
    kind: 'errand',
    issue: null,
    ref: null,
    subject: null,
    detail: {},
    at: '2026-12-05T00:00:00.000Z',
  })
  let send = () => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    await new Promise<void>((resolve) => (send = resolve))
    yield { kind: 'frame', event: 'errand', id: '8.1', data }
    await silent(signal)
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const errands = watched(client, 'errands')
  const cards = watched(client, 'issue-cards')
  const seen = recorded(client, { transport })
  await until(() => seen.greeted === 1 && errands.fetches > 0)
  await Bun.sleep(50)
  const before = { errands: errands.fetches, cards: cards.fetches }

  send()
  await until(() => errands.fetches > before.errands)
  expect(cards.fetches).toBe(before.cards)
})

/** The interval a watched query is polled at now. */
function interval(client: QueryClient, root: string): unknown {
  const query = client.getQueryCache().find({ queryKey: [root] })
  const cadence = query?.observers[0]?.options.refetchInterval
  return typeof cadence === 'function' && query ? cadence(query as never) : cadence
}

test('stream-fed reads poll at 15 s with the stream down and 60 s with it open; a 404 and a long list do not', async () => {
  let end = () => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    await new Promise<void>((resolve) => {
      end = resolve
      signal.addEventListener('abort', () => resolve())
    })
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const watch = (root: string, freshness: Freshness, queryFn: () => Promise<number>) => {
    const options = liveQuery({ queryKey: [root], queryFn, retry: false }, freshness)
    cleanups.push(new QueryObserver(client, options).subscribe(() => undefined))
  }
  watch('needs', streamFed, () => Promise.resolve(1))
  watch('issue', streamFedUnlessMissing, () => Promise.reject(new ApiError(404, '/v1/issues/1')))
  watch('artifact-list', streamInvalidated, () => Promise.resolve(1))
  await until(() => client.getQueryCache().find({ queryKey: ['issue'] })?.state.status === 'error')
  expect(interval(client, 'needs')).toBe(15_000)
  expect(interval(client, 'issue')).toBe(false)
  expect(interval(client, 'artifact-list')).toBe(false)

  const seen = recorded(client, { transport })
  await until(() => seen.greeted === 1)
  expect(interval(client, 'needs')).toBe(60_000)
  expect(interval(client, 'artifact-list')).toBe(false)

  end()
  await until(() => seen.dropped === 1)
  expect(interval(client, 'needs')).toBe(15_000)
})

test('the Overview reads a burst of changes once, then at most every 4 seconds, and never starves', async () => {
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const now = watched(client, 'now')
  await until(() => now.fetches === 1)
  const settled = () => until(() => client.isFetching() === 0)
  await settled()
  const pacer = createNowPacer(client, clock.scheduler)

  for (let i = 0; i < 20; i += 1) pacer.changed()
  expect(now.fetches).toBe(1)
  clock.advance(NOW_AFTER_MS)
  await until(() => now.fetches === 2)
  await settled()

  // a change every 100 ms for 20 seconds: a read every 4, the pace kept however busy it is
  for (let i = 0; i < 200; i += 1) {
    pacer.changed()
    clock.advance(100)
    await settled()
  }
  expect(now.fetches - 2).toBeGreaterThanOrEqual(4)
  expect(now.fetches - 2).toBeLessThanOrEqual(5)

  pacer.changed()
  pacer.stop()
  const before = now.fetches
  clock.advance(60_000)
  await settled()
  expect(now.fetches).toBe(before)
})

test('a change on the stream makes the Overview read again; a hook event of a lead does not', async () => {
  const frame = (kind: string) =>
    JSON.stringify({ kind, issue: null, ref: 'issue_1', subject: null, detail: {}, at: '2026-12-26T00:00:00.000Z' })
  let send = (_kind: string) => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    for (let n = 1; ; n += 1) {
      const kind = await new Promise<string>((resolve) => {
        send = resolve
        signal.addEventListener('abort', () => resolve(''))
      })
      if (signal.aborted) return
      yield { kind: 'frame', event: kind, id: `8.${n}`, data: frame(kind) }
    }
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const now = watched(client, 'now')
  const seen = recorded(client, { transport })
  await until(() => seen.greeted === 1 && now.fetches > 0)
  await Bun.sleep(50)
  const before = now.fetches
  send('session')
  await Bun.sleep(NOW_AFTER_MS + 100)
  expect(now.fetches).toBe(before)
  send('issue')
  await until(() => now.fetches === before + 1)
})
