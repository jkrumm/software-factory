import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { marksHandler } from '../src/api/marks.ts'
import type { MarksWire } from '../src/app/marks-wire.ts'

const URL_OF = 'http://marks.test/marks/toolbar.js'
const SCRIPT = `console.log("toolbar");\n${'// padding to pass the compression floor\n'.repeat(80)}`

let dir: string
let built: string
const drain = new AbortController()

/** The route reads no use case: a wire that fails the test if it is called. */
const uses = new Proxy(
  {},
  { get: () => () => Promise.reject(new Error('the toolbar route calls no use case')) },
) as MarksWire

const handle = (toolbar: string) =>
  marksHandler({ uses, send: { submit: () => Promise.reject(new Error('unused')) }, signal: drain.signal, toolbar })
const get = (toolbar: string, headers: Record<string, string> = {}, method = 'GET') =>
  handle(toolbar)(new Request(URL_OF, { method, headers }))

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'marks-toolbar-'))
  built = join(dir, 'toolbar.js')
  await writeFile(built, SCRIPT)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('GET /marks/toolbar.js', () => {
  test('serves the file as javascript that is revalidated every load', async () => {
    const response = await get(built)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-cache')
    expect(await response.text()).toBe(SCRIPT)
    const expected = new Bun.CryptoHasher('sha256').update(SCRIPT).digest('hex')
    expect(response.headers.get('etag')).toBe(`"${expected}"`)
  })

  test('answers 304 to a matching If-None-Match, and 200 to another', async () => {
    const etag = (await get(built)).headers.get('etag') ?? ''
    const same = await get(built, { 'if-none-match': etag })
    expect(same.status).toBe(304)
    expect(same.headers.get('etag')).toBe(etag)
    expect(await same.text()).toBe('')
    expect((await get(built, { 'if-none-match': `W/${etag}` })).status).toBe(304)
    expect((await get(built, { 'if-none-match': '"other"' })).status).toBe(200)
  })

  test('a changed file has a new ETag', async () => {
    const file = join(dir, 'changed.js')
    await writeFile(file, 'one')
    const first = (await get(file)).headers.get('etag')
    await writeFile(file, 'two!')
    expect((await get(file)).headers.get('etag')).not.toBe(first)
  })

  test('is brotli or gzip when the page accepts them', async () => {
    const br = await get(built, { 'accept-encoding': 'gzip, br' })
    expect(br.headers.get('content-encoding')).toBe('br')
    expect(brotliDecompressSync(new Uint8Array(await br.arrayBuffer())).toString()).toBe(SCRIPT)
    const gz = await get(built, { 'accept-encoding': 'gzip' })
    expect(gz.headers.get('content-encoding')).toBe('gzip')
    expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).toString()).toBe(SCRIPT)
  })

  test('HEAD has no body and anything else is 405', async () => {
    const head = await get(built, {}, 'HEAD')
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await get(built, {}, 'POST')
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
  })

  test('a missing build is 503 and says so', async () => {
    const response = await get(join(dir, 'missing.js'))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'the toolbar is not built' })
  })
})
