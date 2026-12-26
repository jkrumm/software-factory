import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  MarkAnnotationBody,
  MarkAnswers,
  MarkCommentBody,
  MarkRef,
  MarkSessionBody,
  MarkSubmitAnswer,
  MarkSubmitBody,
} from '@software-factory/contract'
import type * as z from 'zod'
import type { MarksSend } from '../app/marks-send.ts'
import type { MarksWire } from '../app/marks-wire.ts'
import { markId, pageOf, pageStatus, type MarkRecord, type MarkSession } from '../domains/marks/mark.ts'
import { issueNumber } from '../kernel/ids.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { streamResponse } from '../read/stream.ts'
import { compressResponse } from './compress.ts'
import { boundedBody } from './console.ts'
import { fromTailnetPeer, hostAddresses } from './tailnet-peer.ts'

export interface MarksHandlerOptions {
  uses: MarksWire
  /** what Send does with a page's drafts */
  send: Pick<MarksSend, 'submit'>
  /** aborted when the server drains: every event stream ends */
  signal: AbortSignal
  /** how often an event stream reads the session's marks, and how long it goes without a ping */
  pollMs?: number
  pingMs?: number
  /** the built toolbar script; the marks-bar package's `dist/toolbar.js` unless a test names another */
  toolbar?: string
  /** this host's own addresses; the interfaces' by default */
  ownAddresses?: () => readonly string[]
}

/** `<repo root>/packages/marks-bar/dist/toolbar.js`: this file is `<repo root>/apps/server/src/api/marks.ts`. */
const TOOLBAR_FILE = join(import.meta.dir, '..', '..', '..', '..', 'packages', 'marks-bar', 'dist', 'toolbar.js')
const TOOLBAR_PATH = '/marks/toolbar.js'

const MAX_BODY = 256 * 1024

/** An answer other than the call's own: thrown anywhere in a call, sent as `{"error": ...}`. */
class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers?: Record<string, string>,
  ) {
    super(message)
  }
}

const notFound = (): Refused => new Refused(404, 'not found')

const json = (body: unknown, status = 200, headers?: Record<string, string>): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })

/** The value of a use case; a database that did not answer is a 503, and the toolbar asks again. */
async function got<T>(result: Promise<Result<T, PortError>>): Promise<T> {
  const answer = await result
  if (answer.ok) return answer.value
  reportLine('warn', `marks: ${answer.error.detail}`, 'marks.unavailable', { kind: answer.error.kind })
  // a filing the factory refused is no database failure: the toolbar's next Send takes the batch again
  throw new Refused(503, answer.error.kind === 'refused' ? 'the Issue was not filed' : 'the database did not answer')
}

/** `got` for what may not exist: a session or a mark that is not this repo's. */
async function found<T>(result: Promise<Result<T | null, PortError>>): Promise<T> {
  const value = await got(result)
  if (value === null) throw notFound()
  return value
}

/** Postgres stores no NUL and no half of a surrogate pair, and the toolbar cuts the page's text mid-character. */
const storable = (_key: string, value: unknown): unknown =>
  typeof value === 'string' ? value.toWellFormed().replaceAll('\0', '') : value

/**
 * The body of a write, parsed and as sent. JSON only: with no CORS a page of another site cannot send this content type,
 * so it can write nothing here.
 */
async function bodyOf<T>(request: Request, schema: z.ZodType<T>): Promise<{ parsed: T; sent: unknown }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new Refused(415, 'a write sends application/json')
  }
  const bytes = await boundedBody(request, MAX_BODY)
  if (bytes === null) throw new Refused(413, 'the body is over 256 KiB')
  let sent: unknown
  try {
    sent = JSON.parse(new TextDecoder().decode(bytes), storable)
  } catch {
    throw new Refused(400, 'the body is not JSON')
  }
  const parsed = schema.safeParse(sent)
  if (parsed.success) return { parsed: parsed.data, sent }
  const bad = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
  throw new Refused(400, bad.join('; '))
}

/** `mark_<n>` of a path; anything else, such as the toolbar's own id of a mark it has not posted yet, is not found. */
function markNumber(id: string): number {
  const parsed = MarkRef.safeParse(id)
  if (!parsed.success || !Number.isSafeInteger(parsed.data)) throw notFound()
  return parsed.data
}

/** A mark as the toolbar holds an annotation: what it posted, under the server's id and with where the mark stands. */
function annotationOf(mark: MarkRecord) {
  const sent = mark.payload as Record<string, unknown>
  return {
    ...sent,
    id: markId(mark.n),
    sessionId: mark.sessionId,
    url: typeof sent.url === 'string' ? sent.url : mark.url,
    comment: mark.comment,
    status: pageStatus(mark),
    createdAt: mark.createdAt.toISOString(),
  }
}

const sessionView = (session: MarkSession) => ({
  id: session.id,
  url: session.url,
  status: 'active',
  createdAt: session.createdAt.toISOString(),
})

/**
 * The frames of a session's stream: every mark written after `cursor`, once for each rev, until `signal` aborts. It keeps
 * reading from the cursor it started at, so two writes that commit out of rev order are both sent.
 */
async function* frames(
  uses: MarksWire,
  input: { sessionId: string; cursor: number; signal: AbortSignal; pollMs: number; pingMs: number },
): AsyncGenerator<string> {
  const { sessionId, cursor, signal, pollMs, pingMs } = input
  const sent = new Set<number>()
  let pingedAt = Date.now()
  // the id alone sets the client's Last-Event-ID: a stream that ends before its first event resumes from here
  yield `: connected\nid: ${cursor}\n\n`
  while (!signal.aborted) {
    const changed = await uses.changes(sessionId, cursor)
    // the stream ends and the toolbar's EventSource connects again with its last id
    if (!changed.ok) {
      reportLine('warn', `marks: ${changed.error.detail}`, 'marks.unavailable', { kind: changed.error.kind })
      return
    }
    for (const mark of changed.value) {
      if (sent.has(mark.rev)) continue
      sent.add(mark.rev)
      const data = {
        type: 'annotation.updated',
        timestamp: uses.now().toISOString(),
        sessionId,
        sequence: mark.rev,
        payload: annotationOf(mark),
      }
      yield `event: annotation.updated\nid: ${mark.rev}\ndata: ${JSON.stringify(data)}\n\n`
    }
    if (Date.now() - pingedAt >= pingMs) {
      pingedAt = Date.now()
      yield ': ping\n\n'
    }
    await sleep(pollMs, undefined, { signal }).catch(() => undefined)
  }
}

interface Call {
  request: Request
  url: URL
  repo: string
  /** the id in the path; empty on a route with none */
  id: string
}

type Route = (call: Call) => Promise<Response>

/**
 * The marks listener's handler (plan marks D1 to D4): what the Agentation toolbar on a dev page calls, under
 * `/marks/r/<repo>/`. No auth and no CORS: it binds loopback and a page reaches it through its own dev server's
 * pass-through of `/marks`; the Console's page reaches this handler through the Console listener (`api/console.ts`). It calls the use cases directly, so it has no policy row and no OpenAPI route.
 */
export function marksHandler(options: MarksHandlerOptions): (request: Request) => Promise<Response> {
  const { uses, send } = options
  const pollMs = options.pollMs ?? 1_000
  const pingMs = options.pingMs ?? 30_000

  const health: Route = async () => json({ status: 'ok' })

  const openSession: Route = async ({ request, repo }) => {
    const { url } = (await bodyOf(request, MarkSessionBody)).parsed
    const page = pageOf(url)
    if (!page) throw new Refused(400, 'url: not a URL')
    return json(sessionView(await got(uses.open({ repo, url, ...page }))), 201)
  }

  const readSession: Route = async ({ repo, id }) => {
    const { session, marks } = await found(uses.read(repo, id))
    return json({ ...sessionView(session), annotations: marks.map(annotationOf) })
  }

  const events: Route = async ({ request, repo, id }) => {
    await found(uses.session(repo, id))
    const last = request.headers.get('last-event-id')
    const cursor =
      last !== null && /^\d{1,15}$/.test(last) ? Number(last) : ((await got(uses.changes(id, 0))).at(-1)?.rev ?? 0)
    const gone = new AbortController()
    const signal = AbortSignal.any([options.signal, request.signal, gone.signal])
    const stream = frames(uses, { sessionId: id, cursor, signal, pollMs, pingMs })
    return streamResponse(stream, gone, (frame) => frame)
  }

  const addAnnotation: Route = async ({ request, repo, id }) => {
    const { parsed, sent } = await bodyOf(request, MarkAnnotationBody)
    return json(annotationOf(await found(uses.add(repo, id, parsed, sent))), 201)
  }

  const editAnnotation: Route = async ({ request, repo, id }) => {
    const n = markNumber(id)
    const { comment } = (await bodyOf(request, MarkCommentBody)).parsed
    return json(annotationOf(await found(uses.edit(repo, n, comment))))
  }

  const deleteAnnotation: Route = async ({ repo, id }) => {
    const n = markNumber(id)
    const { deleted } = await found(uses.remove(repo, n))
    return json({ deleted, annotationId: markId(n) })
  }

  const submit: Route = async ({ request, repo }) => {
    const { url, viewport } = (await bodyOf(request, MarkSubmitBody)).parsed
    const page = pageOf(url)
    if (!page) throw new Refused(400, 'url: not a URL')
    // nothing is refused for it: a message of the host's is only nobody's word (`domains/threads/rights.ts`)
    const own = options.ownAddresses ?? hostAddresses
    const author = fromTailnetPeer(request.headers, own) ? 'owner' : 'host'
    return json(MarkSubmitAnswer.parse(await got(send.submit({ repo, url, ...page, viewport, author }))))
  }

  const answers: Route = async ({ url, repo }) => {
    const path = url.searchParams.get('path')
    if (path === null) throw new Refused(400, 'path: required')
    const closed = await got(uses.answers(repo, path))
    return json(
      MarkAnswers.parse({
        answers: closed.map((mark) => ({
          id: markId(mark.n),
          comment: mark.comment,
          disposition: mark.disposition,
          note: mark.note,
          issue: mark.issueId ? issueNumber(mark.issueId) : null,
          closedAt: mark.closedAt?.toISOString(),
        })),
      }),
    )
  }

  const routes: { path: RegExp; methods: Record<string, Route> }[] = [
    { path: /^health$/, methods: { GET: health } },
    { path: /^sessions$/, methods: { POST: openSession } },
    { path: /^sessions\/([^/]+)$/, methods: { GET: readSession } },
    { path: /^sessions\/([^/]+)\/events$/, methods: { GET: events } },
    { path: /^sessions\/([^/]+)\/annotations$/, methods: { POST: addAnnotation } },
    { path: /^annotations\/([^/]+)$/, methods: { PATCH: editAnnotation, DELETE: deleteAnnotation } },
    { path: /^answers$/, methods: { GET: answers } },
    { path: /^submit$/, methods: { POST: submit } },
  ]

  /** The sha-256 of the file, read again only when its size or time changes. */
  const tags = new Map<string, { stamp: string; etag: string }>()
  const etagOf = async (file: string, stamp: string, source: Bun.BunFile): Promise<string> => {
    const known = tags.get(file)
    if (known?.stamp === stamp) return known.etag
    const etag = `"${new Bun.CryptoHasher('sha256').update(await source.arrayBuffer()).digest('hex')}"`
    tags.set(file, { stamp, etag })
    return etag
  }

  /** `GET /marks/toolbar.js`: the one script that puts the toolbar on a page. It revalidates by ETag on every load. */
  const toolbar = async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new Refused(405, 'method not allowed', { allow: 'GET, HEAD' })
    }
    const file = options.toolbar ?? TOOLBAR_FILE
    const source = Bun.file(file)
    if (!(await source.exists())) throw new Refused(503, 'the toolbar is not built')
    const etag = await etagOf(file, `${source.size}|${source.lastModified}`, source)
    const headers = new Headers({
      'content-type': 'text/javascript; charset=utf-8',
      etag,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    })
    const sent = (request.headers.get('if-none-match') ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''))
    if (sent.includes(etag) || sent.includes('*')) return new Response(null, { status: 304, headers })
    if (request.method === 'HEAD') {
      headers.set('content-length', String(source.size))
      return new Response(null, { headers })
    }
    return compressResponse(request, new Response(source, { headers }), {
      file,
      size: source.size,
      modified: source.lastModified,
    })
  }

  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    if (url.pathname === TOOLBAR_PATH) return toolbar(request)
    const [, repo, rest] = /^\/marks\/r\/([^/]+)\/(.*)$/.exec(url.pathname) ?? []
    if (repo === undefined || rest === undefined) throw notFound()
    if (!(await got(uses.knows(repo)))) throw new Refused(404, 'unknown repo')
    for (const { path, methods } of routes) {
      const match = path.exec(rest)
      if (!match) continue
      const route = methods[request.method]
      if (!route) throw new Refused(405, 'method not allowed', { allow: Object.keys(methods).join(', ') })
      return await route({ request, url, repo, id: match[1] ?? '' })
    }
    throw notFound()
  }

  return async (request) => {
    try {
      return await answer(request)
    } catch (error) {
      if (error instanceof Refused) return json({ error: error.message }, error.status, error.headers)
      reportLine('error', `marks: ${error instanceof Error ? error.message : String(error)}`, 'marks.failed')
      return json({ error: 'the call failed' }, 500)
    }
  }
}
