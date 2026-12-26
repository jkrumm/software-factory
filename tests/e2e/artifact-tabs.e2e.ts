import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'

/**
 * Several documents open as tabs in the reader (Issue 11608): a link followed from a document opens beside it, a tab comes
 * back where the reader left it (Markdown and HTML alike), and the set outlives a reload.
 */
const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts
const OUT = join(import.meta.dir, 'out', 'screenshots')

const strip = (page: Page) => page.getByRole('tablist', { name: 'Open artifacts' })
const tab = (page: Page, name: string) => strip(page).getByRole('tab', { name })
const title = (page: Page, name: string) => page.locator('main header').getByRole('heading', { level: 1, name })
const document_ = (page: Page) => page.locator('[data-scroll-restoration-id="artifact-document"]')
const scrolled = (page: Page) => document_(page).evaluate((el) => el.scrollTop)
const frameTop = (page: Page) =>
  page
    .frames()
    .find((f) => f.url().endsWith('/frame.html'))
    ?.evaluate('window.scrollY') as Promise<number> | undefined

test.use({ viewport: { width: 1800, height: 900 } })

test('a followed link opens as a second tab, each comes back where it was, and closing leaves the other', async ({
  page,
}) => {
  const { review } = seeded()
  await page.goto(`/artifacts/${review}`)
  await expect(title(page, 'Weather rollout')).toBeVisible()
  await expect(strip(page)).toHaveCount(0)

  await page.locator('.artifact-prose a[href^="/artifacts/"]').first().click()
  await expect(title(page, 'The storage spec')).toBeVisible()
  await expect(strip(page).getByRole('tab')).toHaveCount(2)
  await expect(tab(page, 'The storage spec')).toHaveAttribute('aria-selected', 'true')

  await tab(page, 'Weather rollout').click()
  await expect(title(page, 'Weather rollout')).toBeVisible()
  await document_(page).evaluate((el) => el.scrollTo(0, 400))
  await expect.poll(() => scrolled(page)).toBe(400)
  await tab(page, 'The storage spec').click()
  await expect(title(page, 'The storage spec')).toBeVisible()
  await tab(page, 'Weather rollout').click()
  await expect.poll(() => scrolled(page)).toBe(400)
  await page.screenshot({ path: join(OUT, 'artifact-tabs-1800.png') })

  await page.reload()
  await expect(strip(page).getByRole('tab')).toHaveCount(2)

  await tab(page, 'Weather rollout').press('Delete')
  await expect(title(page, 'The storage spec')).toBeVisible()
  await expect(strip(page)).toHaveCount(0)
})

test('an HTML document in a tab comes back where it was', async ({ page }) => {
  const { frameWide, spec } = seeded()
  await page.goto(`/artifacts/${spec}`)
  await expect(title(page, 'The storage spec')).toBeVisible()
  await page.goto(`/artifacts/${frameWide}`)
  await expect(tab(page, 'The wide report')).toHaveAttribute('aria-selected', 'true')
  const frame = () => page.frames().find((f) => f.url().endsWith('/frame.html'))
  await expect.poll(() => frame()?.evaluate('document.documentElement.scrollHeight - innerHeight')).toBeGreaterThan(200)
  await frame()?.evaluate('window.scrollTo(0, 200)')
  await expect.poll(() => frameTop(page)).toBe(200)

  await tab(page, 'The storage spec').click()
  await expect(title(page, 'The storage spec')).toBeVisible()
  await tab(page, 'The wide report').click()
  await expect.poll(() => frameTop(page)).toBe(200)
})

test('on a phone the tabs sit above the document', async ({ page }) => {
  const { spec, review } = seeded()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/artifacts/${spec}`)
  await expect(page.getByRole('heading', { level: 1, name: 'The storage spec' })).toBeVisible()
  await page.goto(`/artifacts/${review}`)
  await expect(tab(page, 'Weather rollout')).toHaveAttribute('aria-selected', 'true')
  await page.screenshot({ path: join(OUT, 'artifact-tabs-390.png') })
  await tab(page, 'The storage spec').click()
  await expect(page.getByRole('heading', { level: 1, name: 'The storage spec' })).toBeVisible()
})
