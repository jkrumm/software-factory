import type { NowModel, ShippedModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { serveNow } from './now-fixture.ts'
import type { SeededHistory } from './seed-history.ts'
import { serveShipped, shippedFixture } from './shipped-fixture.ts'

/** The list behind "shipped" (`/results`): its sum, its order, what folds, a gone picture and the second page. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('"shipped" on the Overview opens the list it counted', async ({ page, apiUrl }) => {
  await page.goto('/')
  const station = page.locator('[data-station="shipped"]')
  const count = await station.getByTestId('belt-count').innerText()
  await station.getByRole('link').click()
  await expect(page).toHaveURL(/\/results/)
  await expect(page.getByTestId('shipped-total')).toHaveText(`${count} shipped`)
  const now = await api<NowModel>(apiUrl, '/v1/now')
  const listed = await api<ShippedModel>(apiUrl, '/v1/shipped')
  expect(listed.total).toBe(now.counts.shipped ?? -1)
})

test('what a person can see comes first, no word said has its own group, nobody and work are one line', async ({
  page,
}) => {
  await serveShipped(page, { gone: ['issue_9000'] })
  await page.goto('/results')
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
    /\d+ shipped/,
    /Others can see it/,
    /You can see it/,
    /Users of a library can see it/,
    /Not said who sees it/,
    /Only agents see it/,
  ])
  await expect(page.getByText('Not loaded')).toHaveCount(1)
  await expect(page.getByTestId('shipped-other')).toHaveText('Other work: 38')
  await page.getByTestId('shipped-nobody').click()
  await expect(page).toHaveURL(/seenBy=nobody/)
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([/\d+ shipped/, /Nobody sees it/])
})

test('a line opens the change in the panel, and the address is a link of its own', async ({ page }) => {
  const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  await serveShipped(page, {
    model: (search) => {
      const all = shippedFixture(search)
      const [first] = all.lines
      return { ...all, lines: first ? [{ ...first, issue: rich, look: 'https://example.com/look' }] : [] }
    },
  })
  await page.goto('/results')
  const title = 'The room link shows who is still voting'
  await page.context().route('https://example.com/**', (route) => route.fulfill({ body: 'ok' }))
  const opened = page.waitForEvent('popup')
  await page.getByRole('button', { name: new RegExp(`^Look .*${title}`) }).click()
  await expect(await opened).toHaveURL('https://example.com/look')
  await page.getByRole('link', { name: title, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`peek=issues%2F${rich.replace('issue_', '')}\\b`))
})

test('an hour with none says so, and the whole window is one click away', async ({ page }) => {
  await page.goto('/results?from=2026-01-01T09:00:00.000Z&to=2026-01-01T10:00:00.000Z')
  await serveShipped(page, {
    model: (search) =>
      search.get('to')
        ? { ...shippedFixture(search), total: 0, lines: [], otherWork: 0, dropped: 0 }
        : shippedFixture(search),
  })
  await page.reload()
  await expect(page.getByText('Nothing shipped in this time. Widen the window.')).toBeVisible()
  await page.getByRole('link', { name: 'Show the whole window' }).click()
  await expect(page).not.toHaveURL(/from=/)
  await expect(page.getByRole('main').getByRole('heading', { level: 2 }).first()).toBeVisible()
})

test('the second page stands under the first', async ({ page }) => {
  await serveShipped(page, {
    model: (search) => {
      const all = shippedFixture(search)
      return search.get('cursor')
        ? { ...all, lines: all.lines.slice(2, 4), next: null }
        : { ...all, lines: all.lines.slice(0, 2), next: 'others|1|issue_1' }
    },
  })
  await page.goto('/results')
  const rows = page.getByRole('main').getByRole('listitem')
  await expect(rows).toHaveCount(2)
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(rows).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0)
})

test("a product's count on the Overview opens its list", async ({ page }) => {
  await serveNow(page)
  await serveShipped(page)
  await page.goto('/')
  const count = page
    .getByTestId('product-row')
    .first()
    .getByRole('link', { name: /shipped in 24 hours by/ })
  await count.click()
  await expect(page).toHaveURL(/\/results\?.*product=/)
  // a step of history: Back is the Overview
  await page.goBack()
  await expect(page.getByTestId('overview-products')).toBeVisible()
})

test('a bar of the clock opens what it counted', async ({ page }) => {
  await serveNow(page)
  await serveShipped(page)
  await page.goto('/')
  const chart = page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })
  const box = await chart.boundingBox()
  if (!box) throw new Error('the clock is not drawn')
  await chart.click({ position: { x: box.width / 2, y: box.height - 30 } })
  await expect(page).toHaveURL(/\/results\?.*from=/)
})
