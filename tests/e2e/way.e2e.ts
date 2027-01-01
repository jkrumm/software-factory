import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import type { SeededHistory } from './seed-history.ts'
import { serveWay, wayFixture } from './delivery-fixture.ts'

/** How fast (`/results/fast`): the head, a dot per live change by product, what takes longest and the lost time. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const strips = (page: Page) => page.locator('[data-chart-kind="strips"]')

test('the head, the dots by product, what takes longest and the lost time with its repairs', async ({ page }) => {
  await serveWay(page)
  await page.goto('/results/fast')
  // the room's own tab is the marked one: the page picks its room by place in the list
  await expect(
    page.getByRole('link', { name: 'How fast', exact: true }).and(page.locator('[aria-current="page"]')),
  ).not.toHaveCount(0)
  await expect(page.getByTestId('way-head')).toContainText('Half of all changes are live within 2 h 37 min')
  await expect(page.getByText(/^The median change waits 70 % of its time/)).toBeVisible()
  await expect(page.getByText('411 changes, 12 not checked live yet')).toBeVisible()
  await expect(strips(page)).toContainText('Basalt UI')
  await expect(strips(page)).toContainText('Other work')
  await expect(strips(page)).toContainText('36 of 38 live')
  // one product under five is under its own name
  await expect(strips(page)).toContainText('3 of 4 live')
  await expect(page.getByRole('heading', { name: 'What takes longest', level: 2 })).toBeVisible()
  await expect(page.getByRole('list', { name: 'What takes longest' })).toContainText('Waits for a start')
  await expect(page.getByTestId('way-lost-line')).toHaveCount(0)
  await page.getByRole('button', { name: /^Wasted work/ }).click()
  await expect(page).toHaveURL(/open=wasted/)
  await expect(page.getByTestId('way-lost-line')).toHaveCount(4)
  const lost = page.getByTestId('way-lost-line')
  await expect(lost.getByRole('link').first()).toHaveAttribute('href', /\/issues\/7001$/)
  await expect(lost.filter({ hasText: 'Being built' })).toHaveCount(1)
  await expect(lost.filter({ hasText: 'Repair filed' })).toHaveCount(1)
  await expect(lost.filter({ hasText: 'Live since' })).toHaveCount(1)
  await expect(page.getByText('4 more causes and products: 41 min')).toBeVisible()
})

test('a click on a dot opens its Issue', async ({ page }) => {
  const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    for (const row of model.products) for (const point of row.points) point.issue = rich
    return model
  })
  await page.goto('/results/fast')
  // the pointer names the nearest dot first, as the tooltip shows, and the click takes it
  const dot = strips(page).locator('circle').first()
  await dot.scrollIntoViewIfNeeded()
  const box = await dot.boundingBox()
  if (!box) throw new Error('the dot has no box')
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const
  await page.mouse.move(...at)
  await expect(
    page
      .getByText('from filed to live')
      .or(page.getByText(/^waited/))
      .first(),
  ).toBeAttached()
  await page.mouse.click(...at)
  await expect(page).toHaveURL(new RegExp(`issues%2F${rich.replace('issue_', '')}\\b`))
})

test('Enter on a focused dot opens its Issue', async ({ page }) => {
  const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    for (const row of model.products) for (const point of row.points) point.issue = rich
    return model
  })
  await page.goto('/results/fast')
  await strips(page).locator('[tabindex="0"]').first().focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`issues%2F${rich.replace('issue_', '')}\\b`))
})

test('nothing lost says so in one sentence', async ({ page }) => {
  await serveWay(page, (search) => ({
    ...wayFixture(search),
    lost: { lines: [], rest: { lines: 0, minutes: 0 }, minutes: 0 },
  }))
  await page.goto('/results/fast?open=wasted')
  await expect(page.getByText('No cause cost a product more than 30 minutes.')).toBeVisible()
  await expect(page.getByTestId('way-lost-line')).toHaveCount(0)
})

test('products under five changes fold into one row where there are two', async ({ page }) => {
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    const few = model.products.at(-1)
    return { ...model, products: few ? [...model.products, { ...few, product: 'Hermes' }] : model.products }
  })
  await page.goto('/results/fast')
  await expect(strips(page)).toContainText('2 products with under five')
  await expect(strips(page)).toContainText('6 of 8 live')
})

test('forty products stand under one another', async ({ page }) => {
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    const [first] = model.products
    return {
      ...model,
      products: first ? Array.from({ length: 40 }, (_, i) => ({ ...first, product: `Product ${i + 1}` })) : [],
    }
  })
  await page.goto('/results/fast')
  await expect(strips(page)).toContainText('Product 1')
  await expect(strips(page)).toContainText('Product 40')
})

test('an old reading is grey with its time', async ({ page }) => {
  await serveWay(page, (search) => wayFixture(search, Date.now() - 2 * 3_600_000))
  await page.goto('/results/fast')
  await expect(page.locator('[data-part="way-head"]')).toHaveAttribute('data-reading', 'old')
  await expect(page.locator('[data-part="way-head"]')).toContainText(/read .*\d{1,2}:\d\d/)
})
