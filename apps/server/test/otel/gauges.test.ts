import { describe, expect, test } from 'bun:test'
import { startTelemetry } from 'basalt-server/telemetry'
import { until } from 'basalt-server/test'
import { gaugesOf, registerCapacityGauges, withDeltaGauges } from '../../src/adapters/otel/gauges.ts'
import { loadOtelEnv } from '../../src/adapters/otel/settings.ts'
import type { CapacityGauges } from '../../src/read/capacity-gauges.ts'

const figures: CapacityGauges = {
  queue: [
    { reason: 'memory', issues: 2 },
    { reason: 'memory_fit', issues: 1 },
  ],
  slotWaits: [{ reason: 'load', repo: 'alpha', waits: 3, totalMs: 4500 }],
  slotWaitP90: [{ reason: 'load', p90Ms: 2000 }],
  placements: [{ host: 'vps', reason: 'free', steps: 4 }],
  seats: [{ account: 'me', used: 7 }],
  host: { load: 9.5, loadCeiling: 8 },
}

const point = (name: string, gauges = gaugesOf(figures)) => gauges.find((g) => g.name === name)?.points

describe('the series', () => {
  test('every queue kind is a series, zero when nothing waits; a kind the contract does not list is kept', () => {
    const queue = point('factory.queue.issues') ?? []
    expect(queue.find((p) => p.attributes?.reason === 'memory')?.value).toBe(2)
    expect(queue.find((p) => p.attributes?.reason === 'chain')?.value).toBe(0)
    expect(queue.find((p) => p.attributes?.reason === 'memory_fit')?.value).toBe(1)
  })

  test('seats used: one series per account the read gives, and no series for a cap', () => {
    const withOther = gaugesOf({
      ...figures,
      seats: [
        { account: 'iu', used: 0 },
        { account: 'me', used: 7 },
      ],
    })
    expect(point('factory.seats.used', withOther)).toEqual([
      { value: 0, attributes: { account: 'iu' } },
      { value: 7, attributes: { account: 'me' } },
    ])
    expect(point('factory.seats.cap', withOther)).toBeUndefined()
  })

  test('slot waits, placements and the load carry their attributes; a stale host reading leaves the load out', () => {
    expect(point('factory.slot.waits')).toEqual([{ value: 3, attributes: { reason: 'load', repo: 'alpha' } }])
    expect(point('factory.slot.wait.ms')?.[0]?.value).toBe(4500)
    expect(point('factory.slot.wait.p90.ms')).toEqual([{ value: 2000, attributes: { reason: 'load' } }])
    // every placement pair is a series, 0 until one happens; a pair the code does not know yet is kept
    const placements = point('factory.step.placements') ?? []
    expect(placements.find((p) => p.attributes?.host === 'vps' && p.attributes.reason === 'free')?.value).toBe(4)
    expect(placements.find((p) => p.attributes?.host === 'mini' && p.attributes.reason === 'held')?.value).toBe(0)
    expect(placements.find((p) => p.attributes?.host === 'vps' && p.attributes.reason === 'vps')?.value).toBe(0)
    expect(point('factory.host.load')).toEqual([{ value: 9.5 }])
    expect(point('factory.host.load.ceiling')).toEqual([{ value: 8 }])
    const stale = gaugesOf({ ...figures, host: null })
    expect(point('factory.host.load', stale)).toEqual([])
  })
})

/** A collector that keeps what each metrics request held; protobuf, so names and attribute values are plain bytes in it. */
function collector() {
  const sent: { auth: string | null; body: string }[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const body = new TextDecoder('latin1').decode(await request.arrayBuffer())
      if (new URL(request.url).pathname === '/v1/metrics')
        sent.push({ auth: request.headers.get('authorization'), body })
      return new Response()
    },
  })
  return { server, sent }
}

describe('the export', () => {
  test('each collection sends what it read and nothing older; a failed read is a gap, said once', async () => {
    const { server, sent } = collector()
    const telemetry = withDeltaGauges(() =>
      startTelemetry({
        serviceName: 'software-factory',
        namespace: 'software-factory',
        appEnv: 'dev',
        gitSha: '0123456789abcdef',
        hostName: 'test-host',
        endpoint: `http://127.0.0.1:${server.port}`,
        headers: { authorization: 'ingest-key' },
        metricIntervalMs: 200,
      }),
    )
    const lines: string[] = []
    let reads = 0
    let closing = false
    try {
      registerCapacityGauges({
        read: async () => {
          reads++
          if (reads > 2) throw new Error('statement timeout')
          return reads === 1 ? figures : { ...figures, slotWaits: [], host: null }
        },
        closing: () => closing,
        log: (line) => lines.push(line),
      })
      await until(() => reads >= 4, 'four collections')
      closing = true
    } finally {
      await telemetry.shutdown()
      await server.stop(true)
    }
    const [first, second, third] = sent
    expect(first?.auth).toBe('ingest-key')
    for (const word of ['factory.capacity', 'factory.slot.waits', 'alpha', 'factory.host.load', '0123456', 'test-host'])
      expect(first?.body).toContain(word)
    // the short sha, as docs/operations.md says
    expect(first?.body).not.toContain('0123456789')
    // a series the reading no longer has is gone, not repeated
    expect(second?.body).toContain('factory.seats.used')
    expect(second?.body).not.toContain('alpha')
    expect(second?.body).not.toContain('factory.host.load')
    expect(third?.body).not.toContain('factory.seats.used')
    expect(lines).toEqual(['capacity gauges: statement timeout'])
    expect(process.env.OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE).toBeUndefined()
  })
})

describe('settings', () => {
  test('defaults, a trailing slash dropped, and a bad value named', () => {
    expect(loadOtelEnv({})).toEqual({ endpoint: null, key: null, everyMs: 60_000, windowMs: 300_000 })
    expect(loadOtelEnv({ FACTORY_OTEL_ENDPOINT: 'https://otel.example//' }).endpoint).toBe('https://otel.example')
    expect(() => loadOtelEnv({ FACTORY_OTEL_EVERY_MS: '10' })).toThrow('FACTORY_OTEL_EVERY_MS')
  })
})
