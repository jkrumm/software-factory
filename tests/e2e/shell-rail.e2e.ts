import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'
import { nav, shellReady } from './shell-support.ts'

/** The chats in the rail and on the phone, over the real server: rows are written into the tables and read back. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const made: number[] = []

interface Seed {
  title: string
  ageMin?: number
  ended?: boolean
  pinned?: boolean
  /** an answer he has not read */
  unread?: string
  question?: string
  /** an agent at work on his message */
  works?: boolean
}

const seed = (chat: Seed): Promise<number> =>
  withSql(async (sql) => {
    const at = new Date(Date.now() - (chat.ageMin ?? 5) * 60_000)
    const thread = await makeChat(sql, chat.title, at, chat.ended ? at : undefined)
    made.push(thread)
    const say = (kind: string, author: string, text: string, answeredAt?: Date) =>
      addMessage(sql, thread, {
        id: `rail-${thread}-${kind}-${author}`,
        kind,
        author,
        text,
        at,
        ...(answeredAt ? { answeredAt } : {}),
      })
    if (chat.unread) await say('answer', 'thread', chat.unread)
    if (chat.question) await say('question', 'thread', chat.question)
    if (chat.works) {
      await say('message', 'owner', 'Please build it.')
      await sql`
        INSERT INTO factory.thread_sessions (thread, key, started_at, last_hook, last_hook_at)
        VALUES (${thread}, ${`rail-${thread}`}, now(), 'turn_started', now())`
    }
    if (chat.pinned) await sql`UPDATE factory.threads SET pinned_at = now() WHERE thread = ${thread}`
    return thread
  })

test.afterEach(async () => {
  const ids = made.splice(0)
  if (ids.length === 0) return
  await withSql(async (sql) => {
    await sql`DELETE FROM factory.thread_sessions WHERE thread IN ${sql(ids)}`
    await sql`DELETE FROM factory.thread_messages WHERE thread IN ${sql(ids)}`
    await sql`DELETE FROM factory.threads WHERE thread IN ${sql(ids)}`
  })
})

const list = (page: Page) => page.getByTestId('chat-list')
const row = (page: Page, thread: number) => list(page).locator(`[data-chat="${thread}"]`)

test('each state of a chat has its row, and the quiet ones stand behind their product', async ({ page }) => {
  const works = await seed({ title: 'Rail at work', works: true })
  const asks = await seed({ title: 'Rail asks', question: 'Archived rows too?' })
  const ended = await seed({ title: 'Rail ended', ended: true, unread: 'It is done.' })
  const pinned = await seed({ title: 'Rail pinned', pinned: true, ageMin: 3000 })
  const quiet = await seed({ title: 'Rail quiet', ageMin: 5000 })
  await page.goto('/')
  await shellReady(page)
  await expect(row(page, works).locator('[data-dot="work"]')).toHaveCount(1)
  await expect(row(page, asks)).toContainText('Archived rows too?')
  await expect(row(page, asks).locator('[data-dot="new"]')).toHaveCount(1)
  await expect(row(page, ended).locator('[data-dot="new"]')).toHaveCount(1)
  await expect(row(page, pinned)).toContainText('Pinned')
  await expect(row(page, quiet)).toHaveCount(0)
  const more = list(page).getByRole('button', { name: /^Argo, \d+ quiet$/i })
  await more.click()
  await expect(row(page, quiet)).toBeVisible()
  // Esc goes one step out: the quiet rows close
  await row(page, quiet).focus()
  await page.keyboard.press('Escape')
  await expect(row(page, quiet)).toHaveCount(0)
  await expect(more).toBeFocused()
  await row(page, asks).focus()
  await page.keyboard.press('ArrowDown')
  await expect(row(page, asks)).not.toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(row(page, asks)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/chats/${asks}$`))
  await expect(row(page, asks)).toHaveAttribute('aria-current', 'page')
})

test('a folded rail leaves /chats with the list on the page', async ({ page }) => {
  const chat = await seed({ title: 'Rail folded', unread: 'Still here.' })
  await page.goto('/chats')
  await shellReady(page)
  const listed = page.getByRole('main').getByTestId('chat-list')
  const onPage = listed.locator(`[data-chat="${chat}"]`)
  await expect(row(page, chat)).toHaveCount(1)
  // beside the open rail the page offers chats to go on with, not the whole list again
  await expect(page.getByRole('main').locator(`[data-chat="${chat}"]`)).toBeVisible()
  await expect(listed).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(onPage).toBeVisible()
})

test('eighty chats fit in one screen height, and Find and N are a key away', async ({ page }) => {
  for (let i = 0; i < 80; i++)
    await seed({
      title: `Rail chat ${i} with a title as long as the live ones often are`,
      ageMin: 10 + i,
      ...(i % 9 === 0 ? { unread: 'The plan is ready to read, it takes about eight minutes of your time.' } : {}),
    })
  await page.goto('/')
  await shellReady(page)
  await expect(list(page).locator('[data-chat]').first()).toBeVisible()
  const over = await page
    .locator('[data-slot="shell-rail-viewport"]')
    .evaluate((el) => el.scrollHeight - el.clientHeight)
  expect(over).toBeLessThanOrEqual(0)
  await page.keyboard.press('n')
  await expect(page.getByRole('textbox', { name: 'New chat' })).toBeFocused()
})

test('a row stays under the pointer while an answer arrives, and reading clears the dot on a second page', async ({
  page,
  context,
}) => {
  const first = await seed({ title: 'Rail stays', unread: 'Read me.' })
  await page.goto('/')
  await shellReady(page)
  await expect(row(page, first).locator('[data-dot="new"]')).toHaveCount(1)
  const second = await context.newPage()
  await second.goto('/')

  await row(page, first).hover()
  const before = (await row(page, first).boundingBox())?.y
  const newer = await seed({ title: 'Rail newer', unread: 'Just in.', ageMin: 0 })
  await expect(row(second, newer)).toBeVisible({ timeout: 20_000 })
  await expect(row(page, newer)).toHaveCount(0)
  expect((await row(page, first).boundingBox())?.y).toBe(before)
  await page.mouse.move(900, 600)
  await expect(row(page, newer)).toBeVisible()

  await row(page, first).click()
  await expect(row(second, first).locator('[data-dot]')).toHaveCount(0, { timeout: 20_000 })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the bar opens Chats with rows of 44 px, Find over the page, and New chat with its field', async ({ page }) => {
    const chat = await seed({ title: 'Rail phone', unread: 'Look at it.' })
    await page.goto('/yours')
    await shellReady(page)
    await nav(page)
      .getByRole('link', { name: /^Chats/ })
      .click()
    await expect(page).toHaveURL(/\/chats$/)
    expect((await row(page, chat).boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await nav(page).getByRole('link', { name: 'Find' }).click()
    await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible()
    // the pages the bar has no room for are rows of Find
    await page.getByRole('dialog').getByRole('combobox').fill('Documents')
    await expect(page.getByRole('option', { name: /^Documents/ }).first()).toContainText('Place')
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/\/chats$/)
    await nav(page).getByRole('button', { name: 'New chat' }).click()
    await expect(page.getByRole('textbox', { name: 'New chat' })).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL(/\/chats$/)
  })

  test('the address of Find, opened cold, is the palette, and closing it leads home', async ({ page }) => {
    await page.goto('/find')
    await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/\/$/)
  })

  test.describe('an iPhone with Iris', () => {
    test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15' })

    test('hands the middle place to Iris with the open chat', async ({ page }) => {
      const chat = await seed({ title: 'Rail iris', unread: 'Say more.' })
      await page.addInitScript(() => {
        document.addEventListener(
          'click',
          (event) => {
            const link = event.target
            if (!(link instanceof HTMLAnchorElement) || !link.href.startsWith('iris:')) return
            event.preventDefault()
            document.body.dataset.handed = link.getAttribute('href') ?? ''
          },
          true,
        )
      })
      await page.goto(`/chats/${chat}`)
      await shellReady(page)
      await nav(page).getByRole('button', { name: 'Speak, in Iris' }).click()
      await expect(page.locator('body')).toHaveAttribute('data-handed', `iris://record?to=factory&chat=${chat}`)
    })
  })
})
