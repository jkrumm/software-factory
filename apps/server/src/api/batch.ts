import { BATCH_MAX, ErrorBody } from '@software-factory/contract'
import { Elysia } from 'elysia'

/** The app's own handler; `createApp` fills it once its routes exist, so each read runs through its own route and policy row. */
export interface BatchTransport {
  handle?: (request: Request) => Promise<Response>
}

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/** The reads of one batch: the asked path, or null for what is no read of `/v1` (the stream and another batch included). */
function readUrl(read: string, origin: string): URL | null {
  if (!read.startsWith('/v1/')) return null
  const url = new URL(read, origin)
  return url.origin === origin &&
    url.pathname.startsWith('/v1/') &&
    !/^\/v1\/(batch|stream)(\/|$)|\/stream$/.test(url.pathname)
    ? url
    : null
}

/** One answer as JSON text, its body as the read wrote it; a body that is no JSON is carried as a string. */
async function answerOf(handle: (request: Request) => Promise<Response>, request: Request): Promise<string> {
  const response = await handle(request)
  const text = await response.text()
  const json = (response.headers.get('content-type') ?? '').includes('json') && text !== ''
  return `{"status":${response.status},"body":${json ? text : JSON.stringify(text)}}`
}

/**
 * `GET /v1/batch?read=<path>&read=<path>`: the reads a page has due together, as one request. Every one runs with the
 * caller's own headers, so its policy row, its redaction and its poll answer are the ones it gets alone.
 */
export const batchRoutes = (transport: BatchTransport) =>
  new Elysia({ prefix: '/v1' }).get(
    '/batch',
    async ({ request }) => {
      const { handle } = transport
      if (!handle) return failure(503, 'the reads are not wired in this process', 'unavailable')
      const asked = new URL(request.url)
      const paths = asked.searchParams.getAll('read')
      const reads = paths.map((path) => readUrl(path, asked.origin)).filter((url) => url !== null)
      if (reads.length === 0 || reads.length > BATCH_MAX || reads.length !== paths.length)
        return failure(400, `read: 1 to ${BATCH_MAX} paths under /v1`, 'invalid_request')
      const answers = await Promise.all(
        reads.map((url) =>
          answerOf(handle, new Request(url.href, { headers: request.headers, signal: request.signal })),
        ),
      )
      return new Response(`{"answers":[${answers.join(',')}]}`, { headers: { 'content-type': 'application/json' } })
    },
    { detail: { hide: true } },
  )
