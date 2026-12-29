import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })

const LONG = Array.from(
  { length: 60 },
  (_, i) => `Paragraph ${i + 1}: the lead waited for a test slot and two full checks ran at once.`,
).join('\n\n')

async function seedTall(): Promise<{ thread: number; answer: number }> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    const at = Date.now() - 300 * 60_000
    const thread = await makeChat(sql, `Tall turn ${Date.now()}`, new Date(at))
    let answer = 0
    for (let i = 1; i <= 24; i += 1) {
      const when = new Date(at + i * 60_000)
      const n = await addMessage(sql, thread, {
        id: `tall:${thread}:${i}`,
        kind: 'message',
        author: 'owner',
        text: `Question ${i}`,
        at: when,
        answeredAt: when,
      })
      const said = await addMessage(sql, thread, {
        id: `tall:${thread}:${i}:a`,
        kind: 'answer',
        author: 'thread',
        text: i === 6 ? LONG : `Answer ${i}. Filed it.`,
        at: when,
        to: n,
      })
      if (i === 6) answer = said
    }
    return { thread, answer }
  } finally {
    await sql.end()
  }
}

test('a long answer is found again: a link lands on it and its foot leads back to its start', async ({ page }) => {
  const { thread, answer } = await seedTall()
  await page.goto(`/chats/${thread}?at=${answer}`)
  const scroller = page.getByRole('region', { name: 'Conversation' })
  const reply = scroller.locator(`[data-testid="talk-message"][data-n="${answer}"]`)
  const top = async () => ((await reply.boundingBox())?.y ?? NaN) - ((await scroller.boundingBox())?.y ?? NaN)
  await expect(reply).toBeInViewport()
  await expect.poll(async () => Math.abs(await top())).toBeLessThan(20)
  const back = reply.getByRole('button', { name: 'To its start' })
  await back.scrollIntoViewIfNeeded()
  await expect.poll(top).toBeLessThan(-1000)
  await back.click()
  await expect.poll(async () => Math.abs(await top())).toBeLessThan(2)
})

test('the scroll height holds while he reads up past a tall turn', async ({ page }) => {
  const { thread } = await seedTall()
  await page.goto(`/chats/${thread}`)
  const scroller = page.getByRole('region', { name: 'Conversation' })
  await expect(scroller.getByText('Question 24', { exact: true })).toBeVisible()
  await expect(scroller.getByText('Question 1', { exact: true })).toBeAttached()
  const heights: number[] = []
  for (let step = 0; step < 100; step += 1) {
    const read = await scroller.evaluate(async (node) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      const at = { height: node.scrollHeight, top: node.scrollTop }
      node.scrollBy(0, -300)
      return at
    })
    heights.push(read.height)
    if (read.top === 0) break
  }
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0)
  expect(Math.max(...heights) / Math.min(...heights)).toBeLessThanOrEqual(1.1)
})
