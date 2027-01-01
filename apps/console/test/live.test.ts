import { afterEach, expect, test } from 'bun:test'
import { QueryObserver, type QueryClient } from '@tanstack/react-query'
import type { Scheduler } from 'basalt-ui'
import { createQueryClient, liveQuery, type Freshness, type Transport } from 'basalt-ui/data'
import { encodeFrame } from '../../server/src/read/stream.ts'
import { ApiError, fetchYours } from '../src/lib/api.ts'
import { batched, collect } from '../src/lib/batch.ts'
import {
  createDueReads,
  createLive,
  createNowPacer,
  streamFed,
  streamFedUnlessMissing,
  streamInvalidated,
} from '../src/lib/live.ts'
import { nowTaker } from '../src/lib/now-push.ts'
import { DUE_SPACING_MS, NOW_AFTER_MS } from '../src/lib/policy.ts'
import { SILENT_MS, streamHealth } from '../src/lib/stream-health.ts'

const CHANGE = { kind: 'issue', ref: null }
const YOURS = {}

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
  const seen = { greeted: 0, dropped: 0, unread: 0 }
  const live = createLive(
    client,
    {
      greeted: () => (seen.greeted += 1),
      dropped: () => (seen.dropped += 1),
      unread: () => (seen.unread += 1),
    },
    options,
  )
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

test('after a server restart the stream is live again, resumes from its cursor and reads nothing again', async () => {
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
  // past the binding's debounce: what moved while it was down is replayed as changes, so nothing is read for the gap
  await Bun.sleep(1_200)
  expect(needs.fetches).toBe(before)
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

  // three beats of 5 seconds
  clock.advance(14_000)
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

test('stream-fed reads poll at 15 s with the stream down and every 5 minutes with it open; a 404 and a long list never', async () => {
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
  expect(interval(client, 'needs')).toBe(300_000)
  expect(interval(client, 'artifact-list')).toBe(false)

  end()
  await until(() => seen.dropped === 1)
  expect(interval(client, 'needs')).toBe(15_000)
})

test('the Overview reads a burst of changes once, then at its own pace, and never starves', async () => {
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

  // a change every 100 ms for 20 seconds: a read every `NOW_GAP_MS`, the pace kept however busy it is
  for (let i = 0; i < 200; i += 1) {
    pacer.changed()
    clock.advance(100)
    await settled()
  }
  expect(now.fetches - 2).toBeGreaterThanOrEqual(17)
  expect(now.fetches - 2).toBeLessThanOrEqual(21)

  pacer.changed()
  pacer.stop()
  const before = now.fetches
  clock.advance(60_000)
  await settled()
  expect(now.fetches).toBe(before)
})

test('a change on the stream makes the Overview read again; a reading of the accounts does not', async () => {
  const frame = (kind: string) =>
    JSON.stringify({
      kind,
      issue: null,
      ref: 'issue_1',
      subject: 'account',
      detail: {},
      at: '2026-12-26T00:00:00.000Z',
    })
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
  send('place')
  await Bun.sleep(NOW_AFTER_MS + 100)
  expect(now.fetches).toBe(before)
  send('issue')
  await until(() => now.fetches === before + 1)
})

test('a late stream and a silent one poll as today and say so; on time again, nothing is read again and the reads slow down', async () => {
  let beat = (_lagMs: number) => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    for (;;) {
      const lagMs = await new Promise<number>((resolve) => {
        beat = resolve
        signal.addEventListener('abort', () => resolve(-1))
      })
      if (signal.aborted) return
      yield { kind: 'frame', event: 'beat', data: JSON.stringify({ lagMs }) }
    }
  }
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const needs = watched(client)
  cleanups.push(
    new QueryObserver(
      client,
      liveQuery({ queryKey: ['yours'], queryFn: () => Promise.resolve(1) }, streamFed),
    ).subscribe(() => undefined),
  )
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  await until(() => seen.greeted === 1)
  beat(0)
  await until(() => streamHealth().since !== null)
  expect(interval(client, 'yours')).toBe(300_000)
  await Bun.sleep(20)

  beat(12_000)
  await until(() => streamHealth().lateness !== null)
  expect(streamHealth()).toEqual({ lateness: { ms: 12_000, silent: false }, since: null })
  expect(interval(client, 'yours')).toBe(15_000)
  // the server answers: a late stream is no restart
  expect(seen.dropped).toBe(0)

  const late = needs.fetches
  beat(0)
  await until(() => streamHealth().since !== null)
  // on time again the changes it held come as they are sent: nothing is read again for the gap
  clock.advance(1_000)
  await Bun.sleep(20)
  expect(needs.fetches).toBe(late)
  expect(interval(client, 'yours')).toBe(300_000)

  clock.advance(SILENT_MS)
  expect(streamHealth().lateness?.silent).toBe(true)
  expect(interval(client, 'yours')).toBe(15_000)
  const silent = needs.fetches
  beat(0)
  await until(() => streamHealth().since !== null)
  clock.advance(1_000)
  await Bun.sleep(20)
  expect(needs.fetches).toBe(silent)
  expect(interval(client, 'yours')).toBe(300_000)
})

type Pushed = { kind: 'frame'; event: string; id?: string; data: string }

const beatOf = (lagMs: number): Pushed => ({ kind: 'frame', event: 'beat', data: JSON.stringify({ lagMs }) })

/** A stream the test feeds one frame at a time: `push` sends one, and the connection yields it once it is read. */
function pushable() {
  const queue: Pushed[] = []
  let wake = () => {}
  return {
    push(frame: Pushed) {
      queue.push(frame)
      wake()
    },
    async *frames(signal: AbortSignal): AsyncGenerator<Pushed> {
      for (;;) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
        }
        if (signal.aborted) return
        const next = queue.shift()
        if (next) yield next
      }
    },
  }
}

/** Moves the fake clock a second at a time until `done`: the channel's reconnect backoff waits on it. */
async function untilClockMoves(clock: ReturnType<typeof fakeClock>, done: () => boolean): Promise<void> {
  await until(() => {
    clock.advance(1_000)
    return done()
  })
}

test('a 410 reads everything, also when a late spell ends within 11 s of it; a late spell a minute after it reads nothing', async () => {
  const cursors: (string | undefined)[] = []
  const stream = pushable()
  const transport: Transport = async function* ({ cursor, signal }) {
    cursors.push(cursor)
    if (cursor !== undefined) throw { status: 410 }
    yield hello
    if (cursors.length === 1) return
    yield* stream.frames(signal)
  }
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const needs = watched(client)
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  await untilClockMoves(clock, () => seen.greeted === 2)
  await until(() => client.isFetching() === 0)
  const lost = needs.fetches

  // the late spell ends before the gap read the 410 asks for is due: it is still read
  stream.push(beatOf(12_000))
  await until(() => streamHealth().lateness !== null)
  stream.push(beatOf(0))
  await until(() => streamHealth().since !== null)
  clock.advance(1_000)
  await until(() => needs.fetches > lost)
  await until(() => client.isFetching() === 0)

  // a minute after the 410 the stream is on time: a late spell reads nothing
  for (let i = 0; i < 12; i += 1) {
    stream.push(beatOf(0))
    await Bun.sleep(10)
    clock.advance(5_000)
  }
  await until(() => client.isFetching() === 0)
  const later = needs.fetches
  stream.push(beatOf(12_000))
  await until(() => streamHealth().lateness !== null)
  stream.push(beatOf(0))
  await until(() => streamHealth().since !== null)
  clock.advance(1_000)
  await Bun.sleep(20)
  expect(needs.fetches).toBe(later)
})

test('a change sent after a late spell reads what it moves and nothing else', async () => {
  const stream = pushable()
  const transport: Transport = async function* ({ signal }) {
    yield hello
    yield* stream.frames(signal)
  }
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const cards = watched(client, 'issue-cards')
  const errands = watched(client, 'errands')
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  await until(() => seen.greeted === 1 && cards.fetches > 0 && errands.fetches > 0)
  await until(() => client.isFetching() === 0)
  const before = { cards: cards.fetches, errands: errands.fetches }

  stream.push(beatOf(12_000))
  await until(() => streamHealth().lateness !== null)
  stream.push(beatOf(0))
  await until(() => streamHealth().since !== null)
  // the spell ended with nothing to read for the gap
  clock.advance(1_000)
  await Bun.sleep(20)
  expect(cards.fetches).toBe(before.cards)
  stream.push({
    kind: 'frame',
    event: 'errand',
    id: '8.1',
    data: JSON.stringify({
      kind: 'errand',
      issue: null,
      ref: null,
      subject: null,
      detail: {},
      at: '2026-12-05T00:00:00.000Z',
    }),
  })
  await Bun.sleep(20)
  // the binding reads a change once its clock says so
  clock.advance(1_000)
  await until(() => errands.fetches > before.errands)
  expect(cards.fetches).toBe(before.cards)
})

/** When each of `roots` is read, on the page's clock, over two minutes of a change every second. */
async function busyReads(...roots: string[]): Promise<number[][]> {
  const clock = fakeClock()
  let send = () => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    for (let n = 1; ; n += 1) {
      const more = await new Promise<boolean>((resolve) => {
        send = () => resolve(true)
        signal.addEventListener('abort', () => resolve(false))
      })
      if (!more) return
      const data = JSON.stringify({
        kind: 'issue',
        issue: 1,
        ref: 'issue_1',
        subject: 'filed',
        detail: {},
        at: '2026-12-26T00:00:00.000Z',
      })
      yield { kind: 'frame', event: 'issue', id: `9.${n}`, data }
    }
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const reads = roots.map((root) => watched(client, root))
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  await until(() => seen.greeted === 1 && reads.every((read) => read.fetches > 0))
  await until(() => client.isFetching() === 0)
  const before = reads.map((read) => read.fetches)
  const at = roots.map((): number[] => [])
  // a change every second for two minutes
  for (let i = 0; i < 120; i += 1) {
    send()
    await Bun.sleep(1)
    clock.advance(1_000)
    await until(() => client.isFetching() === 0)
    reads.forEach((read, n) => {
      if (read.fetches > (before[n] ?? 0) + (at[n]?.length ?? 0)) at[n]?.push(clock.scheduler.now())
    })
  }
  return at
}

const closest = (times: number[]): number => Math.min(...times.slice(1).map((time, n) => time - (times[n] ?? 0)))

test('what waits on him is read at once, then every 10 seconds, however busy the factory is', async () => {
  for (const times of await busyReads('needs', 'yours')) {
    expect(times.length).toBeGreaterThanOrEqual(11)
    expect(times.length).toBeLessThanOrEqual(13)
    expect(closest(times)).toBeGreaterThanOrEqual(DUE_SPACING_MS)
  }
})

test('another list a change alters is read no more than once a minute', async () => {
  for (const times of await busyReads('settled', 'queue')) {
    expect(times.length).toBeGreaterThanOrEqual(2)
    expect(times.length).toBeLessThanOrEqual(3)
  }
})

test('the lists a page shows together go out in at most six requests a minute', async () => {
  const requests = [...new Set((await busyReads('needs', 'yours', 'settled', 'queue', 'library')).flat())].sort(
    (a, b) => a - b,
  )
  for (const start of requests) {
    expect(requests.filter((time) => time >= start && time < start + 60_000).length).toBeLessThanOrEqual(6)
  }
})

test('the library is read at most six times a minute, and still every 10 seconds, however busy the factory is', async () => {
  // the rail counts new documents on every page; a new one is on screen within about 10 s
  const [times = []] = await busyReads('library')
  expect(times.length).toBeGreaterThanOrEqual(11)
  expect(times.length).toBeLessThanOrEqual(13)
  expect(closest(times)).toBeGreaterThanOrEqual(DUE_SPACING_MS)
})

test('the reads due together go out in one request, and then no sooner than the spacing', async () => {
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const sent: string[] = []
  const fetchWas = globalThis.fetch
  cleanups.push(() => void (globalThis.fetch = fetchWas))
  globalThis.fetch = ((path: string) => {
    sent.push(path)
    const reads = new URL(path, 'http://console').searchParams.getAll('read')
    const body = reads.length ? { answers: reads.map(() => ({ status: 200, body: YOURS })) } : YOURS
    return Promise.resolve(Response.json(body))
  }) as typeof fetch
  for (const root of ['yours', 'thread']) {
    const options = liveQuery({ queryKey: [root], queryFn: () => fetchYours().catch(() => 1) }, streamFed)
    cleanups.push(new QueryObserver(client, options).subscribe(() => undefined))
  }
  const settled = () => until(() => client.isFetching() === 0)
  await settled()
  sent.length = 0
  const due = createDueReads(
    client,
    [
      { root: 'yours', gap: 0, moved: () => true },
      { root: 'thread', gap: 0, moved: () => true },
      // no page shows it: it costs no request and sets the pace of none
      { root: 'talk-marks', gap: 0, urgent: true, moved: () => true },
    ],
    clock.scheduler,
  )
  cleanups.push(() => due.stop())

  due.changed(CHANGE)
  clock.advance(NOW_AFTER_MS)
  await settled()
  expect(sent).toEqual(['/v1/batch?read=%2Fv1%2Fyours&read=%2Fv1%2Fyours'])

  due.changed(CHANGE)
  clock.advance(DUE_SPACING_MS - 1)
  expect(sent).toHaveLength(1)
  clock.advance(1)
  await settled()
  expect(sent).toHaveLength(2)
})

test('the counts the stream carries are written over, and an absence keeps its own sentence', async () => {
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const model = (title: string, kind: string, at: string) => ({ at, head: { kind, title }, undertakings: title })
  client.setQueryData(['now', '24h', '', '', ''], model('old', 'limit', '1'))
  client.setQueryData(['now', '24h', 'since', '', ''], model('away', 'away', '1'))
  client.setQueryData(['now', '7d', '', '', ''], model('week', 'limit', '1'))
  const take = nowTaker(client)
  const data = (since: string, window = '24h') => client.getQueryData<object>(['now', window, since, '', ''])

  await take({ now: model('new', 'limit', '2') as never })
  expect(data('')).toEqual(model('new', 'limit', '2'))
  expect(data('since')).toEqual({ ...model('away', 'away', '2') })
  expect(data('', '7d')).toEqual(model('week', 'limit', '1'))

  await take({ changed: { at: '3', head: { kind: 'broken', title: 'broke' } as never } })
  expect(data('since')).toEqual({ at: '3', head: { kind: 'broken', title: 'broke' }, undertakings: 'away' })
})

test('counts parts it cannot read ask for the read at most once a minute, and a whole answer is on screen at once', async () => {
  const clock = fakeClock()
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const now = watched(client, 'now')
  await until(() => now.fetches === 1 && client.isFetching() === 0)
  const take = nowTaker(client, clock.scheduler)
  const parts = async () => {
    for (let part = 0; part < 50; part += 1) {
      await take(undefined)
      await Bun.sleep(0)
      clock.advance(500)
    }
  }

  await parts()
  const whole = { at: '2', head: null, undertakings: 'whole' }
  client.setQueryData(['now', '24h', '', '', ''], whole)
  await take({ now: { ...whole, at: '3' } as never })
  expect(client.getQueryData<object>(['now', '24h', '', '', ''])).toEqual({ ...whole, at: '3' })
  await parts()
  expect(now.fetches).toBe(2)
  clock.advance(10_000)
  await until(() => now.fetches === 3)
})

test('one read cancelled leaves the rest of its batch to be answered', async () => {
  let aborted = false
  let answer = (_response: Response) => {}
  const via = (_path: string, init: RequestInit) => {
    init.signal?.addEventListener('abort', () => (aborted = true))
    return new Promise<Response>((resolve) => (answer = resolve))
  }
  const [one, two] = [new AbortController(), new AbortController()]
  const reads: Promise<Response>[] = []
  batched(() => {
    for (const [path, { signal }] of [
      ['/v1/needs', one],
      ['/v1/threads', two],
    ] as const) {
      const read = collect({ path, headers: {}, signal }, via)
      if (read) reads.push(read)
    }
  })
  one.abort()
  expect(aborted).toBe(false)
  answer(
    Response.json({
      answers: [
        { status: 200, body: 1 },
        { status: 200, body: 2 },
      ],
    }),
  )
  expect(await (await reads[1])?.json()).toBe(2)
  two.abort()
  expect(aborted).toBe(true)
})

/** A frame the page cannot read: its data is no change. */
const UNREADABLE = JSON.stringify({ nope: true })

/** A stream whose frames the test sends one at a time on the fake clock; the 'needs' query counts its reads. */
function unreadableStream() {
  const clock = fakeClock()
  let send: (data?: string) => void = () => {}
  const transport: Transport = async function* ({ signal }) {
    yield hello
    for (let n = 1; ; n += 1) {
      const data = await new Promise<string | undefined>((resolve) => {
        send = (next) => resolve(next)
        signal.addEventListener('abort', () => resolve(undefined))
      })
      if (data === undefined) return
      yield { kind: 'frame', event: 'issue', id: `10.${n}`, data }
    }
  }
  const client = createQueryClient()
  cleanups.push(() => client.clear())
  const needs = watched(client)
  const seen = recorded(client, { transport, scheduler: clock.scheduler })
  return { clock, client, needs, seen, send: (data: string) => send(data) }
}

test('an unreadable frame reads at once, and the last one inside a minute is read at its end', async () => {
  const { clock, client, needs, seen, send } = unreadableStream()
  await until(() => seen.greeted === 1 && needs.fetches > 0)
  await until(() => client.isFetching() === 0)
  const before = needs.fetches

  send(UNREADABLE)
  await Bun.sleep(1)
  clock.advance(250)
  await until(() => needs.fetches === before + 1)

  clock.advance(9_750)
  send(UNREADABLE)
  await Bun.sleep(1)
  clock.advance(49_999)
  await Bun.sleep(20)
  expect(needs.fetches).toBe(before + 1)

  clock.advance(1 + 250)
  await until(() => needs.fetches === before + 2)
  expect(seen.unread).toBe(2)
})

test('an unreadable frame every 5 s for three minutes reads the list at most 4 times, and asks for the new bundle each time', async () => {
  const { clock, client, needs, seen, send } = unreadableStream()
  await until(() => seen.greeted === 1 && needs.fetches > 0)
  await until(() => client.isFetching() === 0)
  // the greeting is no change: it calls nothing
  expect(seen.unread).toBe(0)
  const before = needs.fetches

  for (let i = 0; i < 36; i += 1) {
    send(UNREADABLE)
    await Bun.sleep(1)
    clock.advance(5_000)
    await until(() => client.isFetching() === 0)
  }
  expect(seen.unread).toBe(36)
  expect(needs.fetches - before).toBeLessThanOrEqual(4)
})
