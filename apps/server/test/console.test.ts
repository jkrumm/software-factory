import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { apiForward, consoleHandler } from '../src/api/console.ts'
import { loadConsoleSettings } from '../src/console-settings.ts'

const INDEX = '<!doctype html><title>console</title>'
const BIG_JS = `export const rows = ${JSON.stringify(Array.from({ length: 200 }, (_, i) => `row number ${i}`))}\n`
const BIG_JSON = JSON.stringify({ rows: Array.from({ length: 200 }, (_, i) => `row number ${i}`) })

let dir = ''
let forwarded: Request[] = []
let marked: Request[] = []
let handle: (request: Request) => Promise<Response>

const call = (path: string, init: RequestInit = {}): Promise<Response> =>
  handle(new Request(`http://console.test${path}`, init))

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-console-')
  await mkdir(join(dir, 'build', 'assets'), { recursive: true })
  await writeFile(join(dir, 'build', 'index.html'), INDEX)
  await mkdir(join(dir, 'build', 'frame'), { recursive: true })
  await writeFile(join(dir, 'build', 'frame.html'), '<!doctype html><title>frame</title>')
  await writeFile(join(dir, 'build', 'frame', 'frame.js'), '/* frame */')
  await writeFile(join(dir, 'build', 'sw.js'), 'self.skipWaiting()')
  await writeFile(join(dir, 'build', 'manifest.webmanifest'), '{}')
  await writeFile(join(dir, 'build', 'assets', 'app.js'), 'export {}')
  await writeFile(join(dir, 'build', 'assets', 'font.woff2'), 'x')
  await writeFile(join(dir, 'build', 'assets', 'big.js'), BIG_JS)
  await writeFile(join(dir, 'secret.txt'), 'outside the build')
  handle = consoleHandler({
    dir: join(dir, 'build'),
    marks: async (request) => {
      marked.push(request)
      if (new URL(request.url).pathname.endsWith('/events')) {
        return new Response(`: connected\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      }
      return new Response('marks', { headers: { etag: '"one"' } })
    },
    forward: async (request) => {
      forwarded.push(request)
      const path = new URL(request.url).pathname
      if (path === '/v1/big') return Response.json(JSON.parse(BIG_JSON))
      if (path === '/v1/picture')
        return new Response(null, { status: 304, headers: { etag: '"abc"', 'cache-control': 'private, no-cache' } })
      if (path === '/v1/stream-big') {
        return new Response(`event: hello\ndata: ${'x'.repeat(2000)}\n\n`, {
          headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
        })
      }
      return new Response('api', { status: 200 })
    },
  })
})

afterAll(() => rm(dir, { recursive: true, force: true }))

describe('the listener', () => {
  test('GET / serves index.html with the CSP and the safe headers', async () => {
    const response = await call('/')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(INDEX)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  test('the artifact frame has its own policy, and the page does not get it', async () => {
    const page = (await call('/')).headers.get('content-security-policy') ?? ''
    expect(page).toContain("script-src 'self';")
    expect(page).toContain("frame-src 'self'")
    expect(page).not.toContain("script-src 'self' 'unsafe-inline'")
    expect(page).not.toContain('sandbox')

    for (const path of ['/frame.html', '/frame/frame.js']) {
      const response = await call(path)
      expect(response.status).toBe(200)
      const frame = response.headers.get('content-security-policy') ?? ''
      expect(frame).toContain("default-src 'none'")
      expect(frame).toContain("script-src 'self' 'unsafe-inline'")
      expect(frame).toContain("connect-src 'none'")
      expect(frame).toContain("frame-src 'none'")
      expect(frame).toContain("form-action 'none'")
      expect(frame).toContain("base-uri 'none'")
      expect(frame).toContain('img-src data:')
      expect(frame).toContain('sandbox allow-scripts')
      expect(frame).not.toContain("default-src 'self'")
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    }
    expect((await call('/frame.html')).headers.get('cache-control')).toBe('no-cache')
    expect((await call('/index.html')).headers.get('content-security-policy')).toBe(page)
  })

  test('an extension-less unknown path falls back to index.html', async () => {
    const response = await call('/issues/42')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(INDEX)
  })

  test("a legacy plan page is the app's though its address ends like a file", async () => {
    expect((await call('/products/argo/plans/plan.yaml')).status).toBe(200)
  })

  test('an unknown file with an extension is 404', async () => {
    expect((await call('/assets/missing.js')).status).toBe(404)
    expect((await call('/nope.js')).status).toBe(404)
  })

  test('assets are immutable, the service worker and manifest are not cached, types are right', async () => {
    const asset = await call('/assets/app.js')
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(asset.headers.get('content-type')).toContain('javascript')
    expect(asset.headers.get('content-security-policy')).toBeNull()
    expect((await call('/assets/font.woff2')).headers.get('content-type')).toBe('font/woff2')
    expect((await call('/sw.js')).headers.get('cache-control')).toBe('no-cache')
    const manifest = await call('/manifest.webmanifest')
    expect(manifest.headers.get('cache-control')).toBe('no-cache')
    expect(manifest.headers.get('content-type')).toBe('application/manifest+json')
  })

  test('HEAD answers the headers without a body', async () => {
    const response = await call('/', { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })

  test('a path that leaves the build is 404', async () => {
    for (const path of [
      '/..%2fsecret.txt',
      '/%2e%2e%2fsecret.txt',
      '/assets%2f..%2f..%2fsecret.txt',
      '/%2e%2e/secret.txt',
      '/..%5csecret.txt',
      '/a%00b.js',
      '/%zz',
    ]) {
      const response = await call(path)
      expect([path, response.status]).toEqual([path, 404])
      expect(await response.text()).not.toContain('outside the build')
    }
  })

  test('serves without any identity header', async () => {
    expect((await call('/')).status).toBe(200)
    expect((await call('/health')).status).toBe(200)
  })

  test('the visit mark is forwarded as the one write on /v1/since; every other write there is 405', async () => {
    forwarded = []
    const json = { 'content-type': 'application/json' }
    const visit = await call('/v1/since/visit', { method: 'POST', headers: json, body: '{}' })
    expect(visit.status).toBe(200)
    expect(forwarded.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
      ['POST', '/v1/since/visit'],
    ])
    forwarded = []
    for (const [method, path] of [
      ['POST', '/v1/since'],
      ['PUT', '/v1/since/visit'],
      ['DELETE', '/v1/since/visit'],
      ['PATCH', '/v1/since/visit'],
      ['POST', '/v1/since/visit/extra'],
    ] as const) {
      const response = await call(path, { method, headers: json, body: method === 'DELETE' ? undefined : '{}' })
      expect([method, path, response.status]).toEqual([method, path, 405])
    }
    expect(forwarded).toEqual([])
  })

  test('"not now" on a matter is forwarded as a write, and nothing else under /v1/matters is', async () => {
    forwarded = []
    const json = { 'content-type': 'application/json' }
    expect(
      (await call('/v1/matters/errand_1/later', { method: 'POST', headers: json, body: '{"now":true}' })).status,
    ).toBe(200)
    expect(forwarded.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
      ['POST', '/v1/matters/errand_1/later'],
    ])
    expect((await call('/v1/matters/errand_1', { method: 'POST', headers: json, body: '{}' })).status).toBe(405)
  })

  test('his Run, the look at a check and the old button are forwarded as writes', async () => {
    forwarded = []
    const json = { 'content-type': 'application/json' }
    const paths = ['/v1/errands/errand_1/push', '/v1/errands/errand_1/check', '/v1/desk/push']
    for (const path of paths) expect((await call(path, { method: 'POST', headers: json, body: '{}' })).status).toBe(200)
    expect(forwarded.map((request) => new URL(request.url).pathname)).toEqual(paths)
  })

  test('an owner gate is answered from the page', async () => {
    forwarded = []
    const json = { 'content-type': 'application/json' }
    const response = await call('/v1/gates/gate_1/answer', { method: 'POST', headers: json, body: '{"answer":"yes"}' })
    expect(response.status).toBe(200)
    expect(forwarded.map((request) => new URL(request.url).pathname)).toEqual(['/v1/gates/gate_1/answer'])
    expect((await call('/v1/gates/gate_1', { method: 'POST', headers: json, body: '{}' })).status).toBe(405)
  })

  test('every write method is 405, whatever the path', async () => {
    forwarded = []
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      for (const path of ['/v1/issues', '/signals', '/slots/x', '/']) {
        const response = await call(path, { method })
        expect([method, path, response.status]).toEqual([method, path, 405])
      }
    }
    expect(forwarded).toEqual([])
  })

  test('/health and /v1/* are forwarded; the client credentials are the forward closure’s business', async () => {
    forwarded = []
    const response = await call('/v1/stream?since=3', { headers: { authorization: 'Bearer client-token' } })
    expect(await response.text()).toBe('api')
    expect(forwarded).toHaveLength(1)
    expect(new URL(forwarded[0]?.url ?? '').pathname + new URL(forwarded[0]?.url ?? '').search).toBe(
      '/v1/stream?since=3',
    )
    expect((await call('/health')).status).toBe(200)
    expect(forwarded).toHaveLength(2)
  })

  test('the forward receives the request’s abort signal', async () => {
    const aborted = new AbortController()
    forwarded = []
    await call('/v1/stream', { signal: aborted.signal })
    const seen = forwarded[0]?.signal
    expect(seen?.aborted).toBe(false)
    aborted.abort()
    expect(seen?.aborted).toBe(true)
  })

  test('nothing outside /health and /v1 is forwarded', async () => {
    forwarded = []
    expect((await call('/signals')).status).toBe(200) // the SPA fallback
    expect((await call('/issues/1/ship')).status).toBe(200)
    expect((await call('/openapi/json')).status).toBe(200) // an extension-less path is the app's
    expect((await call('/v10/needs')).status).toBe(200)
    expect((await call('/healthz.json')).status).toBe(404)
    expect(forwarded).toEqual([])
  })

  test('a build that is not there is 503', async () => {
    const missing = consoleHandler({
      dir: join(dir, 'nope'),
      forward: async () => new Response(),
      marks: async () => new Response(),
    })
    const response = await missing(new Request('http://console.test/'))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'the Console is not built' })
  })
})

describe('compression', () => {
  const asset = (encoding?: string, init: RequestInit = {}) =>
    call('/assets/big.js', { ...init, headers: encoding ? { 'accept-encoding': encoding } : {} })

  test('brotli and gzip round-trip a static asset, and keep its headers', async () => {
    const br = await asset('gzip, deflate, br')
    expect(br.headers.get('content-encoding')).toBe('br')
    expect(br.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(br.headers.get('x-content-type-options')).toBe('nosniff')
    const brBytes = new Uint8Array(await br.arrayBuffer())
    expect(brBytes.byteLength).toBeLessThan(BIG_JS.length)
    expect(br.headers.get('content-length')).toBe(String(brBytes.byteLength))
    expect(brotliDecompressSync(brBytes).toString()).toBe(BIG_JS)

    const gz = await asset('gzip;q=0.8')
    expect(gz.headers.get('content-encoding')).toBe('gzip')
    expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).toString()).toBe(BIG_JS)

    // the second answer comes from the cache and is the same bytes
    expect(new Uint8Array(await (await asset('br')).arrayBuffer())).toEqual(brBytes)
  })

  test('nothing without a usable accept-encoding, and vary says so', async () => {
    for (const encoding of [undefined, 'identity', 'br;q=0, gzip;q=0']) {
      const response = await asset(encoding)
      expect(response.headers.get('content-encoding')).toBeNull()
      expect(response.headers.get('vary')).toContain('accept-encoding')
      expect(await response.text()).toBe(BIG_JS)
    }
    const gz = await asset('br;q=0, gzip')
    expect(gz.headers.get('content-encoding')).toBe('gzip')
    expect(gz.headers.get('vary')).toContain('accept-encoding')
  })

  test('HEAD is untouched', async () => {
    const response = await asset('br, gzip', { method: 'HEAD' })
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(BIG_JS)))
  })

  test('a body under 1 KiB is untouched', async () => {
    const small = await call('/assets/app.js', { headers: { 'accept-encoding': 'br, gzip' } })
    expect(small.headers.get('content-encoding')).toBeNull()
    expect(await small.text()).toBe('export {}')
    const api = await call('/health', { headers: { 'accept-encoding': 'gzip' } })
    expect(api.headers.get('content-encoding')).toBeNull()
    expect(await api.text()).toBe('api')
  })

  test('a forwarded JSON body over 1 KiB is gzipped', async () => {
    const response = await call('/v1/big', { headers: { 'accept-encoding': 'gzip' } })
    expect(response.headers.get('content-encoding')).toBe('gzip')
    expect(response.headers.get('vary')).toContain('accept-encoding')
    expect(gunzipSync(new Uint8Array(await response.arrayBuffer())).toString()).toBe(BIG_JSON)
  })

  test('an event stream passes through untouched', async () => {
    const response = await call('/v1/stream-big', { headers: { 'accept-encoding': 'br, gzip' } })
    expect(response.headers.get('content-encoding')).toBeNull()
    expect(response.headers.get('vary')).toBeNull()
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toContain('event: hello')
  })

  test('a 304 from the API keeps its status, etag and cache-control through the listener', async () => {
    const response = await call('/v1/picture', { headers: { 'if-none-match': '"abc"' } })
    expect(response.status).toBe(304)
    expect(response.headers.get('etag')).toBe('"abc"')
    expect(response.headers.get('cache-control')).toBe('private, no-cache')
  })

  test('an API answer is no-store, and the stream keeps its own cache-control', async () => {
    expect((await call('/v1/needs')).headers.get('cache-control')).toBe('no-store')
    expect((await call('/health')).headers.get('cache-control')).toBe('no-store')
    expect((await call('/v1/big', { headers: { 'accept-encoding': 'gzip' } })).headers.get('cache-control')).toBe(
      'no-store',
    )
    expect((await call('/v1/stream-big')).headers.get('cache-control')).toBe('no-cache')
  })
})

const PEER = '100.101.102.103'
const PEER_V6 = 'fd7a:115c:a1e0::beef'
const OWN = '100.99.98.97'

describe('the API forward', () => {
  test('the three headers that say who asked pass the listener', async () => {
    const said = { 'x-factory-client': 'console', 'x-factory-page': 'work', 'x-factory-bundle': 'm5x2k9' }
    let seen: Request | undefined
    const forward = apiForward({
      handle: async (request) => {
        seen = request
        return new Response('ok')
      },
      origin: 'http://127.0.0.1:1',
      consoleToken: 'console-token',
    })
    await forward(new Request('http://console.test/v1/work', { headers: said }))
    for (const [name, value] of Object.entries(said)) expect(seen?.headers.get(name)).toBe(value)
  })

  /** What the API is handed for one request through the listener's forward. */
  const forwardedTo = async (method: string, headers: Record<string, string>) => {
    let seen: Request | undefined
    const forward = apiForward({
      handle: async (request) => {
        seen = request
        return new Response('ok')
      },
      origin: 'http://127.0.0.1:1',
      consoleToken: 'console-token',
      ownAddresses: () => ['127.0.0.1', OWN],
    })
    await forward(
      new Request('http://console.test/v1/decisions/decision_1/answer', {
        method,
        headers,
        body: method === 'GET' ? undefined : '{}',
      }),
    )
    return seen?.headers.get('authorization') ?? null
  }

  test("a write the tailnet's proxy brought in gets the listener's token in place of the client's", async () => {
    for (const peer of [PEER, PEER_V6, `127.0.0.1, ${PEER}`]) {
      const headers = { authorization: 'Bearer client-token', 'x-forwarded-for': peer }
      expect(await forwardedTo('POST', headers), peer).toBe('Bearer console-token')
      expect(await forwardedTo('DELETE', headers), peer).toBe('Bearer console-token')
    }
  })

  test('any other write keeps its own bearer and gets no token', async () => {
    const local: Record<string, string>[] = [
      {},
      { 'x-forwarded-for': '127.0.0.1' },
      { 'x-forwarded-for': '::1' },
      { 'x-forwarded-for': '192.0.2.7' },
      { 'x-forwarded-for': OWN },
      { 'x-forwarded-for': `${PEER}, 127.0.0.1` },
      { 'tailscale-user-login': 'someone@example.com' },
    ]
    for (const headers of local) {
      const said = JSON.stringify(headers)
      const own = { ...headers, authorization: 'Bearer client-token' }
      expect(await forwardedTo('POST', own), said).toBe('Bearer client-token')
      expect(await forwardedTo('DELETE', headers), said).toBeNull()
    }
  })

  test('drops the client credentials of a read, sets its own token, keeps path, query and signal', async () => {
    let seen: Request | undefined
    const forward = apiForward({
      handle: async (request) => {
        seen = request
        return new Response('ok')
      },
      origin: 'http://127.0.0.1:1',
      consoleToken: 'console-token',
    })
    const client = new AbortController()
    await forward(
      new Request('http://console.test/v1/stream?since=3', {
        headers: {
          authorization: 'Bearer client-token',
          cookie: 'a=b',
          'tailscale-user-login': 'someone@example.com',
          'tailscale-user-name': 'Owner',
          accept: 'text/event-stream',
        },
        signal: client.signal,
      }),
    )
    expect(seen?.url).toBe('http://127.0.0.1:1/v1/stream?since=3')
    expect(seen?.headers.get('authorization')).toBe('Bearer console-token')
    expect(seen?.headers.get('cookie')).toBeNull()
    expect([...(seen?.headers.keys() ?? [])].filter((name) => name.startsWith('tailscale-'))).toEqual([])
    expect(seen?.headers.get('accept')).toBe('text/event-stream')
    expect(seen?.signal.aborted).toBe(false)
    client.abort()
    expect(seen?.signal.aborted).toBe(true)
  })

  test('reads and proxied writes carry the console token; a local write keeps its own authorization; no mark is set or kept', async () => {
    let seen: Request | undefined
    const forward = apiForward({
      handle: async (request) => {
        seen = request
        return new Response('ok')
      },
      origin: 'http://127.0.0.1:1',
      consoleToken: 'console-token',
      ownAddresses: () => [OWN],
    })
    for (const method of ['GET', 'HEAD', 'POST']) {
      for (const peer of [false, true]) {
        const answer = await forward(
          new Request('http://console.test/v1/since/visit', {
            method,
            headers: { authorization: 'Bearer client-token', ...(peer ? { 'x-forwarded-for': PEER } : {}) },
            body: method === 'POST' ? '{}' : undefined,
          }),
        )
        const token = method !== 'POST' || peer ? 'Bearer console-token' : 'Bearer client-token'
        expect([method, peer, seen?.headers.get('authorization')]).toEqual([method, peer, token])
        expect(seen?.headers.get('x-factory-no-visit')).toBeNull()
        // a page that is no tailnet peer is told its writes get no token
        expect([peer, answer.headers.get('x-factory-writes')]).toEqual([peer, peer ? null : 'none'])
      }
    }
  })
})

describe('the writes the listener takes', () => {
  test('a picture of a message goes through up to 6 MB, every other write up to 64 KiB', async () => {
    const init = (size: number) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(size),
    })
    expect((await call('/v1/threads/files', init(5 * 1024 * 1024))).status).toBe(200)
    expect((await call('/v1/threads/files', init(6 * 1024 * 1024 + 1))).status).toBe(413)
    expect((await call('/v1/threads/1/messages', init(100 * 1024))).status).toBe(413)
    expect((await call('/v1/threads', init(100 * 1024))).status).toBe(413)
  })

  /** The listener with its real forward; answers the authorization the API was handed, or the listener's own status. */
  const sent = async (method: string, path: string, headers: Record<string, string>) => {
    let seen: Request | undefined
    const listener = consoleHandler({
      dir: '/nonexistent',
      marks: async () => new Response(),
      forward: apiForward({
        handle: async (request) => {
          seen = request
          return new Response('ok')
        },
        origin: 'http://127.0.0.1:1',
        consoleToken: 'console-token',
        ownAddresses: () => [OWN],
      }),
    })
    const response = await listener(
      new Request(`http://console.test${path}`, { method, headers, body: method === 'DELETE' ? undefined : '{}' }),
    )
    return { status: response.status, authorization: seen?.headers.get('authorization') ?? null, seen }
  }

  test("a decision answered with only a content-type header, as the phone's button sends it, arrives", async () => {
    const got = await sent('POST', '/v1/decisions/decision_1/answer', {
      'content-type': 'application/json',
      'x-forwarded-for': PEER,
    })
    expect([got.status, got.authorization]).toEqual([200, 'Bearer console-token'])
    expect(await got.seen?.text()).toBe('{}')
  })

  test("a write from the mini's own address gets no token", async () => {
    const got = await sent('POST', '/v1/decisions/decision_1/answer', {
      'content-type': 'application/json',
      'x-forwarded-for': OWN,
    })
    expect([got.seen !== undefined, got.authorization]).toEqual([true, null])
  })

  test('each write row is forwarded with any id, and no deeper path', async () => {
    const headers = { 'content-type': 'application/json' }
    for (const [method, path] of [
      ['PATCH', '/v1/artifacts/artifact_1/annotations/annotation_1'],
      ['DELETE', '/v1/accounts/max-1/mode'],
      ['POST', '/signals/signal_1/promote'],
      ['PUT', '/v1/threads/1/notes'],
      ['POST', '/v1/threads/1/rhythm'],
      // a chat's menu
      ['POST', '/v1/threads/4/end'],
      ['POST', '/v1/threads/4/split'],
      ['POST', '/v1/threads/4/join'],
      ['POST', '/v1/threads/4/undo'],
      ['POST', '/v1/threads/4/move'],
      ['POST', '/v1/threads/4/pass'],
      ['POST', '/v1/threads/4/pin'],
      ['POST', '/v1/threads/4/put-away'],
      ['POST', '/v1/threads/4/put-back'],
      ['POST', '/v1/threads/4/unpin'],
      ['POST', '/v1/threads/4/unread'],
      ['POST', '/v1/artifacts/a1/unread'],
      ['DELETE', '/v1/artifacts/a1/unread'],
      ['POST', '/v1/artifact-collections/c1/unread'],
      ['DELETE', '/v1/artifact-collections/c1/unread'],
      ['DELETE', '/v1/insights/1/not-useful'],
      ['POST', '/v1/not-useful'],
      ['POST', '/v1/not-useful/undo'],
      ['POST', '/v1/limits/2026-12-25T10/correct'],
      ['DELETE', '/v1/limits/2026-12-25T10/correct'],
      ['POST', '/v1/products/argo/pin'],
      ['POST', '/v1/products/argo/unpin'],
    ] as const) {
      expect([path, (await sent(method, path, headers)).status]).toEqual([path, 200])
      expect([path, (await sent(method, `${path}/more`, headers)).status]).toEqual([path, 405])
    }
  })
})

describe('the toolbar pass-through', () => {
  const json = { 'content-type': 'application/json' }
  const passed = async (path: string, init: RequestInit) => {
    marked = []
    forwarded = []
    const response = await call(path, init)
    expect(forwarded).toEqual([])
    return { status: response.status, response, seen: marked[0] }
  }

  test('a read goes to the marks handler with its query and headers, the stream and the ETag untouched', async () => {
    const script = await passed('/marks/toolbar.js', { headers: { 'if-none-match': '"one"' } })
    expect(script.response.headers.get('etag')).toBe('"one"')
    expect(script.response.headers.get('cache-control')).toBeNull()
    expect(script.seen?.headers.get('if-none-match')).toBe('"one"')

    const answers = await passed('/marks/r/software-factory/answers?path=%2Fwork', { method: 'HEAD' })
    expect([answers.seen?.method, new URL(answers.seen?.url ?? '').search]).toEqual(['HEAD', '?path=%2Fwork'])

    const stream = await passed('/marks/r/software-factory/sessions/1/events', {
      headers: { accept: 'text/event-stream', 'last-event-id': '4', 'accept-encoding': 'br, gzip' },
    })
    expect(stream.response.headers.get('content-type')).toBe('text/event-stream')
    expect(stream.response.headers.get('content-encoding')).toBeNull()
    expect(stream.seen?.headers.get('last-event-id')).toBe('4')
  })

  test('a same-origin write goes on with its body, up to 256 KiB', async () => {
    const headers = { ...json, 'sec-fetch-site': 'same-origin', origin: 'http://console.test', host: 'console.test' }
    for (const method of ['POST', 'PATCH']) {
      const body = 'x'.repeat(262_144)
      const write = await passed('/marks/r/software-factory/submit', { method, headers, body })
      expect([write.status, write.seen?.method, (await write.seen?.text())?.length]).toEqual([200, method, 262_144])
    }
    const removed = await passed('/marks/r/software-factory/annotations/mark_1', { method: 'DELETE' })
    expect([removed.status, removed.seen?.method]).toEqual([200, 'DELETE'])
  })

  test('a cross-site, non-JSON or oversized write and another method never reach it', async () => {
    const path = '/marks/r/software-factory/submit'
    const refused: [number, RequestInit][] = [
      [403, { method: 'POST', headers: { ...json, 'sec-fetch-site': 'cross-site' }, body: '{}' }],
      [403, { method: 'DELETE', headers: { origin: 'http://elsewhere.test', host: 'console.test' } }],
      [415, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }],
      [413, { method: 'POST', headers: json, body: 'x'.repeat(262_145) }],
      [405, { method: 'PUT', headers: json, body: '{}' }],
    ]
    for (const [status, init] of refused) {
      const answer = await passed(path, init)
      expect([init.method, answer.status, answer.seen]).toEqual([init.method, status, undefined])
    }
  })

  test('no cookie or tailscale header goes on', async () => {
    const headers = { ...json, cookie: 'a=b', 'tailscale-user-login': 'someone@example.com' }
    for (const method of ['GET', 'POST']) {
      const answer = await passed('/marks/r/software-factory/sessions', {
        method,
        headers,
        body: method === 'GET' ? undefined : '{}',
      })
      expect(answer.seen?.headers.get('cookie')).toBeNull()
      expect(answer.seen?.headers.get('tailscale-user-login')).toBeNull()
    }
  })

  test('nothing else under /marks passes', async () => {
    for (const path of ['/marks', '/marks/other', '/marks/toolbar.js.map', '/marks/r']) {
      const answer = await passed(path, {})
      expect([path, answer.status, answer.seen]).toEqual([path, 404, undefined])
    }
    expect((await passed('/marks/other', { method: 'POST', headers: json, body: '{}' })).status).toBe(405)
  })
})

describe('the page CSP and image hosts', () => {
  test('the page allows the toolbar: its script and calls from itself, its inline styles', async () => {
    const policy = (await call('/')).headers.get('content-security-policy') ?? ''
    for (const directive of ["script-src 'self';", "style-src 'self' 'unsafe-inline';", "connect-src 'self';"]) {
      expect(policy).toContain(directive)
    }
  })

  const policy = async (path: string, imageHosts?: string[]) => {
    const handler = consoleHandler({
      dir: join(dir, 'build'),
      forward: async () => new Response(),
      marks: async () => new Response(),
      imageHosts,
    })
    const response = await handler(new Request(`http://127.0.0.1${path}`))
    return response.headers.get('content-security-policy') ?? ''
  }

  test('img-src is self and data: until a host is listed', async () => {
    expect(await policy('/')).toContain("img-src 'self' data:;")
  })

  test('a listed host is added to the page img-src over https, and the frame stays data: only', async () => {
    const hosts = ['images.example.com', '*.cdn.example.com']
    expect(await policy('/', hosts)).toContain(
      "img-src 'self' data: https://images.example.com https://*.cdn.example.com;",
    )
    expect(await policy('/frame.html', hosts)).toContain('img-src data:;')
  })
})

describe('console settings', () => {
  test('the port defaults to 7795 and the dir to apps/console/dist', () => {
    const settings = loadConsoleSettings({})
    expect(settings.port).toBe(7795)
    expect(settings.dir).toMatch(/apps\/console\/dist$/)
  })

  test('the two keys are read', () => {
    expect(loadConsoleSettings({ FACTORY_CONSOLE_PORT: '9000', FACTORY_CONSOLE_DIR: '/tmp/x' })).toEqual({
      port: 9000,
      dir: '/tmp/x',
      imageHosts: [],
    })
  })

  test('image hosts default to none and are read as a lower-cased list', () => {
    expect(loadConsoleSettings({}).imageHosts).toEqual([])
    expect(
      loadConsoleSettings({ FACTORY_CONSOLE_IMAGE_HOSTS: ' Images.Example.com, *.cdn.example.com ,' }).imageHosts,
    ).toEqual(['images.example.com', '*.cdn.example.com'])
  })

  test('an image host that is not a bare host refuses', () => {
    for (const bad of [
      '*',
      'https://a.example.com',
      'a.example.com:443',
      'a.example.com/x',
      '*.com',
      'localhost',
      'a.example.com; script-src *',
    ]) {
      expect(() => loadConsoleSettings({ FACTORY_CONSOLE_IMAGE_HOSTS: bad })).toThrow(/FACTORY_CONSOLE_IMAGE_HOSTS/)
    }
  })

  test('a bad port refuses', () => {
    expect(() => loadConsoleSettings({ FACTORY_CONSOLE_PORT: 'abc' })).toThrow(/FACTORY_CONSOLE_PORT/)
  })
})
