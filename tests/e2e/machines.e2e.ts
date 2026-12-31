import { expect, test } from './fixtures.ts'
import { bottleneckFixture, serveLimit } from './limit-fixture.ts'
import { placesFixture, servePlaces } from './places-fixture.ts'

test('the page says which machine is full, what runs there and who waits', async ({ page }) => {
  await servePlaces(page)
  await serveLimit(page, () => bottleneckFixture('processor'))
  await page.goto('/limits')
  const mini = page.getByTestId('place-mini')
  await expect(mini).toContainText('Full')
  await expect(mini).toContainText('software-factory · e2e-files')
  await expect(mini).toContainText('1 work step')
  await expect(mini).toContainText('for memory; 2 of them need something only the mini has')
  await expect(mini.getByRole('link', { name: 'software-factory · e2e-files' })).toHaveAttribute('href', '/issues/301')
  await expect(mini.getByTestId('who-uses')).toContainText('Checks and builds 5.2')
  await expect(page.getByTestId('place-macbook')).toContainText('Does not answer')
  await expect(page.locator('[data-testid^="place-"]').first()).toHaveAttribute('data-testid', 'place-mini')
  await expect(page.getByRole('region', { name: 'GitHub' })).toContainText('25 % of its reads this hour')
  await expect(page.getByRole('region', { name: 'GitHub' })).toContainText('tests at most 30 of 40 at once')
  await expect(
    page.getByRole('navigation', { name: 'Limits' }).getByRole('link', { name: 'Machines' }),
  ).toHaveAttribute('aria-current', 'page')
})

test("the mini's page draws its processor, memory and pressure", async ({ page }) => {
  await servePlaces(page)
  await page.goto('/limits/machines/mini')
  const host = page.getByRole('region', { name: 'Processor and memory in the last 24 hours' })
  await expect(host.getByRole('heading', { name: 'CPU busy' })).toBeVisible()
  await expect(host.getByRole('heading', { name: 'Memory used' })).toBeVisible()
  await expect(host).toContainText('Memory pressure')
})

test('a machine full below its load says why where the figure stands', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, {
    ...model,
    places: model.places.map((p) => (p.key === 'mini' ? { ...p, used: 3, reason: 'all 4 slots are busy' } : p)),
  })
  await page.goto('/limits')
  await expect(page.getByTestId('place-mini')).toContainText('All 4 slots are busy')
})

test('four columns stand in one row and their charts at one height', async ({ page }) => {
  const model = placesFixture()
  const vps = model.places.find((p) => p.key === 'vps')
  if (!vps) throw new Error('the fixture has no VPS')
  await servePlaces(page, {
    ...model,
    places: [
      // the mini says words for its figure, the VPS and InstaBox a percent
      ...model.places.map((p) => (p.key === 'mini' ? { ...p, used: 3, reason: 'work stands in line' } : p)),
      { ...vps, key: 'instabox', name: 'InstaBox' },
    ],
  })
  await page.goto('/limits')
  const charts = page.getByRole('img', { name: /share of its limit/ })
  await expect(charts).toHaveCount(4)
  await expect(page.getByTestId('place-mini')).toContainText('Work stands in line')
  const tops = await charts.evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)))
  expect(new Set(tops).size).toBe(1)
})

test('GitHub becomes a column over 80 %', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, {
    ...model,
    places: model.places.map((p) => (p.key === 'github-reads' ? { ...p, used: 4500 } : p)),
  })
  await page.goto('/limits')
  await expect(page.getByTestId('place-github-reads')).toContainText('90 %')
})

test("GitHub's jobs with no count of this hour are a column of their hours alone", async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, {
    ...model,
    places: model.places.map((p) => (p.key === 'github-jobs' ? { ...p, peak: 40 } : p)),
  })
  await page.goto('/limits')
  const jobs = page.getByTestId('place-github-jobs')
  await expect(jobs).toContainText('Last 24 hours')
  await expect(jobs.getByText('not counted')).toBeHidden()
  await expect(jobs.getByText('Not counted', { exact: true })).toHaveCount(0)
})

test('idle machines have room and no lists', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, {
    ...model,
    places: model.places.map((p) => ({
      ...p,
      state: 'room',
      running: [],
      waiting: [],
      workRunning: 0,
      workWaiting: 0,
      waitingWhy: null,
    })),
  })
  await page.goto('/limits')
  await expect(page.getByTestId('place-mini')).toContainText('Has room')
  await expect(page.getByText('Runs now')).toHaveCount(0)
})

test('an old reading is grey and says when it was read', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, { ...model, at: new Date(Date.now() - 2 * 3_600_000).toISOString() })
  await page.goto('/limits')
  const places = page.locator('[data-part="places"]')
  await expect(places).toHaveAttribute('data-reading', 'old')
})

test('the status panel draws the same figure and leads to the page', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/')
  await page.getByTestId('live-status').click()
  const panel = page.getByRole('dialog', { name: 'Live status' })
  await expect(panel).toContainText('92 %')
  await expect(panel).toContainText('3 checks wait for the mini.')
  await expect(panel).not.toContainText('only the mini has')
  await panel.getByRole('link', { name: 'GitHub', exact: true }).click()
  await expect(page).toHaveURL(/\/limits$/)
  await expect(page.getByTestId('place-mini')).toContainText('33 of 36 load')
})

test('the hover under the bars shows both counts and a row for each product', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/limits')
  const mini = page.getByTestId('place-mini')
  await mini.getByRole('img', { name: /checks running/ }).hover()
  const tip = page.locator('.ts-chart-tooltip').filter({ hasText: 'Checks of' })
  // a name on its own, not inside a joined list
  await expect(tip.getByText('other work', { exact: true })).toBeVisible()
  // nothing is wider than the box, so the counts stay in it
  expect(await tip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})

test('a click on a load chart keeps the hour and opens its panel', async ({ page }) => {
  await servePlaces(page)
  await serveLimit(page, () => bottleneckFixture('processor', { hour: '2026-12-20T03:00:00.000Z' }))
  await page.goto('/limits')
  const chart = page.getByTestId('place-mini').getByRole('img', { name: /share of its limit/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=/)
  await expect(page.getByTestId('limit-panel')).toContainText('The hour from')
})
