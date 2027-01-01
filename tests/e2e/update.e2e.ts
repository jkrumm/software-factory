import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { patient } from '../scenarios/patience.ts'
import { serveBuild } from './build-swap.ts'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'
import { chip, nav } from './shell-support.ts'

/**
 * The Console is current without a hard reload (Issue 1800): a build swapped under an open page takes over by itself, an
 * update that cannot be applied is said in the header's status, and so is data older than its poll interval.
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

/** The tab goes away, as the browser says it. */
const hideTab = (page: Page) =>
  page.evaluate(`(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  })()`)

async function openUnderClock(page: Page, url: string, path = '/yours'): Promise<string> {
  await page.clock.install()
  await page.goto(`${url}${path}`)
  await expect(nav(page)).toBeVisible()
  await page.waitForFunction('navigator.serviceWorker.controller !== null')
  const id = await buildOf(page)
  if (!id) throw new Error('the header names no build')
  return id
}

/**
 * The page asks a waiting worker while it reads nothing (Issue 12820). Chromium stops the old worker on the ask, and the
 * new one takes over when the old one reports no work. A read in that instant starts the old one again, the report is
 * skipped, and only Chromium's 5 minute timer is left: a second `skipWaiting` of the same worker does nothing. So the
 * page's clock stands still, and the ask is the page's own check on `online`, which reads nothing.
 */
async function askOnAQuietPage(page: Page): Promise<void> {
  const now = await page.evaluate<number>('Date.now()')
  await page.clock.pauseAt(now + 10_000)
  // each check is past the half-minute throttle of the one before, and no timer of a read fires
  const check = async (minute: number) => {
    await page.clock.setSystemTime(now + minute * 60_000)
    await page.evaluate(`window.dispatchEvent(new Event('online'))`)
  }
  await check(1)
  await expect.poll(() => workerOf(page), { timeout: patient(60_000) }).toContain('waiting installed')
  await networkQuiet(page)
  await check(2)
  await expect.poll(() => workerOf(page), { timeout: patient(30_000) }).toContain('waiting undefined')
}

/** Minutes pass one at a time: the reads a minute starts come back before the next one, or the page counts its server as gone. */
async function passMinutes(page: Page, count: number): Promise<void> {
  for (let left = count; left > 0; left -= 1) {
    await page.clock.fastForward(60_000)
    await networkQuiet(page)
  }
}

/**
 * A new build is served and its worker takes the open page over. The install takes real time, so a loaded host must not
 * cost the half hour: one minute asks for the worker, then small steps wait for it (Issues 13381 and 14301). A takeover
 * after the test's last tick would never be acted on.
 */
async function swapAndTakeOver(page: Page, site: Awaited<ReturnType<typeof serveBuild>>, old: string): Promise<string> {
  await page.evaluate(`{
    window.__taken = false
    navigator.serviceWorker.addEventListener('controllerchange', () => (window.__taken = true))
  }`)
  const next = await site.swap(old)
  await passMinutes(page, 1)
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(5_000)
        return page.evaluate('window.__taken === true')
      },
      { timeout: patient(60_000), intervals: [1000] },
    )
    .toBe(true)
  return next
}

/** Whole minutes the page has been open by its own clock, rounded up. */
const minutesSince = async (page: Page, loadedAt: number): Promise<number> =>
  Math.ceil(((await page.evaluate<number>('Date.now()')) - loadedAt) / 60_000)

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
      if (staysWaiting) await askOnAQuietPage(page)
      // a minute passes: the window asks for a new worker and takes it, and a reading tab stays on its bundle until it is hidden
      await expect
        .poll(
          async () => {
            await page.clock.fastForward(10_000).catch(() => undefined)
            await hideTab(page).catch(() => undefined)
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
      await expect(page.getByTestId('live-new-version')).toHaveCount(0)
    } finally {
      await site.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test('an update that cannot be applied for two minutes is said in the status, and its menu loads the new build', async ({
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
          return page.getByTestId('live-new-version').count()
        },
        { timeout: patient(60_000), intervals: [500] },
      )
      .toBe(1)
    expect(await buildOf(page)).toBe(before)
    await page.getByTestId('live-status').click()
    await page.getByRole('button', { name: 'Update now' }).click()
    await expect.poll(() => buildOf(page), { timeout: patient(30_000) }).toBe(after)
    await expect(page.getByTestId('live-new-version')).toHaveCount(0)
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('words left in a closed verdict panel hold the reload, and are there when it opens again', async ({
  page,
  consoleUrl,
}, info) => {
  info.setTimeout(patient(90_000))
  const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
  const site = await serveBuild(dir, consoleUrl)
  try {
    const { review } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
    const before = await openUnderClock(page, site.url, `/artifacts/${review}`)
    const verdict = page.getByRole('button', { name: 'Give your verdict' })
    const note = page.getByRole('textbox', { name: 'Verdict note' })
    await verdict.click()
    await note.fill('half a sentence')
    await page.keyboard.press('Escape')
    await expect(note).toHaveCount(0)
    await site.swap(before)
    // the status says it once the new worker has been in for two minutes: from here a hidden tab would load it
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(20_000)
          return page.getByTestId('live-new-version').count()
        },
        { timeout: patient(60_000), intervals: [500] },
      )
      .toBe(1)
    await hideTab(page)
    // a reload would be under way by now: the page's network has settled again
    await networkQuiet(page)
    expect(await buildOf(page)).toBe(before)
    await verdict.click()
    await expect(note).toHaveValue('half a sentence')
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a page nobody touches for 30 minutes loads the new build where it was, and not over words or a dialog', async ({
  page,
  consoleUrl,
}, info) => {
  info.setTimeout(patient(180_000))
  const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
  const site = await serveBuild(dir, consoleUrl)
  try {
    const { review } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
    const before = await openUnderClock(page, site.url, `/artifacts/${review}`)
    const document = page.locator('[data-scroll-restoration-id="artifact-document"]')
    await expect(page.locator('main header h2').first()).toHaveText('Weather rollout')
    const middle = await document.evaluate((element) => {
      element.scrollTop = (element.scrollHeight - element.clientHeight) / 2
      return element.scrollTop
    })
    expect(middle).toBeGreaterThan(300)
    const loadedAt = await page.evaluate<number>('Date.now()')
    const after = await swapAndTakeOver(page, site, before)
    await passMinutes(page, 29 - (await minutesSince(page, loadedAt)))
    expect(await buildOf(page)).toBe(before)
    await passMinutes(page, 32 - (await minutesSince(page, loadedAt)))
    await expect.poll(() => buildOf(page), { timeout: patient(30_000) }).toBe(after)
    await expect(page).toHaveURL(new RegExp(`/artifacts/${review}$`))
    await expect.poll(async () => Math.abs((await document.evaluate((e) => e.scrollTop)) - middle)).toBeLessThan(28)

    // the next build: words in a chat's box, then an open dialog, each hold it past the half hour
    await page.goto(`${site.url}/chats?for=argo`)
    const box = page.getByRole('textbox', { name: 'New chat' })
    await box.fill('half a sentence')
    await page.evaluate('window.__held = true')
    await swapAndTakeOver(page, site, after)
    await passMinutes(page, 35)
    await expect(page.getByTestId('live-new-version')).toHaveCount(1)
    expect(await page.evaluate('window.__held')).toBe(true)
    await box.fill('')
    await page.evaluate(`{
      const dialog = document.createElement('dialog')
      dialog.open = true
      dialog.textContent = 'open'
      document.body.append(dialog)
    }`)
    await passMinutes(page, 35)
    expect(await page.evaluate('window.__held')).toBe(true)
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a hand inside an HTML artifact keeps the page around it on its build', async ({ page, consoleUrl }, info) => {
  info.setTimeout(patient(180_000))
  const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
  const site = await serveBuild(dir, consoleUrl)
  try {
    const { links } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
    const before = await openUnderClock(page, site.url, `/artifacts/${links}`)
    const heading = page.frameLocator('iframe[title="Artifact"]').getByRole('heading', { level: 1 })
    await expect(heading).toBeVisible()
    // registered after the app's own listener, so the app has heard the hand once this has
    await page.evaluate(`window.addEventListener('message', (e) => {
      if (e.data?.type === 'factory.input') window.__hand = true
    })`)
    const loadedAt = await page.evaluate<number>('Date.now()')
    await swapAndTakeOver(page, site, before)
    await passMinutes(page, 25 - (await minutesSince(page, loadedAt)))
    await heading.click()
    await expect.poll(() => page.evaluate('window.__hand === true')).toBe(true)
    // past the half hour since the load, not since the hand
    await passMinutes(page, 15)
    await expect(page.getByTestId('live-new-version')).toHaveCount(1)
    expect(await buildOf(page)).toBe(before)
    await passMinutes(page, 17)
    await expect.poll(() => buildOf(page), { timeout: patient(30_000) }).not.toBe(before)
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

// no service worker: it claims the page a moment after load, and `page.route` sees no request it answers
test.describe('old data', () => {
  test.use({ serviceWorkers: 'block' })

  test('data older than its poll interval is said to be old, and the status menu says which reads', async ({
    page,
  }) => {
    await page.clock.install()
    // the screen's own read lands first and every other one after it, so it is the oldest whatever else the shell reads.
    // One handler for all of them: the shell's reads wait until the clock has moved, then land fresh, and the screen's
    // read is the one that fails, so it alone is stale. No second route is installed over a held one.
    const first = page.waitForResponse('**/v1/yours')
    let failScreen = false
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const held: Promise<void>[] = []
    // The screen's read is refused with an answer, never aborted: a dropped connection is a server restart to the page. A
    // read that falls due with others goes inside `/v1/batch`, so it is refused there too.
    // 409: a 401, 403 or 404 stops a read's polling, and a read that is not polled is never old
    const refused = { status: 409, body: {} }
    await page.route('**/v1/**', (route) => {
      const { pathname, searchParams } = new URL(route.request().url())
      // never answered: a stream that connects stops the screen's polling, and a read that is not polled is never old
      if (pathname === '/v1/stream') return
      if (pathname === '/v1/yours')
        return failScreen ? route.fulfill({ status: refused.status, json: refused.body }) : route.fallback()
      const passOn = async () => {
        const reads = searchParams.getAll('read')
        if (!failScreen || !reads.includes('/v1/yours')) return route.fallback()
        const response = await route.fetch()
        const { answers } = (await response.json()) as { answers: object[] }
        await route.fulfill({
          response,
          json: { answers: answers.map((one, at) => (reads[at] === '/v1/yours' ? refused : one)) },
        })
      }
      const continued = first.then(() => released).then(passOn)
      held.push(continued)
      return continued
    })
    await page.goto('/yours')
    await expect(nav(page)).toBeVisible()
    await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
    // the stream is never answered, so the screen polls
    await expect(chip(page)).toHaveText(/^(Live|Polling) \d/)
    failScreen = true
    await page.clock.fastForward(150_000)
    release()
    await Promise.all(held)
    await expect(chip(page)).toHaveText(/, \d+ min old$/)
    await page.getByTestId('live-status').click()
    await expect(page.getByTestId('live-detail')).toContainText('Yours')
    await expect(page.getByTestId('build-age')).toHaveCount(0)
  })
})
