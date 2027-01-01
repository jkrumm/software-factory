import type { Locator, Page } from '@playwright/test'
import type { NowModel } from '@software-factory/contract'
import { expect, suiteNow, test } from './fixtures.ts'
import { roadmapOf } from './roadmap-fixture.ts'
import { lookEntries, serveLookAt } from './look-fixture.ts'
import { queueFixture } from './queue-fixture.ts'
import {
  faultFixture,
  limitFixture,
  nowFixture,
  serveFaults as serveFaultList,
  serveNow,
  unknownLimitFixture,
} from './now-fixture.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { ship } from './ship.ts'
import { badge, expectLive, nav } from './shell-support.ts'

/** The Overview (`docs/design/overview.md`): its words in each state, its address, and that it follows the factory by itself. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const part = (page: Page, name: string) => page.locator(`[data-part="${name}"]`)
const sentence = (page: Page) => page.getByTestId('overview-sentence')
const hour = (page: Page) => page.getByTestId('overview-hour')
/** The clock is drawn: its line at rest holds no figure. */
const drawn = (page: Page) =>
  expect(page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })).toBeVisible()
const station = (page: Page, id: string) => page.locator(`[data-station="${id}"]`)
const counted = (page: Page, id: string) => station(page, id).getByTestId('belt-count')

test('a busy day: what shipped, what is at work, the belt and the clock, all live', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText(/^\d+ shipped, nothing is broken$/)
  await expect(station(page, 'queued')).toContainText('212')
  // the queued station says what can start, a way into the list with its filter
  await expect(station(page, 'queued').getByRole('link', { name: '38 can start' })).toHaveAttribute(
    'href',
    '/work?station=can_start',
  )
  await expect(station(page, 'proving')).toContainText('11')
  await expect(page.getByTestId('overview-clock').getByRole('heading', { name: 'The last 24 hours' })).toBeVisible()
  // nothing is pointed at: the line in the head holds no figure the belt already has
  await expect(hour(page)).toHaveText('')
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
  // the names stand in the head, never on the chart; two dates within half an hour are one; another wait's end has no name
  const dates = page.getByTestId('overview-next')
  await expect(dates.getByRole('listitem')).toHaveText(['Next:', /08:59 your free reset ends, 1 more/])
  await expect(page.getByTestId('overview-clock').locator('svg', { hasText: 'free reset' })).toHaveCount(0)
  await expect(dates).not.toContainText('Finances')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(dates.getByRole('listitem')).toHaveCount(2)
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

test('on a phone the facts follow the sentence, and a page opened from a scrolled one starts at its top', async ({
  page,
}) => {
  await serveNow(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const facts = sentence(page).locator('[data-slot="page-summary-facts"]')
  const ask = sentence(page).getByTestId('ask-about')
  await expect(ask).toBeVisible()
  expect((await ask.boundingBox())?.y).toBeGreaterThan((await facts.boundingBox())?.y ?? Infinity)

  const main = page.locator('main[data-slot="shell-main"]')
  const link = station(page, 'queued').getByRole('link', { name: '38 can start' })
  await link.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  expect(await main.evaluate((box) => box.scrollTop)).toBeGreaterThan(0)
  await link.click()
  await expect(page).toHaveURL(/\/work/)
  await expect.poll(() => main.evaluate((box) => box.scrollTop)).toBe(0)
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

test('a limit is the largest words beside the figures of now; an unknown one says it is not known', async ({
  page,
}) => {
  let limit = limitFixture()
  await serveNow(page, () => nowFixture({ limit }))
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 2 })).toHaveText('Limited by the merge line')
  await expect(sentence(page)).toContainText('32 at work, usually 32. 38 can start, 174 cannot yet.')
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
  await page.getByRole('group', { name: 'Window' }).getByRole('button', { name: '14 days' }).click()
  await expect(page).toHaveURL(/window=14d/)
  await expect(station(page, 'shipped')).toContainText('Shipped, 14 days')
  // the list behind it holds the same fourteen days
  await expect(station(page, 'shipped').getByRole('link')).toHaveAttribute('href', /[?&]window=14d/)
  // an hour the window does not hold is said, never drawn as another
  await page.goto('/?at=2026-01-01T09:00Z')
  await expect(hour(page)).toHaveText('The linked hour is not in the last 24 hours')
})

test('an hour opens its results, stays marked while he reads there, and Esc lets it go', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await drawn(page)
  const chart = page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/results\?.*from=/)
  await expect(page.getByTestId('held-hour')).toContainText(/ \d{1,2}:\d\d to \d{1,2}:\d\d/)
  await nav(page)
    .getByRole('link', { name: /^Limits/ })
    .click()
  await expect(page.getByTestId('held-hour')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('held-hour')).toHaveCount(0)
  // on the Overview itself Escape lets it go too
  await page.goto('/')
  await drawn(page)
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('held-hour')).toBeVisible()
  await nav(page)
    .getByRole('link', { name: /^Overview/ })
    .click()
  await drawn(page)
  await page.keyboard.press('Escape')
  await nav(page)
    .getByRole('link', { name: /^Limits/ })
    .click()
  await expect(page.getByTestId('held-hour')).toHaveCount(0)
})

test('the head, what is his and the belt stand on the first screen of a small desk', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await serveNow(page, nowFixture({ limit: limitFixture() }))
  await serveLookAt(page)
  // as tall as it gets: the queue holds marks to the most it draws
  const queue = queueFixture()
  await page.route('**/v1/queue', (route) =>
    route.fulfill({
      json: {
        ...queue,
        // QUEUED_MARKS_MOST of lib/at-work.ts, whose own '@/' imports the e2e typecheck cannot follow
        entries: Array.from({ length: 56 }, (_, i) => ({
          ...queue.entries?.[i % (queue.entries?.length ?? 1)],
          issue: `issue_${9000 + i}`,
        })),
      },
    }),
  )
  await page.goto('/')
  await networkQuiet(page)
  for (const at of [sentence(page), page.locator('[data-slot-id="yours"]'), page.getByTestId('overview-belt')])
    await expect(at).toBeInViewport({ ratio: 1 })
  // every queued change still has its square: a lower cap would leave a number and pass the lines below for nothing
  await expect(page.locator('[data-station="queued"] [data-square]')).toHaveCount(56)
  // and not under the writing box that stays at the foot
  const [belt, foot] = [
    await page.getByTestId('overview-belt').boundingBox(),
    await page.locator('[data-slot-id="ask"]').boundingBox(),
  ]
  expect((belt?.y ?? 0) + (belt?.height ?? 0)).toBeLessThanOrEqual(foot?.y ?? 0)
  // the pictures are cut to 92 px
  const picture = await look(page).locator('img').first().locator('..').boundingBox()
  expect(picture?.height).toBe(92)
})

test('the head is one line of 56 px, and Next stands on the title line at the plot’s left edge', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  // a verdict with no act of its own: the head's one line, as on a day he is here
  await serveNow(page, () => nowFixture({ limit: limitFixture() }))
  await page.goto('/')
  await drawn(page)
  const boxOf = async (at: Locator) => {
    const found = await at.boundingBox()
    if (!found) throw new Error('not drawn')
    return found
  }
  const box = (testId: string) => boxOf(page.getByTestId(testId))
  const clock = page.getByTestId('overview-clock')
  const title = await boxOf(clock.getByRole('heading', { name: 'The last 24 hours' }))
  const next = await box('overview-next')
  const grid = await boxOf(
    clock
      .getByRole('group', { name: /^Shipped/ })
      .locator('.ts-chart__grid')
      .first(),
  )
  expect(Math.abs(next.y + next.height / 2 - (title.y + title.height / 2))).toBeLessThan(4)
  // the pane's own box holds the lane names too: the plot begins where its grid lines do
  expect(Math.abs(next.x - grid.x)).toBeLessThan(2)
  const head = await box('page-head')
  const header = await boxOf(page.getByRole('banner').first())
  // from the header to the first section
  expect(Math.round(head.y + head.height - (header.y + header.height))).toBe(56)
})

test('the belt is one well of 64 px at a desk, with a day of agents on it', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await serveNow(page, {}, { stations: { building: 10, checking: 19, landing: 12 }, proving: 1, aside: 0 })
  await page.goto('/')
  await networkQuiet(page)
  await expect(page.locator('[data-station="checking"] [data-square]')).toHaveCount(19)
  expect((await page.getByTestId('overview-belt').boundingBox())?.height).toBeLessThanOrEqual(64)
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
  const title = page.getByTestId('overview-clock').getByRole('heading', { name: 'The last 24 hours' })
  await title.scrollIntoViewIfNeeded()
  await expect(title).toBeInViewport({ ratio: 1 })
  // a glyph box may end a fraction of a pixel outside the card
  await expect(axisHour(page)).toBeInViewport({ ratio: 0.95 })
  // behind More the load lines come with their key: no column beside a phone's lane names the machines
  await page.getByTestId('overview-clock').getByRole('button', { name: /^More/ }).click()
  await expect(page.getByTestId('overview-load-key')).toContainText('mini')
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
    head: { count: number }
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
  const panel = page.locator('[data-slot="peek"]').filter({ has: page.locator('[data-yours-panel]') })
  await expect(panel.getByTestId('matter')).toBeVisible()
  await expect(page).toHaveURL((url) => url.pathname === '/' && url.searchParams.has('yours'))
  await panel.getByRole('button', { name: 'Close panel' }).click()
  await expect(panel).toHaveCount(0)
  await page.getByTestId('overview-his').getByRole('link', { name: 'Do them now' }).click()
  await expect(panel.getByTestId('matter')).toBeVisible()
})

/** The last character of an act is on the screen where it stands: no clamp, no cut by a box around it. */
const endShows = (act: Locator) =>
  act.evaluate((node) => {
    node.scrollIntoView({ block: 'center' })
    const words = node.firstChild
    if (words === null) return false
    const range = document.createRange()
    const length = words.textContent?.length ?? 0
    range.setStart(words, length - 1)
    range.setEnd(words, length)
    const { x, y, width, height } = range.getBoundingClientRect()
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  })

for (const width of [390, 1280, 1800])
  test(`what he has to do is never cut, and its time has room of its own, at ${width}`, async ({ page }) => {
    const act =
      'Unlock the console of the small machine and stay connected until every waiting test row has run through, then read the last line of its log and say whether the sensor answered again earlier today'
    expect(act.length).toBeGreaterThanOrEqual(190)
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
    const label = row.getByTestId('yours-act')
    await expect(label).toHaveText(act)
    // whole, not clamped to some lines
    expect(await label.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
    const box = await label.boundingBox()
    // one line of the name is 20 px
    expect(box?.height).toBeGreaterThanOrEqual(36)
    const time = await row.locator('a > :last-child').boundingBox()
    // in a narrow column (a phone, a small desk) the end, product and time stand under the words, which keep 14rem;
    // in a wide one they stand beside them
    if (width < 1800) {
      expect(box?.width).toBeGreaterThanOrEqual(224)
      expect(time?.y).toBeGreaterThanOrEqual((box?.y ?? 0) + (box?.height ?? 0))
    } else expect((time?.x ?? 0) - ((box?.x ?? 0) + (box?.width ?? 0))).toBeGreaterThanOrEqual(12)
    expect(await endShows(label)).toBe(true)
    // the Yours page holds the same act whole
    await page.goto('/yours')
    const listed = page.getByTestId('yours-list').getByText(act, { exact: true })
    await expect(listed).toBeVisible()
    expect(await listed.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
    expect(await endShows(listed)).toBe(true)
  })

const rows = (page: Page) => page.getByTestId('product-row')
const shown = async (page: Page, column: string) => {
  const texts = await page.getByTestId('overview-products').locator(`[data-column="${column}"]`).allInnerTexts()
  return texts.reduce((sum, text) => sum + Number(/\d+/.exec(text)?.[0] ?? 0), 0)
}

test('40 products: six rows on the clock’s own columns, the rest in one line, and the columns add up', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await serveNow(page, { productCount: 40 })
  await page.goto('/')
  await expect(rows(page)).toHaveCount(7)
  await expect(rows(page).last()).toContainText('Other work')
  const fold = page.getByTestId('products-fold').getByRole('button')
  await expect(fold).toHaveText('34 more')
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
  // an hour pointed at in a row is the hour the line in the head reads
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
  await expect(page.getByTestId('products-fold').getByRole('button')).toHaveText(/^\d+ more$/)
  await expect(rows(page).first().locator('[data-column="day"]')).toHaveText(/^0/)
  expect(await shown(page, 'at-work')).toBe(32)
})

test('the phone reads a product, its day, who is at work and what is queued, the bars under the name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page, { productCount: 40 })
  await page.goto('/')
  await expect(rows(page)).toHaveCount(7)
  await expect(page.getByTestId('overview-products').locator('[data-column="bars"]').first()).toBeVisible()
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
  // the hour that runs is read by pointing at the last bar
  const inHour = async () => {
    await page
      .getByTestId('overview-clock')
      .getByRole('group', { name: /^Shipped/ })
      .focus()
    await page.keyboard.press('End')
    return Number(/: (\d+) shipped/.exec(await hour(page).innerText())?.[1])
  }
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

/** What nobody can use now, as `GET /v1/now` says it: the rail and the heading read these faults and nothing else. */
const faultsNow = (names: readonly string[] = ['argo', 'basalt-ui']) => ({ count: names.length, names: [...names] })
const overviewRow = (page: Page) => nav(page).getByRole('link', { name: /^Overview/ })
const limitsRow = (page: Page) => nav(page).getByRole('link', { name: /^Limits/ })

test('two faults stand in red on the Overview row of every page', async ({ page }) => {
  await serveNow(page, { limit: limitFixture(), faults: faultsNow() })
  await page.goto('/work')
  await expect(overviewRow(page)).toContainText('2 broken')
  await expect(overviewRow(page).locator('.text-bad')).toBeVisible()
})

test('a limit that is his own rule puts no dot on Limits, and nothing reads as broken', async ({ page }) => {
  await serveNow(page, { limit: { ...limitFixture(), kind: 'places', words: 'your rule: 2 places for argo' } })
  await page.goto('/work')
  await expect(limitsRow(page)).toBeVisible()
  await expect(limitsRow(page).locator('[data-slot="shell-rail-row-badge"]')).toHaveCount(0)
  await expect(overviewRow(page)).not.toContainText('broken')
})

for (const width of [390, 800])
  test(`at ${width} px the first place says what is down`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1200 })
    await serveNow(page, { limit: limitFixture(), faults: faultsNow() })
    await page.goto('/work')
    const first = overviewRow(page)
    await expect(first).toHaveAccessibleName(/2 broken: argo, basalt-ui/)
    // red, not the brand dot of something new
    await expect(first.locator('.bg-bad')).toBeVisible()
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
  await expect(look(page)).toContainText('The factory you talk to')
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
  await expect(page.getByRole('list', { name: 'Look at' })).toContainText('The factory you talk to')
  await page.getByRole('button', { name: 'Seen in seven days: 2' }).click()
  await expect(page.getByRole('list', { name: 'Seen' })).toContainText('Mail')
  await expect(page.getByRole('list', { name: 'Seen' })).toContainText('Desk')
})

test('look at: four and how many more; a picture that is gone leaves its row', async ({ page }) => {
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
  await expect(look(page).getByRole('listitem')).toHaveCount(4)
  await expect(look(page).locator('img')).toHaveCount(3)
  await look(page).getByRole('link', { name: '4 more' }).click()
  await expect(page).toHaveURL(/\/results$/)
  await page.getByRole('button', { name: '3 more' }).click()
  await expect(page.getByRole('list', { name: 'Look at' }).getByRole('listitem')).toHaveCount(8)
})

test('look at: none says so', async ({ page }) => {
  await serveNow(page)
  await serveLookAt(page, { entries: [] })
  await page.goto('/')
  await expect(look(page)).toContainText('Nothing new to look at.')
  await page.goto('/results')
  await expect(page.getByRole('main').getByText('Nothing new to look at.')).toBeVisible()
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

test('look at: opening the last new one on /results keeps its picture until he closes it', async ({ page }) => {
  const [first] = lookEntries()
  if (!first) throw new Error('no entry to open')
  await serveNow(page)
  await serveLookAt(page, { entries: [first] })
  await page.goto('/results')
  const listed = page.waitForResponse((response) => response.url().includes('/v1/look-at?all=true'))
  await page.getByRole('list', { name: 'Look at' }).getByRole('link', { name: 'Mail' }).click()
  await listed
  await expect(page.getByRole('dialog', { name: 'Mail' })).toBeVisible()
  await page.keyboard.press('Escape')
  // the one he opened keeps its card
  await expect(page.getByRole('list', { name: 'Look at' }).getByRole('listitem')).toHaveCount(1)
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
  await drawn(page)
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
  await page.goto(`/work${new URL(stretched).search}`)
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
  await drawn(page)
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
    await drawn(page)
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
