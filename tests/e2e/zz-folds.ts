import { chromium } from '@playwright/test'
import type { FullConfig } from '@playwright/test'
import globalSetup from './global-setup.ts'

const teardown = await globalSetup({ workers: 1 } as FullConfig)
try {
  const browser = await chromium.launch()
  for (const [width, height] of [
    [1800, 1200],
    [390, 844],
  ] as const) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'dark' })
    const page = await context.newPage()
    await page.goto(`${process.env.E2E_CONSOLE_URL}/projects/argo/health`)
    for (const name of [/History/, /Checks that did not run/, /What agents fixed/, /Probe settings/]) {
      await page.getByRole('button', { name }).click()
    }
    await page.waitForTimeout(500)
    await page.screenshot({ path: `/tmp/f6266/folds-${width}.png`, fullPage: true })
    // the page scrolls inside the shell, so a second frame holds what is below the first
    await page.getByRole('button', { name: /How to switch a probe off/ }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: `/tmp/f6266/folds-${width}-below.png` })
    await context.close()
  }
  await browser.close()
} finally {
  await teardown()
}
