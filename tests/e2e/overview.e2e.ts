import type { Page } from '@playwright/test'
import type { NowModel, PulseModel } from '@software-factory/contract'
import { expect, suiteNow, test } from './fixtures.ts'
import { roadmapOf } from './roadmap-fixture.ts'
import { lookEntries, serveLookAt } from './look-fixture.ts'
import { cureFixture, limitReply } from './limit-fixture.ts'
import { queueFixture } from './queue-fixture.ts'
import {
  faultFixture,
  limitFixture,
  nowFixture,
  serveFaults as serveFaultList,
  serveNow,
  unknownLimitFixture,
} from './now-fixture.ts'
import { servePlaces } from './places-fixture.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { ship } from './ship.ts'
import { badge, chip, expectLive } from './shell-support.ts'

/** The Overview (`docs/design/overview.md`): its words in each state, its address, and that it follows the factory by itself. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const part = (page: Page, name: string) => page.locator(`[data-part="${name}"]`)
const sentence = (page: Page) => page.getByTestId('overview-sentence')
const hour = (page: Page) => page.getByTestId('overview-hour')
const station = (page: Page, id: string) => page.locator(`[data-station="${id}"]`)
const counted = (page: Page, id: string) => station(page, id).getByTestId('belt-count')

test('a busy day: what shipped, what is at work, the belt and the clock, all live', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText(/^\d+ shipped, nothing is broken$/)
  await expect(station(page, 'queued')).toContainText('212')
  // the queued station says what can start and why the rest cannot, each a way into the list with its filter
  await expect(station(page, 'queued').getByRole('link', { name: '38 can start' })).toHaveAttribute(
    'href',
    '/work/queued',
  )
  const causes = station(page, 'queued').locator('a[href*="reason="]')
  await expect(causes.first()).toBeVisible()
  const counts = await causes.allInnerTexts()
  expect(counts.reduce((sum, words) => sum + Number.parseInt(words, 10), 0)).toBe(174)
  await expect(station(page, 'proving')).toContainText('11')
  await expect(page.getByTestId('overview-clock').getByRole('heading', { name: 'Clock' })).toBeVisible()
  await expect(hour(page)).toHaveText(/ so far: \d+ shipped, on average .* at work and .* queued$/)
  await expect(page.locator('[data-reading="old"], [data-reading="failed"]')).toHaveCount(0)
  // an empty slot is not drawn: his list, what to look at and the writing box
  await expect(page.locator('[data-slot-id]')).toHaveCount(3)
  // a place with no views has no tabs
  await expect(page.locator('[data-slot="page-bar-tabs"] nav')).toHaveCount(0)
})

test('after a night at 08:30: what came out, the clock that needs him and what the chart shows coming', async ({
  page,
}) => {
  const morning = new Date()
  morning.setHours(8, 30, 0, 0)
  await page.clock.setFixedTime(morning)
  await serveNow(page, { now: morning.getTime() })
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText(/^\d+ shipped, nothing is broken$/)
  await expect(sentence(page)).toContainText('since 23:10')
  await expect(sentence(page)).toContainText('Your free reset ends in 29 minutes.')
  await expect(sentence(page).getByRole('link', { name: 'Open claude.ai' })).toHaveAttribute(
    'href',
    'https://claude.ai/settings/usage',
  )
  // the names stand under the chart, never on it; two dates within half an hour are one; another wait's end has no name
  const dates = page.getByTestId('overview-next')
  await expect(dates.getByRole('listitem')).toHaveText([/08:59 your free reset ends, 1 more/])
  await expect(page.getByTestId('overview-clock').locator('svg', { hasText: 'free reset' })).toHaveCount(0)
  await expect(dates).not.toContainText('Finances')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(dates.getByRole('listitem')).toHaveCount(1)
})

test('after five days: the head names the plans done and the week stands above the clock, rows against head', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const value = { since: new Date(Date.now() - 5 * 86_400_000).toISOString(), until: Date.now() + 600_000 }
    sessionStorage.setItem('basalt:console:away', JSON.stringify({ v: 1, value }))
  })
  await serveNow(page, { awayDays: 5 })
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText(
    /^\d+ shipped, 36 plans done, nothing is broken$/,
  )
  const week = page.getByTestId('overview-week')
  await expect(week.getByTestId('week-row')).toHaveCount(6)
  await expect(week.getByTestId('week-rest')).toHaveText([
    /^7 more undertakings/,
    /^Upkeep208 shipped/,
    /^Work repos9 shipped/,
  ])
  const cleanup = week.getByTestId('week-row').first()
  await expect(cleanup).toContainText('The cleanup')
  await expect(cleanup).toContainText('413 of 647 steps')
  await expect(week.getByTestId('week-row').filter({ hasText: 'Draw' })).toContainText('dropped into any page')
  // running ones have the open side, over ones none
  await expect(cleanup.locator('[data-bar="ahead"]')).toHaveCount(1)
  await expect(week.getByTestId('week-row').filter({ hasText: 'Draw' }).locator('[data-bar="ahead"]')).toHaveCount(0)
  // every row is a target: the name is 24 px wide at least, and its click area is the whole row
  for (const row of await week.getByTestId('week-row').all()) {
    const name = await row.getByRole('button').boundingBox()
    const whole = await row.boundingBox()
    expect(name?.width ?? 0).toBeGreaterThanOrEqual(24)
    expect(whole?.height ?? 0).toBeGreaterThanOrEqual(24)
  }
  // the rows add up to the head
  const heading = await sentence(page).getByRole('heading', { level: 2 }).innerText()
  const total = Number.parseInt(heading, 10)
  const words = [
    ...(await week.getByTestId('week-row').allTextContents()),
    ...(await week.getByTestId('week-rest').allTextContents()),
  ]
  const sum = words.reduce((all, text) => all + Number(/(\d+) shipped/.exec(text)?.[1] ?? 0), 0)
  expect(sum).toBe(total)
  // the week stands above the clock
  const [block, clock] = [await week.boundingBox(), await page.getByTestId('overview-clock').boundingBox()]
  expect((block?.y ?? 0) < (clock?.y ?? 0)).toBe(true)
  // a click opens the plan beside the page
  await week.getByRole('button', { name: 'Mail' }).click()
  await expect(page).toHaveURL(/week=argo%2Fmail/)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(week.getByTestId('week-row')).toHaveCount(6)
  await expect(week.locator('[data-column="bar"]')).toHaveCount(0)
})

test('the week also opens from 7 days on the clock; a day asks for none', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(page.getByTestId('overview-clock')).toBeVisible()
  await expect(page.getByTestId('overview-week')).toHaveCount(0)
  await page.getByRole('group', { name: 'Window' }).getByRole('button', { name: '7 days' }).click()
  await expect(page.getByTestId('overview-week').getByTestId('week-row')).toHaveCount(6)
})

test('a quiet day says zero', async ({ page }) => {
  await serveNow(page, { quiet: true })
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText('Nothing holds it back. It has no work.')
  for (const id of ['queued', 'shipped']) await expect(station(page, id)).toContainText('0')
})

test('a limit is the largest words with one line of proof; an unknown one says it is not known', async ({ page }) => {
  let limit = limitFixture()
  await serveNow(page, () => nowFixture({ limit }))
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText('Limited by the merge line')
  await expect(sentence(page)).toContainText('7 changes stand in line to merge, the oldest for 41 minutes.')
  limit = unknownLimitFixture()
  await page.reload()
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText('Not known since 23:33')
})

test('a part that is old is grey with its time and takes no other part along', async ({ page }) => {
  const two = 2 * 3_600_000
  await serveNow(page, (): NowModel => {
    const [now, then] = [nowFixture(), nowFixture({ ageMs: two })]
    return { ...now, buckets: then.buckets, parts: { ...now.parts, clock: { state: 'old', readAt: then.at } } }
  })
  await page.goto('/')
  // the belt counts from the clock's part too: it is grey as a whole
  await expect(part(page, 'belt')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'belt')).toContainText(/read .*\d{1,2}:\d\d/)
  await expect(part(page, 'clock')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'clock').getByText('not known').first()).toBeAttached()
  await expect(part(page, 'look')).toHaveAttribute('data-reading', 'live')
})

test('a cold link opens its window and its hour; the window is a filter of the address', async ({ page }) => {
  await serveNow(page)
  const day = new Date(suiteNow() - 3 * 86_400_000).toISOString().slice(0, 10)
  await page.goto(`/?window=7d&at=${day}T09:00Z`)
  await expect(station(page, 'shipped')).toContainText('Shipped, 7 days')
  await expect(hour(page)).toHaveText(/ \d{1,2}:\d\d to \d{1,2}:\d\d: \d+ shipped, /)
  await page.getByRole('group', { name: 'Window' }).getByRole('button', { name: '30 days' }).click()
  await expect(page).toHaveURL(/window=30d/)
  await expect(station(page, 'shipped')).toContainText('Shipped, 30 days')
  // an hour the window does not hold is said, never drawn as another
  await page.goto('/?at=2026-01-01T09:00Z')
  await expect(hour(page)).toHaveText('The linked hour is not in the last 24 hours')
})

test('a bucket opened on the clock stands in the address, and Back takes it and the scroll back', async ({ page }) => {
  // low enough that the page scrolls to reach the meters; the scroll is taken where they stand in view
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
  const meters = page.getByRole('link', { name: 'Load of the machines and GitHub' })
  await meters.scrollIntoViewIfNeeded()
  const top = await scroller.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  await meters.click()
  await expect(page).toHaveURL(/\/limits\/machines$/)
  await page.goBack()
  await expect(page).toHaveURL(/[?&]at=/)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(top)
  await page.goBack()
  await expect(page).not.toHaveURL(/[?&]at=/)
  await expect(hour(page)).toContainText('so far')
})

test('the meters say the load against its limit, and since when a machine is away', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/')
  const line = page.getByTestId('overview-loads')
  await expect(line).toContainText(/mini.*92 %/)
  await expect(line).toContainText(/away since .*\d{1,2}:\d\d/)
  await expect(line).toContainText('GitHub')
})

test('the head, what is his and the belt stand on the first screen of a small desk', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await serveNow(page, nowFixture({ limit: limitFixture() }))
  await serveLookAt(page)
  // as tall as it gets: the factory says what it does about the limit, and the queue holds marks to the most it draws
  await page.route('**/v1/limit', (route) => route.fulfill({ json: limitReply(cureFixture()) }))
  const queue = queueFixture()
  await page.route('**/v1/queue', (route) =>
    route.fulfill({
      json: {
        ...queue,
        entries: Array.from({ length: 64 }, (_, i) => ({
          ...queue.entries?.[i % (queue.entries?.length ?? 1)],
          issue: `issue_${9000 + i}`,
        })),
      },
    }),
  )
  await page.goto('/')
  await networkQuiet(page)
  await expect(page.getByTestId('overview-cure')).toContainText('Why')
  for (const at of [
    sentence(page),
    page.locator('[data-slot-id="yours"]'),
    page.getByTestId('overview-stuck'),
    page.getByTestId('overview-belt'),
  ])
    await expect(at).toBeInViewport({ ratio: 1 })
  // and not under the writing box that stays at the foot
  const [belt, foot] = [
    await page.getByTestId('overview-belt').boundingBox(),
    await page.locator('[data-slot-id="ask"]').boundingBox(),
  ]
  expect((belt?.y ?? 0) + (belt?.height ?? 0)).toBeLessThanOrEqual(foot?.y ?? 0)
  // the pictures are cut to 88 px
  const picture = await look(page).locator('img').first().locator('..').boundingBox()
  expect(picture?.height).toBe(88)
})

test('the phone reads the sentence, what is his, the belt and then the clock', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page)
  await page.goto('/')
  await networkQuiet(page)
  const tops: number[] = []
  for (const at of [
    sentence(page),
    page.locator('[data-slot-id="yours"]'),
    page.getByTestId('overview-belt'),
    page.getByTestId('overview-clock'),
  ])
    tops.push((await at.boundingBox())?.y ?? -1)
  expect(tops).toEqual(tops.toSorted((a, b) => a - b))
  expect(new Set(tops).size).toBe(4)
  // the clock is whole, axis and all
  await hour(page).scrollIntoViewIfNeeded()
  await expect(hour(page)).toBeInViewport({ ratio: 1 })
  // a glyph box may end a fraction of a pixel outside the card
  await expect(axisHour(page)).toBeInViewport({ ratio: 0.95 })
})

/** The last hour the clock's axis names; which of them stand there follows the time of day (none of 06:00 from 05:00 to 06:00). */
const axisHour = (page: Page) =>
  page
    .getByTestId('overview-clock')
    .getByText(/^(06|12|18):00$/)
    .last()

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
  await expect(page.getByRole('heading', { name: /^Yours/ })).toBeVisible()
  await expect(page.locator('[data-slot="section-count"]')).toContainText([String(head.count)])
  await expect(list.getByRole('listitem')).toHaveCount(Math.min(matters.length, 4))
  if (head.count > 4)
    await expect(page.getByTestId('overview-his').getByRole('link', { name: `${head.count - 4} more` })).toBeVisible()
  await expect(badge(page)).toHaveText(String(head.count))
  await list.getByRole('listitem').first().getByRole('link').click()
  const drawer = page.getByRole('complementary', { name: 'Yours' })
  await expect(drawer.getByTestId('matter')).toBeVisible()
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.has('yours'))
  await drawer.getByRole('link', { name: 'Back to Yours' }).click()
  await expect(drawer.getByTestId('yours-sentence')).toHaveText(head.sentence)
  await page.getByTestId('overview-his').getByRole('link', { name: 'Do them now' }).click()
  await expect(drawer.getByTestId('matter')).toBeVisible()
})

for (const width of [390, 1800])
  test(`what he has to do is never cut: two lines and 12 px before the time, at ${width}`, async ({ page }) => {
    const act =
      'Unlock the console of the small machine and stay connected until every waiting test row has run through'
    await page.route('**/v1/yours*', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { matters: { act: string }[] }
      const [first] = body.matters
      if (first) first.act = act
      await route.fulfill({ response, json: body })
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const row = part(page, 'yours').getByRole('listitem').first()
    const label = row.locator('[data-slot="row-list-label"]')
    await expect(label).toHaveText(act)
    const box = await label.boundingBox()
    // one line of the name is 20 px
    expect(box?.height).toBeGreaterThanOrEqual(36)
    const time = await row
      .locator('[data-slot="row-list-value"] > *, [data-slot="row-list-value"]')
      .last()
      .boundingBox()
    expect((time?.x ?? 0) - ((box?.x ?? 0) + (box?.width ?? 0))).toBeGreaterThanOrEqual(12)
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
  const plot = await axisHour(page).boundingBox()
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
  await page.route('**/v1/plan-roadmap*', (route) => route.fulfill({ json: roadmapOf(suiteNow()) }))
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

const shippedNow = async (apiUrl: string) => (await api<NowModel>(apiUrl, '/v1/now')).counts.shipped ?? -1

test('a change ships while the page is open: counts and clock show it within 5 seconds, without a reload', async ({
  page,
  apiUrl,
}) => {
  await page.goto('/')
  await expectLive(page)
  await networkQuiet(page)
  const before = await shippedNow(apiUrl)
  await expect(counted(page, 'shipped')).toHaveText(String(before))
  await page.evaluate('window.__kept = true')
  const inHour = async () => Number(/: (\d+) shipped/.exec(await hour(page).innerText())?.[1])
  const hourBefore = await inHour()

  await ship()
  await expect(counted(page, 'shipped')).toHaveText(String(before + 1), { timeout: 5_000 })
  // the clock is read apart from the belt's count and may arrive after it
  await expect.poll(inHour, { timeout: 5_000 }).toBe(hourBefore + 1)

  // a second one right after it waits for the pace, and no longer
  await ship()
  await expect(counted(page, 'shipped')).toHaveText(String(before + 2), { timeout: 5_000 })
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test('with the stream cut the page polls and says when it was read', async ({ page, apiUrl }) => {
  test.setTimeout(90_000)
  await page.route('**/v1/stream*', (route) => route.abort())
  await page.goto('/')
  await expect(chip(page)).toHaveText(/Polling/)
  await expect(chip(page)).toHaveText(/^Polling \d{1,2}:\d\d$/)
  const before = await shippedNow(apiUrl)
  await expect(counted(page, 'shipped')).toHaveText(String(before))
  await ship()
  await expect(counted(page, 'shipped')).toHaveText(String(before + 1), { timeout: 25_000 })
})

const card = (page: Page) => page.getByTestId('factory-card')
/** What nobody can use now, as `GET /v1/now` says it: the card and the heading read these faults and nothing else. */
const faultsNow = (names: readonly string[] = ['argo', 'basalt-ui']) => ({ count: names.length, names: [...names] })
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
  await page.goto('/')
  await expect(part(page, 'card-shipped')).toHaveText('216')
  for (const [mine, theirs] of [
    ['card-shipped', 'shipped'],
    ['card-queued', 'queued'],
  ] as const)
    await expect(station(page, theirs)).toContainText(await part(page, mine).innerText())
  await expect(part(page, 'card-limit')).toHaveText(/Limited by\s*the merge line/)
  await expect(card(page)).toHaveAttribute('data-tone', 'calm')
  await expect(cardLink(page)).toHaveAttribute('aria-current', 'page')
  // the card is always the last day, and says so beside a page that counts another window
  await page.goto('/?window=7d')
  await expect(station(page, 'shipped')).toContainText('Shipped, 7 days')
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
  await page.goto('/work')
  await expect(card(page)).toHaveAttribute('data-tone', 'act')
})

test('two faults turn the card red and stand beside the limit', async ({ page }) => {
  await serveNow(page, { limit: limitFixture(), faults: faultsNow() })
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
  await serveNow(page, { limit: limitFixture(), faults: faultsNow() })
  await page.goto('/work')
  await expect(card(page)).toBeVisible()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(card(page)).toBeHidden()
  const icon = page.getByRole('button', { name: 'Factory: 2 broken: argo, basalt-ui' })
  await expect(icon.locator('[data-slot="shell-rail-block-dot"]')).toHaveAttribute('data-tone', 'bad')
  await icon.click()
  await expect(page.getByRole('dialog').getByTestId('factory-card')).toContainText('the merge line')
})

test('open incidents of the Pulse alone leave the card calm: it reads the faults of /v1/now', async ({ page }) => {
  await serveNow(page, { limit: limitFixture() })
  await serveFaults(page)
  await page.goto('/work')
  await expect(card(page)).toHaveAttribute('data-tone', 'calm')
})

for (const width of [390, 800])
  test(`at ${width} px there is no card in the bar: the first place says what is down`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1200 })
    await serveNow(page, { limit: limitFixture(), faults: faultsNow() })
    await page.goto('/work')
    const first = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Factory/ })
    await expect(first).toHaveAccessibleName(/2 broken: argo, basalt-ui/)
    // red like the card, not the brand dot of something new
    await expect(first.locator('.bg-bad')).toBeVisible()
    await expect(card(page)).toBeHidden()
  })

const cards = (page: Page) => page.getByTestId('fault-card')
const broken = (page: Page) => page.locator('[data-slot-id="broken"]')
const named = (...names: string[]) => names.map((name) => faultFixture({ name }))

test('nothing broken takes no place: no card and no "Went wrong"', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(sentence(page)).toBeVisible()
  await expect(cards(page)).toHaveCount(0)
  await expect(broken(page)).toHaveCount(0)
})

test('one fault stands first under the head: what, since when, who is on it, and that nothing is his; its times open', async ({
  page,
}) => {
  await serveNow(page, () => nowFixture({ limit: limitFixture() }))
  await serveFaultList(page, named('argo'))
  await page.goto('/')
  const card = cards(page)
  await expect(card).toHaveCount(1)
  await expect(card).toContainText(
    /argo does not answer.*since .*\d{1,2}:\d\d.*an agent is on it.*looks again at .*\d{1,2}:\d\d.*Nothing for you to do/s,
  )
  await expect(card.getByRole('link', { name: 'an agent is on it' })).toHaveAttribute('href', '/issues/102')
  await expect(card).toBeInViewport({ ratio: 1 })
  const first = await page.getByTestId('overview-main').evaluate((main) => main.firstElementChild?.textContent)
  expect(first).toContain('argo does not answer')
  await card.getByRole('button', { name: 'Times' }).click()
  const times = card.getByRole('list', { name: 'Times' }).getByRole('listitem')
  await expect(times).toHaveCount(6)
  await expect(times.filter({ hasText: 'Up again' })).toHaveAttribute('data-state', 'open')
  await expect(broken(page)).toContainText('argo does not answer')
})

test('three faults are three cards', async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, named('argo', 'github', 'vps'))
  await page.goto('/')
  await expect(cards(page)).toHaveCount(3)
  await expect(page.getByRole('button', { name: /more$/ })).toHaveCount(0)
})

test('five faults are three cards and "2 more", which opens the rest', async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, named('a', 'b', 'c', 'd', 'e'))
  await page.goto('/')
  await expect(cards(page)).toHaveCount(3)
  await page.getByRole('button', { name: '2 more' }).click()
  await expect(cards(page)).toHaveCount(5)
})

test('a fault that is his shows his act, which opens it on Yours', async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, [faultFixture({ matter: { id: 'errand_1', act: 'Log in the account again' } })])
  await page.goto('/')
  await expect(cards(page)).not.toContainText('Nothing for you to do')
  await expect(cards(page).getByRole('link', { name: 'Log in the account again' })).toHaveAttribute(
    'href',
    '/yours?item=errand_1',
  )
})

test('a signed-out account without a matter is still his', async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, [faultFixture({ kind: 'login', name: 'account a' })])
  await page.goto('/')
  await expect(cards(page)).toContainText('Only you can sign it in again')
  await expect(cards(page)).not.toContainText('Nothing for you to do')
})

test('one that is over takes no card on the Overview: it is a line of "Went wrong"', async ({ page }) => {
  const now = suiteNow()
  const at = (ms: number) => new Date(now - ms).toISOString()
  await serveNow(page)
  await serveFaultList(page, [
    faultFixture({ name: 'argo', endedAt: at(10 * 60_000) }),
    faultFixture({ name: 'mail', endedAt: at(3 * 3_600_000), since: at(4 * 3_600_000) }),
  ])
  await page.goto('/')
  await expect(broken(page).getByRole('listitem')).toHaveCount(2)
  await expect(cards(page)).toHaveCount(0)
})

test('a fault read long ago is grey with its time', async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, named('argo'), () => suiteNow() - 2 * 3_600_000)
  await page.goto('/')
  await expect(page.locator('[data-part="faults"]')).toHaveAttribute('data-reading', 'old')
  await expect(page.locator('[data-part="faults"]')).toContainText(/read .*\d{1,2}:\d\d/)
})

test("a product's page holds the card of what hits it, and no other", async ({ page }) => {
  await serveNow(page)
  await serveFaultList(page, [faultFixture({ name: 'argo' }), faultFixture({ name: 'other', projects: ['elsewhere'] })])
  await page.goto('/projects/argo')
  await expect(cards(page)).toHaveCount(1)
  await expect(cards(page)).toContainText('argo does not answer')
})

const look = (page: Page) => page.locator('[data-slot-id="look"]')

test('look at: a result with its picture, a finished plan and a document; opened ones leave at the next visit', async ({
  page,
}) => {
  await serveNow(page)
  await serveLookAt(page)
  await page.goto('/')
  await expect(look(page).getByRole('listitem')).toHaveCount(3)
  await expect(look(page)).toContainText('You can now archive a thread')
  await expect(look(page)).toContainText('What needs you takes minutes')
  await expect(look(page)).toContainText('4 min')
  await expect(look(page).locator('img')).toHaveCount(1)

  await look(page).getByRole('link', { name: 'Mail' }).click()
  const viewer = page.getByRole('dialog', { name: 'Mail' })
  await expect(viewer.getByRole('link', { name: 'Open the real page' })).toHaveAttribute(
    'href',
    'https://example.com/mail',
  )
  await page.keyboard.press('Escape')
  await look(page).getByRole('link', { name: 'Desk' }).click()
  await expect(page.getByRole('dialog', { name: 'Desk' })).toBeVisible()
  await page.keyboard.press('Escape')
  // gone at the next visit, not under his finger
  await expect(look(page).getByRole('listitem')).toHaveCount(3)
  await page.goto('/')
  await expect(look(page).getByRole('listitem')).toHaveCount(1)
  await look(page).getByRole('link', { name: 'All results' }).click()
  await expect(page.getByRole('heading', { level: 2, name: '1 thing to look at' })).toBeVisible()
  await expect(page.getByRole('list', { name: 'Seen' })).toContainText('Mail')
  await expect(page.getByRole('list', { name: 'Seen' })).toContainText('Desk')
})

test('look at: five and how many more; a picture that is gone leaves its row', async ({ page }) => {
  const [first] = lookEntries()
  if (!first) throw new Error('no entry to copy')
  const many = Array.from({ length: 8 }, (_, i) => ({
    ...first,
    id: `issue_${i + 1}`,
    title: `Change ${i + 1}`,
    picture: `/v1/issues/${i + 1}/picture`,
    address: `/issues/${i + 1}`,
  }))
  await serveNow(page)
  await serveLookAt(page, { entries: many, gone: ['issue_2'] })
  await page.goto('/')
  await expect(look(page).getByRole('listitem')).toHaveCount(5)
  await expect(look(page).locator('img')).toHaveCount(4)
  await look(page).getByRole('link', { name: '3 more' }).click()
  await expect(page).toHaveURL(/\/results\/look$/)
  await expect(page.getByRole('list', { name: 'New' }).getByRole('listitem')).toHaveCount(8)
})

test('look at: none says so', async ({ page }) => {
  await serveNow(page)
  await serveLookAt(page, { entries: [] })
  await page.goto('/')
  await expect(look(page)).toContainText('Nothing new to look at.')
  await page.goto('/results/look')
  await expect(page.getByText('Nothing new to look at.')).toBeVisible()
})

test('look at: a document and a change with no picture open as their pages, not in the side panel', async ({
  page,
}) => {
  const [first, , doc] = lookEntries()
  if (!first || !doc) throw new Error('no entry to copy')
  const change = { ...first, id: 'issue_2', title: 'Change', picture: null, address: '/issues/2' }
  await serveNow(page)
  await serveLookAt(page, { entries: [change, doc] })
  await page.goto('/')
  const marked = page.waitForRequest((request) => request.url().endsWith('/v1/looked'))
  await look(page).getByRole('link', { name: 'Change' }).click()
  expect((await marked).postDataJSON()).toEqual({ subject: 'issue_2' })
  await expect(page).toHaveURL(/\/issues\/2$/)
  // back without a reload: what he opened is gone from the list kept in the page
  await page.goBack()
  await expect(look(page).getByRole('listitem')).toHaveCount(1)
  await look(page).getByRole('link', { name: 'The factory you talk to' }).click()
  await expect(page).toHaveURL(/\/artifacts\/artifact_1$/)
})

test('look at: opening the last new one on /look keeps its picture until he closes it', async ({ page }) => {
  const [first] = lookEntries()
  if (!first) throw new Error('no entry to open')
  await serveNow(page)
  await serveLookAt(page, { entries: [first] })
  await page.goto('/results/look')
  const listed = page.waitForResponse((response) => response.url().includes('/v1/look-at?all=true'))
  await page.getByRole('list', { name: 'New' }).getByRole('link', { name: 'Mail' }).click()
  await listed
  await expect(page.getByRole('dialog', { name: 'Mail' })).toBeVisible()
  await page.keyboard.press('Escape')
  // the count is of the cards still on screen
  await expect(page.getByRole('heading', { level: 2, name: '1 thing to look at' })).toBeVisible()
})

const marked = /[?&]from=[^&]+&to=|[?&]to=[^&]+&from=/
const stretchTitle = /\d\d:\d\d to .*\d\d:\d\d: \d+ shipped/

/** Drags over the shipped pane from one share of its width to another; under a third of it is the axis gutter. */
async function drag(page: Page, from: number, to: number): Promise<void> {
  const box = await page
    .getByTestId('overview-clock')
    .getByRole('group', { name: /^Shipped/ })
    .boundingBox()
  if (!box) throw new Error('the clock is not drawn')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * from, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * to, y, { steps: 8 })
  await page.mouse.up()
}

test('a drag over the clock asks for those hours: the address keeps them, Esc and Back end it', async ({ page }) => {
  await page.goto('/')
  await expect(hour(page)).toContainText('so far')
  const heading = sentence(page).getByRole('heading', { level: 2 })
  const column = page.getByTestId('overview-stretch')
  await drag(page, 0.35, 0.55)
  await expect(page).toHaveURL(marked)
  await expect(heading).toHaveText(stretchTitle)
  await expect(column).toContainText('Shipped here')
  await expect(column).toContainText('Changed on the machine')
  // what is only known of now is not drawn under a head of past hours
  await expect(page.getByTestId('overview-clock').getByTestId('overview-hour')).not.toContainText('so far')
  await expect(page.getByRole('button', { name: 'Back to now' })).toBeInViewport()
  await expect(page.getByRole('link', { name: 'Load of the machines and GitHub' })).toHaveCount(0)
  await expect(part(page, 'queued')).toHaveText(/^about \d+$/)
  await expect(part(page, 'shipped-in')).toHaveText(/^in .*\d\d:\d\d to /)
  // the views of a place keep the stretch from one to the next
  const stretched = page.url()
  await page.goto(`/work/queued${new URL(stretched).search}`)
  await page.locator('[data-slot="page-bar-tabs"] nav').getByRole('link', { name: 'Flow' }).click()
  await expect(page).toHaveURL(/\/work\/flow\?/)
  await expect(page).toHaveURL(marked)
  await page.goto(stretched)
  await page.reload()
  await expect(heading).toHaveText(stretchTitle)
  // a panel over the page takes the key first; the stretch stays under it
  await page.goto(`${page.url()}&peek=issues/1`)
  await expect(heading).toHaveText(stretchTitle)
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(/peek=/)
  await expect(page).toHaveURL(marked)
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(marked)
  await expect(column).toHaveCount(0)
  await expect(heading).not.toHaveText(stretchTitle)
  await drag(page, 0.35, 0.6)
  await expect(page).toHaveURL(marked)
  await page.goBack()
  await expect(page).not.toHaveURL(marked)
  // a click inside the stretch still opens what it was pressed on
  await drag(page, 0.35, 0.65)
  await expect(page).toHaveURL(marked)
  const inside = await page
    .getByTestId('overview-clock')
    .getByRole('group', { name: /^Shipped/ })
    .boundingBox()
  if (!inside) throw new Error('the clock is not drawn')
  await page.mouse.click(inside.x + inside.width * 0.4, inside.y + inside.height - 4)
  await expect(page).toHaveURL(/\/results\?|[?&]at=/)
  await page.goBack()
  // a click beside the stretch ends it and opens nothing
  await drag(page, 0.35, 0.55)
  await expect(page).toHaveURL(marked)
  const beside = await page
    .getByTestId('overview-clock')
    .getByRole('group', { name: /^Shipped/ })
    .boundingBox()
  if (!beside) throw new Error('the clock is not drawn')
  await page.mouse.click(beside.x + beside.width * 0.7, beside.y + beside.height / 2)
  await expect(page).not.toHaveURL(marked)
  await expect(page).not.toHaveURL(/\/shipped|[?&]at=/)
})

test('by keyboard the hours take focus, Shift and an arrow widen, Enter sets', async ({ page }) => {
  await page.goto('/')
  await expect(hour(page)).toContainText('so far')
  await page
    .getByTestId('overview-clock')
    .getByRole('group', { name: /^Shipped/ })
    .focus()
  for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowLeft']) {
    await page.keyboard.press(key)
  }
  await expect(page).not.toHaveURL(marked)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(marked)
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText(stretchTitle)
})

test.describe('on a phone by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('a tap on a bar sets one hour and opens no list', async ({ page }) => {
    await page.goto('/')
    await expect(hour(page)).toContainText('so far')
    // the blocks above the clock arrive on their own: a tap into a page still settling lands elsewhere
    await networkQuiet(page)
    const pane = page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })
    await pane.scrollIntoViewIfNeeded()
    const box = await pane.boundingBox()
    if (!box) throw new Error('the clock is not drawn')
    const stood = box.y
    await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.8)
    await expect(page).toHaveURL(marked)
    await expect(page).not.toHaveURL(/\/results/)
    const { searchParams } = new URL(page.url())
    expect(Date.parse(searchParams.get('to') ?? '') - Date.parse(searchParams.get('from') ?? '')).toBe(3_600_000)
    // the column of the stretch stays inside the phone
    await expect(page.getByTestId('overview-stretch')).toContainText('Shipped here')
    // the clock the finger was on stands where it stood, though the blocks of now left from above it
    await expect.poll(async () => Math.abs(((await pane.boundingBox())?.y ?? 0) - stood)).toBeLessThan(60)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
