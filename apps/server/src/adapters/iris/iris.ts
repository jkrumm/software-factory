import * as z from 'zod'
import type { Question } from '../../domains/checkpoints/ask.ts'
import type { IrisAsk, PinBody, PinPort, QuestionPort } from '../../domains/checkpoints/ports.ts'
import { parseEnv } from '../../kernel/env.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { reportLine } from '../../kernel/telemetry.ts'

/** Longest one plain call may take: an HTTP request, not an agent run. */
export const CALL_TIMEOUT_MS = 10_000
/** The ask's name on the card: the sender, as the owner reads it. */
const FROM = 'factory'

const Env = z.object({
  /** Iris, where the owner's questions are put to him on his phone; unset (with IRIS_TOKEN), a question reaches him by ntfy only */
  FACTORY_IRIS_URL: z.string().optional(),
  /** the bearer token of the factory's Iris caller (letters, digits, - and _; 32 characters or more) */
  IRIS_TOKEN: z.string().optional(),
})

export interface IrisLine {
  url: string
  token: string
}

/** Iris's address and token from the environment; null while either is unset (one warning when only one is). */
export function loadIris(env: Record<string, string | undefined>): IrisLine | null {
  const e = parseEnv(Env, env)
  const url = e.FACTORY_IRIS_URL?.trim().replace(/\/+$/, '') || null
  const token = e.IRIS_TOKEN?.trim() || null
  if (url === null && token === null) return null
  if (url === null || token === null) {
    // a half-set pair is off, said once at boot: an unresolved optional token must never stop the server
    reportLine(
      'warn',
      `iris is off: ${url === null ? 'FACTORY_IRIS_URL' : 'IRIS_TOKEN'} is not set`,
      'iris.half_set',
      {},
    )
    return null
  }
  return { url, token }
}

const AskReply = z.object({
  state: z.enum(['open', 'answered', 'lapsed', 'withdrawn']),
  answer: z.object({ option: z.string().nullable(), text: z.string().nullable() }).nullable(),
})
const Created = z.object({ id: z.string() })
const Uploaded = z.object({ ref: z.string() })

const toBody = (question: Question) => ({
  key: question.key,
  from: FROM,
  question: question.question,
  context: question.context,
  ...(question.options.length > 0 && { options: question.options }),
  text: question.text,
  ...(question.fallback && {
    fallback: { option: question.fallback.option, at: question.fallback.at.toISOString() },
  }),
  url: question.url,
})

/** The formats Iris takes as a picture, and its size limit (Iris's docs/integrations.md, "Send a picture"). */
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const PICTURE_BYTES = 10 * 1024 * 1024

/** A picture at its link as raw bytes with its type. A link that does not load, a type Iris does not take or a file over 10 MB is `refused`; the link never enters an error. */
async function fetchPicture(
  link: string,
  timeoutMs: number,
): Promise<Result<{ bytes: ArrayBuffer; type: string }, PortError>> {
  try {
    const response = await fetch(link, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return err(portError('refused', `picture answered ${response.status}`))
    const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (!PICTURE_TYPES.includes(type)) return err(portError('refused', 'picture is not a PNG, JPEG or WebP'))
    const bytes = await response.arrayBuffer()
    if (bytes.byteLength > PICTURE_BYTES) return err(portError('refused', 'picture is over 10 MB'))
    return ok({ bytes, type })
  } catch {
    return err(portError('refused', 'picture could not be fetched'))
  }
}

/** The HTTP caller of one Iris line: a bearer call with a timeout; the token never appears in its errors. */
export function irisCalls(line: IrisLine, timeoutMs: number) {
  const call = async (
    method: string,
    path: string,
    options: { body?: unknown; raw?: { bytes: ArrayBuffer; type: string }; waitMs?: number } = {},
  ): Promise<Result<{ status: number; json: unknown }, PortError>> => {
    try {
      const response = await fetch(`${line.url}/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${line.token}`,
          ...(options.raw && { 'content-type': options.raw.type }),
          ...(options.raw === undefined && options.body !== undefined && { 'content-type': 'application/json' }),
        },
        ...(options.raw && { body: options.raw.bytes }),
        ...(options.raw === undefined && options.body !== undefined && { body: JSON.stringify(options.body) }),
        signal: AbortSignal.timeout(timeoutMs + (options.waitMs ?? 0)),
      })
      const json: unknown = await response.json().catch(() => null)
      return ok({ status: response.status, json })
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return err(portError('timeout', `iris ${method} ${path.split('?')[0] ?? path} timed out`))
      }
      const reason = error instanceof Error ? error.message : String(error)
      return err(portError('gone', `iris ${method} failed: ${reason.replaceAll(line.token, '[redacted]')}`))
    }
  }

  const failure = (status: number, json: unknown): PortError => {
    const message =
      typeof json === 'object' && json !== null && 'message' in json && typeof json.message === 'string'
        ? `: ${json.message.slice(0, 200)}`
        : ''
    // a wrong token, a rate limit or a slow line passes: only a question Iris will not take is refused
    return portError(
      status >= 500 || [401, 403, 408, 429].includes(status) ? 'gone' : 'refused',
      `iris answered ${status}${message}`,
    )
  }

  return { call, failure }
}

/**
 * The phone's side of the owner's line: Iris's asks over HTTP with a bearer token. Iris never calls back; the factory
 * posts, then long-polls. The token never appears in an error. A 4xx is `refused` (the question is wrong or the token is
 * not taken: the page goes by ntfy at once); a 5xx, a refused connection and a silent line are `gone` and `timeout`.
 */
export function irisPort(line: IrisLine, timeoutMs = CALL_TIMEOUT_MS): QuestionPort {
  const { call, failure } = irisCalls(line, timeoutMs)

  return {
    async place(question) {
      const sent = await call('POST', '/asks', { body: toBody(question) })
      if (!sent.ok) return sent
      if (sent.value.status !== 200 && sent.value.status !== 201)
        return err(failure(sent.value.status, sent.value.json))
      const created = Created.safeParse(sent.value.json)
      return created.success
        ? ok({ id: created.data.id })
        : err(portError('unreadable', 'iris answered an ask with no id'))
    },

    async read(id, waitSeconds) {
      const waitMs = Math.max(0, waitSeconds) * 1000
      const sent = await call('GET', `/asks/${encodeURIComponent(id)}?wait=${Math.max(0, Math.floor(waitSeconds))}`, {
        waitMs,
      })
      if (!sent.ok) return sent
      // an ask Iris no longer holds (deleted after 30 days, or a reset server) is closed for good
      if (sent.value.status === 404) return ok<IrisAsk>({ state: 'withdrawn', answer: null })
      if (sent.value.status !== 200) return err(failure(sent.value.status, sent.value.json))
      const reply = AskReply.safeParse(sent.value.json)
      return reply.success ? ok(reply.data) : err(portError('unreadable', 'iris answered an ask in no known shape'))
    },

    async upload(link) {
      const picture = await fetchPicture(link, timeoutMs)
      if (!picture.ok) return picture
      const sent = await call('POST', '/uploads', { raw: picture.value })
      if (!sent.ok) return sent
      if (sent.value.status !== 200 && sent.value.status !== 201)
        return err(failure(sent.value.status, sent.value.json))
      const uploaded = Uploaded.safeParse(sent.value.json)
      return uploaded.success
        ? ok({ ref: uploaded.data.ref })
        : err(portError('unreadable', 'iris answered an upload with no ref'))
    },

    async withdraw(id) {
      const sent = await call('DELETE', `/asks/${encodeURIComponent(id)}`)
      if (!sent.ok) return sent
      // 404: gone already; 409: answered or lapsed meanwhile, so the ask stays open and the next read says which
      if ([200, 404, 409].includes(sent.value.status)) return ok({ answered: sent.value.status === 409 })
      return err(failure(sent.value.status, sent.value.json))
    },

    async report(id, outcome) {
      const sent = await call('POST', `/asks/${encodeURIComponent(id)}/outcome`, {
        body: { text: outcome.text, tone: outcome.tone },
      })
      if (!sent.ok) return sent
      if (sent.value.status === 200 || sent.value.status === 404) return ok(undefined)
      return err(failure(sent.value.status, sent.value.json))
    },
  }
}

/**
 * The phone's pins: a card under a key, replaced whole by each PUT (`PUT /v1/pins/:key`). A 4xx is `refused`, a 5xx, a
 * refused connection or a silent line are `gone` and `timeout`, as for the asks.
 */
export function irisPinPort(line: IrisLine, timeoutMs = CALL_TIMEOUT_MS): PinPort {
  const { call, failure } = irisCalls(line, timeoutMs)
  return {
    async put(key, pin: PinBody) {
      const sent = await call('PUT', `/pins/${encodeURIComponent(key)}`, { body: pin })
      if (!sent.ok) return sent
      if (sent.value.status === 200 || sent.value.status === 201) return ok(undefined)
      return err(failure(sent.value.status, sent.value.json))
    },
  }
}
