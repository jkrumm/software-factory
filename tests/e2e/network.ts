import { expect } from '@playwright/test'
import type { Page, Request } from '@playwright/test'

/**
 * The change stream (and the story stream of an agent at work) is a `fetch` that stays open, so Playwright's `networkidle` never comes (it leaves out only an
 * `EventSource`). This is the same wait without the stream: no other request open for half a second.
 */
const QUIET_MS = 500

const open = new WeakMap<Page, { requests: Set<Request>; changedAt: number }>()

/** Follows a page's requests; the `page` fixture does it, a page a test makes itself needs it before its first load. */
export function watchNetwork(page: Page): void {
  const seen = { requests: new Set<Request>(), changedAt: Date.now() }
  open.set(page, seen)
  page.on('request', (request) => {
    // the change stream, and the story stream of an agent at work
    if (/\/v1\/(stream|sessions\/[^/]+\/story\/stream)/.test(request.url())) return
    seen.requests.add(request)
    seen.changedAt = Date.now()
  })
  const done = (request: Request) => {
    if (seen.requests.delete(request)) seen.changedAt = Date.now()
  }
  page.on('requestfinished', done)
  page.on('requestfailed', done)
}

export async function networkQuiet(page: Page, options: { timeout?: number } = {}): Promise<void> {
  const seen = open.get(page)
  if (!seen) throw new Error('networkQuiet: the page is not watched (watchNetwork)')
  await page.waitForLoadState('load')
  await expect
    .poll(() => seen.requests.size === 0 && Date.now() - seen.changedAt >= QUIET_MS, {
      intervals: [50],
      timeout: options.timeout,
    })
    .toBe(true)
}
