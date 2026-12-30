import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

/** The words he types on a question's card outlive the card: a reload and the Yours drawer both unmount it. */

const WORDS = 'Only on a Friday'

async function asking(title: string): Promise<number> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    const thread = await makeChat(sql, title, new Date())
    await addMessage(sql, thread, {
      id: `thread:say:${title}`,
      kind: 'question',
      author: 'thread',
      text: 'Shall I switch?',
      at: new Date(),
      options: [
        { answer: 'Sunday', means: 'Few people play then' },
        { answer: 'Next week', means: 'Still quiet' },
      ],
    })
    return thread
  } finally {
    await sql.end()
  }
}

const card = (page: Page) => page.getByTestId('question-card')
const kept = (page: Page) => page.evaluate(() => localStorage.getItem('console-question-drafts') ?? '')

test('words typed on a card stay over a reload and the drawer, and are dropped once answered', async ({ page }) => {
  const thread = await asking('Kept words')
  await page.goto(`/chats/${thread}`)
  await card(page).getByRole('textbox').fill(WORDS)

  await page.reload()
  await expect(card(page).getByRole('textbox')).toHaveValue(WORDS)
  await page.goto(`/chats/${thread}?yours=errand_gone`)
  await expect(card(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(card(page).getByRole('textbox')).toHaveValue(WORDS)

  // restored words are the chosen answer
  await card(page).getByRole('button', { name: 'Answer' }).click()
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByTestId('talk-message').filter({ hasText: WORDS })).toContainText('Received')
  await expect.poll(() => kept(page)).not.toContain(WORDS)
})
