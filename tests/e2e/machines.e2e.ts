import { expect, test } from './fixtures.ts'
import { placesFixture, servePlaces } from './places-fixture.ts'

test('the room says which machine is full, what runs there and who waits, the fullest first', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/limits/machines')
  await expect(page.getByTestId('machines-head')).toContainText('The mini is full')
  await expect(page.getByTestId('page-head')).toContainText('3 checks wait for the mini')
  const mini = page.getByTestId('place-mini')
  await expect(mini).toContainText('Full')
  await expect(mini).toContainText('software-factory · e2e-files')
  await expect(mini).toContainText('1 work step')
  await expect(page.getByTestId('place-macbook')).toContainText('Does not answer')
  await expect(page.locator('[data-testid^="place-"]').first()).toHaveAttribute('data-testid', 'place-mini')
  await expect(
    page.getByRole('navigation', { name: 'Limits' }).getByRole('link', { name: 'Machines' }),
  ).toHaveAttribute('aria-current', 'page')
})

test('idle machines have room and no lists', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, {
    ...model,
    head: { title: 'Every machine has room', line: null },
    places: model.places.map((p) => ({
      ...p,
      state: 'room',
      running: [],
      waiting: [],
      workRunning: 0,
      workWaiting: 0,
    })),
  })
  await page.goto('/limits/machines')
  await expect(page.getByTestId('machines-head')).toContainText('Every machine has room')
  await expect(page.getByText('Runs now')).toHaveCount(0)
})

test('an old reading is grey and says when it was read', async ({ page }) => {
  const model = placesFixture()
  await servePlaces(page, { ...model, at: new Date(Date.now() - 2 * 3_600_000).toISOString() })
  await page.goto('/limits/machines')
  await expect(page.locator('[data-part="places-head"]')).toHaveAttribute('data-reading', 'old')
  await expect(page.locator('[data-part="places-head"]')).toContainText(/read .*\d{1,2}:\d\d/)
})

test('the status panel draws the same figure and leads to the room', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/')
  await page.getByTestId('live-status').click()
  const panel = page.getByRole('dialog', { name: 'Live status' })
  await expect(panel).toContainText('92 %')
  await panel.getByRole('link', { name: 'GitHub', exact: true }).click()
  await expect(page).toHaveURL(/\/limits\/machines$/)
  await expect(page.getByTestId('place-mini')).toContainText('92 %')
})

test('an hour kept stands in the address and is carried to the other views', async ({ page }) => {
  await servePlaces(page)
  await page.goto('/limits/machines')
  const chart = page.getByTestId('place-mini').getByRole('img', { name: /share of its limit/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=/)
  await expect(
    page.getByRole('navigation', { name: 'Limits' }).getByRole('link', { name: 'Bottleneck' }),
  ).toHaveAttribute('href', /at=/)
})
