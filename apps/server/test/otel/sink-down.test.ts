import { describe, expect, test } from 'bun:test'
import { startTelemetry } from 'basalt-server/telemetry'
import { until } from 'basalt-server/test'
import { otelSink } from '../../src/adapters/otel/sink.ts'
import type { TelemetrySink } from '../../src/kernel/telemetry.ts'

/** A pass of spans and logs, the way a request records them: each span ended, each with a log under it. */
function record(sink: TelemetrySink, count: number): void {
  for (let i = 0; i < count; i++) {
    const span = sink.open({ name: 'test.request', kind: 'server', startMs: Date.now(), parent: null })
    sink.log({ atMs: Date.now(), level: 'error', event: 'test.failed', span, attrs: { loop: 'test' } })
    span.end({ endMs: Date.now(), failed: false, status: 'unset', attrs: { count: i } })
  }
}

describe('a stopped exporter target', () => {
  test('holds up no request: recording stays fast while the target takes the export and never answers', async () => {
    // A target that accepts each export and never answers, so every export stays in flight.
    let exports = 0
    const target = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => {
        exports++
        return new Promise<Response>(() => {})
      },
    })
    const telemetry = startTelemetry({
      serviceName: 'software-factory',
      namespace: 'software-factory',
      appEnv: 'dev',
      gitSha: '0123456789abcdef',
      hostName: 'test-host',
      endpoint: `http://127.0.0.1:${target.port}`,
      metricIntervalMs: 60_000,
    })
    try {
      const sink = otelSink()
      // more than one batch, so the exporter sends to the target inside the test
      record(sink, 600)
      await until(() => exports > 0, 'an export to the target')
      const started = performance.now()
      record(sink, 200)
      expect(performance.now() - started).toBeLessThan(1_000)
    } finally {
      await telemetry.shutdown()
      await target.stop(true)
    }
  })
})
