// heavy: apps/server/test/console-camera-chrome.paths
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { consoleCamera } from '../src/adapters/remote/console-camera.ts'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'console-camera-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** The real CLIs, on a host that has them (the mini; CI has none). */
describe.skipIf(!Bun.which('shared-chrome') || !Bun.which('playwright-cli'))(
  'the Console camera on this Chrome',
  () => {
    test('a tap is followed and nothing the page sends but a read of its own origin arrives', async () => {
      const heard: string[] = []
      const elsewhere = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: () => {
          heard.push('elsewhere')
          return new Response('', { headers: { 'access-control-allow-origin': '*' } })
        },
      })
      const page = `<!doctype html><main><p id="said">before</p><pre>### Error</pre><button>Press</button></main><script>
document.querySelector('button').onclick = async () => {
  await fetch('/write', { method: 'POST' }).catch(() => {})
  await fetch('${elsewhere.url.href}').catch(() => {})
  await fetch('/read')
  document.querySelector('#said').textContent = 'tapped'
}</script>`
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (request) => {
          heard.push(`${request.method} ${new URL(request.url).pathname}`)
          return new Response(page, { headers: { 'content-type': 'text/html' } })
        },
      })
      try {
        const camera = consoleCamera({ dataDir: dir, port: server.port ?? 0 })
        const shot = await camera.take({ path: '/', width: 800, height: 600, theme: 'dark', taps: ['Press'] })
        if (!shot.ok) throw new Error(shot.error.detail)
        expect(shot.value.text).toContain('tapped')
        expect(Buffer.from(shot.value.png, 'base64').subarray(1, 4).toString()).toBe('PNG')
        expect(heard.filter((line) => line !== 'GET /favicon.ico')).toEqual(['GET /', 'GET /read'])
      } finally {
        await server.stop(true)
        await elsewhere.stop(true)
      }
    }, 240_000)
  },
)
