import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { scaleModel } from './seed-scale-chain.ts'

/**
 * The peek (Issue 664): a plain click on a link to an Issue or an artifact opens it in a right-side panel over the page,
 * Escape and back close it with the page where it was, the address carries it, and a modifier click or "Open full page"
 * is the full page.
 */
interface Item {
  id: string
  title: string
  repo: string
}
interface Flow {
  states: Record<string, { count: number; issues: Item[] }>
}

const numberOf = (id: string) => id.replace('issue_', '')
const panel = (page: Page) => page.getByRole('dialog').and(page.locator('[data-slot="peek"]'))
/** Work's list of Issues, and one row of it. */
const list = (page: Page) => page.getByRole('main')
const row = (page: Page, title: string) => list(page).locator('[data-slot="row-list-row"]').filter({ hasText: title })

async function firstWorking(apiUrl: string): Promise<Item> {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const item = flow.states.working?.issues[0]
  if (!item) throw new Error('the seed has no working Issue')
  return item
}

test('from Work, a row opens the Issue in the peek and Escape leaves the list where it was', async ({
  page,
  apiUrl,
}) => {
  const working = await firstWorking(apiUrl)
  await page.goto(`/work?product=${working.repo}`)
  const card = row(page, working.title)
  await expect(card).toBeVisible()
  // a mark on the live list: the page underneath must never be remounted, or its scroll and filters would be lost
  await list(page).evaluate((el) => el.setAttribute('data-kept', 'yes'))
  const before = page.url()
  await card.getByRole('link', { name: working.title }).click()

  await expect(panel(page)).toBeVisible()
  await expect(panel(page).getByRole('heading', { level: 1, name: working.title })).toBeVisible()
  await expect(panel(page).getByRole('tablist')).toHaveCount(0)
  // the path says where it was opened from, and what it was filed with is folded under it
  await expect(panel(page).getByRole('heading', { level: 2, name: /^Work \/ / })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: /^History/ })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('peek')).toBe(`issues/${numberOf(working.id)}`)
  expect(new URL(page.url()).searchParams.get('product')).toBe(working.repo)
  // the row that is open is marked
  await expect(card.locator('[aria-current="true"]')).toBeVisible()
  // the list is still there underneath
  await expect(list(page)).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  expect(page.url()).toBe(before)
  await expect(list(page)).toHaveAttribute('data-kept', 'yes')
  await expect(card).toBeVisible()
  // focus is back on the link that opened it
  await expect(card.getByRole('link', { name: working.title })).toBeFocused()
})

test('the peek address reloads into the same state, and back closes it', async ({ page, apiUrl }) => {
  const working = await firstWorking(apiUrl)
  await page.goto('/work')
  await row(page, working.title).getByRole('link', { name: working.title, exact: true }).click()
  await expect(panel(page)).toBeVisible()
  const opened = page.url()

  await page.reload()
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).getByRole('heading', { level: 1, name: working.title })).toBeVisible()
  expect(page.url()).toBe(opened)

  // the card has no tabs: its milestones are in a fold of the panel itself
  await expect(panel(page).getByRole('tablist')).toHaveCount(0)
  await panel(page)
    .getByRole('button', { name: /^History/ })
    .click()
  await expect(panel(page).getByRole('heading', { level: 2, name: 'Milestones' })).toBeVisible()

  await page.goBack()
  await expect(panel(page)).toBeHidden()
  await expect(page).toHaveURL(/\/work$/)
  await page.goForward()
  await expect(panel(page)).toBeVisible()
})

test('another card swaps what the peek shows in one history step; Escape closes it all', async ({ page, apiUrl }) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  // what cannot start yet may stand folded under its cause, so queued ones are left out
  const open = Object.entries(flow.states).flatMap(([stored, s]) => (stored === 'queued' ? [] : s.issues))
  const a = open.find((issue) => open.some((other) => other.id !== issue.id && other.repo === issue.repo))
  const b = open.find((issue) => issue.id !== a?.id && issue.repo === a?.repo)
  if (!a || !b) throw new Error('the seed has fewer than two moving Issues of one project')
  await page.goto(`/work?product=${a.repo}`)
  await page.getByRole('link', { name: a.title, exact: true }).first().click()
  await expect(panel(page).getByRole('heading', { level: 1, name: a.title })).toBeVisible()
  // the panel is 560 px over the right edge: the list under it stays where a row can be pressed
  expect(Math.round((await panel(page).boundingBox())?.width ?? 0)).toBeLessThanOrEqual(560)
  await page.getByRole('link', { name: b.title, exact: true }).first().click()
  await expect(panel(page).getByRole('heading', { level: 1, name: b.title })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/work\\?product=${a.repo}$`))
  // one step back leaves Work, not an older peek
  await page.goBack()
  await expect(page).not.toHaveURL(/\?product=/)
})

test('the panel steps through the list it was opened from, and a change opens beside a chat', async ({
  page,
  apiUrl,
}) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const open = flow.states.working?.issues ?? []
  if (open.length < 2) throw new Error('the seed has fewer than two working Issues')
  await page.goto('/work?state=running')
  const first = list(page).locator('[data-slot="row-list-row"]').getByRole('link').first()
  await first.click()
  const title = panel(page).getByRole('heading', { level: 1 })
  const opened = await title.innerText()
  await panel(page).getByRole('button', { name: 'Next record' }).click()
  await expect(title).not.toHaveText(opened)
  await panel(page).getByRole('button', { name: 'Previous record' }).click()
  await expect(title).toHaveText(opened)

  await panel(page).getByRole('button', { name: /^More/ }).click()
  await page.getByRole('menuitem', { name: 'Open beside a chat' }).click()
  await expect(page).toHaveURL(/\/chats\/\d+\?.*peekBeside=yes/)
  await expect(title).toHaveText(opened)
  // it stays docked when something else is put in it
  const other = open.find((issue) => issue.title !== opened)
  if (!other) throw new Error('the seed has no second working Issue')
  await page.evaluate(
    (path) => {
      const link = document.createElement('a')
      link.href = path
      link.textContent = 'swap'
      document.body.append(link)
      link.click()
      link.remove()
    },
    `/issues/${numberOf(other.id)}`,
  )
  await expect(title).toHaveText(other.title)
  await expect(page).toHaveURL(/peekBeside=yes/)
})

test('a change picked in Find over an open panel is one step back to the page', async ({ page, apiUrl }) => {
  const working = await firstWorking(apiUrl)
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const other = (flow.states.working?.issues ?? []).find((issue) => issue.id !== working.id)
  if (!other) throw new Error('the seed has fewer than two working Issues')
  await page.goto('/work')
  await row(page, working.title).getByRole('link', { name: working.title, exact: true }).click()
  await page.keyboard.press('ControlOrMeta+K')
  const find = page.getByRole('dialog').filter({ has: page.getByRole('combobox') })
  await find.getByRole('combobox').fill(`#${numberOf(other.id)}`)
  // the option is waited for by name: the list still shows its resting rows while the number is being read
  await find.getByRole('option', { name: other.title }).first().click()
  await expect(panel(page).getByRole('heading', { level: 1, name: other.title })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(page).toHaveURL(/\/work$/)

  // Find's own page closes to the Overview, with the panel over it
  await page.goto('/find')
  await page.getByRole('combobox').fill(`#${numberOf(other.id)}`)
  await page.getByRole('option', { name: other.title }).first().click()
  await expect(panel(page).getByRole('heading', { level: 1, name: other.title })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/\\?peek=issues(%2F|/)${numberOf(other.id)}$`))
})

test('on a phone, a link inside the panel keeps the list the panel was opened from', async ({ page, apiUrl }) => {
  const working = await firstWorking(apiUrl)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/work')
  await page.getByRole('link', { name: working.title }).first().click()
  const sheet = page.locator('[data-peek-own]').first()
  await expect(sheet.getByRole('heading', { level: 1 })).toBeVisible()
  const next = page.getByRole('button', { name: 'Next record' })
  await expect(next).toBeVisible()
  // a link drawn inside the panel is pressed: the list stays Work's
  await sheet.evaluate((body) => {
    const link = document.createElement('a')
    link.href = `/${new URLSearchParams(location.search).get('peek') ?? ''}`
    link.textContent = 'inside'
    body.append(link)
    link.click()
    link.remove()
  })
  await expect(next).toBeVisible()
})

test('a modifier click and "Open full page" go to the page', async ({ page, apiUrl, context }) => {
  const working = await firstWorking(apiUrl)
  await page.goto('/work')
  const link = row(page, working.title).getByRole('link', { name: working.title, exact: true })
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click({ modifiers: ['ControlOrMeta'] })])
  expect(new URL(tab.url()).pathname).toBe(`/issues/${numberOf(working.id)}`)
  await tab.close()
  await expect(panel(page)).toBeHidden()

  await link.click()
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(new RegExp(`/issues/${numberOf(working.id)}$`))
  await expect(panel(page)).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: working.title })).toBeVisible()
})

test('on the Issue page itself a link goes to the page, no peek opens', async ({ page, apiUrl }) => {
  const working = await firstWorking(apiUrl)
  await page.goto(`/issues/${numberOf(working.id)}`)
  await expect(page.getByRole('heading', { level: 1, name: working.title })).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: working.repo, exact: true }).last().click()
  await expect(page).toHaveURL(new RegExp(`/products/${working.repo}$`))
  await expect(panel(page)).toBeHidden()
})

test("a document's chain graph opens a node's Issue in the peek", async ({ page, apiUrl }) => {
  const spec = { version: 1, title: 'What waits', blocks: [{ block: 'ChainView', chain: { read: 'read.chain' } }] }
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title: 'What waits',
    content: JSON.stringify(spec),
    contentFormat: 'view',
  })
  await page.goto(`/artifacts/${made.artifact.id}`)
  const node = page.locator('[data-slot="chain-node"][data-id^="issue_"]').first()
  await expect(node).toBeVisible()
  const title = (await node.locator('[data-slot="chain-title"]').innerText()).trim()
  await node.getByRole('button').click()
  await expect(panel(page).getByRole('heading', { level: 1, name: title })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${made.artifact.id}$`))
})

test("a document's large chain folds into groups, one opens in place and Fold all closes it", async ({
  page,
  apiUrl,
}) => {
  const spec = { version: 1, title: 'What waits', blocks: [{ block: 'ChainView', chain: { read: 'read.chain' } }] }
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title: 'What waits, at scale',
    content: JSON.stringify(spec),
    contentFormat: 'view',
  })
  // the server resolves the block's read, so the large chain goes into its answer
  await page.route(`**/v1/artifacts/${made.artifact.id}/view*`, async (route) => {
    const response = await route.fetch()
    const view = (await response.json()) as { blocks: Record<string, unknown>[] }
    await route.fulfill({
      response,
      json: { ...view, blocks: view.blocks.map((block) => ({ ...block, chain: scaleModel() })) },
    })
  })
  await page.goto(`/artifacts/${made.artifact.id}`)
  const graph = page.locator('[data-slot="chain-view"]')
  const nodes = graph.locator('[data-slot="chain-node"]')
  const groups = graph.locator('[data-slot="chain-node"][data-id^="group:"]')
  await expect(groups.first()).toBeVisible()
  const before = await nodes.count()
  const folded = await groups.count()
  await groups.first().getByRole('button').click()
  await expect(page.getByText('1 group is open')).toBeVisible()
  await expect(groups).toHaveCount(folded - 1)
  await page.getByRole('button', { name: 'Fold all' }).click()
  await expect(groups).toHaveCount(folded)
  await expect(nodes).toHaveCount(before)
})

test('an artifact opens in the peek with its document and comments', async ({ page }) => {
  const { shotSpec } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { shotSpec: string }
  await page.goto(`/yours?peek=artifacts/${shotSpec}`)
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).getByRole('heading', { level: 1 }).first()).toBeVisible()
  await expect(panel(page).getByRole('region', { name: /^Revision \d+/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
  await expect(page).toHaveURL(/\/yours$/)
})

test('an artifact with revisions switches revision inside the panel and has no comparison there', async ({ page }) => {
  const { revised } = JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as { revised: string }
  await page.goto(`/yours?peek=artifacts/${revised}`)
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'What you can do' }).click()
  await expect(page.getByRole('menuitem', { name: 'Text size' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Compare with' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Versions' }).hover()
  await page.getByRole('menuitemradio', { name: 'Version 1' }).click()
  await expect(page).toHaveURL(/peekRevision=1/)
  await expect(panel(page)).toBeVisible()
})

test('Escape belongs to the palette while it is open, and to a field while it has focus', async ({ page, apiUrl }) => {
  const working = await firstWorking(apiUrl)
  await page.goto(`/?peek=issues/${numberOf(working.id)}`)
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('ControlOrMeta+K')
  const palette = page.getByRole('dialog').filter({ has: page.getByRole('combobox') })
  await expect(palette).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
})
