import { expect, test } from './fixtures.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

test('the addresses of the old table lead to Documents, its two readers to the tabs', async ({ page }) => {
  await page.goto('/artifacts?kind=report')
  await expect(page).toHaveURL(/\/documents$/)
  await page.goto('/documents/reading?who=agent&all=true')
  await expect(page).toHaveURL(/\/documents\?kind=agents$/)
  await expect(page.getByRole('region', { name: 'Newest first' })).toBeVisible()
})

test('a row opens its document as a page of its own, and Back returns to the list', async ({ page }) => {
  await page.goto('/documents?kind=agents')
  const first = page.locator('main li[data-document] a').first()
  await first.click()
  await expect(page).toHaveURL(/\/artifacts\//)
  await expect(page).not.toHaveURL(/peek=/)
  await page.getByRole('button', { name: 'Documents' }).click()
  await expect(page).toHaveURL(/\/documents\?kind=agents$/)
  await expect(first).toBeVisible()
})

test('a pinned collection is a page with its pages, and unpins', async ({ page }) => {
  const { pinned } = seeded().collections
  await page.goto(`/artifacts/collections/${pinned.id}`)
  await expect(page.getByRole('heading', { name: pinned.title, level: 2 })).toBeVisible()
  const pages = page.locator('main [data-slot="row-list"]').filter({ hasText: 'Pages' }).last()
  await expect(pages.getByRole('link')).toHaveCount(2)
  await expect(pages.getByRole('listitem').first()).toContainText('Overview')

  await page.getByRole('button', { name: `Unpin ${pinned.title}` }).click()
  await page.getByRole('button', { name: `Pin ${pinned.title}` }).click()
  await expect(page.getByRole('button', { name: `Unpin ${pinned.title}` })).toBeVisible()
})

const SIZES = [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
] as const

for (const size of SIZES) {
  test.describe(`at ${size.width}x${size.height}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('a document is a page of its own, with the way back to Documents', async ({ page }) => {
      const { shotReport } = seeded()
      await page.goto(`/artifacts/${shotReport}`)
      await expect(page.locator('[data-shot="artifact-header"]').getByRole('heading', { level: 2 })).toBeVisible()
      // nothing of the page ends past the window
      expect(
        await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth'),
      ).toBeLessThanOrEqual(0)
      // an address opened by itself: Back leads to Documents
      await page.getByRole('button', { name: 'Documents' }).click()
      await expect(page).toHaveURL(/\/documents$/)
    })
  })
}
