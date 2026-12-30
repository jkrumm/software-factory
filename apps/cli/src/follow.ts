import { parseArgs } from 'node:util'
import { type SseEvent, StreamError, streamEvents } from '@software-factory/client'
import { ErrorBody, ReadChange, ReadIssueDetail, StreamHello } from '@software-factory/contract'
import { issueIdOf } from './body-schema.ts'
import { EXIT, FactoryError, kindForStatus, usage } from './exit.ts'
import { authHint, credentialOf } from './credentials.ts'
import { endpointName, endpointOf } from './endpoint.ts'
import { OPERATIONS } from './generated/operations.ts'
import { type Io, runOperation } from './operation.ts'
import type { Format } from './output.ts'

const BIN = 'factory'
const USAGE = 'usage: follow [--issue <id>] [--since <cursor>] [--until-closed] [--format json|plain]'

const BACKOFF_FIRST_MS = 1_000
const BACKOFF_MAX_MS = 15_000

/**
 * How long a resumed stream may stay silent before a closed Issue is taken to have its close behind the cursor. The server
 * sends what was missed right after the hello, without waiting for a poll.
 */
const QUIET_MS = 2_000

export interface Backoff {
  firstMs: number
  maxMs: number
  quietMs?: number
}

export interface FollowInput {
  /** only this Issue's changes (`issue_12` or `12`) */
  issue?: string
  /** resume after this cursor; none, the stream starts at the server's current one */
  since?: string
  /** return once a change of `issue` shows it closed, or its hello finds it closed */
  untilClosed: boolean
  format: Format
}

/** The `data:` of a change frame; the cursor is the frame's `id:`. */
const ChangeData = ReadChange.omit({ cursor: true })

const clock = (iso: string | null): string =>
  (iso && /T(\d\d:\d\d:\d\d)/.exec(iso)?.[1]) || new Date().toISOString().slice(11, 19)

interface Shown {
  value: unknown
  /** the time column, the id column and the words */
  plain: [at: string, who: string, text: string]
  closed: boolean
}

function parseData(frame: SseEvent): unknown {
  try {
    return JSON.parse(frame.data)
  } catch {
    throw new FactoryError('contract_mismatch', `a ${frame.event} frame did not carry JSON`)
  }
}

function mismatch(frame: SseEvent, message: string): FactoryError {
  return new FactoryError('contract_mismatch', `a ${frame.event} frame did not match the expected shape: ${message}`, {
    hint: 'the server and the CLI are from different releases',
  })
}

function show(frame: SseEvent): Shown {
  const raw = parseData(frame)
  if (frame.event === 'hello') {
    const hello = StreamHello.safeParse(raw)
    if (!hello.success) throw mismatch(frame, hello.error.issues[0]?.message ?? 'unparseable')
    return { value: hello.data, plain: [clock(null), '-', `following from ${hello.data.cursor}`], closed: false }
  }
  const change = ChangeData.safeParse(raw)
  // An event this CLI does not know is a newer server's addition: shown as it came.
  if (!change.success) return { value: raw, plain: [clock(null), '-', frame.event], closed: false }
  const { kind, ref, subject, detail, at } = change.data
  const to = typeof detail.to === 'string' ? ` -> ${detail.to}` : ''
  return {
    value: change.data,
    plain: [clock(at), ref ?? '-', `${kind}${subject ? ` ${subject}` : ''}${to}`],
    closed: kind === 'issue' && detail.to === 'closed',
  }
}

/**
 * The Issue as the server reads it, when it is closed. The stream starts after the cursor of its hello, so a close before
 * that cursor is in no frame: under `untilClosed` the state is read after the hello, until one read says it is open.
 */
async function closedIssue(issue: string, io: Io): Promise<ReadIssueDetail | null> {
  const op = OPERATIONS.find((one) => one.operationId === 'issue.show')
  if (!op) throw new Error('the generated operations have no issue.show')
  let out = ''
  await runOperation(
    op,
    { args: [issueIdOf(issue)], flags: {}, order: [], format: 'json' },
    {
      ...io,
      out: (text) => {
        out += text
      },
    },
  )
  const detail = ReadIssueDetail.parse(JSON.parse(out))
  return detail.state === 'closed' ? detail : null
}

/** A read the server did not answer: unreachable or a 5xx. Any 4xx is a refusal, and a refusal is a failure. */
const unanswered = (error: FactoryError): boolean =>
  error.kind === 'network' || (error.kind === 'general' && Number(error.details.status) >= 500)

/** The line of a closed Issue read at the hello: a change of its own, as the close of its stream would have been. */
function closedLine(detail: ReadIssueDetail, format: Format): string {
  const at = detail.closedAt ?? new Date().toISOString()
  if (format === 'json') {
    const change = {
      kind: 'issue',
      issue: detail.id,
      ref: detail.ref,
      subject: 'closed',
      detail: { to: 'closed', outcome: detail.outcome },
      at,
    }
    return `${JSON.stringify({ event: 'issue', id: null, data: change })}\n`
  }
  return `${[clock(at), detail.ref, `issue closed as ${detail.outcome ?? 'no outcome'}`].join('\t')}\n`
}

/** A refusal of the stream as the failure it is: 410 says to read again, 401/403 are auth as everywhere. */
function refusal(error: StreamError, failure?: string): FactoryError {
  const body = ErrorBody.safeParse(error.body)
  const status = error.status ?? 0
  return new FactoryError(kindForStatus(status), body.success ? body.data.error : `HTTP ${status}`, {
    code: body.success ? body.data.code : null,
    hint:
      status === 410
        ? `the cursor is unknown to the server: read the resources again (${BIN} read overview) and follow without --since`
        : status === 401
          ? authHint(failure)
          : '',
    details: { status },
  })
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

/**
 * The change stream, one line per frame, until `signal` aborts (returns), the Issue closes under `untilClosed` (returns)
 * or a failure (throws). A connection that drops is reopened after the last cursor with a backoff from 1 s to 15 s; a
 * refusal (401, 403, 410, 4xx) is a failure, a 5xx or an unreachable server is waited for once the stream has been open.
 */
export async function follow(
  input: FollowInput,
  io: Io,
  signal: AbortSignal,
  backoff: Backoff = { firstMs: BACKOFF_FIRST_MS, maxMs: BACKOFF_MAX_MS },
): Promise<void> {
  if (input.untilClosed && input.issue === undefined) throw usage('--until-closed needs --issue <id>', USAGE)
  const endpoint = endpointOf(io.env)
  let cursor = input.since
  let wait = backoff.firstMs
  let connected = false
  // one read that said open is enough: a later close arrives as a frame
  let open = false
  const credential = await credentialOf(io.env)
  while (!signal.aborted) {
    // a resumed stream sends what was missed, the close among it: the made-up line waits until it has been quiet
    const resumed = cursor !== undefined
    const quiet = new AbortController()
    let quietTimer: ReturnType<typeof setTimeout> | undefined
    let closed: ReadIssueDetail | null = null
    try {
      const events = streamEvents({
        ...endpoint,
        path: '/v1/stream',
        token: credential.token,
        since: cursor,
        // the beat ask brings every kind of change, not only the beat
        query: { beat: '1', ...(input.issue === undefined ? {} : { issue: issueIdOf(input.issue) }) },
        signal: AbortSignal.any([signal, quiet.signal]),
      })
      for await (const frame of events) {
        connected = true
        // the server's beat says the stream is alive: no change, so no line and no end of a quiet
        if (frame.event === 'beat') {
          wait = backoff.firstMs
          continue
        }
        if (frame.event !== 'hello') wait = backoff.firstMs
        if (frame.id !== null) cursor = frame.id
        const shown = show(frame)
        io.out(
          input.format === 'json'
            ? `${JSON.stringify({ event: frame.event, id: frame.id, data: shown.value })}\n`
            : `${shown.plain.join('\t')}\n`,
        )
        if (input.untilClosed && shown.closed) return
        if (input.untilClosed && frame.event === 'hello' && input.issue !== undefined && !open) {
          try {
            closed = await closedIssue(input.issue, io)
          } catch (error) {
            // a read the server cannot answer is waited for, as a dropped stream: the next hello reads again
            if (!(error instanceof FactoryError) || !unanswered(error)) throw error
            break
          }
          open = closed === null
          if (closed && !resumed) {
            io.out(closedLine(closed, input.format))
            return
          }
        }
        if (closed) {
          clearTimeout(quietTimer)
          quietTimer = setTimeout(() => quiet.abort(), backoff.quietMs ?? QUIET_MS)
        }
      }
      if (closed && quiet.signal.aborted && !signal.aborted) {
        io.out(closedLine(closed, input.format))
        return
      }
    } catch (error) {
      if (!(error instanceof StreamError)) throw error
      if (error.reason === 'refused' && !(connected && (error.status ?? 0) >= 500))
        throw refusal(error, credential.failure)
      if (error.reason === 'unreachable' && !connected) {
        throw new FactoryError('network', `server unreachable at ${endpointName(endpoint)}: ${error.message}`, {
          hint: `is the server up? ${BIN} version works offline`,
        })
      }
    } finally {
      clearTimeout(quietTimer)
    }
    await sleep(wait, signal)
    wait = Math.min(wait * 2, backoff.maxMs)
  }
}

/** `factory follow [--issue <id>] [--since <cursor>] [--until-closed]`: SIGINT and SIGTERM end it with exit 0. */
export async function followVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseFollow>
  try {
    parsed = parseFollow(argv)
  } catch (error) {
    throw usage(`follow: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  const { values, positionals } = parsed
  if (values.help) {
    io.out(
      `${USAGE}\n\nOne line per change of the stream (--format json: {"event","id","data"}); Ctrl-C ends it with exit 0.\n--until-closed ends it once --issue shows closed. A dropped connection resumes after the last cursor.\n`,
    )
    return EXIT.ok
  }
  if (positionals.length) throw usage(`follow takes no argument, got: ${positionals.join(' ')}`, USAGE)
  const format = values.format ?? 'json'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const stop = new AbortController()
  const onSignal = () => stop.abort()
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    await follow(
      { issue: values.issue, since: values.since, untilClosed: values['until-closed'] === true, format },
      io,
      stop.signal,
    )
    return EXIT.ok
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    stop.abort()
  }
}

export function parseFollow(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      issue: { type: 'string' },
      since: { type: 'string' },
      'until-closed': { type: 'boolean' },
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
    strict: true,
  })
}
