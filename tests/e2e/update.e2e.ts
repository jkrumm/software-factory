import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { patient } from '../scenarios/patience.ts'
import { serveBuild } from './build-swap.ts'
import { expect, test } from './fixtures.ts'
import { nav } from './shell-support.ts'

/**
 * The Console is current without a hard reload (Issue 1800): a build swapped under an open page takes over by itself, an
 * update that cannot be applied says so with one button, and data older than its poll interval is said to be old.
 * The clock is the page's: a minute of "waiting" passes in a fast-forward, the worker's install takes real time.
 */
const buildOf = (page: Page): Promise<string | null> =>
  page
    .locator('[data-build]')
    .first()
    .getAttribute('data-build', { timeout: 1000 })
    .catch(() => null)

/** The worker's three places as the page sees them: a new one stuck installing, waiting, or active and unheard. */
const workerOf = (page: Page): Promise<string> =>
  page
    .evaluate<string>(
      `navigator.serviceWorker.getRegistration().then((r) =>
        \`installing \${r?.installing?.state}, waiting \${r?.waiting?.state}, active \${r?.active?.state}\`)`,
    )
    .catch((error: Error) => error.message)

async function openUnderClock(page: Page, url: string): Promise<string> {
  await page.clock.install()
  await page.goto(`${url}/needs-you`)
  await expect(nav(page)).toBeVisible()
  await page.waitForFunction('navigator.serviceWorker.controller !== null')
  const id = await buildOf(page)
  if (!id) throw new Error('the header names no build')
  return id
}

const takeovers = [
  { name: 'a build swapped under an open page is the one on screen once its tab is hidden, with no reload by hand' },
  { name: 'a new worker left waiting is asked again and takes over', staysWaiting: true },
]

for (const { name, staysWaiting } of takeovers) {
  test(name, async ({ page, consoleUrl }, info) => {
    info.setTimeout(patient(90_000))
    const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
    const site = await serveBuild(dir, consoleUrl)
    try {
      const before = await openUnderClock(page, site.url)
      const after = await site.swap(before, { staysWaiting })
      expect(after).not.toBe(before)
      // a minute passes: the window asks for a new worker and takes it, and a reading tab stays on its bundle until it is hidden
      await expect
        .poll(
          async () => {
            await page.clock.fastForward(10_000).catch(() => undefined)
            await page
              .evaluate(
                `(() => {
                Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
                document.dispatchEvent(new Event('visibilitychange'))
              })()`,
              )
              .catch(() => undefined)
            return buildOf(page)
          },
          { timeout: patient(60_000), intervals: [500] },
        )
        .toBe(after)
        .catch(async (error: Error) => {
          // a takeover that never comes says how far the new worker got (Issues 5575 and 7555)
          throw new Error(`${error.message}\nworker: ${await workerOf(page)}\n${await site.fetched(after)}`, {
            cause: error,
          })
        })
      await expect(nav(page)).toBeVisible()
      await expect(page.getByTestId('update-notice')).toHaveCount(0)
    } finally {
      await site.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test('an update that cannot be applied for two minutes says so, and its button loads the new build', async ({
  page,
  consoleUrl,
}, info) => {
  info.setTimeout(patient(90_000))
  const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
  const site = await serveBuild(dir, consoleUrl)
  try {
    const before = await openUnderClock(page, site.url)
    // a draft in a field: the page must not reload under it
    await page.evaluate(`{
      const field = document.createElement('textarea')
      field.value = 'half a sentence'
      document.body.append(field)
      field.focus()
    }`)
    const after = await site.swap(before)
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(20_000)
          return page.getByTestId('update-notice').count()
        },
        { timeout: patient(60_000), intervals: [500] },
      )
      .toBe(1)
    expect(await buildOf(page)).toBe(before)
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect.poll(() => buildOf(page), { timeout: patient(30_000) }).toBe(after)
    await expect(page.getByTestId('update-notice')).toHaveCount(0)
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

// no service worker: it claims the page a moment after load, and `page.route` sees no request it answers
test.describe('old data', () => {
  test.use({ serviceWorkers: 'block' })

  test('data older than its poll interval is said to be old, and the notice says which reads', async ({ page }) => {
    await page.clock.install()
    // the screen's own read lands first and every other one after it, so it is the oldest whatever else the shell reads.
    // One handler for all of them: the shell's reads wait until the clock has moved, then land fresh, and the screen's
    // read is the one that fails, so it alone is stale. No second route is installed over a held one.
    const first = page.waitForResponse('**/v1/needs')
    let failScreen = false
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const held: Promise<void>[] = []
    await page.route('**/v1/**', (route) => {
      if (new URL(route.request().url()).pathname === '/v1/needs') return failScreen ? route.abort() : route.fallback()
      const continued = first.then(() => released).then(() => route.fallback())
      held.push(continued)
      return continued
    })
    await page.goto('/needs-you')
    await expect(nav(page)).toBeVisible()
    await expect(page.locator('article').first()).toBeVisible()
    await expect(page.getByTestId('stale-notice')).toHaveCount(0)
    failScreen = true
    await page.clock.fastForward(150_000)
    release()
    await Promise.all(held)
    await expect(page.getByTestId('stale-notice')).toContainText('Needs you')
    await expect(page.getByTestId('build-age')).toHaveCount(0)
  })
})
