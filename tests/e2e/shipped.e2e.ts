import type { NowModel, ShippedModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { serveNow } from './now-fixture.ts'
import type { SeededHistory } from './seed-history.ts'
import { serveShipped, shippedFixture } from './shipped-fixture.ts'

/** "What came out" (`/results`): its sum, its filters, a stretch of the clock and the second page. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('"shipped" on the Overview opens the list it counted', async ({ page, apiUrl }) => {
  await page.goto('/')
  const station = page.locator('[data-station="shipped"]')
  const count = await station.getByTestId('belt-count').innerText()
  await station.getByRole('link').click()
  await expect(page).toHaveURL(/\/results/)
  await expect(page.getByTestId('shipped-total')).toContainText(`of ${count} change`)
  const now = await api<NowModel>(apiUrl, '/v1/now')
  const listed = await api<ShippedModel>(apiUrl, '/v1/shipped')
  expect(listed.total).toBe(now.counts.shipped ?? -1)
})

test('what a person can see is listed by day; the bar, the dropped ones and a search filter it', async ({ page }) => {
  await serveShipped(page)
  await page.goto('/results')
  const main = page.getByRole('main')
  await expect(page.getByTestId('shipped-total')).toHaveText(/^You or others can see 5 of \d+ changes$/)
  await expect(main.getByRole('heading', { name: 'What you or others can see' })).toBeVisible()
  await page
    .getByTestId('seen-bar')
    .getByRole('link', { name: /Agents/ })
    .first()
    .click()
  await expect(page).toHaveURL(/seenBy=agents/)
  await expect(main.getByRole('heading', { name: 'For agents' })).toBeVisible()
  await main.getByRole('link', { name: '4 dropped' }).click()
  await expect(page).toHaveURL(/seenBy=dropped/)
  await expect(main).toContainText('Gone on master')
  await page.goto('/results')
  await page.getByRole('searchbox', { name: 'Search what came out' }).fill('sheet')
  await expect(page).toHaveURL(/q=sheet/)
  await expect(main.getByRole('heading', { name: 'What shipped' })).toBeVisible()
  await expect(main).toContainText('A finished round can be exported as a sheet')
  // the bar's links keep the words searched for
  await page
    .getByTestId('seen-bar')
    .getByRole('link', { name: /Others/ })
    .first()
    .click()
  await expect(page).toHaveURL(/seenBy=others/)
  await expect(page).toHaveURL(/q=sheet/)
})

test('"All" under "Seen by" lists every change, the ones nobody sees too', async ({ page }) => {
  await serveShipped(page)
  await page.goto('/results?seenBy=all')
  await expect(page.getByRole('main').getByRole('heading', { name: 'What shipped' })).toBeVisible()
})

test('a link that names "you or others" with nothing narrowing is the page as it opens', async ({ page }) => {
  await serveShipped(page)
  await page.goto('/results?seenBy=person')
  await expect(page.getByRole('main').getByRole('heading', { name: 'Who can see it' })).toBeVisible()
  await expect(page.getByRole('main').getByRole('heading', { name: 'Look at' })).toBeVisible()
})

test('a row opens the change in the panel, and the address is a link of its own', async ({ page }) => {
  const { rich } = JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
  await serveShipped(page, {
    model: (search) => {
      const all = shippedFixture(search)
      const [first] = all.lines
      return { ...all, lines: first ? [{ ...first, issue: rich }] : [] }
    },
  })
  await page.goto('/results')
  await page.getByRole('link', { name: /The room link shows who is still voting/ }).click()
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
  await expect(page.getByRole('main').getByRole('heading', { name: 'Who can see it' })).toBeVisible()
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
  const rows = page
    .getByRole('main')
    .getByRole('link', { name: /The room link|A finished round|Sign-up|He sees|Subscriptions answers/ })
  await expect(rows).toHaveCount(2)
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(rows).toHaveCount(4)
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0)
})

test('a long list opens with thirty rows, then shows the rest', async ({ page }) => {
  await serveShipped(page, {
    model: (search) => {
      const all = shippedFixture(search)
      const one = all.lines[0]
      if (!one) return all
      return {
        ...all,
        lines: Array.from({ length: 40 }, (_, at) => ({ ...one, issue: `issue_${9500 + at}`, title: `Row ${at}` })),
      }
    },
  })
  await page.goto('/results')
  const rows = page.getByRole('main').getByRole('link', { name: /^Row \d/ })
  await expect(rows).toHaveCount(30)
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(rows).toHaveCount(40)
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
