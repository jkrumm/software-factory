import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { HALF_UNSAID, INSIGHTS, type ImpactAnswers, serveImpact } from './impact-fixture.ts'

/** Impact: who can see the work, what is worth an act, and what the page says when a read is short or refused. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] })

const open = async (page: Page, answers: ImpactAnswers = {}) => {
  await serveImpact(page, answers)
  await page.goto('/results/impact')
}

const sentence = (page: Page) => page.getByTestId('impact-sentence')
const insights = (page: Page) => page.getByTestId('insight')

test('the sentence on top, then where the work went, decisions, done twice and helpers', async ({ page }) => {
  await open(page)
  await expect(sentence(page)).toHaveText('A person can see about one change in five')
  await expect(page.getByTestId('impact-went')).toBeVisible()
  await expect(page.getByTestId('impact-decisions')).toContainText('A guest joins a room without an account.')
  await expect(page.getByTestId('impact-twice-share')).toContainText('12.9 %')
  await expect(page.getByTestId('impact-helpers')).toContainText('The helpers filed 69 changes so far')
})

test('no insight: the part is absent', async ({ page }) => {
  await open(page, { insights: [] })
  await expect(sentence(page)).toBeVisible()
  await expect(page.getByTestId('impact-twice-share')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Worth an act' })).toHaveCount(0)
  await expect(insights(page)).toHaveCount(0)
})

test('four insights: three show, and "1 more" shows the fourth', async ({ page }) => {
  await open(page)
  await expect(insights(page)).toHaveCount(3)
  await page.getByRole('button', { name: '1 more' }).click()
  await expect(insights(page)).toHaveCount(4)
})

test('half of the words not said: the sentence says "at least", and the bar names them', async ({ page }) => {
  await open(page, { counts: HALF_UNSAID })
  await expect(sentence(page)).toContainText('at least')
  await expect(page.getByTestId('impact-bar')).toContainText('Not said')
})

test('a part of the bar opens its changes, and Close takes them away', async ({ page }) => {
  await open(page)
  await page.getByTestId('impact-bar').getByRole('link', { name: /You/ }).first().click()
  await expect(page).toHaveURL(/part=him/)
  await expect(page.getByTestId('impact-changes')).toContainText('what an agent is doing')
  await page.getByTestId('impact-changes').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('impact-changes')).toHaveCount(0)
})

test('an act copies the command that says it, and Why opens what could be wrong', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(0, 1) })
  await expect(insights(page)).toContainText('Deploy Planning Poker.')
  await page.getByRole('button', { name: 'Copy command' }).click()
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toMatch(/^factory thread new .*--id insight-1 --text '.*Deploy Planning Poker\.'$/)
  await page.getByRole('button', { name: 'Why', exact: true }).click()
  await expect(page.getByTestId('insight-why')).toContainText('A deploy made by hand is not read.')
})

test('a done-twice insight says its share, and Why lists the changes it counted', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(1, 2) })
  await expect(insights(page)).toContainText('15% against 6%')
  await expect(insights(page)).not.toContainText('15 % done twice')
  await page.getByRole('button', { name: 'Why', exact: true }).click()
  await expect(page.getByTestId('insight-why')).toContainText('A waiting row no longer says the wrong reason')
})

test('a part of the bar keeps the window of 4 weeks, and closes again', async ({ page }) => {
  await serveImpact(page)
  await page.goto('/results/impact?window=28d')
  const you = page.getByTestId('impact-bar').getByRole('link', { name: /You/ }).first()
  await you.click()
  await expect(page).toHaveURL(/part=him/)
  await expect(page).toHaveURL(/window=28d/)
  await expect(page.getByTestId('impact-under')).toContainText('4 weeks')
  await you.click()
  await expect(page.getByTestId('impact-changes')).toHaveCount(0)
})

test('Not useful takes the insight away', async ({ page }) => {
  await open(page, { insights: INSIGHTS.slice(0, 2) })
  await expect(insights(page)).toHaveCount(2)
  await insights(page).first().getByRole('button', { name: 'Not useful' }).click()
  await expect(insights(page)).toHaveCount(1)
  await expect(insights(page)).toContainText('done twice')
})

test('a product opens its pairs', async ({ page }) => {
  await open(page)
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
  await page.goto('/results/impact')
  await expect(sentence(page)).toBeVisible()
  await expect(insights(page)).toHaveCount(3)
  await expect(page.locator('[data-part="twice"]')).toHaveAttribute('data-reading', 'failed', { timeout: 30_000 })
  await expect(page.getByTestId('impact-twice-share')).toHaveCount(0)
})

test('at 390 and 1024 a long act stays inside its column, and Why lists five changes before the rest', async ({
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
    await expect(insights(page)).toContainText('the notes reader beside it')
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

test('at 390 the head, the insights and done twice stand first, the rest one tap below', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await expect(sentence(page)).toBeVisible()
  await expect(insights(page).first()).toBeVisible()
  await expect(page.getByTestId('impact-twice-share')).toBeVisible()
  await expect(page.getByTestId('impact-went')).toHaveCount(0)
  const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())?.y ?? 0
  expect(await top('insight')).toBeLessThan(await top('impact-twice-share'))
  await page.getByRole('button', { name: 'Where the work went, decisions and helpers' }).click()
  await expect(page.getByTestId('impact-went')).toBeVisible()
})
