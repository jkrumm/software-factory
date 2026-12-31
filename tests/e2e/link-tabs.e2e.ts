// The band of link tabs under a page head: basalt-ui's PageBar with `{ label, links }`.
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/** The room between the band's rule and what follows it. */
const under = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector('[data-slot="page-bar"]')
    let next = bar?.nextElementSibling ?? null
    while (next?.getBoundingClientRect().height === 0) next = next.nextElementSibling
    if (!next) return null
    return Math.round(next.getBoundingClientRect().top - (bar as Element).getBoundingClientRect().bottom)
  })

test('on a phone the search field has the same room under it as above it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  /** The room between the band and the search line, and between it and what follows it. */
  const room = () =>
    page.evaluate(() => {
      const bar = document.querySelector('[data-slot="page-bar"]')
      const line = document.querySelector('[data-slot="page-bar-search-line"]')
      let next = line?.nextElementSibling ?? null
      while (next?.getBoundingClientRect().height === 0) next = next.nextElementSibling
      if (!bar || !line || !next) return null
      const field = line.getBoundingClientRect()
      return [
        Math.round(field.top - bar.getBoundingClientRect().bottom),
        Math.round(next.getBoundingClientRect().top - field.bottom),
      ]
    })
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const path of ['/work', '/documents', '/results', '/chats', '/products', '/products/argo/work']) {
      await page.goto(path)
      await expect(page.locator('[data-slot="page-head"], [data-testid="page-head"]').first()).toBeVisible()
      // eslint-disable-next-line no-await-in-loop -- one page at a time
      await expect.poll(room, { message: `${scheme} ${path}` }).toEqual([16, 16])
    }
  }
})

test('on a phone the link tabs scroll with the open one shown, under a head with the same room as on a desk', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/results/fast')
  const tabs = page.getByRole('navigation', { name: 'Results', exact: true })
  await expect(tabs.getByRole('link', { name: 'How fast' })).toHaveAttribute('aria-current', 'page')
  // the last of the views stands past the edge until the row moves to it
  await expect(tabs.getByRole('link', { name: 'How fast' })).toBeInViewport({ ratio: 1 })
  // the page's name comes before the head's sentence, though the sentence stands above the band
  await expect(page.locator('h1, h2').first()).toHaveJSProperty('tagName', 'H1')
  await expect.poll(() => under(page)).toBe(16)
  await page.setViewportSize({ width: 1800, height: 1000 })
  await expect.poll(() => under(page)).toBe(16)
})
