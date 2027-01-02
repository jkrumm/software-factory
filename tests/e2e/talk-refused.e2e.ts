import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const newBox = (page: Page) => page.getByRole('textbox', { name: 'New chat' })
const CREATE = '**/v1/threads'

/** A 1 by 1 png. */
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** The outbox of a new chat, as the device keeps it. */
const outbox = (page: Page) =>
  page.evaluate(() => Object.entries(localStorage).find(([key]) => key.endsWith('talk:outbox:new'))?.[1] ?? '')

/** Writes a new chat while the factory does not answer, so the device keeps it, then changes what it is for. */
async function keptFor(page: Page, text: string, change: string, more: () => Promise<void> = async () => {}) {
  await page.route(CREATE, (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()))
  await page.goto('/chats?new=true')
  await more()
  await newBox(page).fill(text)
  await newBox(page).press('Enter')
  await expect.poll(() => outbox(page)).toContain(text)
  await page.goto('about:blank')
  await page.unroute(CREATE)
  // on the app's own origin, but on a page that runs none of it, so nothing sends meanwhile
  await page.goto('/health')
  await page.evaluate((patch) => {
    const key = Object.keys(localStorage).find((one) => one.endsWith('talk:outbox:new')) ?? ''
    const kept = localStorage.getItem(key) ?? ''
    localStorage.setItem(key, kept.replace('"product":null,"products":[]', patch))
  }, change)
}

test('a new chat kept on the device under a work repo as a new name is sent and opens', async ({ page }) => {
  const text = 'Look at the flaky login test.'
  await keptFor(page, text, '"product":null,"products":[],"newProduct":"chat"')
  await page.goto('/chats?new=true')
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  await expect(page.getByTestId('talk-message').filter({ hasText: text })).toBeVisible()
  await expect.poll(() => outbox(page)).not.toContain(text)
})

test('a refused new chat shows its words and puts them back into the box', async ({ page }) => {
  const text = 'Words that must not get lost.'
  await keptFor(page, text, '"product":"no-such","products":[]', async () => {
    await page.getByTestId('talk-picker').setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: PICTURE })
    await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1)
  })
  await page.goto('/chats?new=true')
  const refused = page.getByTestId('talk-new')
  await expect(refused).toContainText('Not sent:')
  await expect(refused).toContainText(text)
  await expect(refused.getByTestId('talk-files').getByRole('img')).toHaveCount(1)
  await refused.getByRole('button', { name: 'Put it back' }).click()
  await expect(newBox(page)).toHaveValue(text)
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1)
  await expect(refused).toHaveCount(0)
  await expect.poll(() => outbox(page)).not.toContain(text)
})
