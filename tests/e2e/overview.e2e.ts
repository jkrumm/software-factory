import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import type { NowModel, PulseModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { roadmapOf } from './roadmap-fixture.ts'
import { limitFixture, nowFixture, serveNow, unknownLimitFixture } from './now-fixture.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { badge, chip, expectLive } from './shell-support.ts'

/** The Overview (`docs/design/overview.md`): its words in each state, its address, and that it follows the factory by itself. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const part = (page: Page, name: string) => page.locator(`[data-part="${name}"]`)
const sentence = (page: Page) => page.getByTestId('overview-sentence')
const hour = (page: Page) => page.getByTestId('overview-hour')

test('a busy day: what shipped, what is at work, the three counts and the clock, all live', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 1 })).toHaveText(/^\d+ shipped, nothing broke$/)
  await expect(part(page, 'queued')).toHaveText('212')
  await expect(part(page, 'split')).toHaveText(/38 can start\s*174 cannot yet/)
  await expect(part(page, 'at work')).toHaveText('32')
  await expect(part(page, 'proving')).toHaveText('and 11 proving')
  await expect(part(page, 'usual')).toHaveText('usually 32')
  await expect(page.getByTestId('overview-clock').getByRole('heading', { name: 'Clock' })).toBeVisible()
  await expect(hour(page)).toHaveText(/ so far: \d+ shipped, on average .* at work and .* queued$/)
  await expect(page.locator('[data-reading="old"], [data-reading="failed"]')).toHaveCount(0)
  // an empty slot is not drawn
  await expect(page.locator('[data-slot-id]')).toHaveCount(1)
  // the page is named on the rooms' edge with its sentence
  const rooms = page.getByRole('navigation', { name: 'Rooms' })
  await expect(rooms.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
})

test('after a night at 08:30: what came out, the clock that needs him and what the chart shows coming', async ({
  page,
}) => {
  const morning = new Date()
  morning.setHours(8, 30, 0, 0)
  await page.clock.setFixedTime(morning)
  await serveNow(page, { now: morning.getTime() })
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 1 })).toHaveText(/^\d+ shipped, nothing broke$/)
  await expect(sentence(page)).toContainText('since 23:10')
  await expect(sentence(page)).toContainText('Your free reset ends in 29 minutes.')
  await expect(sentence(page).getByRole('button', { name: 'Open claude.ai' })).toHaveAttribute(
    'href',
    'https://claude.ai/settings/usage',
  )
  // two dates within half an hour share one rule
  await expect(page.getByTestId('overview-clock')).toContainText('08:59 your free reset ends, 1 more')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('overview-next').getByRole('listitem')).toHaveCount(2)
})

test('a quiet day says zero', async ({ page }) => {
  await serveNow(page, { quiet: true })
  await page.goto('/')
  await expect(sentence(page)).toHaveText('Nothing holds it back. It has no work.')
  for (const name of ['queued', 'at work', 'shipped']) await expect(part(page, name)).toHaveText('0')
})

test('a limit is the largest words with one line of proof; an unknown one says it is not known', async ({ page }) => {
  let limit = limitFixture()
  await serveNow(page, () => nowFixture({ limit }))
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 1 })).toHaveText('Held back by the merge line')
  await expect(sentence(page)).toContainText(
    '7 changes stand in line to merge, the oldest for 41 minutes. Its cure is being built.',
  )
  limit = unknownLimitFixture()
  await page.reload()
  await expect(sentence(page)).toHaveText('Not known since 23:33')
})

test('a part that is old is grey with its time and takes no other part along', async ({ page }) => {
  const two = 2 * 3_600_000
  await serveNow(page, (): NowModel => {
    const [now, then] = [nowFixture(), nowFixture({ ageMs: two })]
    return { ...now, buckets: then.buckets, parts: { ...now.parts, clock: { state: 'old', readAt: then.at } } }
  })
  await page.goto('/')
  await expect(part(page, 'shipped')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'shipped')).toContainText(/read .*\d{1,2}:\d\d/)
  await expect(part(page, 'clock')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'clock').getByText('not known').first()).toBeAttached()
  await expect(part(page, 'queued')).toHaveAttribute('data-reading', 'live')
})

test('a cold link opens its window and its hour; the window is a filter of the address', async ({ page }) => {
  await serveNow(page)
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  await page.goto(`/?window=7d&at=${day}T09:00Z`)
  await expect(part(page, 'shipped-in')).toHaveText('in 7 days')
  await expect(hour(page)).toHaveText(/ \d{1,2}:\d\d to \d{1,2}:\d\d: \d+ shipped, /)
  await page.getByRole('group', { name: 'Window' }).getByRole('button', { name: '30 days' }).click()
  await expect(page).toHaveURL(/window=30d/)
  await expect(part(page, 'shipped-in')).toHaveText('in 30 days')
  // an hour the window does not hold is said, never drawn as another
  await page.goto('/?at=2026-01-01T09:00Z')
  await expect(hour(page)).toHaveText('The linked hour is not in the last 24 hours')
})

test('a bucket opened on the clock stands in the address, and Back takes it and the scroll back', async ({ page }) => {
  // low enough that the page scrolls, high enough that a click on the meters does not scroll it itself
  await page.setViewportSize({ width: 1280, height: 640 })
  await serveNow(page)
  await page.goto('/')
  await expect(hour(page)).toContainText('so far')
  const chart = page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=/)
  await expect(hour(page)).not.toContainText('so far')

  const scroller = page.locator('main')
  await scroller.evaluate((el) => el.scrollTo({ top: 120 }))
  const top = await scroller.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  await page.getByRole('link', { name: 'Load of the machines and GitHub' }).click()
  await expect(page).toHaveURL(/\/factory#machines$/)
  await page.goBack()
  await expect(page).toHaveURL(/[?&]at=/)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(top)
  await page.goBack()
  await expect(page).not.toHaveURL(/[?&]at=/)
  await expect(hour(page)).toContainText('so far')
})

test('the meters say the load against its limit, and since when a machine is away', async ({ page }) => {
  const { machinesFixture } = await import('./machines-fixture.ts')
  await page.route('**/v1/machines*', (route) => route.fulfill({ json: machinesFixture() }))
  await page.goto('/')
  const line = page.getByTestId('overview-loads')
  await expect(line).toContainText(/mini.*25 %/)
  await expect(line).toContainText(/away since .*\d{1,2}:\d\d/)
  await expect(line).toContainText('GitHub')
})

test('the clock is whole, axis and all: on the first screen of a small desk, and on a phone', async ({ page }) => {
  await serveNow(page, nowFixture({ limit: limitFixture() }))
  const axis = page.getByTestId('overview-clock').getByText('06:00', { exact: true }).last()
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size)
    await page.goto('/')
    if (size.width === 390) await hour(page).scrollIntoViewIfNeeded()
    await expect(hour(page)).toBeInViewport({ ratio: 1 })
    // a glyph box may end a fraction of a pixel outside the card
    await expect(axis).toBeInViewport({ ratio: 0.95 })
  }
})

test('the phone reads the sentence, what is his, the counts and then the clock', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page)
  await page.goto('/')
  await networkQuiet(page)
  const tops: number[] = []
  for (const at of [
    sentence(page),
    page.locator('[data-slot-id="yours"]'),
    page.getByTestId('overview-counts'),
    page.getByTestId('overview-clock'),
  ])
    tops.push((await at.boundingBox())?.y ?? -1)
  expect(tops).toEqual(tops.toSorted((a, b) => a - b))
  expect(new Set(tops).size).toBe(4)
})

test('Yours shows at most four matters, counts as the header does, and opens one over the Overview', async ({
  page,
  apiUrl,
}) => {
  const { matters, head } = await api<{
    matters: { id: string; act: string }[]
    head: { count: number; sentence: string }
  }>(apiUrl, '/v1/yours')
  if (matters.length === 0) throw new Error('nothing is his in the seeded world')
  await page.goto('/')
  const list = part(page, 'yours')
  await expect(list).toContainText(`${head.sentence}.`)
  await expect(list.getByRole('listitem')).toHaveCount(Math.min(matters.length, 4))
  if (head.count > 4) await expect(list.getByRole('link').last()).toHaveText(`${head.count - 4} more`)
  await expect(badge(page)).toHaveText(String(head.count))
  await list.getByRole('listitem').first().getByRole('link').click()
  const drawer = page.getByRole('complementary', { name: 'Yours' })
  await expect(drawer.getByTestId('matter')).toBeVisible()
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.has('yours'))
  await drawer.getByRole('link', { name: 'Back to Yours' }).click()
  await expect(drawer.getByTestId('yours-sentence')).toHaveText(head.sentence)
  await list.getByRole('link', { name: 'Do them now' }).click()
  await expect(drawer.getByTestId('matter')).toBeVisible()
})

const rows = (page: Page) => page.getByTestId('product-row')
const shown = async (page: Page, column: string) => {
  const texts = await page.getByTestId('overview-products').locator(`[data-column="${column}"]`).allInnerTexts()
  return texts.reduce((sum, text) => sum + Number(/\d+/.exec(text)?.[0] ?? 0), 0)
}

test('40 products: sixteen rows on the clock’s own columns, the rest in one line, and the columns add up', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await serveNow(page, { productCount: 40 })
  await page.goto('/')
  await expect(rows(page)).toHaveCount(17)
  await expect(rows(page).last()).toContainText('Other work')
  const fold = page.getByTestId('products-fold').getByRole('button')
  await expect(fold).toHaveText(/^24 more, \d+ shipped$/)
  expect(await shown(page, 'day')).toBe(216)
  expect(await shown(page, 'at-work')).toBe(32)
  expect(await shown(page, 'queued')).toBe(212)
  // the bars stand on the clock's columns: they begin and end where its plot does
  const bars = await rows(page).first().locator('[data-column="bars"]').boundingBox()
  const plot = await page.getByTestId('overview-clock').getByText('06:00', { exact: true }).last().boundingBox()
  expect(bars && plot && plot.x > bars.x && plot.x < bars.x + bars.width).toBe(true)
  // opened in place, and the sums hold
  await fold.click()
  await expect(rows(page)).toHaveCount(41)
  expect(await shown(page, 'day')).toBe(216)
  // an hour pointed at in a row is the hour the line under the clock reads
  const before = await hour(page).innerText()
  await rows(page)
    .first()
    .locator('[data-column="bars"]')
    .hover({ position: { x: 4, y: 10 } })
  await expect(hour(page)).not.toHaveText(before)
})

test('a row opens its product', async ({ page }) => {
  await serveNow(page, { productCount: 40 })
  await page.goto('/')
  await rows(page)
    .first()
    .click({ position: { x: 4, y: 4 } })
  await expect(page).toHaveURL(/\/projects\/alpha$/)
})

test('4 products: each with its open plans', async ({ page }) => {
  await page.route('**/v1/plan-roadmap*', (route) => route.fulfill({ json: roadmapOf(Date.now()) }))
  await serveNow(page, { productCount: 4 })
  await page.goto('/')
  await expect(rows(page)).toHaveCount(4)
  await expect(page.getByTestId('products-fold')).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'Open plans of alpha' })).toContainText('Launch the export')
})

test('a Sunday without a ship: those at work keep their rows', async ({ page }) => {
  await serveNow(page, { productCount: 40, noShip: true })
  await page.goto('/')
  await expect(page.getByTestId('products-fold').getByRole('button')).toHaveText(/ more, 0 shipped$/)
  await expect(rows(page).first().locator('[data-column="day"]')).toHaveText(/^0/)
  expect(await shown(page, 'at-work')).toBe(32)
})

test('the phone reads a product, its day, who is at work and what is queued, without the bars', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page, { productCount: 40 })
  await page.goto('/')
  await expect(rows(page)).toHaveCount(17)
  await expect(page.getByTestId('overview-products').locator('[data-column="bars"]')).toHaveCount(0)
  expect(await shown(page, 'queued')).toBe(212)
})

/** An Issue filed an hour ago and closed done now: the rows a ship leaves, with the change they send on the stream. */
async function ship(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is not set: the global setup starts the database')
  const sql = new SQL(url, { max: 1 })
  const id = `issue_${70_000 + Math.floor(Math.random() * 9_000)}`
  try {
    await sql.begin(async (tx) => {
      await tx`INSERT INTO factory.issues (id, repo, state, outcome, version, closed_at) VALUES (${id}, 'argo', 'closed', 'done', 2, now())`
      await tx`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome) VALUES
        (${`event_${randomUUID()}`}, ${id}, ${`filed:${id}`}, 'filed', '{"repo":"argo","title":"Shipped while the page is open","kind":"chore","origin":"you"}'::jsonb,
          'owner', now() - interval '1 hour', 'applied', 1, NULL, 'settling', NULL),
        (${`event_${randomUUID()}`}, ${id}, ${`closed:${id}`}, 'closed', '{}'::jsonb, 'factory', now(), 'applied', 2, 'working', 'closed', 'done')`
    })
  } finally {
    await sql.close()
  }
}
const shippedNow = async (apiUrl: string) => (await api<NowModel>(apiUrl, '/v1/now')).counts.shipped ?? -1

test('a change ships while the page is open: counts and clock show it within 5 seconds, without a reload', async ({
  page,
  apiUrl,
}) => {
  await page.goto('/')
  await expectLive(page)
  await networkQuiet(page)
  const before = await shippedNow(apiUrl)
  await expect(part(page, 'shipped')).toHaveText(String(before))
  await page.evaluate('window.__kept = true')
  const inHour = async () => Number(/: (\d+) shipped/.exec(await hour(page).innerText())?.[1])
  const hourBefore = await inHour()

  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 1), { timeout: 5_000 })
  expect(await inHour()).toBe(hourBefore + 1)

  // a second one right after it waits for the pace, and no longer
  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 2), { timeout: 5_000 })
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test('with the stream cut the page polls and says when it was read', async ({ page, apiUrl }) => {
  test.setTimeout(90_000)
  await page.route('**/v1/stream*', (route) => route.abort())
  await page.goto('/')
  await expect(chip(page)).toHaveText(/Polling/)
  await expect(page.getByTestId('overview-stamp')).toHaveText(/^Polling, read \d{1,2}:\d\d$/)
  const before = await shippedNow(apiUrl)
  await expect(part(page, 'shipped')).toHaveText(String(before))
  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 1), { timeout: 25_000 })
})

const card = (page: Page) => page.getByTestId('factory-card')
const cardLink = (page: Page) => page.locator('[data-slot="shell-rail-block-link"]')

/** The open incidents as `GET /v1/pulse` says them: two products by default (the seeded world has one of its own). */
async function serveFaults(page: Page, down: readonly string[] = ['argo', 'basalt-ui']): Promise<void> {
  await page.route('**/v1/pulse*', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as PulseModel
    const exceptions = down.map((project) => ({
      kind: 'red' as const,
      issue: null,
      project,
      words: `${project} has 1 open incident in production`,
    }))
    await route.fulfill({ response, json: { ...body, exceptions } })
  })
}

test('the card in the rail shows the figures of the Overview, is the way there and stands on every page', async ({
  page,
}) => {
  await serveNow(page, { limit: limitFixture() })
  await serveFaults(page, [])
  await page.goto('/')
  await expect(part(page, 'card-shipped')).toHaveText('216')
  for (const [mine, theirs] of [
    ['card-shipped', 'shipped'],
    ['card-at-work', 'at work'],
    ['card-queued', 'queued'],
  ] as const)
    await expect(part(page, mine)).toHaveText(await part(page, theirs).innerText())
  await expect(part(page, 'card-limit')).toHaveText(/Held back by\s*the merge line/)
  await expect(card(page)).toHaveAttribute('data-tone', 'calm')
  await expect(cardLink(page)).toHaveAttribute('aria-current', 'page')
  // the card is always the last day, and says so beside a page that counts another window
  await page.goto('/?window=7d')
  await expect(part(page, 'shipped-in')).toHaveText('in 7 days')
  await expect(part(page, 'card-shipped')).toHaveText('216')
  await expect(card(page)).toContainText('shipped, 24 h')
  await page.goto('/work')
  await expect(part(page, 'card-queued')).toHaveText('212')
  await expect(cardLink(page)).not.toHaveAttribute('aria-current', 'page')
  await cardLink(page).click()
  await expect(page).toHaveURL(/\/$/)
})

test('a limit that is his own rule turns the card amber', async ({ page }) => {
  await serveNow(page, { limit: { ...limitFixture(), kind: 'places', words: 'your rule: 2 places for argo' } })
  await serveFaults(page, [])
  await page.goto('/work')
  await expect(card(page)).toHaveAttribute('data-tone', 'act')
})

test('two faults turn the card red and stand beside the limit', async ({ page }) => {
  await serveNow(page, { limit: limitFixture() })
  await serveFaults(page)
  await page.goto('/work')
  await expect(card(page)).toHaveAttribute('data-tone', 'down')
  await expect(part(page, 'card-faults')).toHaveText('2 broken: argo, basalt-ui')
  await expect(part(page, 'card-limit')).toContainText('the merge line')
})

test('an old reading greys the card and says when it was read', async ({ page }) => {
  await serveNow(page, { ageMs: 2 * 3_600_000 })
  await page.goto('/work')
  await expect(part(page, 'card-shipped')).toHaveAttribute('data-reading', 'old')
  await expect(card(page)).toContainText(/read .*\d{1,2}:\d\d/)
})

test('the collapsed rail keeps an icon with the dot, and the card opens from it', async ({ page }) => {
  await serveNow(page, { limit: limitFixture() })
  await serveFaults(page)
  await page.goto('/work')
  await expect(card(page)).toBeVisible()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(card(page)).toBeHidden()
  const icon = page.getByRole('button', { name: 'Factory: 2 broken: argo, basalt-ui' })
  await expect(icon.locator('[data-slot="shell-rail-block-dot"]')).toHaveAttribute('data-tone', 'bad')
  await icon.click()
  await expect(page.getByRole('dialog').getByTestId('factory-card')).toContainText('the merge line')
})

for (const width of [390, 800])
  test(`at ${width} px there is no card in the bar: the first place says what is down`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1200 })
    await serveNow(page, { limit: limitFixture() })
    await serveFaults(page)
    await page.goto('/work')
    const first = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Factory/ })
    await expect(first).toHaveAccessibleName(/2 broken: argo, basalt-ui/)
    await expect(card(page)).toBeHidden()
  })
