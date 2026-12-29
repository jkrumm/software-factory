import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { type AtWorkFixture, limitFixture, nowFixture, serveNow } from './now-fixture.ts'

/** The belt on the Overview and the list behind it: every station, the jam, what is not known, and the way through. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const station = (page: Page, id: string) => page.locator(`[data-station="${id}"]`)
// the queued station has a mark a change too: these are the agents' squares
const squares = (page: Page) =>
  page.getByTestId('overview-belt').locator('[data-station]:not([data-station="queued"]) [data-square]')
const rows = (page: Page) => page.locator('main tbody tr a')

const open = async (page: Page, work: AtWorkFixture, limit = false, path = '/') => {
  await serveNow(page, () => nowFixture({ limit: limit ? limitFixture() : null }), work)
  await page.goto(path)
}

test('nine agents stand at their stations, one square each, and head and belt agree', async ({ page }) => {
  await open(page, { stations: { building: 4, checking: 2, landing: 3 }, proving: 2 })
  await expect(station(page, 'building')).toContainText('4')
  await expect(squares(page)).toHaveCount(9)
  for (const [id, count] of [
    ['checking', '2'],
    ['landing', '3'],
    ['proving', '2'],
  ] as const)
    await expect(station(page, id)).toContainText(count)
  await expect(station(page, 'unknown')).toHaveCount(0)
})

test('no agent: every station says zero', async ({ page }) => {
  await open(page, { stations: {}, proving: 0, aside: 0 })
  await expect(squares(page)).toHaveCount(0)
  for (const id of ['building', 'checking', 'reviewing', 'landing', 'going_live'])
    await expect(station(page, id)).toContainText('0')
})

test('sixty agents jam at landing: a number and a bar, the limit outlined', async ({ page }) => {
  await open(page, { stations: { building: 12, landing: 48 } }, true)
  await expect(station(page, 'landing')).toContainText('48')
  await expect(station(page, 'landing').getByTestId('belt-bar')).toBeVisible()
  await expect(station(page, 'landing')).toHaveAttribute('data-limit', 'true')
  await expect(squares(page)).toHaveCount(12)
})

test('a station not known is a last station, and an old reading greys the belt', async ({ page }) => {
  await open(page, { stations: { unknown: 1, building: 1 }, ageMs: 2 * 3_600_000 })
  await expect(station(page, 'unknown')).toContainText('Not known')
  await expect(page.locator('[data-part="belt"]')).toHaveAttribute('data-reading', 'old')
})

test('arrows walk from square to square, and Enter opens the change in a panel', async ({ page }) => {
  await open(page, { stations: { building: 2, landing: 1 } })
  await squares(page).first().focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(squares(page).nth(2)).toBeFocused()
  await expect(squares(page).nth(2)).toHaveAttribute('tabindex', '0')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\?peek=issues(%2F|\/)\d+$/)
})

test('a station opens the list filtered to it, the filter is in the address, the longest first', async ({ page }) => {
  await open(page, { stations: { building: 2, landing: 3 } })
  await station(page, 'landing').getByRole('link', { name: 'Landing', exact: true }).click()
  await expect(page).toHaveURL(/\/work\/at-work\?station=landing$/)
  await expect(rows(page)).toHaveCount(3)
  const here = await page.locator('main tbody tr').allInnerTexts()
  expect(here.join(' ')).toMatch(/21 min, usually 6 min[\s\S]*14 min[\s\S]*7 min/)
  await page.reload()
  await expect(rows(page)).toHaveCount(3)
})

test('the list groups by station in the belt order, folds what waits, and Back restores the scroll', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 640 })
  // the longest of all stands at landing: the groups still follow the belt
  await open(page, { stations: { landing: 31, building: 12 }, aside: 2 }, false, '/work/at-work')
  await expect(rows(page)).toHaveCount(43)
  const text = await page.locator('main tbody').innerText()
  expect(text.indexOf('A change at building')).toBeLessThan(text.indexOf('A change at landing'))
  const aside = page.getByRole('button', { name: /^Set aside/ })
  await expect(page.getByRole('list', { name: 'Set aside' })).toBeHidden()
  await aside.click()
  await expect(page.getByRole('list', { name: 'Set aside' }).getByRole('listitem')).toHaveCount(2)
  const last = rows(page).nth(30)
  await last.scrollIntoViewIfNeeded()
  const before = await last.boundingBox()
  await last.click()
  await expect(page).toHaveURL(/\/agents\//)
  await page.goBack()
  await expect(rows(page)).toHaveCount(43)
  await expect.poll(async () => Math.round((await last.boundingBox())?.y ?? -1)).toBe(Math.round(before?.y ?? 0))
})
