import type { Page } from '@playwright/test'
import { type Room, ROOMS } from '../../apps/console/src/lib/rooms.ts'
import { expect, suiteNow, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'

/**
 * No room forgets how old its figures are. This walks `lib/rooms.ts`, the one list of the rooms, so a new room is held here from
 * the day it joins: with every reading two hours old, with one read refused, and with the server gone, a figure is grey
 * or a dash with its time, a chart ends where the reading ended, and nothing that needs the figure is offered.
 */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

/** The read a room cannot do without, and whether a part of it draws from another read. */
const READ = {
  overview: { path: '/v1/now', others: true },
  bottleneck: { path: '/v1/bottleneck', others: false },
  subscriptions: { path: '/v1/accounts', others: false },
  queue: { path: '/v1/queue', others: false },
  flow: { path: '/v1/flow-map', others: false },
  machines: { path: '/v1/places', others: false },
  delivery: { path: '/v1/way', others: false },
  impact: { path: '/v1/shipped', others: true },
} as const satisfies Record<Room['id'], { path: string; others: boolean }>

const TWO_HOURS = 2 * 3_600_000
const STAMP = /"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)"/g
const TIMED = /read .*\d{1,2}:\d\d/

/**
 * The server's stamps move onto the suite's clock, each keeping its distance from now, and `ahead` more: the page's clock may
 * be fixed (E2E_PAGE_CLOCK), and a stamp ahead of it reads live, one behind it reads old.
 */
async function onSuiteClock(page: Page, ahead = 0): Promise<void> {
  await page.route(
    (url) => url.pathname.startsWith('/v1/') && url.pathname !== '/v1/stream',
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const skew = Date.now() - suiteNow() + ahead
      const body = (await response.text()).replaceAll(
        STAMP,
        (_, at: string) => `"${new Date(Date.parse(at) - skew).toISOString()}"`,
      )
      await route.fulfill({ response, body })
    },
  )
}

// basalt's `Meter` marks its segments `data-part` too: they are no parts of a room
const parts = (page: Page) =>
  page.locator('[data-part]:not([data-slot="meter"] [data-part], [data-name="meter"] [data-part])')
// a part with nothing to say takes no room, so the first one that shows is the one to wait for
const visibleParts = (page: Page) => parts(page).filter({ visible: true })
const states = (page: Page) => parts(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-reading')))

/** What every room owes once its reads are old, whatever it draws. */
async function expectOld(page: Page): Promise<void> {
  await expect(visibleParts(page).first()).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(async () => (await states(page)).filter((state) => state !== 'old' && state !== 'failed'), {
      timeout: 30_000,
    })
    .toEqual([])
  expect((await states(page)).filter((state) => state === 'old').length).toBeGreaterThan(0)
  // each old figure says when it was read, itself or the part around it
  const mute = await parts(page).evaluateAll(
    (els, timed) =>
      els
        .filter((el) => el.getAttribute('data-reading') === 'old')
        .filter((el) => !new RegExp(timed).test((el.closest('section, main') ?? el).textContent ?? ''))
        .map((el) => el.getAttribute('data-part')),
    TIMED.source,
  )
  expect(mute).toEqual([])
  // a chart never runs on past its reading
  const charts = page.locator('[data-part="clock"]')
  for (let i = 0, n = await charts.count(); i < n; i += 1)
    await expect(charts.nth(i).getByText('not known').first()).toBeAttached()
  // nothing that needs the figure is offered
  await expect(page.locator('[data-reading="old"] [data-act], [data-reading="failed"] [data-act]')).toHaveCount(0)
}

for (const room of ROOMS) {
  test.describe(room.name, () => {
    test('every reading two hours old', async ({ page }) => {
      await onSuiteClock(page, TWO_HOURS)
      await page.goto(room.to)
      // the time of a reading may stand on a neighbour: every read has to be in before one is called mute
      await networkQuiet(page)
      await expectOld(page)
    })

    test('one read refused: its figures are a dash, the others stay', async ({ page }) => {
      await onSuiteClock(page)
      await page.goto(room.to)
      await expect(visibleParts(page).first()).toBeVisible()
      await networkQuiet(page)
      expect((await states(page)).filter((state) => state === 'live').length).toBeGreaterThan(1)
      await page.evaluate('localStorage.clear()')
      await page.route(
        (url) => url.pathname === READ[room.id].path,
        (route) => route.fulfill({ status: 500, json: { error: 'no' } }),
      )
      await page.goto('about:blank')
      await page.addInitScript('localStorage.clear()')
      await page.goto(room.to)
      const failed = page.locator('[data-reading="failed"]')
      await expect(failed.first()).toBeVisible({ timeout: 30_000 })
      for (const text of await failed.allInnerTexts()) expect(text).toMatch(/^–\s*not read$/)
      if (READ[room.id].others) expect(await states(page)).toContain('live')
    })

    test('a server newer than the page: the room waits on its skeleton for the new bundle, then says so', async ({
      page,
    }) => {
      // the room waits 20 s for the new bundle: the page's clock is driven here
      await page.clock.install()
      const { path } = READ[room.id]
      await page.route(
        (url) => url.pathname === path,
        (route) => route.fulfill({ json: { at: 5 } }),
      )
      const answered = page.waitForResponse((response) => new URL(response.url()).pathname === path)
      await page.goto(room.to)
      await answered
      await page.clock.fastForward(5_000)
      const failed = page.locator('[data-reading="failed"]')
      const banner = page.getByText(/older than the server/)
      // the room's own: the rail's card waits on its read too, with parts that take no room while empty
      await expect(page.getByRole('main').locator('[aria-busy="true"]').first()).toBeVisible()
      await expect(failed).toHaveCount(0)
      await expect(banner).toHaveCount(0)
      await expect(async () => {
        await page.clock.fastForward(5_000)
        await expect(banner).toBeVisible({ timeout: 500 })
      }).toPass()
      await expect(failed.first()).toBeVisible()
    })

    test('the server gone for two hours: the figures stay, grey, with their time', async ({ page }) => {
      await page.clock.install()
      await page.goto(room.to)
      await expect(visibleParts(page).first()).toBeVisible()
      await expect.poll(async () => (await states(page)).includes('live')).toBe(true)
      await networkQuiet(page)
      await page.route('**/v1/**', (route) => route.abort())
      await page.clock.fastForward(TWO_HOURS)
      await page.clock.runFor(60_000)
      await expectOld(page)
    })
  })
}
