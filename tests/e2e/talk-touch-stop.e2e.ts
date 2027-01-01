import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { makeChat } from './seed-thread.ts'

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

async function chatOf(title: string): Promise<number> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await makeChat(sql, title, new Date())
  } finally {
    await sql.end()
  }
}

test('by touch, Stop answering acts on the first tap while the box has focus', async ({ page }) => {
  await page.goto(`/chats/${await chatOf('Stopped by a tap')}`)
  const box = page.getByRole('textbox', { name: 'Message' })
  await box.fill('Count the open Issues.')
  await box.press('Enter')
  const said = page.getByTestId('talk-message').filter({ hasText: 'Count the open Issues.' })
  await expect(said).toContainText('Received')
  await expect(box).toBeFocused()
  await page.getByRole('button', { name: 'Stop answering' }).tap()
  await expect(said).toContainText('You stopped this')
})
