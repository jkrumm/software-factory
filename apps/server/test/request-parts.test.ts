import { expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { batchRoutes, type BatchTransport } from '../src/api/batch.ts'
import { requestTelemetry } from '../src/api/telemetry.ts'
import { sharedRun } from '../src/kernel/fresh-for.ts'
import { turns } from '../src/kernel/turns.ts'
import { installTelemetry, requestPart, type SpanEnd, type SpanStart } from '../src/kernel/telemetry.ts'

test('a slow request keeps a child span for each part that took long, a fast one none', async () => {
  // the clock is the test's own: on a loaded host a no-op part can take 10 ms of wall time and keep a span
  let elapsed = 0
  const realNow = performance.now.bind(performance)
  const realDate = Date.now
  performance.now = () => elapsed
  Date.now = () => 1_700_000_000_000 + elapsed
  const spans: { name: string; under: string | null }[] = []
  const names = new WeakMap<object, string>()
  const restore = installTelemetry({
    open: ({ name, parent }: SpanStart) => {
      const span = { end: () => {}, traceparent: () => '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' }
      names.set(span, name)
      spans.push({ name, under: parent ? (names.get(parent) ?? null) : null })
      return span
    },
    log: () => {},
  })
  const work = async (ms: number) => {
    await requestPart('quick', async () => {})
    await requestPart('read', async () => {
      elapsed += ms
    })
    return 'ok'
  }
  const app = new Elysia()
    .use(requestTelemetry())
    .get('/slow', () => work(220))
    .get('/fast', () => work(20))
  try {
    // each request ends (its span is recorded) before the clock moves for the next
    await (await app.handle(new Request('http://localhost/fast'))).text()
    await Bun.sleep(5)
    await (await app.handle(new Request('http://localhost/slow'))).text()
    await Bun.sleep(5)
    expect(spans).toContainEqual({ name: 'GET /slow', under: null })
    expect(spans).toContainEqual({ name: 'GET /fast', under: null })
    expect(spans.filter((span) => span.under !== null)).toEqual([{ name: 'read', under: 'GET /slow' }])
  } finally {
    restore()
    performance.now = realNow
    Date.now = realDate
  }
})

/** The attributes of each request span, by the order the requests ended. */
const recorded = () => {
  const spans: { name: string; attrs: SpanEnd['attrs'] }[] = []
  const restore = installTelemetry({
    open: ({ name }: SpanStart) => ({
      end: ({ attrs }: SpanEnd) => void spans.push({ name, attrs }),
      traceparent: () => '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    }),
    log: () => {},
  })
  const of = (name: string) => spans.filter((span) => span.name === name).map((span) => span.attrs)
  return { of, restore }
}

const ask = async (app: { handle: (request: Request) => Promise<Response> }, path: string, headers = {}) => {
  await (await app.handle(new Request(`http://localhost${path}`, { headers }))).text()
  await Bun.sleep(5)
}

test('a first ask is computed, a second kept, a stale one kept, also when its refresh asks another shared read', async () => {
  const { of, restore } = recorded()
  let now = 0
  const inner = sharedRun(async (_key: string) => 'inner')
  const read = sharedRun(async (_key: string) => inner('k'), { keepMs: 10, staleMs: 100, now: () => now })
  // a full line: the refresh starts when another request's read frees the place, and notes on neither
  const line = turns({ atOnce: 1 })
  const lined = sharedRun(async (_key: string) => inner('k'), { keepMs: 10, staleMs: 100, now: () => now, line })
  const other = sharedRun(async (_key: string) => Bun.sleep(10), { line })
  const app = new Elysia()
    .use(requestTelemetry())
    .get('/read', () => read('k'))
    .get('/lined', () => lined('k'))
    .get('/other', async () => {
      await other('k')
    })
    .get('/none', () => 'ok')
  try {
    await ask(app, '/read')
    await ask(app, '/read')
    now = 50
    await ask(app, '/read')
    await ask(app, '/none')
    expect(of('GET /read').map((attrs) => attrs['factory.answer'])).toEqual(['computed', 'kept', 'kept'])
    expect(of('GET /none')[0]).not.toHaveProperty('factory.answer')
    await ask(app, '/lined')
    now = 100
    const held = ask(app, '/other')
    await ask(app, '/lined')
    await held
    expect(of('GET /lined').map((attrs) => attrs['factory.answer'])).toEqual(['computed', 'kept'])
    expect(of('GET /other').map((attrs) => attrs['factory.answer'])).toEqual(['computed'])
  } finally {
    restore()
  }
})

test("a request says who asked and which chat; a value outside the contract's list is left out", async () => {
  const { of, restore } = recorded()
  const app = new Elysia().use(requestTelemetry()).get('/v1/threads/:id', () => 'ok')
  try {
    await ask(app, '/v1/threads/42', {
      'x-factory-client': 'console',
      'x-factory-page': 'chat',
      'x-factory-bundle': 'm5x2k9',
    })
    await ask(app, '/v1/threads/42', {
      'x-factory-client': 'curl',
      'x-factory-page': '/chats/42',
      'x-factory-bundle': 'no bundle',
    })
    const [said, unsaid] = of('GET /v1/threads/:id')
    expect(said).toMatchObject({
      'factory.client': 'console',
      'factory.page': 'chat',
      'factory.bundle': 'm5x2k9',
      'factory.thread': 42,
    })
    for (const name of ['factory.client', 'factory.page', 'factory.bundle']) expect(unsaid).not.toHaveProperty(name)
  } finally {
    restore()
  }
})

test('two reads of one batch each have their own answer', async () => {
  const { of, restore } = recorded()
  const first = sharedRun(async (_key: string) => 'a', { keepMs: 60_000 })
  const second = sharedRun(async (_key: string) => 'b', { keepMs: 60_000 })
  const transport: BatchTransport = {}
  const app = new Elysia()
    .use(requestTelemetry())
    .use(batchRoutes(transport))
    .get('/v1/first', () => first('k'))
    .get('/v1/second', () => second('k'))
  transport.handle = (request) => app.handle(request)
  try {
    await ask(app, '/v1/first')
    await ask(app, '/v1/batch?read=/v1/first&read=/v1/second')
    expect(of('GET /v1/first').map((attrs) => attrs['factory.answer'])).toEqual(['computed', 'kept'])
    expect(of('GET /v1/second').map((attrs) => attrs['factory.answer'])).toEqual(['computed'])
    expect(of('GET /v1/batch')[0]).not.toHaveProperty('factory.answer')
  } finally {
    restore()
  }
})
