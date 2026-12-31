import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { type Room, ROOMS } from '../../apps/console/src/lib/rooms.ts'
import { placeAt } from '../../apps/console/src/lib/views.ts'
import { patient } from '../scenarios/patience.ts'
import { serveBuild } from './build-swap.ts'
import { expect, suiteNow, test } from './fixtures.ts'
import { placesFixture, servePlaces } from './places-fixture.ts'
import { networkQuiet } from './network.ts'
import { chip, nav } from './shell-support.ts'

/** The one head of every page, and the status at the top right that says how live the screen is. */
const HEAD_TOP = 72
/** Under a mouse the Overview's one line takes back 12 px of the page's top inset. */
const OVERVIEW_HEAD_TOP = HEAD_TOP - 12
const TOOL_ROW_TOP = 132
const FIRST_SECTION_TOP = 193

const tabOf = (to: string, name: string): string => placeAt(to)?.views.find((view) => view.to === to)?.name ?? name

/** The room's answer, its tool row and its first section stand where every other page has them. */
async function expectOneHead(page: Page, { name, to }: Room): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === to)
  const views = page.locator('[data-slot="page-bar-tabs"] nav')
  if (placeAt(to) === null) await expect(views).toHaveCount(0)
  // a room's tab can be named for its view: Work's room is its List
  else await expect(views.locator('[aria-current="page"]')).toHaveText(tabOf(to, name))
  const head = page.getByTestId('page-head')
  await expect(head.getByRole('heading', { level: 2 })).toBeVisible({ timeout: 30_000 })
  const topOf = async (target: Locator) => Math.round((await target.boundingBox())?.y ?? -1)
  // the Overview keeps its window beside its sentence and has no tool row
  if (to === '/') {
    await expect
      .poll(async () => ({ room: name, head: await topOf(head) }))
      .toEqual({ room: name, head: OVERVIEW_HEAD_TOP })
    return
  }
  // the bar draws its own name for a screen reader between the two, so the tool row is the first box that has a height
  const row = head.locator('xpath=following-sibling::div[1]')
  await expect
    .poll(async () => ({
      room: name,
      head: await topOf(head),
      row: await topOf(row),
      // a row whose filters fold into "Filter" is 1 px higher than the others (basalt-ui, issue_13082)
      first: await topOf(row.locator('xpath=following-sibling::*[not(@data-slot="page-bar-search-line")][1]')).then(
        (top) => (top === FIRST_SECTION_TOP + 1 ? FIRST_SECTION_TOP : top),
      ),
    }))
    .toEqual({ room: name, head: HEAD_TOP, row: TOOL_ROW_TOP, first: FIRST_SECTION_TOP })
}

/** Every room by its place in the rail and its name in the tool row, as he goes from one to the next: no reload. */
async function walkRooms(page: Page): Promise<void> {
  for (const room of ROOMS) {
    const place = placeAt(room.to)
    await nav(page)
      .getByRole('link', { name: new RegExp(`^${place?.name ?? 'Overview'}\\b`) })
      .click()
    if (place)
      await page
        .locator('[data-slot="page-bar-tabs"] nav')
        .getByRole('link', { name: tabOf(room.to, room.name), exact: true })
        .click()
    await expectOneHead(page, room)
  }
}

test.describe('old readings', () => {
  // page.route does not see requests a service worker answers
  test.use({ serviceWorkers: 'block' })

  test('every room has the same head and tool row, and the status says old', async ({ page }, info) => {
    info.setTimeout(patient(90_000))
    await page.route(
      (url) => url.pathname.startsWith('/v1/') && url.pathname !== '/v1/stream',
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const response = await route.fetch()
        const skew = Date.now() - suiteNow() + 2 * 3_600_000
        const body = (await response.text()).replaceAll(
          /"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)"/g,
          (_, at: string) => `"${new Date(Date.parse(at) - skew).toISOString()}"`,
        )
        await route.fulfill({ response, body })
      },
    )
    await page.goto('/')
    await expect(chip(page)).toHaveText(/ old$/, { timeout: 30_000 })
    await walkRooms(page)
    await expect(chip(page)).toHaveText(/ old$/)
  })
})

test('every room has the same head and tool row while a new version waits', async ({ page, consoleUrl }, info) => {
  info.setTimeout(patient(120_000))
  const dir = await mkdtemp(join(tmpdir(), 'console-swap-'))
  const site = await serveBuild(dir, consoleUrl)
  try {
    await page.clock.install()
    await page.goto(site.url)
    await expect(nav(page)).toBeVisible()
    await page.waitForFunction('navigator.serviceWorker.controller !== null')
    // a draft in a field: the page must not reload under it
    await page.evaluate(`{
      const field = document.createElement('textarea')
      field.value = 'half a sentence'
      field.style.position = 'fixed'
      field.style.bottom = '0'
      document.body.append(field)
    }`)
    const build = await page.locator('[data-build]').getAttribute('data-build')
    await site.swap(build ?? '')
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(20_000)
          return page.getByTestId('live-new-version').count()
        },
        { timeout: patient(60_000), intervals: [500] },
      )
      .toBe(1)
    await walkRooms(page)
    await expect(page.getByTestId('live-new-version')).toBeVisible()
  } finally {
    await site.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

test('the status is a dot while the stream is on time, and says in words when it is not', async ({ page, context }) => {
  await page.goto('/yours')
  await expect(chip(page)).toHaveText(/^Live \d\d:\d\d$/)
  // the words stay for a screen reader, in a box of one pixel
  await expect(chip(page)).toHaveClass('sr-only')
  await context.setOffline(true)
  await expect(chip(page)).toHaveText(/^Offline/)
  await expect(chip(page)).not.toHaveClass(/sr-only/)
})

test('Read again reads the screen anew and the time moves', async ({ page }) => {
  await page.clock.install()
  await page.goto('/yours')
  await expect(chip(page)).toHaveText(/^Live \d\d:\d\d$/)
  const before = await chip(page).innerText()
  await page.getByTestId('live-status').click()
  const again = page.getByRole('button', { name: 'Read again' })
  await expect(again).toBeVisible()
  // no timer fires, so nothing is read by itself: five minutes on, only his press moves the time
  await page.clock.pauseAt(Date.now() + 1000)
  await page.clock.setSystemTime(Date.now() + 5 * 60_000)
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await again.click()
  await expect.poll(() => asked).toContain('/v1/yours')
  await page.clock.resume()
  await expect(chip(page)).not.toHaveText(before)
  // the panel closes with the address
  await page.keyboard.press('Escape')
  await expect(again).toHaveCount(0)
})

test.describe('a read that fails', () => {
  test.use({ serviceWorkers: 'block' })

  test('Read again says so and keeps the page', async ({ page }) => {
    await page.goto('/yours')
    await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
    await page.route('**/v1/yours', (route) => route.fulfill({ status: 500, json: {} }))
    await page.getByTestId('live-status').click()
    await page.getByRole('button', { name: 'Read again' }).click()
    await expect(page.getByText(/failed\. Still showing old data/).first()).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
  })
})

const panel = (page: Page): Locator => page.getByRole('dialog', { name: 'Live status' })
const sign = (page: Page, key: string): Locator => page.getByTestId('live-status').locator(`[data-sign="${key}"]`)

test('a hover opens the panel full and starts no read', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/yours')
  await expect(sign(page, 'mini')).toContainText('92')
  await networkQuiet(page)
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await page.getByTestId('live-status').hover()
  await expect(panel(page)).toContainText('mini')
  await expect(panel(page)).toContainText('92 %')
  await expect(panel(page)).toContainText(/away \d/)
  await expect(panel(page)).toContainText('GitHub')
  await expect(panel(page).getByRole('link', { name: 'All limits' })).toBeVisible()
  expect(asked.filter((path) => /^\/v1\/(places|accounts|now|at-work)\b/.test(path))).toEqual([])
})

test('the key I opens the panel, a row leads to its machine and the panel closes with the address', async ({
  page,
}) => {
  await servePlaces(page)
  await page.goto('/yours')
  await expect(sign(page, 'mini')).toContainText('92')
  await page.keyboard.press('i')
  const mini = panel(page).getByRole('link', { name: 'mini', exact: true })
  await mini.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Open machine' })).toBeVisible()
  await page.keyboard.press('Escape')
  // the whole row opens its page, the drawn hours too
  const row = panel(page)
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'mini', exact: true }) })
  const box = await row.boundingBox()
  await page.mouse.click((box?.x ?? 0) + 130, (box?.y ?? 0) + (box?.height ?? 0) / 2)
  await expect(page).toHaveURL(/\/limits\/machines\/mini$/)
  await expect(panel(page)).toHaveCount(0)
  // closed for good, not only hidden at another address
  await page.goBack()
  await expect(sign(page, 'mini')).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
})

test('a panel opened by hover gives an account its acts, to the mouse and to the keys', async ({ page }) => {
  await page.goto('/yours')
  await expect(page.getByTestId('yours-list').getByRole('link').first()).toBeVisible()
  await networkQuiet(page)
  await page.getByTestId('live-status').hover()
  const account = panel(page).getByRole('region', { name: 'Subscriptions' }).getByRole('listitem').first()
  await account.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Open subscription' })).toBeVisible()
  await page.keyboard.press('Escape')
  await account.getByRole('link').focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/limits\/subscriptions\?account=/)
})

test.describe('the signs', () => {
  test.use({ serviceWorkers: 'block' })

  test('one late machine read turns that sign faint and leaves the dot green', async ({ page }) => {
    const model = placesFixture()
    await servePlaces(page, { ...model, at: new Date(Date.now() - 2 * 3_600_000).toISOString() })
    await page.goto('/yours')
    await expect(sign(page, 'mini')).toHaveAttribute('data-state', 'faint')
    await expect(page.locator('[data-testid="live-status"] [data-dot]')).toHaveAttribute('data-dot', 'good')
    await expect(chip(page)).toHaveText(/^Live \d\d:\d\d$/)
  })

  test('nothing moves as the figures arrive', async ({ page }) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    await page.route('**/v1/places', async (route) => {
      await promise
      await route.fulfill({ json: placesFixture() })
    })
    await page.goto('/yours')
    const mini = page.getByTestId('live-status').locator('[data-sign]').nth(-3)
    await expect(mini).toContainText('—')
    const before = await mini.boundingBox()
    resolve()
    await expect(sign(page, 'mini')).toContainText('92')
    expect(await sign(page, 'mini').boundingBox()).toEqual(before)
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the status keeps its bars and dot, reachable by touch, and opens a sheet', async ({ page }) => {
    await page.goto('/')
    const status = page.getByTestId('live-status')
    await expect(status).toBeVisible()
    // the box stays as it looks; a finger reaches past it, as far as the frame's 40 px action slot lets it
    const box = await status.boundingBox()
    const x = (box?.x ?? 0) + (box?.width ?? 0) / 2
    const y = (box?.y ?? 0) + (box?.height ?? 0) / 2
    for (const reach of [-17, 17])
      expect(
        await page.evaluate(
          `document.elementFromPoint(${x}, ${y + reach})?.closest('[data-testid="live-status"]') !== null`,
        ),
      ).toBe(true)
    await expect(status.locator('[data-sign]').first()).toBeVisible()
    await status.tap()
    await expect(page.getByRole('dialog', { name: 'Live status' }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reload the Console' })).toBeVisible()
  })
})
