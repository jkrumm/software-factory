import { expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { requestTelemetry } from '../src/api/telemetry.ts'
import { installTelemetry, requestPart, type SpanStart } from '../src/kernel/telemetry.ts'

test('a slow request keeps a child span for each part that took long, a fast one none', async () => {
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
    await requestPart('read', () => Bun.sleep(ms))
    return 'ok'
  }
  const app = new Elysia()
    .use(requestTelemetry())
    .get('/slow', () => work(220))
    .get('/fast', () => work(20))
  try {
    await Promise.all([
      app.handle(new Request('http://localhost/fast')),
      app.handle(new Request('http://localhost/slow')),
    ])
    await Bun.sleep(5)
    expect(spans).toContainEqual({ name: 'GET /slow', under: null })
    expect(spans).toContainEqual({ name: 'GET /fast', under: null })
    expect(spans.filter((span) => span.under !== null)).toEqual([{ name: 'read', under: 'GET /slow' }])
  } finally {
    restore()
  }
})
