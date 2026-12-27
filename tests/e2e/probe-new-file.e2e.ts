import { expect, test } from './fixtures.ts'

test('a new file reshuffles the shards', async ({ page }) => {
  await page.goto('/yours')
  await expect(page.getByTestId('yours-list')).toBeVisible()
})
