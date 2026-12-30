import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/**
 * How fast the Console feels (Issue 659): every screen holds a skeleton while its data loads, an answer from a server newer
 * than the bundle never shows a banner before content, never an empty one.
 * Read-only: nothing here settles a need, so the files after it find the seed as it was.
 */
const OUT = join(import.meta.dir, 'out', 'screenshots')
const busy = (page: Page) => page.locator('[aria-busy="true"]')
const BANNER = /older than the server/

/** A request that is never answered: the screen stays on what it shows while it loads. */
const hang = (page: Page, pattern: RegExp) => page.route(pattern, () => undefined)

test('Yours holds its skeleton until the data arrives, and never says the Console is old', async ({ page }) => {
  await page.route('**/v1/yours', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await route.continue()
  })
  await page.goto('/yours')
  await expect(busy(page).first()).toBeVisible()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
  await expect(busy(page)).toHaveCount(0)
})

test('an answer that does not match this bundle shows the skeleton, not the update banner', async ({ page }) => {
  // the screen waits UPDATE_STALL_MS (20 s) for a new bundle before it says the Console is old: the page's clock is driven here
  await page.clock.install()
  await page.route('**/v1/yours', (route) => route.fulfill({ json: { asOf: 5, matters: 'nothing', head: null } }))
  const answered = page.waitForResponse('**/v1/yours')
  await page.goto('/yours')
  await answered
  // two frames: the page has read the answer and holds the wait, and its 20 s have begun
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  // from here only this test moves the page's clock: 1 s now and 10 s below, so a loaded host has 9 s of real time before it reaches the 20 s
  await page.clock.pauseAt(new Date(Date.now() + 1_000))
  // the screen's own skeleton: the side rail's card may still hold an empty one, as its data can miss the pause
  const screen = page.getByRole('main').locator('[aria-busy="true"]').first()
  await expect(screen).toBeVisible()
  await page.clock.fastForward(10_000)
  await expect(screen).toBeVisible()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await expect(page.getByText('Loading', { exact: true })).toHaveCount(0)
  // the wait does end: the same clock then shows the words, so the checks above were looking at the wait
  await expect(async () => {
    await page.clock.fastForward(1_000)
    await expect(page.getByText(BANNER)).toBeVisible({ timeout: 500 })
  }).toPass()
})

test('a server that only added a field is read as it is: the content shows, no update is waited for', async ({
  page,
}) => {
  await page.route('**/v1/yours', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as Record<string, unknown>
    await route.fulfill({ response, json: { ...body, addedByANewerServer: { anything: true } } })
  })
  await page.goto('/yours')
  await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await expect(busy(page)).toHaveCount(0)
})

const SCREENS = [
  { name: 'yours', path: '/yours' },
  { name: 'overview', path: '/' },
  { name: 'fast', path: '/results/fast' },
  { name: 'work', path: '/work' },
  { name: 'factory', path: '/factory' },
  { name: 'artifact', path: () => `/artifacts/${JSON.parse(process.env.E2E_ARTIFACTS ?? '{}').shotReport}` },
  { name: 'issue', path: () => `/issues/${JSON.parse(process.env.E2E_HISTORY ?? '{}').rich.replace('issue_', '')}` },
] as const

const VARIANTS = [
  { name: 'desktop-xl-dark', viewport: { width: 1800, height: 1200 }, colorScheme: 'dark' },
  { name: 'desktop-xl-light', viewport: { width: 1800, height: 1200 }, colorScheme: 'light' },
  { name: 'desktop-dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' },
  { name: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
] as const

for (const variant of VARIANTS) {
  test.describe(`skeletons ${variant.name}`, () => {
    test.use({ viewport: variant.viewport, colorScheme: variant.colorScheme })

    test('every screen on its skeleton', async ({ page }) => {
      await hang(page, /\/v1\/(?!stream)/)
      for (const { name, path } of SCREENS) {
        await page.goto(typeof path === 'function' ? path() : path)
        // on a phone Reading's list waits hidden behind the open artifact, with its own skeletons
        await expect(busy(page).filter({ visible: true }).first()).toBeVisible()
        await page.screenshot({ path: join(OUT, `skeleton-${variant.name}-${name}.png`), animations: 'disabled' })
      }
    })
  })
}
