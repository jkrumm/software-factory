import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

/** A table in a chat's answer: a phone shows every cell without a sideways scroll, a desktop keeps the table. */

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

/** Text that reaches past the right edge of the screen; what only a screen reader gets is not on screen. */
const BEYOND = `(() => {
  const found = []
  const walker = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim() || node.parentElement.closest('.sr-only')) continue
    range.selectNodeContents(node)
    if ([...range.getClientRects()].some((box) => box.right > window.innerWidth + 1)) found.push(node.textContent)
  }
  return found.slice(0, 5)
})()`

const TABLE = [
  '| Book | Why | Series | Rating (count) | English, price |',
  '|-|-|-|-|-|',
  '| [Empire of the Example](https://example.com/a), Writer | vampire hunters in a world without sun | 1 of 3 | 4.7 (17,805) | TB 10,99 € |',
  '| [The Samples](https://example.com/b), Author | monster squad with a vampire, dark humour | book 1, closed ending | 4.6 (14,149) | HC 18,35 €, TB 11,57 € |',
].join('\n')

test('Just talk with a wide table has no text beyond a phone screen', async ({ page }) => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const [row] = await sql`SELECT thread::int AS thread FROM factory.threads WHERE standing`
  const thread = Number(row.thread)
  const at = new Date()
  const n = await addMessage(sql, thread, {
    id: 'table-talk-asked',
    kind: 'message',
    author: 'owner',
    text: 'Which books, in the talk?',
    at,
    answeredAt: at,
  })
  await addMessage(sql, thread, { id: `thread:answer:${n}`, kind: 'answer', author: 'thread', text: TABLE, at, to: n })
  try {
    await page.goto(`/chats/${thread}`)
    await expect(page.locator('[data-slot="markdown-table"]').last()).toBeVisible()
    expect(await page.evaluate(BEYOND)).toEqual([])
  } finally {
    // the other files of this worker read Just talk as it was seeded
    await sql`DELETE FROM factory.thread_messages WHERE id IN ('table-talk-asked', ${`thread:answer:${n}`})`
    await sql.end()
  }
})

test('a wide table in an answer stacks on a phone and stays a table on a desktop', async ({ page }, info) => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const thread = await makeChat(sql, 'A table of books', new Date())
  const at = new Date(Date.now() - 60_000)
  const n = await addMessage(sql, thread, {
    id: `table-asked:${thread}`,
    kind: 'message',
    author: 'owner',
    text: 'Which books?',
    at,
    answeredAt: at,
  })
  await addMessage(sql, thread, { id: `thread:answer:${n}`, kind: 'answer', author: 'thread', text: TABLE, at, to: n })
  await sql.end()
  await page.goto(`/chats/${thread}`)
  const box = page.locator('[data-slot="markdown-table"]')
  const price = box.getByRole('cell', { name: 'TB 10,99 €' }).first()
  await expect(price).toBeInViewport({ ratio: 1 })
  await expect(price).toHaveAttribute('data-label', 'English, price')
  expect(await box.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
  // one line box: the price is not broken in the middle
  expect(await price.getByText('TB 10,99 €').evaluate((node) => node.getClientRects().length)).toBe(1)
  await page.screenshot({ path: info.outputPath('phone.png') })

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(box.locator('thead')).toBeVisible()
  await expect(box.locator('tbody tr').first()).toHaveCSS('display', 'table-row')
  await page.screenshot({ path: info.outputPath('desktop.png') })
})
