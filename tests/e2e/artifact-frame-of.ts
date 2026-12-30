import type { Frame, Page } from '@playwright/test'

/**
 * The artifact's frame once it has reached its own document. Before that it is the empty one the iframe starts with, and
 * the navigation that replaces it destroys the context an `evaluate` is running in.
 */
export async function frameOf(page: Page): Promise<Frame> {
  const frame = await (await page.locator('iframe[title="Artifact"]').elementHandle())?.contentFrame()
  if (!frame) throw new Error('no frame')
  await frame.waitForURL('**/frame.html')
  return frame
}
