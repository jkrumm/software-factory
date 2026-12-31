import { SQL } from 'bun'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

test.use({ serviceWorkers: 'block' })

/** A question and its answer, of a height that differs from turn to turn. */
async function turn(sql: SQL, thread: number, i: number, when: Date) {
  const n = await addMessage(sql, thread, {
    id: `place:${thread}:${i}`,
    kind: 'message',
    author: 'owner',
    text: `Question ${i}`,
    at: when,
    answeredAt: when,
  })
  const text = Array.from({ length: 1 + (i % 4) * 3 }, (_, part) => `Answer ${i}, part ${part}: a slot was free.`)
  await addMessage(sql, thread, {
    id: `place:${thread}:${i}:a`,
    kind: 'answer',
    author: 'thread',
    text: text.join('\n\n'),
    at: when,
    to: n,
  })
}

/** The first message that starts in the view, and how far below its top. */
const reading = (page: Page) =>
  page.getByRole('region', { name: 'Conversation' }).evaluate((node) => {
    const edge = node.getBoundingClientRect().top
    for (const one of node.querySelectorAll('[data-testid="talk-message"]')) {
      const top = one.getBoundingClientRect().top - edge
      if (top >= 0) return { n: one.getAttribute('data-n'), top }
    }
    return { n: null, top: 0 }
  })

const standsAt = (page: Page, was: { n: string | null; top: number }) =>
  expect
    .poll(async () => {
      const now = await reading(page)
      return now.n === was.n && Math.abs(now.top - was.top) <= 8 ? 'there' : now
    })
    .toBe('there')

test('a chat he left opens where he read it, and one left at its end opens at its end', async ({ page }) => {
  // four openings of two long chats, with a wheel through one of them: more than one test's time on a CI runner
  test.slow()
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const start = Date.now() - 300 * 60_000
  const when = (i: number) => new Date(start + i * 60_000)
  const long = await makeChat(sql, `Long chat ${start}`, when(0))
  const other = await makeChat(sql, `Other chat ${start}`, when(0))
  // the rail lists a read chat only while it is pinned
  await sql`UPDATE factory.threads SET pinned_at = now() WHERE thread IN (${long}, ${other})`
  // more than one page of messages in the long one
  for (let i = 1; i <= 60; i += 1) await turn(sql, long, i, when(i))
  // newer than the rest of the seeded world, so the rail lists it
  for (let i = 1; i <= 12; i += 1) await turn(sql, other, i, when(280 + i))

  const scroller = page.getByRole('region', { name: 'Conversation' })
  const rail = page.locator('[data-slot="shell-rail-list"]')
  const go = async (thread: number, newest: number) => {
    await rail.locator(`a[href="/chats/${thread}"]`).click()
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}$`))
    await expect(scroller.getByText(`Question ${newest}`, { exact: true })).toBeAttached()
  }

  await page.goto(`/chats/${long}`)
  await expect(scroller.getByText('Question 60', { exact: true })).toBeInViewport()
  await scroller.hover()
  // up into what the newest page does not hold
  await expect(async () => {
    await page.mouse.wheel(0, -700)
    await expect(scroller.getByText('Question 20', { exact: true })).toBeInViewport({ timeout: 100 })
  }).toPass()
  // the wheel has come to rest once two looks agree
  let was = await reading(page)
  await expect
    .poll(async () => {
      const before = was
      was = await reading(page)
      return before.n === was.n && before.top === was.top
    })
    .toBe(true)

  await go(other, 12)
  await expect(scroller.getByText('Question 12', { exact: true })).toBeInViewport()
  // back by the rail: the other chat's position is not put into this one
  await rail.locator(`a[href="/chats/${long}"]`).click()
  await standsAt(page, was)

  // a reload holds the newest page alone: the message he read is read back to
  await page.reload()
  await standsAt(page, was)

  // more than a page arrives while he is elsewhere
  await go(other, 12)
  for (let i = 61; i <= 90; i += 1) await turn(sql, long, i, when(200 + i))
  await rail.locator(`a[href="/chats/${long}"]`).click()
  await expect(scroller.getByText('Question 90', { exact: true })).toBeAttached()
  await standsAt(page, was)

  // left at its end, it opens at its end, with what arrived
  await scroller.getByText(`Question 20`, { exact: true }).hover()
  const latest = page.locator('[data-slot="ai-conversation-latest"] button')
  // what arrived is new to him: the button leads to the first of it, then to the end
  await latest.click()
  await expect(scroller.getByText('Answer 61, part 0: a slot was free.')).toBeInViewport()
  await latest.click()
  await expect(latest).toBeHidden()
  await go(other, 12)
  await turn(sql, long, 91, when(295))
  await go(long, 91)
  await expect(scroller.getByText('Question 91', { exact: true })).toBeInViewport()
  await expect(latest).toBeHidden()
  await sql.end()
})
