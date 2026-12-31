import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { EndedRow } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'

/**
 * Work's tab Ended: every day an agent ended stands as a closed head, and only an open day reads its rows. The reads are
 * fixtures: the seeded world has no thirty days of ended agents.
 */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const OUT = join(import.meta.dir, 'out', 'look')
const DAY_MS = 86_400_000

const key = (at: Date): string => new Intl.DateTimeFormat('en-CA').format(at)

function row(number: number, title: string, at: Date): EndedRow {
  return {
    issue: `issue_${number}`,
    number,
    title,
    short: title,
    product: 'platform',
    from: 'app/tidy-up',
    workedMs: 1_800_000,
    endedAt: at.toISOString(),
    outcome: 'shipped',
    reason: null,
  }
}

async function serve(page: Page): Promise<string[]> {
  const now = new Date()
  const noon = (back: number): Date => new Date(new Date(now.getTime() - back * DAY_MS).setHours(12, 0, 0, 0))
  const days = [
    { day: key(noon(0)), ended: 443, dropped: 0 },
    { day: key(noon(1)), ended: 2, dropped: 1 },
    { day: key(noon(9)), ended: 1, dropped: 0 },
  ]
  const asked: string[] = []
  await page.route('**/v1/ended', (route) => route.fulfill({ json: { at: now.toISOString(), rows: [] } }))
  await page.route('**/v1/ended/days**', async (route) => {
    const search = new URL(route.request().url()).searchParams
    const day = search.get('day')
    if (day) asked.push(day)
    const rows =
      day === days[1]?.day
        ? [row(2, 'Mail saves a draft', noon(1)), row(3, 'The cache is read once', noon(1))]
        : [row(1, 'The export has a header', noon(0))]
    await route.fulfill({
      json: { at: now.toISOString(), rows, next: null, days, dropped: 1, products: ['platform'] },
    })
  })
  return asked
}

test('every day is a closed head, and opening yesterday reads its agents', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  const asked = await serve(page)
  await page.goto('/work/ended')
  const yesterday = page.getByRole('button', { name: /^Yesterday/ })
  await expect(page.getByRole('button', { name: /^Today 443 agents/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(yesterday).toHaveAccessibleName(/2 agents, 1 dropped/)
  expect(asked).toEqual([])
  await page.screenshot({ path: join(OUT, 'ended-closed.png') })

  await yesterday.click()
  await expect(page.getByRole('link', { name: 'Mail saves a draft' })).toBeVisible()
  await expect(page).toHaveURL(/open=/)
  await expect(page.getByRole('link', { name: 'The export has a header' })).toHaveCount(0)
  await page.screenshot({ path: join(OUT, 'ended-open.png'), animations: 'disabled' })

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('link', { name: 'Mail saves a draft' })).toBeVisible()
  await page.screenshot({ path: join(OUT, 'ended-phone.png'), animations: 'disabled' })
})

test('a search shows what it found without a day to open', async ({ page }) => {
  await serve(page)
  await page.goto('/work/ended?q=header')
  await expect(page.getByRole('link', { name: 'The export has a header' })).toBeVisible()
})
