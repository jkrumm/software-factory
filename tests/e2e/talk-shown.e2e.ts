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
  const panel = page.getByRole('dialog').and(page.locator('[data-slot="peek"]'))
  // a document the chat lists opens beside the talk; the chat lists its documents after the page's first read, and a click
  // before that opens the peek, so the test waits for the list itself (the tab's count goes once any test has read them)
  await page
    .getByTestId('talk-strip')
    .getByRole('button', { name: /^Results/ })
    .click()
  await expect(page.getByTestId('chat-documents')).toBeVisible()
  await cards.first().getByRole('link').click()
  await expect(page).toHaveURL(/tab=result.*doc=artifact_/)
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

test('the card of a document the chat lists opens it beside the talk', async ({ page, apiUrl }) => {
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
  await expect(page.getByTestId('talk-strip').getByRole('button', { name: /^Results/ })).toBeVisible()
  await page.getByTestId('talk-card').getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`tab=result.*doc=${artifact.id}`))
  await expect(page.getByTestId('chat-document-open')).toContainText('One line of it.')
})

test('a very wide picture stands whole in its card, one of 3:2 fills it from the top', async ({ page }) => {
  const shaPicture = async (width: number, height: number) => {
    await page.setViewportSize({ width, height })
    await page.setContent(
      `<body style="margin:0;height:100vh;display:flex;gap:12px;align-items:center;padding-left:12px;background:#fff">${'<div style="width:28px;height:60%;background:#234"></div>'.repeat(6)}</body>`,
    )
    const bytes = await page.screenshot()
    const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
    await Bun.write(`${process.env.E2E_DATA_DIR}/thread-files/${sha}.png`, bytes)
    return sha
  }
  const strip = await shaPicture(1522, 44)
  const wide = await shaPicture(1800, 1200)
  const thread = await chatOf('The strip')
  await withSql(
    (sql) => sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, files, stored_at)
      VALUES (${`shown-strip-${thread}`}, ${thread}, 'thread', 'news', 'The strip', ${JSON.stringify([strip])}::text::jsonb, now()),
        (${`shown-wide-${thread}`}, ${thread}, 'thread', 'news', 'The page', ${JSON.stringify([wide])}::text::jsonb, now())`,
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}`)
  const pictures = page.getByTestId('talk-picture').getByRole('img')
  await expect(pictures.first()).toHaveCSS('object-fit', 'scale-down')
  await expect(pictures.last()).toHaveCSS('object-fit', 'cover')
  await expect(pictures.last()).toHaveCSS('object-position', '50% 0%')
})

test('a portrait picture stands whole in its card, a landscape one fills it from the top', async ({ page }) => {
  // a book cover, drawn here: title at the top, author at the bottom
  await page.setViewportSize({ width: 334, height: 500 })
  await page.setContent(
    '<body style="margin:0;height:500px;display:flex;flex-direction:column;justify-content:space-between;background:#234;color:#fff;font:700 40px sans-serif;text-align:center"><p>THE TITLE</p><p>The Author</p></body>',
  )
  const bytes = await page.screenshot()
  const sha = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
  await Bun.write(`${process.env.E2E_DATA_DIR}/thread-files/${sha}.png`, bytes)
  const thread = await chatOf('The book')
  await withSql(
    (sql) => sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, files, stored_at)
      VALUES (${`shown-cover-${thread}`}, ${thread}, 'thread', 'news', 'The cover', ${JSON.stringify([sha])}::text::jsonb, now())`,
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}`)
  const cover = page.getByTestId('talk-picture').getByRole('img')
  await expect(cover).toHaveCSS('object-fit', 'contain')
  await page.goto(`/chats/${seeded().shown}`)
  await expect(page.getByTestId('talk-picture').getByRole('img')).toHaveCSS('object-fit', 'cover')
})

test.describe('on a wide window', () => {
  test.use({ viewport: { width: 1800, height: 1200 } })

  test('a shown card of a change the results hold opens on the Results side', async ({ page }) => {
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
