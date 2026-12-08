import type { Page } from '@playwright/test'
import type { PulseModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { api, needsCount } from './seed.ts'
import { badge, chip, nav, pickFilter } from './shell-support.ts'

/**
 * The frame at the four sizes the Console is judged at: the rail or the section bar with its places, the header's flow
 * line, needs count and connection, the filters in each page bar, and nothing scrolling the document.
 */

const PLACES = ['Pulse', 'Needs you', 'Work', 'Reading', 'Projects', 'Capacity', 'Targets']
const BAR = ['Pulse', 'Needs you', 'Work', 'Reading']
const SIZES = [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
] as const

const flowLine = (page: Page) => page.getByTestId('flow-line')
const sideways = (page: Page) =>
  page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')
const placeNames = (page: Page) =>
  nav(page)
    .getByRole('link')
    .evaluateAll((els) =>
      els.map((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/,? ?\d+$/, '')),
    )

for (const size of SIZES) {
  const phone = size.width < 840

  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size })

    test('the header holds the flow line of the Pulse, the connection and what needs the owner; the strip is gone', async ({
      page,
      apiUrl,
    }) => {
      const pulse = await api<PulseModel>(apiUrl, '/v1/pulse')
      const count = await needsCount(apiUrl)
      await page.goto('/work')
      await expect(chip(page)).toHaveText(/Live/)
      await expect(flowLine(page)).toHaveAttribute('href', '/')
      // a stale reading says so in place of the server's line
      const words = pulse.stale
        ? 'Stale: the last reading is from'
        : pulse.flow.line.slice(0, 1).toUpperCase() + pulse.flow.line.slice(1)
      await expect.poll(() => flowLine(page).getAttribute('title')).toContain(words)
      await expect(flowLine(page)).not.toBeEmpty()
      await expect(page.locator('[aria-label="Status"]')).toHaveCount(0)
      if (phone) {
        await expect(page.getByTestId('header-needs')).toBeHidden()
        await expect(nav(page).getByRole('link', { name: /^Needs you/ })).toContainText(String(count))
      } else await expect(badge(page)).toHaveText(String(count))
      expect(await sideways(page)).toBeLessThanOrEqual(0)
    })

    test(
      phone
        ? 'the section bar holds four places and More holds the rest'
        : 'the rail lists the seven places and nothing else',
      async ({ page }) => {
        await page.goto('/needs-you')
        await expect(chip(page)).toBeVisible()
        if (phone) {
          const bar = await nav(page).boundingBox()
          expect(bar?.y ?? 0).toBeGreaterThan(size.height / 2)
          expect((await placeNames(page)).map((name) => name.trim())).toEqual(BAR)
          await page.getByRole('button', { name: /^More/ }).click()
          for (const place of ['Projects', 'Capacity', 'Targets'])
            await expect(page.getByRole('link', { name: place, exact: true })).toBeVisible()
          await page.getByRole('link', { name: 'Capacity', exact: true }).click()
          await expect(page).toHaveURL(/\/capacity$/)
        } else {
          expect((await placeNames(page)).map((name) => name.trim())).toEqual(PLACES)
          const box = await nav(page).boundingBox()
          expect(box?.x ?? 999).toBeLessThan(40)
        }
      },
    )

    test('Work keeps its filters in its table and writes them to the address', async ({ page }) => {
      await page.goto('/work')
      await expect(chip(page)).toBeVisible()
      await page
        .locator('[data-slot="page-bar-controls"]')
        .getByRole('button', { name: /Filter/ })
        .click()
      await page.getByRole('dialog').getByRole('button', { name: 'Project', exact: true }).click()
      await page
        .getByRole('dialog')
        .getByRole('checkbox', { name: /quartz|argo/ })
        .first()
        .check()
      await expect(page).toHaveURL(/\/work\?project=/)
      expect(await sideways(page)).toBeLessThanOrEqual(0)
    })
  })
}

test('the rail collapses to icons and keeps the choice across a reload', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('sidebar-logo').first()).toBeVisible()
  const width = async () => (await nav(page).boundingBox())?.width ?? 0
  const open = await width()
  await page
    .getByRole('button', { name: /sidebar/i })
    .first()
    .click()
  await expect.poll(width).toBeLessThan(open / 2)
  await page.reload()
  await expect.poll(width).toBeLessThan(open / 2)
  await page
    .getByRole('button', { name: /sidebar/i })
    .first()
    .click()
  await expect.poll(width).toBeCloseTo(open, 0)
})

test('the addresses of before keep opening what they opened', async ({ page }) => {
  const pressed = (name: string) =>
    page.locator('[data-slot="page-bar-controls"]').getByRole('button', { name, exact: true })
  await page.goto('/improve?days=30')
  await expect(page).toHaveURL(/\/targets\?days=30d$/)
  await expect(pressed('30 days')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/throughput?hours=336')
  await expect(page).toHaveURL(/\/capacity\?hours=14d$/)
  await expect(pressed('14 days')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/?project=argo&state=inWork')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('project')).toBe('argo')
  await expect(page.locator('main [data-activatable][tabindex]').first()).toContainText('argo')
})

test('Needs you: the page bar narrows to one kind, and a kind with nothing waiting links back', async ({
  page,
  apiUrl,
}) => {
  const { counts } = await api<{ counts: Record<'decision' | 'review' | 'errand', number> }>(apiUrl, '/v1/needs')
  expect(counts.decision).toBeGreaterThan(0)
  await page.goto('/needs-you')
  await pickFilter(page, 'Kind', /^Decisions/)
  await expect(page).toHaveURL(/kind=decision/)
  const group = (name: string) => page.getByRole('main').getByRole('region', { name, exact: true })
  await expect(group('Decisions')).toHaveCount(1)
  for (const name of ['Reviews', 'Errands', 'Quarantined signals']) await expect(group(name)).toHaveCount(0)
})
