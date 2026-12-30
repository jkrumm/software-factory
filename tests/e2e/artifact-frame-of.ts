import type { Frame, Page } from '@playwright/test'
import { expect } from './fixtures.ts'

/**
 * The artifact's frame once it holds the artifact: the sandboxed frame is read through Playwright's frame, never through
 * the page. The iframe first loads its loader, which then writes the artifact over itself, this script tag with it. A
 * locator outlives the navigation on the way there, an `evaluate` does not.
 */
export async function frameOf(page: Page): Promise<Frame> {
  const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
  if (!frame) throw new Error('no frame')
  await expect(frame.locator('script[src="/frame/lightbox.js"]')).toBeAttached()
  return frame
}
