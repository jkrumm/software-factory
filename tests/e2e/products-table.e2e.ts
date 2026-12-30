import type { ProductsModel } from '@software-factory/contract'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { shellReady } from './shell-support.ts'

/** The table of all products against the seeded server, each figure read back from the read a product's page is made of. */
const rows = (page: Page) => page.getByTestId('products-row')
const row = (page: Page, name: string) => page.locator(`[data-testid="products-row"][data-product="${name}"]`)

const open = async (page: Page, address = '/products') => {
  await page.goto(address)
  await shellReady(page)
  await expect(rows(page).first()).toBeVisible()
  await networkQuiet(page)
}

const heads = async (apiUrl: string) => (await api<ProductsModel>(apiUrl, '/v1/products')).products

const figure = (n: number | null): string => (n === null ? '–' : n === 0 ? '' : n.toLocaleString('en-US'))

test.use({ viewport: { width: 1800, height: 1200 } })

test("each product has a row whose figures are its head's", async ({ page, apiUrl }) => {
  await open(page)
  const products = await heads(apiUrl)
  for (const head of products) {
    const line = row(page, head.name)
    await expect(line.locator('[data-column="shipped"]')).toContainText(figure(head.counts.shipped))
    await expect(line.locator('[data-column="at-work"]')).toHaveText(figure(head.counts.atWork))
    await expect(line.locator('[data-column="queued"]')).toHaveText(figure(head.counts.queued))
    await expect(line.locator('[data-column="upkeep"]')).toHaveText(figure(head.findings))
  }
})

test('a row is 40 high, with a sign or without', async ({ page }) => {
  await open(page)
  const heights = await rows(page).evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height))
  expect(heights.length).toBeGreaterThan(0)
  expect(Math.max(...heights)).toBeLessThanOrEqual(40)
})

test('what is his leads, and what is typed or picked narrows the rows and stands in the address', async ({
  page,
  apiUrl,
}) => {
  await open(page)
  const products = await heads(apiUrl)
  const asked = products.filter((head) => head.his > 0)
  expect(asked.length).toBeGreaterThan(0)
  const most = Math.max(...asked.map((head) => head.his))
  await expect(rows(page).first().locator('[data-column="yours"]')).toContainText(String(most))
  await expect(page.getByTestId('products-quiet')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search products' }).fill(asked[0]?.name ?? '')
  await expect(page).toHaveURL(/q=/)
  await expect(row(page, asked[0]?.name ?? '')).toBeVisible()
  await open(page, '/products?only=yours')
  await expect(rows(page)).toHaveCount(asked.length)
})

test('a row opens its product, also on its hours, and a right click gives the product its acts', async ({
  page,
  apiUrl,
}) => {
  const [first] = await heads(apiUrl)
  if (!first) throw new Error('the seed has no product')
  await open(page)
  await row(page, first.name).getByTestId('product-day').click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await row(page, first.name).getByTestId('product-day').click()
  await expect(page).toHaveURL(new RegExp(`/products/${first.key}$`))
  await page.goBack()
  await row(page, first.name).getByRole('link', { name: first.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${first.key}$`))
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('nothing scrolls sideways', async ({ page }) => {
    await open(page)
    const wide = await page.evaluate(() => {
      const main = document.querySelector('main')
      return main ? main.scrollWidth - main.clientWidth : -1
    })
    expect(wide).toBe(0)
  })
})
