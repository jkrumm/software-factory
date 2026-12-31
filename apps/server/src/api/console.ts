import { stat } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { ErrorBody } from '@software-factory/contract'
import { compressResponse } from './compress.ts'
import { POLICY } from './policy.ts'
import { fromTailnetPeer, hostAddresses } from './tailnet-peer.ts'

export interface ConsoleHandlerOptions {
  /** the Console build */
  dir: string
  /** answers `/health`, `/v1/*` and the write verbs (`WRITES`) from the API; the caller decides what credentials it carries */
  forward: (request: Request) => Promise<Response>
  /** the marks listener's own handler, called in process: what the Agentation toolbar calls, under `/marks` */
  marks: (request: Request) => Promise<Response>
  /** hosts the page may load images from over https (`FACTORY_CONSOLE_IMAGE_HOSTS`, already validated); none by default */
  imageHosts?: readonly string[]
}

const pageCsp = (imageHosts: readonly string[]): string =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    ['img-src', "'self'", 'data:', ...imageHosts.map((host) => `https://${host}`)].join(' '),
    "connect-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')

/**
 * The policy of the artifact frame (`/frame.html` and `/frame/*`, the one document the page frames). A srcdoc, blob or
 * data frame would inherit the page's policy; a frame loaded from a URL has its own, so the artifact's inline script runs
 * while no request leaves the frame, and the page keeps `script-src 'self'`. Sandboxed even when opened on its own.
 */
const FRAME_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts',
].join('; ')

const PLAN_PAGE = /^\/products\/[^/]+\/plans\/[^/]+$/

const isFrame = (path: string): boolean => path === '/frame.html' || path.startsWith('/frame/')

/** Types Bun gets wrong or does not know for a Console build. */
const TYPES: Record<string, string> = {
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.map': 'application/json',
}

const NO_CACHE =
  /^(index\.html|frame\.html|sw\.js|sw-skip-waiting\.js|registerSW\.js|manifest\.webmanifest|workbox-.*\.js)$/

const errorResponse = (status: number, error: string, code: string, headers?: Record<string, string>): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status, headers })

const isFile = async (path: string): Promise<boolean> => (await stat(path).catch(() => null))?.isFile() ?? false

/** The client's headers without its `cookie` and the `tailscale-*` headers: nothing behind the listener gets them. */
function withoutIdentity(from: Headers): Headers {
  const headers = new Headers(from)
  // The spread is a snapshot: deleting while iterating the live key list skips headers.
  // oxlint-disable-next-line unicorn/no-useless-spread
  for (const name of [...headers.keys()]) {
    if (name === 'cookie' || name.startsWith('tailscale-')) headers.delete(name)
  }
  return headers
}

/** Set on every answer to a request the tailnet's proxy did not bring in: the page's writes would get no token, so it sends none unasked. */
const NO_WRITES = 'x-factory-writes'

/**
 * The `forward` of the Console listener: a fresh request to the same path and query on the API, never with the client's
 * `cookie` or a `tailscale-*` header, and the body of a write verbatim. A read, and a write the tailnet's proxy brought in
 * (`fromTailnetPeer`), carry the listener's own token (the caller `console`, `policy.ts`) in place of the client's
 * `authorization`, so a write by `console` came over the tailnet and not from this host. Any other write is a local
 * process's: it keeps its own `authorization` and gets no token. No read moves the visit marker, so a read carries
 * no mark of who made it. The client's signal rides along, so a stream is cancelled when it leaves.
 */
export function apiForward(options: {
  handle: (request: Request) => Promise<Response>
  origin: string
  consoleToken: string
  /** this host's own addresses; the interfaces' by default */
  ownAddresses?: () => readonly string[]
}): (request: Request) => Promise<Response> {
  return async (request) => {
    const headers = withoutIdentity(request.headers)
    const read = request.method === 'GET' || request.method === 'HEAD'
    const peer = fromTailnetPeer(request.headers, options.ownAddresses ?? hostAddresses)
    if (read || peer) {
      headers.set('authorization', `Bearer ${options.consoleToken}`)
    }
    const url = new URL(request.url)
    const response = await options.handle(
      new Request(`${options.origin}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: read ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      }),
    )
    if (peer) return response
    const answered = new Headers(response.headers)
    answered.set(NO_WRITES, 'none')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: answered })
  }
}

const forwarded = (path: string): boolean => path === '/health' || path === '/v1' || path.startsWith('/v1/')

const underMarks = (path: string): boolean => path === '/marks' || path.startsWith('/marks/')

/** What the marks listener answers of `/marks`: the toolbar script and a repo's calls. */
const isMarks = (path: string): boolean => path === '/marks/toolbar.js' || path.startsWith('/marks/r/')

/**
 * The only writes the listener forwards: the policy rows that name `console` (`policy.ts`). The owner's answers, the session note, the pause (with its stop key) and the Issue's note (with its wake) of an agent's page, `matter later` (a matter waits until a time or a sign, and `--now` ends it; it starts nothing), his
 * read marks on an artifact and a collection and "mark as new" with its Undo (a chat's too), his rows of one call each
 * ("not useful" on a result or an insight, "judged wrong" on an hour with his words, a pin of a product, each with the
 * call that takes it back), his visit mark, the pin and unpin of a collection and the set and clear of an
 * account's mode. None cancels or reopens an Issue, and only the note with `wake` starts a session again (a lead he paused or one that sleeps); promote files one only from a quarantined signal,
 * dismiss files nothing; a read mark, the visit mark and a pin each move one timestamp; a mode ends at its time or when
 * cleared, and `claude-account mode` shows and clears it; the take-back of a standing word (`permissions/:id/withdraw`) ends a permission to skip him and starts nothing, and its `restore` undoes that for ten minutes; `queue next` stores a place in the order, starts nothing and
 * changes no Issue, and its `DELETE` takes it back; a places override ends by the clock or its `DELETE`, and
 * the lend switch is one row of the owner's own that the other value takes back; the MacBook's mode is one switch on the
 * MacBook itself, written as an order, whose Undo sets the mode it was. `decision change` is the one write that can
 * file an Issue after the fact (a closed Issue's work to undo): what it asks for is one of the Decision's own options, which
 * a lead wrote and he chose between, so the listener still cannot file work of its own wording. A note sent beside the
 * change is carried as a fact, as a note beside an answer reaches a lead. The chat menu's writes (end, split, join, undo,
 * reopen, move, pass, name) move his own stored words between chats, name one or close one: an end, a join, a split, a
 * move and a name are each taken back by one of them, and none of them brings new text to an agent. A new chat and a message do: they are his words to it, stored as
 * `owner`, and they start its session, from any tailnet device. A picture of a message is one write more: it
 * stores a file a message may name, starts nothing and is gone after a day when none does (`docs/operations.md` "The Console
 * listener"). Stop on a chat ends a turn and starts nothing. A chat's notes are his own page written by hand (stored as
 * `owner`, no agent starts), and of its rhythm the listener takes it away alone: setting one is refused, since each look
 * starts an agent.
 *
 * The cards of a chat add holds, each recorded as his: `plans/pause` (Stop: the plan's queued Issues are not
 * admitted, running leads go on), `plans/resume` (Go on: those steps, landed already, may start again) and
 * `issues/:id/pause` (Stop of one started Issue, which only a note of his ends). None files, cancels or reopens.
 */
const WRITES = POLICY.filter(
  ({ method, callers }) => method !== 'GET' && callers !== 'public' && callers.includes('console'),
).map(({ method, route }) => ({ method, path: new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`) }))

const isWrite = (request: Request, path: string): boolean =>
  WRITES.some((route) => route.method === request.method && route.path.test(path))

const MAX_BODY = 64 * 1024
/** The one write that carries a picture: 4 MB of it in base64 and its JSON. */
const FILE_MAX_BODY = 6 * 1024 * 1024
const FILE_WRITE = '/v1/threads/files'
/** A Send carries every mark of a page: the marks listener's own cap. */
const MARKS_MAX_BODY = 256 * 1024

/** The body, or null when it is over the cap (counted as it arrives, whatever `content-length` claims). */
export async function boundedBody(request: Request, max = MAX_BODY): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > max) return null
  const chunks: Uint8Array[] = []
  let size = 0
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength
      if (size > max) return null
      chunks.push(chunk)
    }
  }
  const body = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    body.set(chunk, at)
    at += chunk.byteLength
  }
  return body
}

/**
 * The listener has no per-request identity, so a page on another site could make the browser send a write: a write must
 * come from the Console itself (a JSON body no form can send, and no cross-site fetch metadata).
 */
function crossSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin') return true
  const origin = request.headers.get('origin')
  if (origin === null) return false
  try {
    return new URL(origin).host !== request.headers.get('host')
  } catch {
    return true
  }
}

/** The file a request path names inside `dir`, or null when it names nothing inside it. */
function fileOf(dir: string, rawPath: string): string | null {
  if (/%2f|%5c/i.test(rawPath)) return null
  let path: string
  try {
    path = decodeURIComponent(rawPath)
  } catch {
    return null
  }
  if (path.includes('\0') || path.includes('\\')) return null
  if (path.split('/').includes('..')) return null
  const root = resolve(dir)
  const file = resolve(join(root, path))
  return file === root || file.startsWith(root + sep) ? file : null
}

/**
 * The Console listener's handler. No per-request identity: the perimeter is the tailnet ACL. Gates in a fixed order, for
 * every path: the toolbar's calls under `/marks` go to the marks listener (`options.marks`, writes of at most 256 KiB, one of
 * which, Send, may file one Issue per batch); else a read method (or one of the write verbs, `WRITES`, which also need a same-origin JSON body of at most 64 KiB, 6 MB for a picture of a message), then either the API's slice
 * (`/health`, `/v1/*`, the verbs) or a static file. Nothing else that writes or starts a session passes. A text answer to a GET is
 * compressed (br or gzip, whatever the client accepts), a static file once; the event stream is never touched.
 */
export function consoleHandler(options: ConsoleHandlerOptions): (request: Request) => Promise<Response> {
  const indexFile = join(resolve(options.dir), 'index.html')
  const csp = pageCsp(options.imageHosts ?? [])

  /** An API answer is never cached by the browser or a proxy; the stream keeps the cache-control it sets. */
  const forward = async (request: Request): Promise<Response> => {
    const response = await options.forward(request)
    if (response.headers.has('cache-control')) return response
    const headers = new Headers(response.headers)
    headers.set('cache-control', 'no-store')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  const staticResponse = async (request: Request, rawPath: string): Promise<Response> => {
    if (!(await isFile(indexFile))) return errorResponse(503, 'the Console is not built', 'unavailable')
    const file = fileOf(options.dir, rawPath)
    if (!file) return errorResponse(404, 'not found', 'not_found')
    let served = file
    if (!(await isFile(file))) {
      // A route of the app (no extension) is the app's; a missing asset is missing.
      // A plan's page ends in its folder, which for a project's legacy plan is `plan.yaml`.
      if (extname(basename(rawPath)) !== '' && !PLAN_PAGE.test(rawPath))
        return errorResponse(404, 'not found', 'not_found')
      served = indexFile
    }
    const name = basename(served)
    const type = TYPES[extname(name)] ?? Bun.file(served).type
    const headers = new Headers({
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    if (isFrame(rawPath)) headers.set('content-security-policy', FRAME_CSP)
    else if (name.endsWith('.html')) headers.set('content-security-policy', csp)
    if (NO_CACHE.test(name)) headers.set('cache-control', 'no-cache')
    else if (rawPath.startsWith('/assets/')) headers.set('cache-control', 'public, max-age=31536000, immutable')
    if (request.method === 'HEAD') {
      headers.set('content-length', String(Bun.file(served).size))
      return new Response(null, { headers })
    }
    const bun = Bun.file(served)
    return compressResponse(request, new Response(bun, { headers }), {
      file: served,
      size: bun.size,
      modified: bun.lastModified,
    })
  }

  /**
   * A write that passed the gates, as a fresh request with its body read: from the Console itself, JSON (a DELETE has no
   * body) and at most `max` bytes. Otherwise the refusal to answer with.
   */
  const admitted = async (request: Request, max: number, headers: Headers): Promise<Request | Response> => {
    const json = (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')
    if (request.method !== 'DELETE' && !json) {
      return errorResponse(415, 'a write sends application/json', 'unsupported_media_type')
    }
    if (crossSite(request)) return errorResponse(403, 'a write comes from the Console itself', 'forbidden')
    const body = await boundedBody(request, max)
    if (body === null) return errorResponse(413, `the body is over ${max / 1024} KiB`, 'payload_too_large')
    return new Request(request.url, { method: request.method, headers, body, signal: request.signal })
  }

  /** One of the write verbs (`WRITES`), forwarded verbatim. */
  const write = async (request: Request): Promise<Response> => {
    const max = new URL(request.url).pathname === FILE_WRITE ? FILE_MAX_BODY : MAX_BODY
    const passed = await admitted(request, max, request.headers)
    return passed instanceof Response ? passed : forward(passed)
  }

  /**
   * A call of the toolbar, answered by the marks listener's handler with no `cookie` or `tailscale-*` header. A read goes
   * on untouched, so the event stream and the script's ETag stay; a write passes the same gates as a verb.
   */
  const marks = async (request: Request): Promise<Response> => {
    const { method, url, signal } = request
    const headers = withoutIdentity(request.headers)
    if (method === 'GET' || method === 'HEAD') return options.marks(new Request(url, { method, headers, signal }))
    if (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE') {
      return errorResponse(405, 'method not allowed', 'method_not_allowed', { allow: 'GET, HEAD, POST, PATCH, DELETE' })
    }
    const passed = await admitted(request, MARKS_MAX_BODY, headers)
    return passed instanceof Response ? passed : options.marks(passed)
  }

  return async (request) => {
    const rawPath = new URL(request.url).pathname
    if (isMarks(rawPath)) return marks(request)
    if (isWrite(request, rawPath)) return write(request)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return errorResponse(
        405,
        'the Console listener reads, and takes only the writes on its list',
        'method_not_allowed',
        {
          allow: 'GET, HEAD',
        },
      )
    }
    if (forwarded(rawPath)) return compressResponse(request, await forward(request))
    // the rest of `/marks` is nothing, never a route of the app
    if (underMarks(rawPath)) return errorResponse(404, 'not found', 'not_found')
    return staticResponse(request, rawPath)
  }
}
