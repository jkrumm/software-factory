import { expect, test } from './fixtures.ts'
import type { SeededHistory } from './seed-history.ts'
import { serveWay, wayFixture } from './delivery-fixture.ts'
import { placesFixture, servePlaces } from './places-fixture.ts'

/** Delivery (`/results/delivery`): the head, a bar per product, the lost time and the way from a bar to one ship. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('the head, the longest bar first, what waits and the lost time with its repairs', async ({ page }) => {
  await serveWay(page)
  await servePlaces(page)
  await page.goto('/results/delivery')
  await expect(page.getByTestId('way-where').getByRole('link')).toHaveText(placesFixture().head.title)
  await expect(page.getByTestId('way-where').getByRole('link')).toHaveAttribute('href', /\/limits\/machines/)
  // the room's own tab is the marked one: the page picks its room by place in the list
  await expect(
    page.getByRole('link', { name: 'Delivery', exact: true }).and(page.locator('[aria-current="page"]')),
  ).not.toHaveCount(0)
  await expect(page.getByTestId('way-head')).toHaveText('Filed to live: about 2 h 37 min, 1 h 50 min of it idle')
  await expect(page.getByTestId('way-product').first()).toContainText('Basalt UI')
  await expect(page.getByTestId('way-product').filter({ hasText: 'Iris' })).toContainText('A median needs 5 ships.')
  await expect(page.getByTestId('way-product').filter({ hasText: 'Argo' })).toContainText(
    'Checks at GitHub after it is live',
  )
  const bar = page.getByTestId('way-product').first().getByTestId('way-bar')
  await expect(bar.locator('[data-wait]')).not.toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Being built' })).toHaveAttribute('href', /\/issues\/7001$/)
  await expect(page.getByRole('link', { name: 'Repair filed' })).toBeVisible()
  await expect(page.getByRole('link', { name: /^Live since/ })).toBeVisible()
  await expect(page.getByText('4 more causes and products: 41 min')).toBeVisible()
})

test('a bar opens its ships, slowest first, and a ship opens its Issue', async ({ page }) => {
  const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    const [first] = model.products
    const [ship] = first?.list ?? []
    if (ship) ship.issue = rich
    return model
  })
  await page.goto('/results/delivery')
  await page.getByRole('button', { name: 'Basalt UI' }).click()
  await expect(page).toHaveURL(/product=Basalt/)
  await expect(page.getByTestId('way-ship')).toHaveCount(3)
  await page.getByTestId('way-ship').first().getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`issues%2F${rich.replace('issue_', '')}\\b`))
})

test('nothing lost says so in one sentence', async ({ page }) => {
  await serveWay(page, (search) => ({
    ...wayFixture(search),
    lost: { lines: [], rest: { lines: 0, minutes: 0 }, minutes: 0 },
  }))
  await page.goto('/results/delivery')
  await expect(page.getByText('No cause cost a product more than 30 minutes.')).toBeVisible()
  await expect(page.getByTestId('way-lost-line')).toHaveCount(0)
})

test('forty products stand under one another on one scale', async ({ page }) => {
  await serveWay(page, (search) => {
    const model = wayFixture(search)
    const [first] = model.products
    return {
      ...model,
      products: first ? Array.from({ length: 40 }, (_, i) => ({ ...first, product: `Product ${i + 1}` })) : [],
    }
  })
  await page.goto('/results/delivery')
  await expect(page.getByTestId('way-product')).toHaveCount(41)
})

test('an old reading is grey with its time', async ({ page }) => {
  await serveWay(page, (search) => wayFixture(search, Date.now() - 2 * 3_600_000))
  await page.goto('/results/delivery')
  await expect(page.locator('[data-part="way-head"]')).toHaveAttribute('data-reading', 'old')
  await expect(page.locator('[data-part="way-head"]')).toContainText(/read .*\d{1,2}:\d\d/)
})
