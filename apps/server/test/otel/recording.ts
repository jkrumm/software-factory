import { type Attributes, type context, logs, type Span, SpanStatusCode, trace } from 'basalt-server/telemetry'

/**
 * OpenTelemetry providers that keep what the code emits, registered as the global ones, so a test runs through the
 * server's own sink. `basalt-server/test` gets a `recordingTelemetry` after 1.1.0; this goes when it does.
 */
export interface RecordedSpan {
  name: string
  traceId: string
  spanId: string
  parentSpanId: string | null
  failed: boolean
  attrs: Attributes
}

export interface RecordedLog {
  level: string
  event: unknown
  traceId: string | null
  spanId: string | null
  attrs: Record<string, unknown>
}

export function recordTelemetry(): { spans: RecordedSpan[]; logs: RecordedLog[]; stop(): void } {
  const spans: RecordedSpan[] = []
  const records: RecordedLog[] = []
  let ids = 0
  const hex = (length: number) => (++ids).toString(16).padStart(length, '0')
  const tracer = {
    startSpan(name: string, options: { root?: boolean }, parentContext: ReturnType<typeof context.active>) {
      const parent = options.root ? undefined : trace.getSpan(parentContext)?.spanContext()
      const own = { traceId: parent?.traceId ?? hex(32), spanId: hex(16), traceFlags: 1 }
      const record: RecordedSpan = {
        name,
        traceId: own.traceId,
        spanId: own.spanId,
        parentSpanId: parent?.spanId ?? null,
        failed: false,
        attrs: {},
      }
      const span = {
        spanContext: () => own,
        setAttributes: (attrs: Attributes) => Object.assign(record.attrs, attrs),
        setStatus: ({ code }: { code: SpanStatusCode }) => {
          record.failed = code === SpanStatusCode.ERROR
        },
        end: () => spans.push(record),
      }
      return span as unknown as Span
    },
  }
  trace.setGlobalTracerProvider({ getTracer: () => tracer as never })
  logs.setGlobalLoggerProvider({
    getLogger: () => ({
      enabled: () => true,
      emit(record) {
        const span = record.context ? trace.getSpan(record.context)?.spanContext() : undefined
        records.push({
          level: String(record.severityText).toLowerCase(),
          event: record.body,
          traceId: span?.traceId ?? null,
          spanId: span?.spanId ?? null,
          attrs: { ...record.attributes },
        })
      },
    }),
  })
  return {
    spans,
    logs: records,
    stop() {
      trace.disable()
      logs.disable()
    },
  }
}
