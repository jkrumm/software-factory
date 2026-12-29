import { expect, test } from './fixtures.ts'
import { serveImpact } from './impact-fixture.ts'

/** Impact: each block draws when its own read is there. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('one slow read holds back its own block and no other', async ({ page }) => {
  await serveImpact(page, {})
  // registered last, so it wins over the fixture's answer: this read never comes
  await page.route(/\/v1\/fix-follow\b/, () => {})
  await page.goto('/results/impact')
  await expect(page.getByTestId('impact-sentence')).toBeVisible()
  await expect(page.getByTestId('impact-went')).toBeVisible()
  await expect(page.getByTestId('impact-decisions')).toBeVisible()
  await expect(page.getByTestId('impact-helpers')).toBeVisible()
  await expect(page.getByTestId('insight').first()).toBeVisible()
  await expect(page.getByTestId('impact-twice-share')).toHaveCount(0)
})
