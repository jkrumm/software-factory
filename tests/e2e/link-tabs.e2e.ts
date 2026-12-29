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

test('on a phone the link tabs scroll with the open one shown, under a head with the same room as on a desk', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/pulse')
  const tabs = page.getByRole('navigation', { name: 'Results', exact: true })
  await expect(tabs.getByRole('link', { name: 'Pulse' })).toHaveAttribute('aria-current', 'page')
  // the sixth of seven views stands far past the edge until the row moves to it
  await expect(tabs.getByRole('link', { name: 'Pulse' })).toBeInViewport({ ratio: 1 })
  // the page's name comes before the head's sentence, though the sentence stands above the band
  await expect(page.locator('h1, h2').first()).toHaveJSProperty('tagName', 'H1')
  await expect.poll(() => under(page)).toBe(16)
  await page.setViewportSize({ width: 1800, height: 1000 })
  await expect.poll(() => under(page)).toBe(16)
})
