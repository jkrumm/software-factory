import { context, logs, SeverityNumber, type Span, SpanKind, SpanStatusCode, trace } from 'basalt-server/telemetry'
import type { OpenSpan, TelemetrySink } from '../../kernel/telemetry.ts'

/** The instrumentation scope of the server's spans and logs. */
const SCOPE = 'factory.server'

const SEVERITY = {
  warn: { severityNumber: SeverityNumber.WARN, severityText: 'WARN' },
  error: { severityNumber: SeverityNumber.ERROR, severityText: 'ERROR' },
} as const

/**
 * The kernel's records on the OpenTelemetry API (`docs/operations.md` "Logs and traces"). The providers are the ones
 * `startTelemetry` registered in the entry file, so batching, export and its failures are `basalt-server`'s. A span is
 * exported when it ends, so one the kernel never ends is gone. A span has no status message: the words of a failure stay
 * in the local log.
 */
export function otelSink(): TelemetrySink {
  const tracer = trace.getTracer(SCOPE)
  const logger = logs.getLogger(SCOPE)
  const spans = new WeakMap<OpenSpan, Span>()
  const within = (span: OpenSpan | null) => {
    const found = span ? spans.get(span) : undefined
    return found ? trace.setSpan(context.active(), found) : context.active()
  }
  return {
    open({ name, kind, startMs, parent }) {
      const span = tracer.startSpan(
        name,
        { startTime: startMs, root: parent === null, ...(kind === 'server' ? { kind: SpanKind.SERVER } : {}) },
        within(parent),
      )
      const opened: OpenSpan = {
        end({ endMs, failed, status, attrs }) {
          span.setAttributes(attrs)
          if (status !== 'unset') span.setStatus({ code: failed ? SpanStatusCode.ERROR : SpanStatusCode.OK })
          span.end(endMs)
        },
        traceparent() {
          const { traceId, spanId, traceFlags } = span.spanContext()
          return `00-${traceId}-${spanId}-${traceFlags.toString(16).padStart(2, '0')}`
        },
      }
      spans.set(opened, span)
      return opened
    },
    log(record) {
      logger.emit({
        timestamp: record.atMs,
        ...SEVERITY[record.level],
        body: record.event,
        attributes: record.attrs,
        context: within(record.span),
      })
    },
  }
}
