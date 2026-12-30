import { AsyncLocalStorage } from 'node:async_hooks'
import { PassStopped } from './pass-stop.ts'
import type { PortError, Result } from './result.ts'

/**
 * What the server tells its telemetry (`docs/operations.md` "Logs and traces"): spans for loop passes that did something or
 * failed and for the port calls inside them, logs for errors and warnings. The record shapes carry no free text: a log is a
 * fixed event name and attributes, a span a fixed name and attributes, and `cleanAttrs` lets through only the attribute
 * names listed here, with values that are one word (an id, a name, a kind, a number). A title, a note, a fact, a signal's
 * text, a path or an error message has no way in. The words stay in the local log lines. The one location that gets in is `site`,
 * a console line's place in the server's own source (`callSite`, repo-relative, never a directory above the repo).
 */
export type AttrValue = string | number | boolean
export type Attrs = Record<string, AttrValue | null | undefined>

export interface SpanEnd {
  endMs: number
  failed: boolean
  /** leaves the span's status unset: neither OK nor, for a failure the caller expects, ERROR */
  status?: 'unset'
  attrs: Record<string, AttrValue>
}

/** A span that has begun. Nothing of it leaves the process unless it ends, so a pass nothing happened in is dropped whole. */
export interface OpenSpan {
  end(end: SpanEnd): void
  /** the W3C traceparent of this span: a child process that is handed it joins this span's trace */
  traceparent(): string
}

export interface SpanStart {
  name: string
  startMs: number
  /** the span it runs under; null starts its own trace */
  parent: OpenSpan | null
  /** an API request's span; internal otherwise */
  kind?: 'server'
}

export interface LogRecord {
  atMs: number
  level: 'warn' | 'error'
  event: string
  /** the loop pass it happened in: the record joins that span's trace */
  span: OpenSpan | null
  attrs: Record<string, AttrValue>
}

/** Where the records go. Its calls only queue: they never throw, never wait and never touch the network. */
export interface TelemetrySink {
  open(start: SpanStart): OpenSpan
  log(log: LogRecord): void
}

/** A call inside a pass, held until the pass knows whether it is recorded. */
type Call = Omit<SpanStart, 'parent'> & SpanEnd

/** The attribute names a record may carry; any other is dropped. Ids, names, kinds, counts and durations only. */
const ATTRIBUTE_NAMES: ReadonlySet<string> = new Set([
  'loop',
  'problem',
  'issue',
  'ref',
  'port',
  'workflow',
  'program',
  'verb',
  'result',
  'error.kind',
  'error.type',
  'error.code',
  'exit.code',
  'duration.ms',
  'limit.ms',
  'answers.open',
  'wait.ms',
  'count',
  'chars',
  'http.method',
  'http.route',
  'http.status',
  'http.request.method',
  'http.response.status_code',
  'factory.caller',
  'factory.lead',
  'factory.client',
  'factory.page',
  'factory.bundle',
  'factory.thread',
  'factory.answer',
  'source',
  'site',
  'spool.ms',
  'spool.files',
  'follow.ms',
  'outbox.ms',
])

/** A string value is one word of safe characters: no space, so no sentence, title or message can pass. */
const WORD = /^[A-Za-z0-9_.:/-]{1,64}$/

/** A pass's routine calls, counted by program: `calls.git` holds how many ran, a number and nothing else. */
const ROUTINE_COUNT = /^calls\.[a-z0-9_-]{1,20}$/

/** The program name a routine call is counted under; any other name counts as `other`. */
const ROUTINE_PROGRAM = /^[a-z0-9_-]{1,20}$/

export function cleanAttrs(attrs: Attrs): Record<string, AttrValue> {
  const clean: Record<string, AttrValue> = {}
  for (const [name, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue
    if (ROUTINE_COUNT.test(name)) {
      if (typeof value === 'number' && Number.isFinite(value)) clean[name] = value
      continue
    }
    if (!ATTRIBUTE_NAMES.has(name)) continue
    if (typeof value === 'string' && !WORD.test(value)) continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    clean[name] = value
  }
  return clean
}

let sink: TelemetrySink | null = null

/** Installs the sink the whole process records to (null: off, the default); returns what puts the previous one back. */
export function installTelemetry(next: TelemetrySink | null): () => void {
  const previous = sink
  sink = next
  return () => {
    sink = previous
  }
}

export const telemetryOn = (): boolean => sink !== null

/** What one loop pass or request collects while it runs. */
interface Scope {
  span: OpenSpan | null
  loop: string
  /** the calls made inside it that are spans (failed, slow or agw), kept only if the pass is */
  buffer: Call[]
  /** the routine calls inside it, by program: counted on the pass span as `calls.<program>`, never a span */
  routine: Map<string, number>
  /** what the pass said of itself while it ran (`passAttrs`) */
  attrs: Attrs
  /** the pass did something: it called agw or changed an Issue */
  active: boolean
  /** the Issues it acted on, by id, with the events or calls on each; one `issue.act` span per Issue when the pass is recorded */
  issues: Map<string, number>
  /** the Issue events written in the pass: they have no call in `buffer`, so they add to the pass's `count` */
  events: number
  /** a call inside it failed */
  failed: boolean
}

const scopes = new AsyncLocalStorage<Scope>()

/** A named part of one request's work and when it ran: a child span of a slow request (`requestPart`). */
interface Part {
  name: string
  startMs: number
  endMs: number
}

/** How the shared reads of one request were answered: `computed` once any of them was. */
export type Answer = 'kept' | 'computed'

/** What one request collects while it runs. */
export interface RequestNotes {
  parts: Part[]
  answer?: Answer
}

const requests = new AsyncLocalStorage<RequestNotes>()

/** A request this slow keeps the spans of its parts, and only the parts that took this long. */
const SLOW_REQUEST_MS = 200
const PART_MIN_MS = 10

/** Begins collecting what the request in hand does; `recordRequest` is given what it returns. */
export function beginRequestParts(): RequestNotes {
  const notes: RequestNotes = { parts: [] }
  requests.enterWith(notes)
  return notes
}

/** A shared read says how it answered the request in hand. */
export function noteAnswer(answer: Answer): void {
  const notes = requests.getStore()
  if (notes && notes.answer !== 'computed') notes.answer = answer
}

/** Runs work no request waits for: it notes nothing on the one in hand, nor does anything it calls. */
export const outsideRequest = <T>(run: () => T): T => requests.exit(run)

/**
 * `run`, bound to the request in hand (or to none): work that waits its turn in a line is started by whoever frees the
 * place, and would note on that one's request.
 */
export function ofThisRequest<T>(run: () => T): () => T {
  const notes = requests.getStore()
  return () => (notes ? requests.run(notes, run) : requests.exit(run))
}

/** Times one part of a request's work: where a slow request's trace says its time went. Outside a request, `run` alone. */
export async function requestPart<T>(name: string, run: () => Promise<T>): Promise<T> {
  const parts = requests.getStore()?.parts
  if (!sink || !parts) return run()
  const times = startTimes()
  try {
    return await run()
  } finally {
    parts.push({ name, startMs: times.startMs, endMs: times.endMs() })
  }
}

/** The W3C traceparent of the pass in scope, for a child process to join its trace; null outside a pass or with telemetry off. */
function currentTraceparent(): string | null {
  return traceparentOf(scopes.getStore()?.span ?? null)
}

/** A span's W3C traceparent; null for no span, or one that cannot say. */
const traceparentOf = (span: OpenSpan | null): string | null => {
  if (!span) return null
  try {
    return span.traceparent()
  } catch {
    return null
  }
}

/** The most Issues one pass records an `issue.act` span for; the pass span's `count` keeps the true total. */
const MAX_ISSUE_SPANS = 100

/** A port call that takes this long or more is a span of its own inside a pass; a shorter, successful one is counted. 10 times the p95 of the routine programs (git, hc). */
const SLOW_CALL_MS = 1_000

const actOn = (scope: Scope, issue: string | null | undefined): void => {
  if (issue) scope.issues.set(issue, (scope.issues.get(issue) ?? 0) + 1)
}

/** A routine call inside a pass: counted by its program, not recorded. */
const countRoutine = (scope: Scope, call: { name: string; attrs?: Attrs }): void => {
  const named = call.attrs?.program
  const program = typeof named === 'string' ? named : call.name.slice(call.name.indexOf('.') + 1)
  const key = ROUTINE_PROGRAM.test(program) ? program : 'other'
  scope.routine.set(key, (scope.routine.get(key) ?? 0) + 1)
}

/**
 * The pass that changed state or asked a model says so: a pass that only looked at the world is dropped, not recorded. An Issue
 * event passes the Issue it acted on, so the recorded pass carries one `issue.act` span for it.
 */
export function markActive(issue?: string): void {
  const scope = scopes.getStore()
  if (!scope) return
  scope.active = true
  if (!issue) return
  scope.events++
  actOn(scope, issue)
}

/** Adds attributes to the span of the pass in scope. Nothing outside a pass, and they do not make a pass recorded. */
export function passAttrs(attrs: Attrs): void {
  const scope = scopes.getStore()
  if (scope) Object.assign(scope.attrs, attrs)
}

/** An error as attributes: its class name and its code, never its message. A database server error's code is its SQLSTATE. */
export function errorAttrs(error: unknown): Attrs {
  if (!(error instanceof Error)) return { 'error.type': typeof error }
  const { errno, code: own } = error as { errno?: unknown; code?: unknown }
  // Bun names every server error `ERR_POSTGRES_SERVER_ERROR` and puts the SQLSTATE in `errno` (elsewhere a number)
  const code = typeof errno === 'string' ? errno : own
  return { 'error.type': error.name, ...(typeof code === 'string' ? { 'error.code': code } : {}) }
}

/** The kind of a `PortError` (or anything that has one) as an attribute; its detail never. */
export function kindAttrs(error: unknown): Attrs {
  const kind = typeof error === 'object' && error !== null ? (error as { kind?: unknown }).kind : undefined
  return { 'error.kind': typeof kind === 'string' ? kind : null }
}

/** Writes a log record, tied to the loop pass it happens in. Never throws. */
export function logEvent(level: LogRecord['level'], event: string, attrs: Attrs = {}): void {
  if (!sink) return
  try {
    const scope = scopes.getStore()
    sink.log({
      atMs: Date.now(),
      level,
      event,
      span: scope?.span ?? null,
      attrs: cleanAttrs({ ...(scope ? { loop: scope.loop } : {}), ...attrs }),
    })
  } catch {
    // telemetry never reaches a pass
  }
}

let quiet = 0

/** Runs a synchronous local write that is already structured (or must not become a record): the console tap skips it. */
export function quietly<T>(run: () => T): T {
  quiet++
  try {
    return run()
  } finally {
    quiet--
  }
}

export const isQuiet = (): boolean => quiet > 0

/** A local line whose record is written on its own (`logEvent`): the console tap skips it, so it is not a second record. */
export function localLine(level: LogRecord['level'], line: string): void {
  quietly(() => (level === 'error' ? console.error(line) : console.warn(line)))
}

/** A line for the local log and a structured record for the same event: the words stay local, the record has none. */
export function reportLine(level: LogRecord['level'], line: string, event: string, attrs: Attrs = {}): void {
  logEvent(level, event, attrs)
  localLine(level, line)
}

/** Opens a span, or null: off, or a sink that failed (telemetry never reaches a pass). */
const open = (start: SpanStart): OpenSpan | null => {
  try {
    return sink?.open(start) ?? null
  } catch {
    return null
  }
}

const close = (span: OpenSpan | null, { endMs, failed, status, attrs }: SpanEnd): void => {
  try {
    span?.end({ endMs, failed, status, attrs })
  } catch {
    // telemetry never reaches a pass
  }
}

/**
 * When a call or a pass started and ended. The start is the wall clock, the end is the start plus the monotonic time since:
 * a wall clock stepped back inside a call (a VM set to its host's time) would shorten it, and a slow one would be lost.
 */
const startTimes = (): { startMs: number; endMs: () => number } => {
  const startMs = Date.now()
  const began = performance.now()
  return { startMs, endMs: () => startMs + Math.round(performance.now() - began) }
}

/** A span that is already over: opened and ended at once. */
const emit = (call: Call, parent: OpenSpan | null): OpenSpan | null => {
  const span = open({ name: call.name, kind: call.kind, startMs: call.startMs, parent })
  close(span, call)
  return span
}

/**
 * One loop pass. The calls inside it are spans when they failed, were slow or were agw calls, and are counted otherwise; at the
 * end the pass is recorded when it failed, a call in it failed, or it did something (`markActive`: it called agw or changed an
 * Issue), with its spans under it and its routine calls as `calls.<program>`. A pass that looked and found nothing records
 * nothing, so the volume follows what happened, not the tick. A failed pass writes one error log and is the one error span; a
 * pass that only holds a failed call is recorded but not marked failed.
 */
export async function tracePass<E = PortError>(
  loop: string,
  run: () => Promise<Result<unknown, E>>,
): Promise<Result<unknown, E>> {
  if (!sink) return run()
  const times = startTimes()
  const { startMs } = times
  const span = open({ name: `loop.${loop}`, startMs, parent: null })
  const scope: Scope = {
    span,
    loop,
    buffer: [],
    routine: new Map(),
    attrs: {},
    active: false,
    issues: new Map(),
    events: 0,
    failed: false,
  }
  let outcome: Attrs = { result: 'ok' }
  let failed = false
  try {
    const result = await scopes.run(scope, run)
    if (!result.ok) {
      failed = true
      const kind = (result.error as { kind?: unknown } | null)?.kind
      const named = typeof kind === 'string' ? kind : 'failed'
      outcome = {
        result: named,
        'error.kind': typeof kind === 'string' ? kind : null,
        'error.type': named,
      }
    }
    return result
  } catch (error) {
    // a pass the server's stop ended did not fail
    if (error instanceof PassStopped) outcome = { result: 'stopped' }
    else {
      failed = true
      outcome = { result: 'crashed', ...errorAttrs(error) }
    }
    throw error
  } finally {
    const endMs = times.endMs()
    if (failed) scopes.run(scope, () => logEvent('error', 'loop.pass_failed', outcome))
    if (failed || scope.failed || scope.active) {
      const routine = [...scope.routine]
      const routineCount = routine.reduce((sum, [, n]) => sum + n, 0)
      close(span, {
        endMs,
        failed,
        attrs: cleanAttrs({
          ...scope.attrs,
          loop,
          ...outcome,
          count: scope.buffer.length + routineCount + scope.events,
          'duration.ms': endMs - startMs,
          ...Object.fromEntries(routine.map(([program, n]) => [`calls.${program}`, n])),
        }),
      })
      for (const call of scope.buffer) emit(call, span)
      // zero length: an issue.act has the pass's end, so grouping by its Issue needs no duration
      for (const [issue, count] of [...scope.issues].slice(0, MAX_ISSUE_SPANS))
        emit(
          { name: 'issue.act', startMs: endMs, endMs, failed: false, attrs: cleanAttrs({ loop, issue, count }) },
          span,
        )
    }
  }
}

/** How a port call ended: the Result kind it is recorded under, whether that is a failure, and whether it counts as work done. */
export interface Judged {
  result: string
  failed: boolean
  /** an agw call: a model ran, so the pass it is in did something */
  work?: boolean
  /** more attributes of the span (an exit code) */
  attrs?: Attrs
}

/**
 * One port call (`agw`, `process`): a span with its duration and Result kind. Inside a pass it is a span under the pass when it
 * failed, was work or took SLOW_CALL_MS or more, and counted on the pass otherwise; outside one it is recorded only when it failed
 * or was work. A call with `always` (a model run) is recorded outside a pass whatever its
 * outcome, and its span opens before it runs: `run` is given that span's traceparent, so the child it starts joins the span's
 * trace. Inside a pass `run` is given the pass span's. A failed call writes one log at its failure level (error, or warn for a
 * failure the caller expects) with the port, what it was, the Result kind, the loop and the Issue when known, and no text.
 * The span of an expected failure is not in error: its status stays unset. A throw is a failed call of kind `threw` and goes on.
 */
export async function tracePort<T>(
  call: { name: string; port: string; attrs?: Attrs; failureLevel?: 'warn' | 'error'; always?: boolean },
  run: (traceparent: string | null) => Promise<T>,
  judge: (value: T) => Judged,
): Promise<T> {
  if (!sink) return run(null)
  const scope = scopes.getStore()
  const times = startTimes()
  const { startMs } = times
  const own = scope || !call.always ? null : open({ name: call.name, startMs, parent: null })
  const traceparent = scope ? currentTraceparent() : traceparentOf(own)
  let judged: Judged = { result: 'unknown', failed: false }
  let thrown: Attrs = {}
  try {
    const value = await run(traceparent)
    judged = judge(value)
    return value
  } catch (error) {
    judged = { result: 'threw', failed: true }
    thrown = errorAttrs(error)
    throw error
  } finally {
    const endMs = times.endMs()
    const { result, failed, work } = judged
    const attrs: Attrs = {
      port: call.port,
      ...call.attrs,
      ...judged.attrs,
      result,
      'error.kind': failed ? result : null,
      'error.type': failed ? result : null,
      ...thrown,
      'duration.ms': endMs - startMs,
    }
    if (failed)
      logEvent(call.failureLevel ?? 'error', 'port.failed', {
        port: call.port,
        ...call.attrs,
        'error.kind': result,
        ...thrown,
      })
    const span: Call = {
      name: call.name,
      startMs,
      endMs,
      failed,
      ...(failed && call.failureLevel === 'warn' ? { status: 'unset' as const } : {}),
      attrs: cleanAttrs({ ...(scope ? { loop: scope.loop } : {}), ...attrs }),
    }
    if (scope) {
      if (failed) scope.failed = true
      if (work) {
        scope.active = true
        actOn(scope, typeof call.attrs?.issue === 'string' ? call.attrs.issue : null)
      }
      if (failed || work || endMs - startMs >= SLOW_CALL_MS) scope.buffer.push(span)
      else countRoutine(scope, call)
    } else if (own) close(own, span)
    else if (failed || work) emit(span, null)
  }
}

/** The kind a Result is recorded under: `ok`, or the PortError's kind. */
export const judgeResult = (result: Result<unknown, PortError>): Judged =>
  result.ok ? { result: 'ok', failed: false } : { result: result.error.kind, failed: true }

/**
 * One API request: a server span named by method and route pattern (the method alone for no route), never the path. Only a
 * 5xx is in error, with what the handler threw as `error.type`, else the status; any other answer leaves the status unset.
 */
export function recordRequest(request: {
  method: string
  route: string | null
  status: number
  startMs: number
  errorType?: string
  /** the caller class of the token (`owner`, `agent`, ...), never a name: which kind of client a route's traffic is */
  caller?: string | null
  /** the terminal key of the lead that made it (`lead-<issue>-<attempt>`), from its own token */
  lead?: string | null
  /** who the request says asked, each value from the contract's list (`request-client.ts`) */
  asked?: { client?: string | undefined; page?: string | undefined; bundle?: string | undefined }
  /** the chat of a `/v1/threads/<n>` path */
  thread?: number | undefined
  /** what `beginRequestParts` collected */
  notes?: RequestNotes | undefined
}): void {
  if (!sink) return
  const { method, route, status, startMs, errorType, caller, lead, asked, thread, notes } = request
  const endMs = Date.now()
  const failed = status >= 500
  const span = emit(
    {
      name: route ? `${method} ${route}` : method,
      kind: 'server',
      startMs,
      endMs,
      failed,
      ...(failed ? {} : { status: 'unset' as const }),
      attrs: cleanAttrs({
        'http.request.method': method,
        'http.route': route,
        'http.response.status_code': status,
        'duration.ms': endMs - startMs,
        'error.type': failed ? (errorType ?? String(status)) : null,
        'factory.caller': caller,
        'factory.lead': lead,
        'factory.client': asked?.client,
        'factory.page': asked?.page,
        'factory.bundle': asked?.bundle,
        'factory.thread': thread,
        'factory.answer': notes?.answer,
      }),
    },
    null,
  )
  if (endMs - startMs < SLOW_REQUEST_MS) return
  for (const part of notes?.parts ?? [])
    if (part.endMs - part.startMs >= PART_MIN_MS) emit({ ...part, failed: false, status: 'unset', attrs: {} }, span)
}
