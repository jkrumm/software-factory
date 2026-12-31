import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { INSIGHTS, type ImpactAnswers, serveImpact } from './impact-fixture.ts'

/** Beside "What came out": what is worth an act, what came of decisions, and done twice on "How fast". */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] })

const open = async (page: Page, answers: ImpactAnswers = {}) => {
  await serveImpact(page, answers)
  await page.goto('/results')
}

const sentence = (page: Page) => page.getByTestId('shipped-total')
const insights = (page: Page) => page.getByTestId('insight')

test('beside the rows: what is worth an act, what came of decisions, and where the work went', async ({ page }) => {
  await open(page)
  await expect(page.getByTestId('impact-decisions')).toContainText('A guest joins a room without an account.')
  await page.getByRole('button', { name: 'Where the work went, four weeks' }).click()
  await expect(page.getByTestId('impact-went')).toBeVisible()
  await page.getByText('By undertaking', { exact: true }).click()
  await expect(page).toHaveURL(/by=/)
  await page.getByRole('button', { name: 'What the helpers moved' }).click()
  await expect(page.getByTestId('impact-helpers')).toContainText('The helpers filed 69 changes so far')
})

test('one slow read holds back its own block and no other', async ({ page }) => {
  await serveImpact(page, {})
  // registered last, so it wins over the fixture's answer: this read never comes
  await page.route(/\/v1\/insights\b/, () => {})
  await page.goto('/results')
  await expect(sentence(page)).toBeVisible()
  await expect(page.getByTestId('impact-decisions')).toBeVisible()
  await expect(insights(page)).toHaveCount(0)
})

test('no insight: the part is absent', async ({ page }) => {
  await open(page, { insights: [] })
  await expect(sentence(page)).toBeVisible()
  await expect(page.getByTestId('impact-decisions')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Worth an act' })).toHaveCount(0)
  await expect(insights(page)).toHaveCount(0)
})

test('four insights: three show, and "1 more" shows the fourth', async ({ page }) => {
  await open(page)
  await expect(insights(page)).toHaveCount(3)
  await page.getByRole('button', { name: '1 more' }).click()
  await expect(insights(page)).toHaveCount(4)
})

test('an act opens a chat box holding its sentence, and Why opens what could be wrong', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(0, 1) })
  await page.getByRole('button', { name: 'Why', exact: true }).click()
  await expect(page.getByTestId('insight-why')).toContainText('A deploy made by hand is not read.')
  await page.getByRole('button', { name: 'Ask about it' }).click()
  await expect(page).toHaveURL(/\/chats\?.*new=/)
  await expect(page.getByRole('textbox').last()).toHaveValue(/Deploy Planning Poker\.$/)
})

test("an act's sentence stays with its product: another product's page box does not show it", async ({ page }) => {
  // the seed has one product with chats: a second one stands in the list, so the insight has a product of its own
  await page.route('**/v1/threads', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    const read = await answer.json()
    const added = { product: 'planning-poker', name: 'Planning Poker', group: 'Own', repos: ['planning-poker'] }
    await route.fulfill({ response: answer, json: { ...read, on: [...read.on, added] } })
  })
  await open(page, { insights: INSIGHTS.slice(0, 1) })
  await page.getByRole('button', { name: 'Ask about it' }).click()
  const box = page.getByRole('textbox', { name: 'New chat' })
  // the bare sentence: the product has chats, so its words do not name it
  const sentence = 'Deploy Planning Poker.'
  await expect(box).toHaveValue(sentence)
  await page.goto('/products/argo')
  await expect(page.getByTestId('page-box').getByRole('textbox', { name: 'New chat' })).toHaveValue('')
  await page.goto('/chats?new=true&for=planning-poker')
  await expect(box).toHaveValue(sentence)
})

test('a done-twice insight says its share, and Why lists the changes it counted', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(1, 2) })
  await expect(insights(page)).toContainText('15% against 6%')
  await expect(insights(page)).not.toContainText('15 % done twice')
  await page.getByRole('button', { name: 'Why', exact: true }).click()
  await expect(page.getByTestId('insight-why')).toContainText('A waiting row no longer says the wrong reason')
})

test('Not useful takes the insight away', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(0, 2) })
  await expect(insights(page)).toHaveCount(2)
  await insights(page).first().getByRole('button', { name: 'Not useful' }).click()
  await expect(insights(page)).toHaveCount(1)
  await expect(insights(page)).toContainText('done twice')
})

test('How fast says what was done twice, and a product opens its pairs', async ({ page }) => {
  await serveImpact(page)
  await page.goto('/results/fast?open=wasted')
  await expect(page.getByTestId('impact-twice-share')).toContainText('12.9 %')
  await page
    .getByTestId('impact-twice')
    .getByRole('button', { name: /software-factory/ })
    .click()
  await expect(page.getByTestId('impact-twice')).toContainText('A waiting row no longer says the wrong reason')
})

test('a read that fails: its part says so, and the others stand', async ({ page }) => {
  await serveImpact(page)
  await page.route('**/v1/fix-follow*', (route) =>
    route.fulfill({ status: 500, json: { error: 'no', code: 'internal' } }),
  )
  await page.goto('/results/fast?open=wasted')
  await expect(page.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible()
  await expect(page.locator('[data-part="twice"]')).toHaveAttribute('data-reading', 'failed', { timeout: 30_000 })
  await expect(page.getByTestId('impact-twice-share')).toHaveCount(0)
})

test('at 390 and 1024 an act button stays inside its column, and Why lists five changes before the rest', async ({
  page,
}) => {
  const long = 'Show me what came of "A file-first drawing workspace in Argo, and the notes reader beside it".'
  const redone = INSIGHTS[1] as (typeof INSIGHTS)[number]
  const pairs = Array.from({ length: 8 }, (_, i) => ({
    ...(redone.pairs?.[0] as NonNullable<typeof redone.pairs>[number]),
    issue: `issue_${200 + i}`,
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, { insights: [{ ...redone, act: long, pairs }] })
  const act = insights(page).locator('[data-act="insight"]')
  for (const width of [1024, 390]) {
    await page.setViewportSize({ width, height: 844 })
    // the sentence waits in the chat box: the card holds the button alone
    await expect(insights(page)).not.toContainText('the notes reader beside it')
    const [button, column] = [await act.boundingBox(), await insights(page).boundingBox()]
    const right = (box: typeof button) => (box?.x ?? 0) + (box?.width ?? 0)
    expect(right(button)).toBeLessThanOrEqual(right(column) + 1)
    expect(await act.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
  await page.getByRole('button', { name: 'Why', exact: true }).click()
  await expect(page.getByTestId('impact-pairs').locator('li')).toHaveCount(5)
  await page.getByRole('button', { name: '3 more changes' }).click()
  await expect(page.getByTestId('impact-pairs').locator('li')).toHaveCount(8)
})
