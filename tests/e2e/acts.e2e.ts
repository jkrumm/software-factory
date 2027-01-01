import type { Locator, Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { addMessage, makeChat } from './seed-thread.ts'
import { PROJECT } from './seed-projects.ts'
import { api } from './seed.ts'
import { shellReady } from './shell-support.ts'

/** One list of acts for a change, a chat and a product: by a right click, a key, a finger, "..." and Find. */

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

const open = async (page: Page, path: string) => {
  await page.goto(path)
  await shellReady(page)
  await networkQuiet(page)
}
const menu = (page: Page) => page.locator('[data-slot="menu-content"]').first()
const item = (page: Page, name: string) => page.getByRole('menuitem', { name })
const railRow = (page: Page, thread: number) => page.locator(`[data-slot="shell-rail-list"] a[href="/chats/${thread}"]`)
const rightClick = async (link: Locator) => link.click({ button: 'right' })

interface Row {
  id: number
  title: string
  state: string
}
const issueIn = async (apiUrl: string, state: string): Promise<Row> => {
  const { issues } = await api<{ issues: Row[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const found = issues.find((one) => one.state === state)
  if (!found) throw new Error(`the seed has no ${state} change`)
  return found
}

test('a right click on a change gives its acts, a key gives the same, and Build it next is taken back', async ({
  page,
  apiUrl,
}) => {
  const queued = await issueIn(apiUrl, 'queued')
  await open(page, '/work')
  const link = page.locator(`main a[href$="/issues/${queued.id}"]`).first()
  await rightClick(link)
  for (const name of ['Build it next', 'Drop it', 'Ask about it', 'Open', 'Copy link', 'More'])
    await expect(item(page, name).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  // the same list from the keyboard, on the focused row
  await link.focus()
  await page.keyboard.press('Shift+F10')
  await expect(item(page, 'Drop it')).toBeVisible()
  await page.keyboard.press('Escape')

  await rightClick(link)
  const next = item(page, 'Build it next')
  if ((await next.getAttribute('aria-disabled')) === 'true') {
    // the seed holds it: the line stays and says why
    await expect(next).toContainText(/\w+ \w+/)
    return
  }
  await next.click()
  await expect(page.getByText('It is built next')).toBeVisible()
  const nextIds = async () =>
    (await api<{ entries: { issue: string; next: unknown }[] }>(apiUrl, '/v1/queue/list')).entries
      .filter((entry) => entry.next !== null)
      .map((entry) => entry.issue)
  await expect.poll(nextIds).toContain(`issue_${queued.id}`)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(nextIds).not.toContain(`issue_${queued.id}`)
})

test('a change page has "..." and the panel a foot, and Find leads with the same acts', async ({ page, apiUrl }) => {
  const working = await issueIn(apiUrl, 'working')
  await open(page, `/issues/${working.id}`)
  await page.getByRole('button', { name: 'Change actions' }).click()
  await expect(item(page, 'Stop')).toBeVisible()
  await item(page, 'Write to its agent').click()
  // it leads where the words can be written, not back to the change
  await expect(page.getByRole('textbox', { name: 'Write to its agent' })).toBeVisible()
  await open(page, `/issues/${working.id}`)
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('option', { name: /^Stop/ }).first()).toBeVisible()
  await page.keyboard.press('Escape')

  await open(page, `/work?peek=issues/${working.id}`)
  await expect(page.locator('[data-slot="action-foot"]')).toBeVisible()
  // a working change's panel foot shows Stop as its one press
  await expect(
    page.locator('[data-slot="action-foot"]').getByRole('button', { name: 'Stop', exact: true }),
  ).toBeVisible()
})

test('"Do it differently" puts its words after what he already wrote', async ({ page, apiUrl }) => {
  const { issues } = await api<{ issues: { id: number; outcome: string | null; title: string }[] }>(
    apiUrl,
    '/v1/issues?state=all&limit=500',
  )
  const shipped = issues.find((one) => one.outcome === 'done')
  expect(shipped).toBeDefined()
  await open(page, '/chats?new=true')
  const box = page.getByRole('textbox', { name: 'New chat' })
  await box.fill('Half a thought')
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.press('Escape')
  await open(page, `/issues/${shipped?.id}`)
  await page.getByRole('button', { name: 'Change actions' }).click()
  await page.getByRole('menuitem', { name: 'Do it differently' }).click()
  await expect(page.getByRole('textbox', { name: 'New chat' })).toHaveValue(
    new RegExp(`^Half a thought\\n\\nDo ${shipped?.title} differently: `),
  )
})

test('a chat is marked as new, and Undo marks it read again', async ({ page, apiUrl }) => {
  const id = `acts-new-${Date.now()}`
  const thread = await withSql(async (sql) => {
    const made = await makeChat(sql, id, new Date())
    await addMessage(sql, made, { id, kind: 'news', author: 'thread', text: 'Done.', at: new Date() })
    return made
  })
  await open(page, `/chats/${thread}`)
  const row = railRow(page, thread)
  const isNew = async () => {
    const list = await api<{ threads: { thread: number; new: boolean }[] }>(apiUrl, '/v1/threads')
    return list.threads.find((one) => one.thread === thread)?.new
  }
  await expect.poll(isNew).toBe(false)
  await rightClick(row)
  await item(page, 'More').click()
  await item(page, 'Mark as new').click()
  await expect.poll(isNew).toBe(true)
  await page.getByRole('region', { name: 'Notifications' }).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(isNew).toBe(false)

  // where no agent has spoken there is nothing to mark, and it says so
  const silent = await withSql((sql) => makeChat(sql, `${id}-silent`, new Date()))
  await open(page, `/chats/${silent}`)
  await rightClick(railRow(page, silent))
  await item(page, 'More').click()
  await item(page, 'Mark as new').click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Nothing in it to mark as new')
})

test('a chat is pinned, ended and opened again from the list beside the page', async ({ page }) => {
  const title = `Acts chat ${Date.now()}`
  const thread = await withSql((sql) => makeChat(sql, title, new Date()))
  const endedAt = () =>
    withSql(async (sql) => (await sql`SELECT ended_at FROM factory.threads WHERE thread = ${thread}`)[0]?.ended_at)
  await open(page, `/chats/${thread}`)
  const row = railRow(page, thread)
  await rightClick(row)
  await expect(item(page, 'Stop answering')).toHaveAttribute('aria-disabled', 'true')
  await item(page, 'Pin').click()
  await expect(page.getByText('Pinned to the list')).toBeVisible()
  await rightClick(row)
  await item(page, 'End').click()
  await expect.poll(endedAt).not.toBeNull()
  await page.locator('[data-name="toast"]', { hasText: 'Ended.' }).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(endedAt).toBeNull()

  // an ended chat is opened again from its own head, and it is open
  await rightClick(row)
  await item(page, 'End').click()
  await expect.poll(endedAt).not.toBeNull()
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await item(page, 'Open again').click()
  await expect.poll(endedAt).toBeNull()
})

/**
 * The owner's way to stop a product and let it work again. The page says his sentence for real; the chat's agent is
 * played by the pause it would set on that message (its rule is proven in `apps/server/test/thread-rights.test.ts`).
 */
test('Stop its work pauses the repo with his sentence, and Undo on Yours lets it run again', async ({
  page,
  apiUrl,
}) => {
  const said = () =>
    withSql(
      async (sql) =>
        (await sql`SELECT text FROM factory.thread_messages WHERE author = 'owner' ORDER BY n DESC LIMIT 1`)[0]?.text,
    )
  await open(page, `/products/${PROJECT}`)
  await page.getByRole('button', { name: 'Product actions' }).click()
  await item(page, 'More').click()
  await item(page, 'Stop its work').click()
  await expect(page.getByText(/^Said in /)).toBeVisible()
  await expect.poll(said).toContain(`Stop all work on ${PROJECT}`)
  const sentence = (await said()) as string
  await api(apiUrl, '/queue', { project: PROJECT, state: 'drain', reason: sentence }, 'PUT')
  try {
    await open(page, '/yours')
    await page.getByRole('button', { name: /^What you told it to keep to, \d+$/ }).click()
    const set = page.getByRole('region', { name: /^Set by you/ }).first()
    await expect(set.getByText(sentence)).toBeVisible()
    await set.getByRole('button', { name: 'Undo' }).click()
    await expect.poll(said).toContain(`Go on with ${PROJECT}`)
  } finally {
    await api(apiUrl, '/queue', { project: PROJECT, state: 'run' }, 'PUT')
  }
})

test("a product's head in the rail offers New chat first, as any other link to the product does", async ({ page }) => {
  // a chat for a product that has no key yet gives a head that leads nowhere of its own
  await withSql(async (sql) => {
    const thread = await makeChat(sql, `acts-head-${Date.now()}`, new Date())
    await sql`UPDATE factory.threads SET product = NULL, products = '{}', new_product = 'Not built yet' WHERE thread = ${thread}`
    await addMessage(sql, thread, {
      id: `acts-head-${thread}`,
      kind: 'news',
      author: 'thread',
      text: 'Done.',
      at: new Date(),
    })
  })
  await open(page, '/work')
  const head = page.locator('[data-slot="shell-rail-list-head"][href^="/products/"]').first()
  const href = (await head.getAttribute('href')) as string
  // a mistyped address links the nearest products in the page itself
  await open(page, `${href}x`)
  const lines = async () => {
    await expect(item(page, 'New chat for it')).toBeVisible()
    await expect(menu(page)).not.toContainText('Reading…')
    return page.getByRole('menuitem').allInnerTexts()
  }

  await rightClick(page.locator(`main a[href="${href}"]`).first())
  const elsewhere = await lines()
  expect(elsewhere[0]).toContain('New chat for it')
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  await head.focus()
  await page.keyboard.press('Shift+F10')
  expect(await lines()).toEqual(elsewhere)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  // the head's "..." gives the same list
  await head.hover()
  await page.getByRole('button', { name: `Actions for ${href.split('/').at(-1)}` }).click()
  expect(await lines()).toEqual(elsewhere)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  await rightClick(page.getByRole('button', { name: `Actions for ${href.split('/').at(-1)}` }))
  expect(await lines()).toEqual(elsewhere)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  await rightClick(head)
  expect(await lines()).toEqual(elsewhere)
  await item(page, 'New chat for it').click()
  const slug = href.split('/').at(-1) as string
  await expect.poll(() => new URL(page.url()).searchParams.get('for')).toBe(slug)
  expect(new URL(page.url()).pathname).toBe('/chats')
  await expect(page.getByRole('textbox', { name: 'New chat' })).toBeVisible()

  await rightClick(page.locator('[data-slot="shell-rail-list-head"]', { hasText: 'Not built yet' }))
  await expect(item(page, 'Copy link')).toBeVisible()
  await expect(item(page, 'Open').first()).toBeVisible()
  await expect(item(page, 'New chat for it')).toHaveCount(0)
})

/** The open menu: each line once, the focus inside it. */
const whole = async (page: Page) => {
  await expect(menu(page)).toBeVisible()
  await expect(menu(page)).not.toContainText('Reading…')
  await expect.poll(() => menu(page).evaluate((node) => node.contains(document.activeElement))).toBe(true)
  const labels = await page.getByRole('menuitem').allInnerTexts()
  expect(labels.length).toBeGreaterThan(1)
  expect(new Set(labels).size).toBe(labels.length)
}

test('the menu of a chat, a product and a change has each line once, takes the focus and runs its printed keys', async ({
  page,
  apiUrl,
}) => {
  const thread = await withSql((sql) => makeChat(sql, `Acts keys ${Date.now()}`, new Date()))
  const queued = await issueIn(apiUrl, 'queued')
  const asked = async () => {
    await page.keyboard.press('a')
    await expect(page.getByRole('textbox', { name: 'New chat' })).toBeVisible()
    await expect(menu(page)).toHaveCount(0)
  }

  // the rail folds the chats past its first ones: the open chat's own row is always drawn
  await open(page, `/chats/${thread}`)
  await rightClick(railRow(page, thread))
  await whole(page)
  await asked()

  // the row's "..." is the same menu
  await open(page, `/chats/${thread}`)
  await railRow(page, thread).hover()
  await railRow(page, thread).locator('xpath=ancestor::*[@data-rail-list-item]').getByRole('button').click()
  await whole(page)
  await expect(item(page, 'End')).toBeVisible()
  await page.keyboard.press('Escape')

  // the standing chat by its own address offers a fresh one first
  await rightClick(page.locator('[data-slot="shell-rail-list"] a[href="/chats/talk"]'))
  await whole(page)
  await expect(page.getByRole('menuitem').first()).toContainText('New chat')
  await page.keyboard.press('Escape')

  const head = page.locator('[data-slot="shell-rail-list-head"][href^="/products/"]').first()
  await rightClick(head)
  await whole(page)
  await page.keyboard.press('n')
  await expect.poll(() => new URL(page.url()).searchParams.get('for')).not.toBeNull()

  await open(page, '/')
  const product = page.locator('[data-testid="product-row"] a[href^="/products/"]').first()
  await rightClick(product)
  await whole(page)
  await page.keyboard.press('n')
  await expect.poll(() => new URL(page.url()).searchParams.get('for')).not.toBeNull()

  // while the facts are read the menu holds the focus already
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await open(page, '/work')
  await page.route(`**/v1/issues/${queued.id}`, async (route) => {
    await held
    await route.continue()
  })
  await rightClick(page.locator(`main a[href$="/issues/${queued.id}"]`).first())
  await expect(menu(page)).toContainText('Reading…')
  await expect.poll(() => menu(page).evaluate((node) => node.contains(document.activeElement))).toBe(true)
  release()
  await whole(page)
  await asked()
})

test.describe('a long press on a rail head', () => {
  test.use({ hasTouch: true })

  test('opens the same acts and does not follow the link', async ({ page }) => {
    await open(page, '/work')
    const head = page.locator('[data-slot="shell-rail-list-head"][href^="/products/"]').first()
    const box = await head.boundingBox()
    if (!box) throw new Error('the head is not on screen')
    const at = { x: box.x + 20, y: box.y + box.height / 2 }
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await expect(item(page, 'New chat for it')).toBeVisible()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(item(page, 'New chat for it')).toBeVisible()
    await expect(page).toHaveURL(/\/work$/)
  })
})

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('a long press opens the menu and does not follow the link', async ({ page, apiUrl }) => {
    const queued = await issueIn(apiUrl, 'queued')
    await open(page, '/work')
    const link = page.locator(`main a[href$="/issues/${queued.id}"]`).first()
    await link.scrollIntoViewIfNeeded()
    const box = await link.boundingBox()
    if (!box) throw new Error('the row is not on screen')
    const at = { x: box.x + 20, y: box.y + box.height / 2 }
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await expect(item(page, 'Drop it')).toBeVisible()
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(item(page, 'Drop it')).toBeVisible()
    await expect(page).toHaveURL(/\/work$/)
  })
})

test('a change that waits for his answer has one button on its panel, and Drop it stays in "..."', async ({
  page,
  apiUrl,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { issues } = await api<{ issues: Row[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const asks = issues.find((one) => one.title === 'Pick a database')
  expect(asks).toBeDefined()
  // the seed's lead has started it by now: the page is told it still stands in line, its Decision open
  await page.route(`**/v1/issues/${asks?.id}`, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), state: 'queued' } })
  })
  await open(page, `/work?peek=issues/${asks?.id}`)
  const foot = page.locator('[data-slot="action-foot"]')
  await expect(foot.getByRole('button')).toHaveCount(1)
  await foot.getByRole('button', { name: 'More actions' }).click()
  await expect(item(page, 'Drop it')).toBeVisible()
})
