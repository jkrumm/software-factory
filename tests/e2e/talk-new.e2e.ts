import { SQL } from 'bun'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

test.use({ serviceWorkers: 'block' })

const tall = (name: string, parts = 6) =>
  Array.from({ length: parts }, (_, part) => `${name}, part ${part}: a slot was free.`).join('\n\n')

/** A chat of twenty turns and a second one to go to, both listed by the rail. */
async function world(sql: SQL, name: string) {
  const start = Date.now() - 60 * 60_000
  const chat = await makeChat(sql, `${name} ${start}`, new Date(start))
  const other = await makeChat(sql, `${name} other ${start}`, new Date(start))
  // the rail lists a read chat only while it is pinned
  await sql`UPDATE factory.threads SET pinned_at = now() WHERE thread IN (${chat}, ${other})`
  for (let i = 1; i <= 20; i += 1) {
    const at = new Date(start + i * 60_000)
    const n = await addMessage(sql, chat, {
      id: `new:${chat}:${i}`,
      kind: 'message',
      author: 'owner',
      text: `Question ${i}`,
      at,
      answeredAt: at,
    })
    await addMessage(sql, chat, {
      id: `new:${chat}:${i}:a`,
      kind: 'answer',
      author: 'thread',
      text: tall(`Answer ${i}`),
      at,
      to: n,
    })
  }
  return { chat, other }
}

/** What arrives while he is elsewhere; the number of the first. */
async function arrive(sql: SQL, chat: number, count: number, name = 'News') {
  const ns: number[] = []
  for (let i = 1; i <= count; i += 1)
    ns.push(
      await addMessage(sql, chat, {
        id: `new:${chat}:${name}:${i}`,
        kind: 'news',
        author: 'thread',
        text: tall(`${name} ${i}`, 30),
        at: new Date(),
      }),
    )
  return ns[0] ?? 0
}

const talkOf = (page: Page) => {
  const scroller = page.getByRole('region', { name: 'Conversation' })
  const rail = page.locator('[data-slot="shell-rail-list"]')
  return {
    scroller,
    line: page.locator('[data-slot="ai-conversation-new"]'),
    latest: page.locator('[data-slot="ai-conversation-latest"] button'),
    go: async (chat: number) => {
      await rail.locator(`a[href="/chats/${chat}"]`).click()
      await expect(page).toHaveURL(new RegExp(`/chats/${chat}$`))
    },
    /** how far below the talk's top a part of it stands */
    below: (selector: string) =>
      scroller.evaluate((node, wanted) => {
        const one = node.querySelector(wanted)
        return one ? Math.round(one.getBoundingClientRect().top - node.getBoundingClientRect().top) : null
      }, selector),
  }
}

const LINE = '[data-slot="ai-conversation-new"]'

test('a chat left at its end opens at the first new answer, under a line that stays until he leaves', async ({
  page,
}) => {
  test.slow()
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const { chat, other } = await world(sql, 'Left at its end')
  const talk = talkOf(page)

  await page.goto(`/chats/${chat}`)
  await expect(talk.scroller.getByText('Question 20', { exact: true })).toBeAttached()
  await talk.go(other)
  // a chat with nothing new has no line
  await expect(talk.line).toHaveCount(0)
  await arrive(sql, chat, 3)
  await talk.go(chat)
  await expect(talk.line).toContainText(/New since /)
  await expect.poll(async () => Math.abs(((await talk.below(LINE)) ?? 999) - 16)).toBeLessThanOrEqual(2)

  await page.reload()
  await expect(talk.line).toContainText(/New since /)
  await expect.poll(async () => Math.abs(((await talk.below(LINE)) ?? 999) - 16)).toBeLessThanOrEqual(2)

  // read to the end, the line stays, and a reload keeps the end
  await talk.latest.click()
  await talk.latest.click({ timeout: 500 }).catch(() => undefined)
  await expect(talk.latest).toBeHidden()
  await expect(talk.line).toBeAttached()
  await page.reload()
  await expect(talk.line).toBeAttached()
  await expect(talk.scroller.getByText('News 3, part 29: a slot was free.')).toBeInViewport()
  await expect(talk.latest).toBeHidden()

  // he leaves, and it is gone
  await talk.go(other)
  await talk.go(chat)
  await expect(talk.scroller.getByText('News 3, part 29: a slot was free.')).toBeInViewport()
  await expect(talk.line).toHaveCount(0)
  await page.reload()
  await expect(talk.scroller.getByText('News 3, part 29: a slot was free.')).toBeInViewport()
  await expect(talk.line).toHaveCount(0)

  // a full load leaves it too: what arrives then stands under a line of its own
  await talk.go(other)
  await arrive(sql, chat, 1, 'again')
  await talk.go(chat)
  await expect(talk.line).toContainText(/New since /)
  await page.goto(`/chats/${other}`)
  await page.goto(`/chats/${chat}`)
  await expect(talk.scroller.getByText('again 1, part 29: a slot was free.')).toBeAttached()
  await expect(talk.line).toHaveCount(0)
  await sql.end()
})

test('a chat left further up opens at his line, and the button says how much is new and leads to it', async ({
  page,
}) => {
  test.slow()
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const { chat, other } = await world(sql, 'Left further up')
  const talk = talkOf(page)

  await page.goto(`/chats/${chat}`)
  await expect(talk.scroller.getByText('Question 20', { exact: true })).toBeAttached()
  await talk.scroller.hover()
  await expect(async () => {
    await page.mouse.wheel(0, -600)
    await expect(talk.scroller.getByText('Question 14', { exact: true })).toBeInViewport({ timeout: 100 })
  }).toPass()
  // the wheel has come to rest once two looks agree
  const question = () =>
    talk.scroller.evaluate((node) => {
      const edge = node.getBoundingClientRect().top
      const all = [...node.querySelectorAll('[data-anchor]')]
      const one = all.find((each) => each.getBoundingClientRect().top >= edge)
      return { anchor: one?.getAttribute('data-anchor'), top: (one?.getBoundingClientRect().top ?? 0) - edge }
    })
  let was = await question()
  await expect
    .poll(async () => {
      const before = was
      was = await question()
      return before.anchor === was.anchor && before.top === was.top
    })
    .toBe(true)
  const stands = () =>
    expect
      .poll(async () => {
        const now = await question()
        return now.anchor === was.anchor && Math.abs(now.top - was.top) <= 8 ? 'there' : now
      })
      .toBe('there')

  await talk.go(other)
  const first = await arrive(sql, chat, 3)
  await talk.go(chat)
  await expect(talk.latest).toHaveText('3 new')
  await stands()
  await page.reload()
  await expect(talk.latest).toHaveText('3 new')
  await stands()

  await talk.latest.click()
  await expect(talk.line).toContainText(/New since /)
  await expect(talk.scroller.locator(`[data-anchor="message:${first}"]`)).toBeInViewport()
  await expect.poll(async () => Math.abs(((await talk.below(LINE)) ?? 999) - 16)).toBeLessThanOrEqual(2)
  await sql.end()
})

test('a link to a message wins over the new ones', async ({ page }) => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const { chat, other } = await world(sql, 'Led by a link')
  const talk = talkOf(page)
  const [linked] = await sql`SELECT n FROM factory.thread_messages WHERE id = ${`new:${chat}:5:a`}`

  await page.goto(`/chats/${chat}`)
  await expect(talk.scroller.getByText('Question 20', { exact: true })).toBeAttached()
  await talk.go(other)
  await arrive(sql, chat, 3)
  await page.goto(`/chats/${chat}?at=${Number(linked.n)}`)
  const target = talk.scroller.getByText('Answer 5, part 0: a slot was free.')
  await expect(target).toBeInViewport()
  await expect(talk.line).toBeAttached()
  await expect(target).toBeInViewport()
  await page.reload()
  await expect(talk.line).toBeAttached()
  await expect(target).toBeInViewport()
  await sql.end()
})
