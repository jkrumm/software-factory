import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { QueueListModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { nowFixture, serveNow } from './now-fixture.ts'
import { atWorkFixture, nowFixture, serveNow } from './now-fixture.ts'
import { queueFixture } from './queue-fixture.ts'
import { api } from './seed.ts'

/**
 * Work (`/work`): every open change once, by its station, and beside the list what is queued and cannot start yet, by
 * its cause. The agents and the line are fixtures: the seeded world has no stored look.
 */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const OUT = join(import.meta.dir, 'out', 'screenshots')
const WORK = { stations: { building: 3, landing: 2 }, proving: 2, aside: 2 }

const row = (within: Locator | Page) => within.locator('[data-slot="row-list-row"]')
const list = (page: Page) => page.locator('[data-part="work"]')
const queued = (page: Page) => page.locator('[data-part="queued"]')
const causes = (page: Page) => page.getByTestId('queue-group')
const item = (page: Page, name: string) => page.getByRole('menuitem', { name })

/** Serves the fixtures; a "Build it next" is stored in the line, so the next read shows it. */
async function open(page: Page, path = '/work', model: QueueListModel = queueFixture()) {
  const sent: string[] = []
  await serveNow(page, () => nowFixture(), WORK)
  await page.route('**/v1/queue', (route) => route.fulfill({ json: model }))
  await page.route('**/v1/queue/next**', async (route) => {
    const request = route.request()
    const posted = request.method() === 'POST'
    const issue = posted
      ? (request.postDataJSON() as { issue: string }).issue
      : decodeURIComponent(new URL(request.url()).pathname.split('/').at(-1) ?? '')
    sent.push(request.method())
    for (const entry of model.entries ?? [])
      if (entry.issue === issue) entry.next = posted ? { at: new Date().toISOString(), auto: false, why: 'x' } : null
    await route.fulfill({
      json: {
        entry: posted ? { issue, at: new Date().toISOString(), by: 'owner', why: 'x', auto: false } : null,
        stored: true,
        notice: null,
      },
    })
  })
  await page.goto(path)
  return sent
}

test('one list in the order of its stations, and beside it what cannot start yet by cause', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await open(page)
  const text = async () => (await list(page).innerText()).replace(/\s+/g, ' ')
  await expect.poll(text).toMatch(/building.*landing.*proving.*can start.*set aside/i)
  await expect(queued(page)).toContainText('Queued 32, 20 cannot start yet')
  // the largest cause first, each change once
  await expect(causes(page)).toHaveCount(4)
  await expect(causes(page).first()).toHaveAttribute('data-kind', 'change')
  await expect(causes(page).filter({ hasText: 'Why this limit' })).toHaveCount(1)
  const side = await queued(page).boundingBox()
  const main = await list(page).boundingBox()
  expect(side?.x ?? 0).toBeGreaterThan((main?.x ?? 0) + (main?.width ?? 0) - 1)
  await page.screenshot({ path: join(OUT, 'work-one-list.png'), fullPage: true })
})

test('a filter is in the address, a chip says it, and Back takes it back', async ({ page }) => {
  await open(page)
  await expect(causes(page)).toHaveCount(4)
  await page.goto('/work?cause=date')
  await expect(causes(page)).toHaveCount(1)
  await expect(row(queued(page))).toHaveCount(3)
  await page.goto('/work?station=landing')
  await expect(row(list(page))).toHaveCount(2)
  await expect(queued(page)).toBeHidden()
  await page.goBack()
  await expect(causes(page)).toHaveCount(1)
})

test('the addresses of Queued and At work open the list narrowed as they were', async ({ page }) => {
  await open(page, '/work/queued?reason=date')
  await expect(page).toHaveURL(/\/work\?station=can_start%2Ccannot&cause=date$/)
  await page.goto('/at-work?station=landing')
  await expect(page).toHaveURL(/\/work\?station=landing$/)
  await page.goto('/work?as=chain')
  await expect(page).toHaveURL(/\/work\/chain$/)
})

// the owner's note: a row's right click gave the list's own menu, with none of the change's acts. The acts are read off
// the change itself, so the row under the pointer is made one of the seed's queued changes
for (const [where, part, canStart] of [
  ['the list', list, true],
  ['the queued part', queued, false],
] as const) {
  test(`a right click on a row of ${where} gives the change its acts, and so does a key`, async ({ page, apiUrl }) => {
    const { issues } = await api<{ issues: { id: number; state: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
    const real = issues.find((issue) => issue.state === 'queued')
    const model = queueFixture()
    // the last of what cannot start yet: the first cause is long enough to stand folded
    const entry = model.entries?.[canStart ? 'find' : 'findLast']((one) => one.canStart === canStart)
    if (!real || !entry) throw new Error('the seed or the fixture has no queued change')
    entry.issue = `issue_${real.id}`
    await open(page, '/work', model)
    const target = row(part(page)).filter({ has: page.locator(`a[href$="/issues/${real.id}"]`) })
    const title = target.locator('[data-slot="row-list-target"]')
    const acts = async () => {
      for (const name of ['Build it next', 'Drop it', 'Ask about it', 'Copy link'])
        await expect(item(page, name).first()).toBeVisible()
      await expect(page.locator('[data-slot="menu-content"]')).toHaveCount(1)
      await page.keyboard.press('Escape')
      await expect(item(page, 'Drop it')).toHaveCount(0)
    }
    await title.click({ button: 'right' })
    await acts()
    await title.focus()
    await page.keyboard.press('Shift+F10')
    await acts()
  })
}

test('a change that asks him stands once: a press opens the change, a right click gives its acts', async ({
  page,
  apiUrl,
}) => {
  const { issues } = await api<{ issues: { id: number; state: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const real = issues.find((issue) => issue.state === 'queued')
  if (!real) throw new Error('the seed has no queued change')
  await page.route('**/v1/yours', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { matters: { about: string[] }[] }
    const [first] = body.matters
    if (first) first.about = [`issue_${real.id}`]
    await route.fulfill({ response, json: body })
  })
  const model = queueFixture()
  const entry = model.entries?.find((one) => one.canStart)
  if (!entry) throw new Error('the fixture has no change that can start')
  entry.issue = `issue_${real.id}`
  await open(page, '/work', model)
  const rows = row(page.locator('main')).filter({ has: page.locator(`a[href$="/issues/${real.id}"]`) })
  await expect(rows).toHaveCount(1)
  const title = rows.locator('[data-slot="row-list-target"]')
  await title.click({ button: 'right' })
  await expect(item(page, 'Drop it').first()).toBeVisible()
  await page.keyboard.press('Escape')
  await title.click()
  await expect(page).toHaveURL(new RegExp(`peek=issues(%2F|/)${real.id}$`))
  await expect(page.locator('[data-slot="peek"]')).toBeVisible()
  // the filter of Asks you keeps it, though its station is another
  await page.goto('/work?station=asks')
  const kept = row(page.locator('main')).filter({ has: page.locator(`a[href*="/issues/${real.id}"]`) })
  await expect(kept).toHaveCount(1)
})

test('a row holds its agent only where the list is wide enough for its title too', async ({ page }) => {
  const work = atWorkFixture({ stations: { building: 2 }, proving: 0, aside: 0 })
  const agents = work.agents.map((agent) => ({
    ...agent,
    seat: {
      tier: 'sonnet' as const,
      effort: 'medium' as const,
      role: null,
      planned: false,
      rule: null,
      sizeKnown: true,
    },
  }))
  await page.setViewportSize({ width: 1800, height: 1200 })
  await open(page, '/work', queueFixture())
  // after the page's own fixtures: the later route answers
  await page.route('**/v1/at-work', (route) => route.fulfill({ json: { ...work, agents } }))
  await page.reload()
  await expect(row(list(page)).first()).toBeVisible()
  // a row holds its words twice, one of them hidden by its own width
  const seat = page.locator('main').getByText('Sonnet, medium').filter({ visible: true })
  await expect(seat.first()).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(seat).toHaveCount(0)
})

test('Build it next moves the row at once, and Undo takes it back', async ({ page, apiUrl }) => {
  const { issues } = await api<{ issues: { id: number; state: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const real = issues.find((issue) => issue.state === 'queued')
  const model = queueFixture()
  const entry = model.entries?.findLast((one) => one.canStart)
  if (!real || !entry) throw new Error('the seed or the fixture has no queued change')
  entry.issue = `issue_${real.id}`
  const sent = await open(page, '/work?station=can_start', model)
  const rows = row(list(page))
  const title = await rows.last().locator('[data-slot="row-list-target"]').innerText()
  await rows.last().click({ button: 'right' })
  await item(page, 'Build it next').click()
  // behind the one he had put there already
  await expect(rows.nth(1)).toContainText(title)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(rows.last()).toContainText(title)
  expect(sent).toEqual(['POST', 'DELETE'])
})

test('on a phone the two parts stand under each other and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await expect(causes(page)).toHaveCount(4)
  const side = await queued(page).boundingBox()
  const main = await list(page).boundingBox()
  expect(side?.y ?? 0).toBeGreaterThan((main?.y ?? 0) + (main?.height ?? 0) - 1)
  const wide = await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(wide).toBeLessThanOrEqual(0)
})

test('an empty line says so', async ({ page }) => {
  await open(page, '/work', queueFixture({ canStart: 0, cannot: {} }))
  await expect(page.getByText('Nothing waits to start.')).toBeVisible()
  await expect(page.getByText('Nothing can start now.')).toBeVisible()
})
