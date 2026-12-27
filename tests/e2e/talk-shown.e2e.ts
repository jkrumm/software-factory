import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { seedResults } from './seed-results.ts'
import { makeChat, type SeededChat } from './seed-thread.ts'
import { api } from './seed.ts'

/** The cards of what an agent showed in its chat: each opens its thing. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const seeded = () => JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const chatOf = (title: string) => withSql((sql) => makeChat(sql, title, new Date()))

test('a document, a shipped change and a picture the agent showed each open their thing', async ({ page }) => {
  const { shown, shipped } = seeded()
  await page.goto(`/chats/${shown}`)
  const cards = page.getByTestId('talk-card')
  await expect(cards).toHaveCount(2)
  await expect(cards.last()).toContainText('The sign-in page is shorter')
  await expect(cards.last()).toContainText('Tried live')
  await expect(cards.first()).toContainText('min')
  // each opens beside the talk, in the panel every link to a document or an Issue opens
  const panel = page.getByRole('dialog').and(page.locator('[data-peek-panel]'))
  // a document the chat lists opens in its Documents tab
  await cards.first().getByRole('link').click()
  await expect(page).toHaveURL(/tab=docs.*doc=artifact_/)
  await expect(page.getByTestId('chat-document-open')).toBeVisible()
  await page.goto(`/chats/${shown}`)
  await cards.last().getByRole('link').click()
  await expect(panel).toContainText('The sign-in page is shorter')
  await expect(panel.getByRole('link', { name: 'Open full page' })).toHaveAttribute(
    'href',
    new RegExp(`/issues/${shipped}`),
  )
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await page.getByRole('button', { name: 'Open The sign-in page at 1280 wide' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('the card of a document the chat lists opens it in the Documents tab', async ({ page, apiUrl }) => {
  const thread = await chatOf('The shown study')
  const title = 'A study shown as a card'
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'argo',
    title,
    content: '# A study shown as a card\n\nOne line of it.\n',
  })
  await withSql(
    (sql) => sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, card, stored_at)
      VALUES (${`shown-doc-${thread}`}, ${thread}, 'thread', 'news', 'Showed a document', ${artifact.id}, now())`,
  )
  await page.goto(`/chats/${thread}`)
  await expect(page.getByRole('tab', { name: /^Documents/ })).toBeVisible()
  await page.getByTestId('talk-card').getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`tab=docs.*doc=${artifact.id}`))
  await expect(page.getByTestId('chat-document-open')).toContainText('One line of it.')
})

test.describe('on a wide window', () => {
  test.use({ viewport: { width: 1800, height: 1200 } })

  test('a shown card of a change the results hold opens on the Result tab', async ({ page }) => {
    const { thread } = await withSql((sql) => seedResults(sql, process.env.E2E_DATA_DIR ?? '', 8161))
    await withSql(
      async (sql) => sql`
        INSERT INTO factory.thread_messages (id, thread, author, kind, text, card, stored_at)
        VALUES (${`shown-result-${thread}`}, ${thread}, 'thread', 'news', 'Showed a shipped change', 'issue_8161', now())`,
    )
    await page.goto(`/chats/${thread}`)
    await page.getByTestId('talk-card').getByRole('button').click()
    await expect(page).toHaveURL(/tab=result/)
    await expect(page.getByTestId('talk-result')).toBeVisible()
  })
})
