import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

/** The quiet inks: secondary text reads in basalt's middle ink, faint marks stay the faintest. */

const inks = (page: Page) =>
  page.evaluate(() => {
    const colorOf = (set: (node: HTMLElement) => void) => {
      const node = document.body.appendChild(document.createElement('span'))
      set(node)
      const { color } = getComputedStyle(node)
      node.remove()
      return color
    }
    return {
      secondary: colorOf((node) => (node.className = 'text-muted-foreground')),
      faint: colorOf((node) => (node.style.color = 'var(--basalt-ink-faint)')),
    }
  })

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme })

    test('secondary text and faint text are two colours', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByTestId('page-head')).toBeVisible()
      const { secondary, faint } = await inks(page)
      expect(secondary).not.toBe(faint)
    })
  })
}
