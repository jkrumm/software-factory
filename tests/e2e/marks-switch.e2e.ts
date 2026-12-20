import { expect, test } from './fixtures.ts'

test('the toolbar script is on the page only after the address turned it on', async ({ page }) => {
  const script = page.locator('script[src="/marks/toolbar.js"]')
  await page.goto('/work')
  await expect(page.getByRole('main')).toBeVisible()
  await expect(script).toHaveCount(0)

  await page.goto('/work?marks=on')
  await expect(page).not.toHaveURL(/marks=/)
  await expect(script).toHaveAttribute('data-repo', 'software-factory')
  await page.reload()
  await expect(script).toHaveAttribute('data-repo', 'software-factory')

  await page.goto('/work?marks=off')
  await expect(page).not.toHaveURL(/marks=/)
  await expect(page.getByRole('main')).toBeVisible()
  await expect(script).toHaveCount(0)
})
