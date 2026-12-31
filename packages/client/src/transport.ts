/** What one call to the server came back with, before any schema has looked at it. */
export type Answer =
  | { reached: true; status: number; json: unknown; text: string; header?: string }
  /**
   * `nothingSent`: the connection was refused, so no byte of the request reached any server and a retry cannot run it
   * twice. `timedOutMs`: no answer came within this deadline.
   */
  | { reached: false; reason: string; nothingSent: boolean; timedOutMs?: number }

export interface Call {
  /** the server's base URL, e.g. `http://127.0.0.1:7793` */
  base: string
  method: string
  /** the unix socket the request goes over, instead of TCP to the host of `base` */
  unix?: string
  /** the path with its parameters filled in */
  path: string
  query?: Record<string, string>
  /** a response header to hand back, as `header` of an answer that has it */
  readHeader?: string
  /** sent as JSON */
  body?: unknown
  /** more request headers */
  headers?: Record<string, string>
  /** sent as `Authorization: Bearer <token>`; none, nothing is sent and the server answers 401 */
  token?: string
  timeoutMs?: number
  /**
   * Whether `sendPatient` may ask a write again that may already have been applied: only when the server replays a repeat.
   * Absent, a body that carries a `call` or a `key` says so. A read is always asked again.
   */
  replayable?: boolean
}

const TIMEOUT_MS = 10_000

/** `sendPatient` waits this long for a read: a computed one takes seconds on a loaded host, and one given up and asked again costs the server twice. */
const READ_TIMEOUT_MS = 30_000

/** How often a call that ran into its deadline is asked again: the server may still be at it, so more copies only add to the pile. */
const TIMEOUT_RETRIES = 1

/**
 * Bun's fetch reports a closed port as `code: 'ConnectionRefused'` (Node's as `ECONNREFUSED`, possibly on `cause`), a
 * socket that closed after it was connected as `ECONNRESET` (a reset and a close without an answer look the same, and
 * either may come after the request was read), a deadline as a `TimeoutError`. Only the refused connection proves that
 * nothing was sent. Over a unix socket a stale socket file is refused too, and a missing one is `ENOENT` (a path that is
 * no socket `ENOTSOCK`): neither connected.
 */
function refused(error: unknown, unix: boolean): boolean {
  const code = (value: unknown): unknown => (value as { code?: unknown } | null)?.code
  return [code(error), code((error as { cause?: unknown } | null)?.cause)].some(
    (c) => c === 'ConnectionRefused' || c === 'ECONNREFUSED' || (unix && (c === 'ENOENT' || c === 'ENOTSOCK')),
  )
}

/**
 * The CLI's transport: one HTTP call, JSON decoded when it is JSON. It never throws for the network or the status;
 * the caller decides what each answer means (the CLI maps them to its exit codes).
 */
export async function send(call: Call): Promise<Answer> {
  const url = new URL(`${call.base.replace(/\/+$/, '')}${call.path}`)
  for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value)
  const hasBody = call.body !== undefined
  const timeoutMs = call.timeoutMs ?? TIMEOUT_MS
  let response: Response
  let text: string
  try {
    response = await fetch(url, {
      method: call.method,
      headers: {
        ...call.headers,
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
        ...(call.token ? { authorization: `Bearer ${call.token}` } : {}),
      },
      body: hasBody ? JSON.stringify(call.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      ...(call.unix ? { unix: call.unix } : {}),
    })
    text = await response.text()
  } catch (error) {
    return {
      reached: false,
      reason: error instanceof Error ? error.message : String(error),
      nothingSent: refused(error, call.unix !== undefined),
      ...((error as { name?: unknown } | null)?.name === 'TimeoutError' ? { timedOutMs: timeoutMs } : {}),
    }
  }
  let json: unknown = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    // Not JSON: the caller's schema refuses it and the text says what came instead.
  }
  const header = call.readHeader === undefined ? null : response.headers.get(call.readHeader)
  return { reached: true, status: response.status, json, text, ...(header === null ? {} : { header }) }
}

/** Why a call is being asked again: nothing listened, no answer in time, or the connection ended without one. */
export type WaitCause = { kind: 'refused' } | { kind: 'timeout'; afterMs: number } | { kind: 'closed' }

/** Waits out a restart: how long, and how the waiting shows. Every function and the clock can be replaced by a test. */
export interface Patience {
  /** how long a call keeps trying, in ms from its first attempt; asked again before every wait, so it can grow (a deploy began) */
  limitMs: () => number
  /** called before the first wait, and again before a wait whose cause differs from the last one's */
  onWait?: (cause: WaitCause) => void
  /** the pause before the second attempt and its cap: it doubles in between */
  backoff?: { firstMs: number; maxMs: number }
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export const BACKOFF = { firstMs: 500, maxMs: 5_000 }

/**
 * `fetch` for an answer read as a stream, asked again only while the connection is refused: nothing was sent, so no
 * method can run twice. Every other failure throws at once.
 */
export async function fetchPatient(
  url: string,
  init: RequestInit & { unix?: string },
  patience: Patience,
): Promise<Response> {
  const waiting = waits(patience)
  for (;;) {
    try {
      return await fetch(url, init)
    } catch (error) {
      if (!refused(error, init.unix !== undefined) || waiting.spent()) throw error
    }
    await waiting.wait({ kind: 'refused' })
  }
}

/** The one wait for a server that is away: its limit, its doubling pause, and a line each time the cause changes. */
function waits(patience: Patience) {
  const now = patience.now ?? Date.now
  const sleep = patience.sleep ?? pauseFor
  const backoff = patience.backoff ?? BACKOFF
  const started = now()
  let pause = backoff.firstMs
  let waited: WaitCause['kind'] | undefined
  return {
    /** whether the next pause would pass the limit, asked anew each time */
    spent: () => now() - started + pause > patience.limitMs(),
    async wait(cause: WaitCause): Promise<void> {
      if (cause.kind !== waited) patience.onWait?.(cause)
      waited = cause.kind
      await sleep(pause)
      pause = Math.min(pause * 2, backoff.maxMs)
    },
  }
}

/** How often and how soon a `version_conflict` is asked again: another writer won one race, rarely a second. */
const CONFLICT_RETRIES = 3
const CONFLICT_PAUSE_MS = 100

function versionConflict(answer: Answer): boolean {
  if (!answer.reached || answer.status !== 409) return false
  return (answer.json as { code?: unknown } | null)?.code === 'version_conflict'
}

const pauseFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const READS: ReadonlySet<string> = new Set(['GET', 'HEAD'])

/** A body that names its own write: the server records a repeat of the same `call` or `key` once. */
function named(body: unknown): boolean {
  const fields = body as { call?: unknown; key?: unknown } | null | undefined
  return [fields?.call, fields?.key].some((value) => typeof value === 'string' && value !== '')
}

function waitCauseOf(answer: Answer & { reached: false }): WaitCause {
  if (answer.nothingSent) return { kind: 'refused' }
  return answer.timedOutMs === undefined ? { kind: 'closed' } : { kind: 'timeout', afterMs: answer.timedOutMs }
}

/**
 * `send`, retried while the server is away. A refused connection is retried for every method (nothing reached the
 * server); any other failure to reach it, a timeout included, only for a read and a replayable write (`replayable`),
 * because a write may have been applied before the answer was lost. A read that timed out is asked again once
 * (`TIMEOUT_RETRIES`), not for the whole limit. The last answer comes back once the limit is spent. A server that answered is never
 * retried, but for one answer: a `version_conflict`, the Issue moving between the server's read and its write. The
 * server rolled that call back and says "try again", so it is asked again a few times, shortly after.
 */
export async function sendPatient(call: Call, patience: Patience): Promise<Answer> {
  const sleep = patience.sleep ?? pauseFor
  const waiting = waits(patience)
  const read = READS.has(call.method.toUpperCase())
  const replayable = read || (call.replayable ?? named(call.body))
  const timed = read ? { ...call, timeoutMs: call.timeoutMs ?? READ_TIMEOUT_MS } : call
  let conflicts = 0
  let timeouts = 0
  for (;;) {
    const answer = await send(timed)
    if (versionConflict(answer) && conflicts < CONFLICT_RETRIES) {
      conflicts++
      await sleep(CONFLICT_PAUSE_MS * conflicts)
      continue
    }
    if (answer.reached) return answer
    const retriable = answer.nothingSent || replayable
    if (!retriable || waiting.spent()) return answer
    const cause = waitCauseOf(answer)
    if (read && cause.kind === 'timeout' && ++timeouts > TIMEOUT_RETRIES) return answer
    await waiting.wait(cause)
  }
}
