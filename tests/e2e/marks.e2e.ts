import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import { COMMENTS, type SeededMarks } from './seed-marks.ts'

/**
 * The Marks tab of a project and the kept line of Needs you, over three marks sent through the marks listener and answered
 * through the reply route (seed-marks.ts). The tests run in order and leave no mark kept, so Needs you has no line after.
 */
test.describe.configure({ mode: 'serial' })

const seeded = () => JSON.parse(process.env.E2E_MARKS ?? '{}') as SeededMarks

const reply = (apiUrl: string, id: string, disposition: string, note: string) =>
  api(apiUrl, `/v1/marks/${id}/reply`, { disposition, note, attempt: 1 })

const row = (page: Page, comment: string) => page.getByRole('listitem').filter({ hasText: comment })
const tab = (page: Page) =>
  page.getByRole('navigation', { name: 'Project sections' }).getByRole('link', { name: 'Marks' })

const boxOf = async (page: Page, comment: string, part: 'words' | 'crops' | 'answer') => {
  const mark = row(page, comment)
  const target = {
    words: mark.getByText(comment),
    crops: mark.getByRole('figure').first(),
    answer: mark.getByText('Applied', { exact: true }),
  }[part]
  const box = await target.boundingBox()
  if (!box) throw new Error(`the ${part} of the mark are not on screen`)
  return box
}

test('the tab counts the open marks and a row holds his words, the answer and both crops', async ({ page, apiUrl }) => {
  const { repo, issue, applied, kept, open } = seeded()
  await page.goto(`/projects/${repo}/marks`)
  await expect(tab(page)).toContainText('3')
  await expect(page.getByRole('region', { name: 'Open' }).getByRole('listitem')).toHaveCount(3)

  await reply(apiUrl, applied, 'applied', 'The price is set in the large figure size.')
  await reply(apiUrl, kept, 'deferred', 'for the next sitting')
  await page.reload()

  await expect(tab(page)).toContainText('1')
  for (const group of ['Open', 'Answered', 'Kept for the next sitting']) {
    await expect(page.getByRole('heading', { name: group })).toBeVisible()
  }
  const mark = row(page, COMMENTS.applied)
  await expect(mark.getByText('The price is set in the large figure size.')).toBeVisible()
  await expect(mark.getByText('/p', { exact: true })).toBeVisible()
  await expect(mark.getByText('App › Pricing › PlanCard')).toBeVisible()
  await expect(mark.getByText('1800 × 1200')).toBeVisible()
  await expect(mark.getByRole('link', { name: `Issue #${issue}` })).toHaveAttribute('href', `/issues/${issue}`)
  for (const alt of ['Before: span "9 EUR"', 'After: span "9 EUR"']) {
    const image = mark.getByRole('img', { name: alt })
    await expect(image).toBeVisible()
    await expect(image).toHaveJSProperty('naturalWidth', 360)
  }
  await expect(row(page, COMMENTS.open).getByText('Crop failed: the page did not load')).toBeVisible()
  expect(open).not.toBe(applied)

  // wide: words and answer stand left of the crops
  const [words, crops, answer] = [
    await boxOf(page, COMMENTS.applied, 'words'),
    await boxOf(page, COMMENTS.applied, 'crops'),
    await boxOf(page, COMMENTS.applied, 'answer'),
  ]
  expect(words.x).toBeLessThan(crops.x)
  expect(answer.x).toBeLessThan(crops.x)
  expect(answer.y).toBeGreaterThan(words.y)
})

test('on a phone a row stacks words, crops, answer and the page never scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/projects/${seeded().repo}/marks`)
  await expect(row(page, COMMENTS.applied).getByRole('img').first()).toBeVisible()
  const [words, crops, answer] = [
    await boxOf(page, COMMENTS.applied, 'words'),
    await boxOf(page, COMMENTS.applied, 'crops'),
    await boxOf(page, COMMENTS.applied, 'answer'),
  ]
  expect(crops.y).toBeGreaterThan(words.y)
  expect(answer.y).toBeGreaterThan(crops.y)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('Needs you says how many marks are kept, and nothing once the mark is applied', async ({ page, apiUrl }) => {
  const { repo, kept } = seeded()
  await page.goto('/needs-you')
  const line = page.getByTestId('kept-marks')
  await expect(line).toHaveText('1 mark is kept for the next sitting')
  await line.getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/projects/${repo}/marks$`))

  await reply(apiUrl, kept, 'applied', 'The two plans are compared in one table.')
  await page.goto('/needs-you')
  await expect(page.getByTestId('needs-list')).toBeVisible()
  await expect(line).toHaveCount(0)
})
