import { MarkAnswers, MarkHolderView, MarkSubmitAnswer, MarkView, whenWords } from '@software-factory/contract'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import * as z from 'zod'
import { authHint, type Credential, credentialOf } from './credentials.ts'
import { endpointFetch, endpointOf } from './endpoint.ts'
import { EXIT, usage } from './exit.ts'
import { type Io } from './operation.ts'
import { type Format, render } from './output.ts'

/**
 * The marks path walked over HTTP with a probe mark, one line per step (plan marks D15). The toolbar falls back to local
 * storage on any failure, so a broken path looks like a quiet page: this says which step broke.
 */
const STEPS = ['session', 'annotation', 'submit', 'no-issue', 'reply', 'event', 'answers', 'holder'] as const
type DoctorStep = (typeof STEPS)[number]

interface DoctorResult {
  step: DoctorStep
  state: 'ok' | 'fail' | 'skipped'
  /** what was seen, or why it failed; empty when skipped */
  detail: string
}

export interface DoctorContext {
  repo: string
  /** the marks listener's origin */
  marks: string
  /** the API's origin */
  api: string
  /** the bearer of the two API calls; the marks listener takes none */
  credential: () => Promise<Credential>
  fetch: (url: string, init: RequestInit) => Promise<Response>
  now: () => Date
  /** resolves after `ms`, rejects once `signal` aborts: the deadline of the event step */
  sleep: (ms: number, signal: AbortSignal) => Promise<unknown>
}

/** A fixed loopback path no dev server serves: the probe's marks stay under it, closed. */
const PROBE_PATH = '/factory-mark-probe'
const PROBE_URL = `http://127.0.0.1${PROBE_PATH}`
const DEFAULT_REPO = 'software-factory'
const DEFAULT_MARKS_PORT = '7796'
const CALL_TIMEOUT_MS = 10_000
const EVENT_TIMEOUT_MS = 10_000
const ANSWER = { disposition: 'applied', note: 'probe' } as const

const Id = z.object({ id: z.string() })

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** One call, its body parsed by `schema`; a failure names the call. */
export async function call<T extends z.ZodType>(
  context: Pick<DoctorContext, 'fetch'>,
  schema: T,
  url: string,
  options: { body?: unknown; token?: Credential } = {},
): Promise<z.infer<T>> {
  const { body, token } = options
  const method = body === undefined ? 'GET' : 'POST'
  const what = `${method} ${new URL(url).pathname}`
  const response = await context
    .fetch(url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token?.token ? { authorization: `Bearer ${token.token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
    .catch((error: unknown) => {
      throw new Error(`${what}: ${message(error)}`)
    })
  const text = await response.text()
  if (!response.ok) {
    const hint = response.status === 401 && token ? ` (${authHint(token.failure)})` : ''
    throw new Error(`${what} answered ${response.status}: ${text.replace(/\s+/g, ' ').slice(0, 200)}${hint}`)
  }
  let sent: unknown
  try {
    sent = JSON.parse(text)
  } catch {
    throw new Error(`${what} answered no JSON`)
  }
  const parsed = schema.safeParse(sent)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw new Error(
      `${what} answered another shape: ${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'unparseable'}`,
    )
  }
  return parsed.data
}

/** The session's event stream, opened before the reply so its frame cannot be missed. */
async function openEvents(context: DoctorContext, url: string, stream: AbortController) {
  const late = setTimeout(() => stream.abort(new Error(`no answer in ${CALL_TIMEOUT_MS / 1000} s`)), CALL_TIMEOUT_MS)
  try {
    const response = await context.fetch(url, { headers: { accept: 'text/event-stream' }, signal: stream.signal })
    if (!response.ok || !response.body) throw new Error(`answered ${response.status}`)
    return response.body.getReader()
  } catch (error) {
    throw new Error(`GET ${new URL(url).pathname}: ${message(error)}`, { cause: error })
  } finally {
    clearTimeout(late)
  }
}

const Frame = z.object({ payload: z.object({ id: z.string(), status: z.string() }) })

/** Whether this block of the stream says the page was told the mark is resolved. */
function resolves(block: string, id: string): boolean {
  const lines = block.split('\n')
  if (!lines.includes('event: annotation.updated')) return false
  const data = lines.find((line) => line.startsWith('data: '))
  if (!data) return false
  const frame = Frame.safeParse(JSON.parse(data.slice('data: '.length)))
  return frame.success && frame.data.payload.id === id && frame.data.payload.status === 'resolved'
}

async function awaitResolved(
  context: DoctorContext,
  reader: Awaited<ReturnType<typeof openEvents>>,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const deadline = context.sleep(EVENT_TIMEOUT_MS, signal).then(() => null)
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const chunk = await Promise.race([reader.read(), deadline])
    if (chunk === null) {
      throw new Error(
        `no annotation.updated frame with status resolved for ${id} within ${EVENT_TIMEOUT_MS / 1000} s of the reply`,
      )
    }
    if (chunk.done) throw new Error('the event stream ended before the frame')
    buffer += decoder.decode(chunk.value, { stream: true })
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop() ?? ''
    if (blocks.some((block) => resolves(block, id))) return
  }
}

/** The eight steps in order; a failed one stops the run and the ones after it are skipped. */
async function doctorMarks(context: DoctorContext): Promise<DoctorResult[]> {
  const listener = `${context.marks}/marks/r/${encodeURIComponent(context.repo)}`
  const stream = new AbortController()
  const at = context.now()
  const annotation = {
    id: `probe-${at.getTime()}`,
    comment: `[probe] ${at.toISOString()}`,
    element: 'div',
    elementPath: 'body > div',
    timestamp: at.getTime(),
    x: 0,
    y: 0,
    boundingBox: { x: 0, y: 0, width: 1, height: 1 },
    url: PROBE_URL,
  }
  let session = ''
  let mark = ''
  let events: Awaited<ReturnType<typeof openEvents>> | Error = new Error('the event stream was never opened')

  const work: Record<DoctorStep, () => Promise<string>> = {
    session: async () => {
      const open = () => call(context, Id, `${listener}/sessions`, { body: { url: PROBE_URL } })
      const first = await open()
      const second = await open()
      if (second.id !== first.id) throw new Error(`the same page opened twice: ${first.id}, then ${second.id}`)
      session = first.id
      return session
    },
    annotation: async () => {
      const add = () =>
        call(context, Id, `${listener}/sessions/${encodeURIComponent(session)}/annotations`, { body: annotation })
      const first = await add()
      const second = await add()
      if (!/^mark_[1-9][0-9]*$/.test(first.id)) throw new Error(`no server id: ${first.id}`)
      if (second.id !== first.id) throw new Error(`the same annotation stored twice: ${first.id}, then ${second.id}`)
      mark = first.id
      return mark
    },
    submit: async () => {
      const sent = await call(context, MarkSubmitAnswer, `${listener}/submit`, {
        body: {
          url: PROBE_URL,
          output: annotation.comment,
          annotations: [annotation],
          viewport: { width: 1280, height: 800, dpr: 1 },
          userAgent: 'factory mark doctor',
        },
      })
      return `${sent.batch ?? 'no batch'}, routed ${sent.routed}`
    },
    'no-issue': async () => {
      const read = await call(context, MarkView, `${context.api}/v1/marks/${mark}`, {
        token: await context.credential(),
      })
      if (read.state !== 'sent' || read.issue !== null || read.holder !== null) {
        throw new Error(
          `${mark} is ${read.state}, Issue ${read.issue ?? 'none'}, holder ${read.holder ?? 'none'}: expected sent with neither`,
        )
      }
      return 'sent, no Issue, no holder'
    },
    reply: async () => {
      // its failure is the event step's to report
      events = await openEvents(context, `${listener}/sessions/${encodeURIComponent(session)}/events`, stream).catch(
        (error: unknown) => new Error(message(error)),
      )
      await call(context, MarkView, `${context.api}/v1/marks/${mark}/reply`, {
        body: ANSWER,
        token: await context.credential(),
      })
      return ANSWER.disposition
    },
    event: async () => {
      if (events instanceof Error) throw events
      await awaitResolved(context, events, mark, stream.signal)
      return 'annotation.updated resolved'
    },
    answers: async () => {
      const url = `${listener}/answers?path=${encodeURIComponent(PROBE_PATH)}`
      const { answers } = await call(context, MarkAnswers, url)
      const answer = answers.find((each) => each.id === mark)
      if (!answer) throw new Error(`${mark} is not listed under ${PROBE_PATH}`)
      if (answer.disposition !== ANSWER.disposition || answer.note !== ANSWER.note) {
        throw new Error(`${mark} is listed as ${answer.disposition ?? 'unanswered'}, note "${answer.note ?? ''}"`)
      }
      return `${mark} ${ANSWER.disposition}`
    },
    // a probe mark is never typed to a holder, so the way to it is asked for
    holder: async () => {
      const url = `${context.api}/v1/marks/holds?repo=${encodeURIComponent(context.repo)}`
      const { hold, unreachable } = await call(context, MarkHolderView, url, { token: await context.credential() })
      if (hold === null) return 'no live hold: a Send files an Issue'
      if (unreachable !== null) throw new Error(`a hold is live but a Send files an Issue: ${unreachable}`)
      return `${hold.terminal} hears a note, held until ${whenWords(hold.expiresAt)}`
    },
  }

  const results: DoctorResult[] = []
  let failed = false
  for (const step of STEPS) {
    if (failed) {
      results.push({ step, state: 'skipped', detail: '' })
      continue
    }
    try {
      results.push({ step, state: 'ok', detail: await work[step]() })
    } catch (error) {
      failed = true
      results.push({ step, state: 'fail', detail: message(error) })
    }
  }
  stream.abort()
  return results
}

const WORDS: Record<DoctorResult['state'], string> = { ok: 'ok', fail: 'FAIL', skipped: 'skipped' }

/** The line as printed: `<step>: ok <detail>`, `<step>: FAIL <why>` or `<step>: skipped`. */
const doctorLine = ({ step, state, detail }: DoctorResult): string =>
  `${step}: ${WORDS[state]}${detail ? ` ${detail}` : ''}`

const USAGE = 'usage: mark doctor [--repo <name>] [--format json|plain]'

export function parseMarkDoctor(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { repo: { type: 'string' }, format: { type: 'string' } },
    allowPositionals: false,
    strict: true,
  })
}

/** `factory mark doctor`: eight lines, exit 0 when every step is ok, 1 when one failed, 2 on a usage error. */
export async function markDoctorVerb(
  argv: readonly string[],
  io: Io,
  injected: Partial<Pick<DoctorContext, 'fetch' | 'now' | 'sleep'>> = {},
): Promise<number> {
  let parsed: ReturnType<typeof parseMarkDoctor>
  try {
    parsed = parseMarkDoctor(argv)
  } catch (error) {
    throw usage(`mark doctor: ${message(error)}`, USAGE)
  }
  const { repo = DEFAULT_REPO, format = 'plain' } = parsed.values
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  let credential: Promise<Credential> | undefined
  const results = await doctorMarks({
    repo,
    marks: `http://127.0.0.1:${io.env.FACTORY_MARKS_PORT || DEFAULT_MARKS_PORT}`,
    api: endpointOf(io.env).base.replace(/\/+$/, ''),
    credential: () => (credential ??= credentialOf(io.env)),
    fetch: endpointFetch(endpointOf(io.env)),
    now: () => new Date(),
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
    ...injected,
  })
  io.out(render(format satisfies Format, { steps: results }, results.map(doctorLine).join('\n')))
  return results.every((result) => result.state === 'ok') ? EXIT.ok : EXIT.general
}
