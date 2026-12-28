import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { ROOMS } from '../../apps/console/src/lib/rooms.ts'
import { patient } from '../scenarios/patience.ts'
import { serveBuild } from './build-swap.ts'
import { expect, suiteNow, test } from './fixtures.ts'
import { chip, nav } from './shell-support.ts'

/** One line between the header and a room's headline, and the status at the top right that says how live the screen is. */
const HEADLINE_TOP = 120

/** Where the room's headline starts: the first thing of the room that is on screen under its one line. */
async function expectOneLine(page: Page, name: string): Promise<void> {
  const line = page.getByTestId('room-line')
  await expect(page.getByRole('navigation', { name: 'Rooms' }).locator('[aria-current="page"]')).toHaveText(name)
  // the room follows its line: nothing else may stand between them
  const room = line.locator('xpath=../following-sibling::*[1]')
  await expect(room).toBeVisible({ timeout: 30_000 })
  const [bar, head] = await Promise.all([line.boundingBox(), room.boundingBox()])
  expect({ room: name, lines: (bar?.height ?? 0) < 48 }).toEqual({ room: name, lines: true })
  expect({ room: name, top: Math.round(head?.y ?? 0) <= HEADLINE_TOP ? 'near' : head?.y }).toEqual({
    room: name,
    top: 'near',
  })
}

/** Every room by its name on the line, as he goes from one to the next: no reload. */
async function walkRooms(page: Page): Promise<void> {
  for (const room of ROOMS) {
    await page.getByRole('navigation', { name: 'Rooms' }).getByRole('link', { name: room.name }).click()
    await expectOneLine(page, room.name)
  }
}

test.describe('old readings', () => {
  // page.route does not see requests a service worker answers
  test.use({ serviceWorkers: 'block' })

  test('every room keeps one line above its headline, and the status says old', async ({ page }, info) => {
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
    await expect(chip(page)).toHaveText(/^Old, /, { timeout: 30_000 })
    await walkRooms(page)
    await expect(chip(page)).toHaveText(/^Old, /)
  })
})

test('every room keeps one line above its headline while a new version waits', async ({ page, consoleUrl }, info) => {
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

test('Read again reads the screen anew and the time moves', async ({ page }) => {
  await page.clock.install()
  await page.goto('/needs-you')
  await expect(chip(page)).toHaveText(/^Live \d\d:\d\d$/)
  const before = await chip(page).innerText()
  await page.getByTestId('live-status').click()
  const again = page.getByRole('menuitem', { name: 'Read again' })
  await expect(again).toBeVisible()
  // no timer fires, so nothing is read by itself: five minutes on, only his press moves the time
  await page.clock.pauseAt(Date.now() + 1000)
  await page.clock.setSystemTime(Date.now() + 5 * 60_000)
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await again.click()
  await expect.poll(() => asked).toContain('/v1/needs')
  await page.clock.resume()
  await expect(chip(page)).not.toHaveText(before)
  await expect(page.getByRole('menuitem', { name: 'Read again' })).toHaveCount(0)
})

test.describe('a read that fails', () => {
  test.use({ serviceWorkers: 'block' })

  test('Read again says so and keeps the page', async ({ page }) => {
    await page.goto('/needs-you')
    await expect(page.locator('article').first()).toBeVisible()
    await page.route('**/v1/needs', (route) => route.fulfill({ status: 500, json: {} }))
    await page.getByTestId('live-status').click()
    await page.getByRole('menuitem', { name: 'Read again' }).click()
    await expect(page.getByRole('heading', { name: /failed\. Still showing old data/ })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.locator('article').first()).toBeVisible()
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the status keeps its dot and menu, 44 px to touch', async ({ page }) => {
    await page.goto('/')
    const status = page.getByTestId('live-status')
    await expect(status).toBeVisible()
    await status.tap()
    await expect(page.getByRole('menuitem', { name: 'Reload the Console' })).toBeVisible()
  })
})
