import { describe, expect, test } from 'bun:test'
import { startTelemetry } from 'basalt-server/telemetry'
import { otelSink } from '../../src/adapters/otel/sink.ts'

/** A loopback port nothing listens on: the connection to it is refused at once. */
async function closedPort(): Promise<number> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const { port } = server
  await server.stop(true)
  if (port === undefined) throw new Error('no loopback port')
  return port
}

describe('a stopped exporter target', () => {
  test('holds up no request: a pass of spans and logs returns at once while the target is down', async () => {
    const port = await closedPort()
    const telemetry = startTelemetry({
      serviceName: 'software-factory',
      namespace: 'software-factory',
      appEnv: 'dev',
      gitSha: '0123456789abcdef',
      hostName: 'test-host',
      endpoint: `http://127.0.0.1:${port}`,
      metricIntervalMs: 60_000,
    })
    try {
      const sink = otelSink()
      const started = performance.now()
      for (let i = 0; i < 200; i++) {
        const span = sink.open({ name: 'test.request', kind: 'server', startMs: Date.now(), parent: null })
        sink.log({ atMs: Date.now(), level: 'error', event: 'test.failed', span, attrs: { loop: 'test' } })
        span.end({ endMs: Date.now(), failed: false, status: 'unset', attrs: { count: i } })
      }
      expect(performance.now() - started).toBeLessThan(1_000)
    } finally {
      await telemetry.shutdown()
    }
  })
})
