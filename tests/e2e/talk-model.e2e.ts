import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { makeChat } from './seed-thread.ts'

/** The model of a chat in its writing box, against the real server. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const chatOf = async (title: string): Promise<number> => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await makeChat(sql, title, new Date())
  } finally {
    await sql.end()
  }
}

const picker = (page: Page) => page.getByRole('button', { name: /^Model: / })

test('the first message of a new chat takes the model with it, and the chat starts on it', async ({ page }) => {
  await page.goto('/chats?for=argo')
  await expect(picker(page)).toBeVisible()
  await picker(page).click()
  await page.getByRole('menuitemradio', { name: /^Haiku/ }).click()
  await expect(picker(page)).toHaveText(/^Haiku, /)

  const box = page.getByRole('textbox', { name: 'New chat' })
  await box.fill('Which model reads this?')
  const sent = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/v1/threads'))
  await box.press('Enter')
  expect((await sent).postDataJSON()).toMatchObject({ tier: 'haiku' })
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  await expect(picker(page)).toHaveText(/^Haiku, /)
})

test('a chat takes another model by keyboard, and Undo puts the one before back', async ({ page }) => {
  await page.goto(`/chats/${await chatOf('Which model')}`)
  await expect(picker(page)).toBeVisible()
  const before = await picker(page).innerText()

  await picker(page).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menuitemradio', { name: /^Haiku/ }).press('Enter')
  await expect(page.getByText(/^From the next message: Haiku, /)).toBeVisible()
  await page.reload()
  await expect(picker(page)).toHaveText(/^Haiku, /)

  await picker(page).click()
  await page.getByRole('menuitemradio', { name: /^Sonnet/ }).click()
  await page.getByRole('button', { name: 'Undo' }).last().click()
  await expect(picker(page)).toHaveText(/^Haiku, /)
  expect(before).not.toMatch(/^Haiku/)
})

test.describe('by touch, on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a tap opens the menu and takes a model', async ({ page }) => {
    await page.goto(`/chats/${await chatOf('Which model by touch')}`)
    await picker(page).tap()
    await page.getByRole('menuitemradio', { name: /^Haiku/ }).tap()
    await expect(picker(page)).toHaveText(/^Haiku, /)
  })
})
