import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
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
  /** a message of his, answered */
  wrote?: string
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
    if (chat.wrote) await say('message', 'owner', chat.wrote, at)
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
const rail = (page: Page) => page.locator('[data-slot="shell-rail-list"]')
const railRow = (page: Page, thread: number) => rail(page).locator(`a[href="/chats/${thread}"]`)

test('the rail lists a chat that is new, at work or pinned, under its product', async ({ page }) => {
  const works = await seed({ title: 'Rail at work', works: true })
  const asks = await seed({ title: 'Rail asks', question: 'Archived rows too?' })
  const pinned = await seed({ title: 'Rail pinned', pinned: true, ageMin: 3000 })
  const quiet = await seed({ title: 'Rail quiet', ageMin: 5000 })
  const ended = await seed({ title: 'Rail ended', ended: true })
  await page.goto('/')
  await shellReady(page)
  await expect(railRow(page, asks).locator('[data-state-sign="asks"]')).toBeVisible()
  await expect(railRow(page, works)).toBeVisible()
  await expect(railRow(page, pinned)).toBeVisible()
  await expect(railRow(page, quiet)).toHaveCount(0)
  // it ended by itself: it stays until he puts it away, and then it is gone at once
  await rail(page)
    .getByRole('button', { name: /^Put away.*Rail ended/ })
    .click()
  await expect(railRow(page, ended)).toHaveCount(0)
  // it stays on the page he was on, and the toast takes it back
  await expect(page).toHaveURL(/\/$/)
  await page.getByRole('button', { name: /undo/i }).click()
  await expect(railRow(page, ended)).toBeVisible()
  await rail(page)
    .getByRole('button', { name: /^Put away.*Rail ended/ })
    .click()
  await expect(railRow(page, ended)).toHaveCount(0)
  await expect(rail(page).locator('[data-slot="shell-rail-list-head"]', { hasText: 'argo' })).toBeVisible()
  await expect(rail(page).getByRole('link', { name: /^All \d+/ })).toBeVisible()
  await railRow(page, asks).focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/chats/${asks}$`))
  await expect(railRow(page, asks)).toHaveAttribute('aria-current', 'page')
})

test('a row has its acts on a right click, and /chats lists every chat', async ({ page }) => {
  const chat = await seed({ title: 'Rail acts', pinned: true })
  const quiet = await seed({ title: 'Rail only listed', ageMin: 5000 })
  await page.goto('/chats')
  await shellReady(page)
  await expect(row(page, quiet)).toBeVisible()
  await row(page, quiet).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'End' })).toBeVisible()
  await page.keyboard.press('Escape')
  await row(page, quiet)
    .getByRole('button', { name: /Rail only listed/ })
    .click()
  await expect(page.getByRole('menuitem', { name: 'End' })).toBeVisible()
  await page.keyboard.press('Escape')
  await railRow(page, chat).click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Unpin' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'End' })).toBeVisible()
})

test("a chat's path says its product, and each part leads up", async ({ page }) => {
  const chat = await seed({ title: 'Rail path', unread: 'Where am I.' })
  await page.goto(`/chats/${chat}`)
  await shellReady(page)
  const parts = page.locator('[data-slot="page-breadcrumb-parent"]')
  // basalt-ui adds the nav crumb of the address before the page's own parents
  await expect(parts).toHaveText(['Chats', 'Products', 'argo'])
  await expect(page).toHaveTitle(/Products \/ argo \/ Rail path · /)
  await parts.nth(1).click()
  await expect(page).toHaveURL(/\/products$/)
})

test('the Documents row says how many are new', async ({ page }) => {
  await page.route('**/v1/library*', async (route) => {
    const response = await route.fetch()
    const model = (await response.json()) as { asks: object[]; current: object[] }
    model.current = []
    model.asks = ['one', 'two'].map((id) => ({
      id,
      title: id,
      kind: 'study',
      sentence: '',
      minutes: 1,
      at: new Date().toISOString(),
      mark: 'new',
      openedAt: null,
      writer: null,
      plans: [],
      product: null,
      writtenFor: null,
      pages: 1,
    }))
    await route.fulfill({ response, json: model })
  })
  await page.goto('/')
  await shellReady(page)
  await expect(page.locator('[data-slot="shell-rail"]').getByRole('link', { name: /Documents/ })).toContainText('2 new')
})

test('the list on /chats marks what is new and at work, and keys move through it', async ({ page }) => {
  const works = await seed({ title: 'Rail list at work', works: true })
  const asks = await seed({ title: 'Rail list asks', question: 'Archived rows too?' })
  await page.goto('/chats')
  await shellReady(page)
  await expect(row(page, works)).toHaveAttribute('data-dot', 'work')
  await expect(row(page, asks)).toHaveAttribute('data-dot', 'new')
  const link = row(page, asks).getByRole('link')
  await link.focus()
  await page.keyboard.press('ArrowDown')
  await expect(link).not.toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(link).toBeFocused()
})

test('a chat is found by a word he wrote, and the tabs keep the ended ones apart', async ({ page }) => {
  const open = await seed({ title: 'Rail found', unread: 'Nothing of the word here.', wrote: 'Where is the quokka?' })
  const ended = await seed({ title: 'Rail over', ended: true })
  await page.goto('/chats')
  await shellReady(page)
  await page.getByRole('searchbox', { name: 'Find a word' }).fill('quokka')
  await expect(row(page, open)).toBeVisible()
  await expect(row(page, ended)).toHaveCount(0)
  await page.getByRole('searchbox', { name: 'Find a word' }).fill('')
  await page.getByRole('tab', { name: 'Ended' }).click()
  await expect(page).toHaveURL(/show=ended/)
  await expect(row(page, ended)).toBeVisible()
  await expect(row(page, open)).toHaveCount(0)
})

test('a product a fault hits is red in the rail, though another product names it', async ({ page }) => {
  await seed({ title: 'Rail broken', unread: 'Look.' })
  await page.route(/\/v1\/products$/, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { products: { key: string; broken: boolean }[] }
    const products = body.products.map((one) => (one.key === 'argo' ? { ...one, broken: true } : one))
    await route.fulfill({ response, json: { ...body, products } })
  })
  await page.goto('/')
  await shellReady(page)
  const head = rail(page).locator('[data-slot="shell-rail-list-head"]', { hasText: 'argo' })
  await expect(head.locator('[data-sign="broken"]')).toHaveCount(1)
})

test('the rail lists every chat of a product that is listed, and N is a key away', async ({ page }) => {
  for (let i = 0; i < 20; i++) await seed({ title: `Rail chat ${i}`, ageMin: 10 + i, pinned: true })
  await page.goto('/')
  await shellReady(page)
  await expect(rail(page).getByRole('link', { name: /Rail chat \d/ })).toHaveCount(20)
  await page.keyboard.press('n')
  await expect(page.getByRole('textbox', { name: 'New chat' })).toBeFocused()
})

test('a row stays under the pointer while an answer arrives', async ({ page, context }) => {
  const first = await seed({ title: 'Rail stays', unread: 'Read me.' })
  await page.goto('/')
  await shellReady(page)
  await expect(railRow(page, first)).toBeVisible()
  const second = await context.newPage()
  await second.goto('/')

  await railRow(page, first).hover()
  const before = (await railRow(page, first).boundingBox())?.y
  const newer = await seed({ title: 'Rail newer', unread: 'Just in.', ageMin: 0 })
  await expect(railRow(second, newer)).toBeVisible({ timeout: 20_000 })
  await expect(railRow(page, newer)).toHaveCount(0)
  expect((await railRow(page, first).boundingBox())?.y).toBe(before)
  await page.mouse.move(900, 600)
  await expect(railRow(page, newer)).toBeVisible()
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

  test('an open document keeps its path and the way up', async ({ page, apiUrl }) => {
    const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
      repo: 'ember',
      title: 'Rail path document',
      content: '# Rail path document\n\nWhere am I.\n',
    })
    await page.goto(`/artifacts/${artifact.id}`)
    await shellReady(page)
    await expect(page.locator('[data-slot="page-breadcrumb-parent"]')).toHaveAccessibleName('Documents')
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
