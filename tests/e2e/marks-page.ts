/**
 * A page that stands in for a dev server of one app: it loads the factory's toolbar script and passes every `/marks` call
 * on to the marks listener unchanged, as a dev server's own pass-through does (streamed, so the event stream works).
 */

/** The repo the page marks tests use: no other file's tests read it. */
export const PAGE_REPO = 'haven'

export interface MarksPage {
  url: string
  stop(): Promise<void>
}

const html = (repo: string) => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Fixture page</title></head>
  <body>
    <main>
      <h1 data-testid="hero-title" data-src-file="apps/site/src/pages/index.astro" data-src-loc="12:3">Plans for every team</h1>
      <p data-testid="intro">Pick the plan that fits how many people work on your project.</p>
      <p data-testid="note">You can change it at any time.</p>
    </main>
    <script src="/marks/toolbar.js" data-repo="${repo}"></script>
  </body>
</html>`

export function startMarksPage(input: { marksUrl: string; repo: string }): MarksPage {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // the event stream stays open
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (!url.pathname.startsWith('/marks/')) {
        return new Response(html(input.repo), { headers: { 'content-type': 'text/html; charset=utf-8' } })
      }
      const headers = new Headers(request.headers)
      headers.delete('host')
      headers.set('accept-encoding', 'identity')
      const upstream = await fetch(`${input.marksUrl}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      })
      const answered = new Headers(upstream.headers)
      for (const name of ['content-length', 'content-encoding', 'transfer-encoding']) answered.delete(name)
      return new Response(upstream.body, { status: upstream.status, headers: answered })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
}
