import { expect, test } from './fixtures.ts'

// no service worker: `page.route` sees no request it answers, and a script lost on the way is the same to the page
test.use({ serviceWorkers: 'block' })

// one of the chunks the entry imports: without it no module of the app runs
const CHUNK = '**/assets/react-*.js'

test('a full load that loses a script loads once more by itself', async ({ page }) => {
  // every ask of the first load is lost: Chromium asks again for a preload alone, and that one would mend itself
  let documents = 0
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents++
  })
  await page.route(CHUNK, (route) => (documents < 2 ? route.abort('aborted') : route.fallback()))
  await page.goto('/needs-you')
  await expect(page.locator('nav').first()).toBeVisible()
  expect(documents).toBe(2)
})

test('a script lost again is said on the page, and its button loads the Console', async ({ page }) => {
  let lose = true
  await page.route(CHUNK, (route) => (lose ? route.abort('aborted') : route.fallback()))
  let documents = 0
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents++
  })
  await page.goto('/needs-you')
  await expect(page.getByRole('alert')).toContainText('did not load completely')
  // the first load and the one the page made by itself: it does not go on reloading
  expect(documents).toBe(2)
  lose = false
  await page.getByRole('button', { name: 'Reload Console' }).click()
  await expect(page.locator('nav').first()).toBeVisible()
})
