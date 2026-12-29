import { serveWay } from './delivery-fixture.ts'
import { expect, test } from './fixtures.ts'
import { placesFixture, servePlaces } from './places-fixture.ts'

/** Delivery: the way and where it runs are two reads, and neither waits for the other. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('a slow read of the way leaves where it runs', async ({ page }) => {
  await servePlaces(page)
  await page.route(/\/v1\/way\b/, () => {})
  await page.goto('/results/delivery')
  await expect(page.getByTestId('way-where').getByRole('link')).toHaveText(placesFixture().head.title)
  await expect(page.getByTestId('way-head')).toHaveCount(0)
})

test('a slow read of where it runs leaves the way', async ({ page }) => {
  await serveWay(page)
  await page.route(/\/v1\/places\b/, () => {})
  await page.goto('/results/delivery')
  await expect(page.getByTestId('way-head')).toBeVisible()
  await expect(page.getByTestId('way-product').first()).toBeVisible()
  await expect(page.getByTestId('way-where')).toHaveCount(0)
})
