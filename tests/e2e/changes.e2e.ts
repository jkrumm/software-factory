import { change, changesFixture, limitsFixture, serveBand } from './band-fixture.ts'
import { expect, test } from './fixtures.ts'
import { nowFixture, serveNow } from './now-fixture.ts'

/** The band under the clock, the changes as numbers on it, and `/changes` (`docs/design/overview.md`). */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const bucketKey = (hoursAgo: number) => {
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000
  return `${new Date(hour - hoursAgo * 3_600_000).toISOString().slice(0, 16)}Z`
}

test('neighbouring hours are one stretch with its word, and a stretch opens its stored proof', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/')
  const band = page.getByTestId('overview-band')
  await expect(band.locator('text', { hasText: 'mini' }).first()).toBeVisible()
  await expect(band.locator('text', { hasText: 'merge line' })).toHaveCount(1)
  await expect(page.getByTestId('overview-held').getByRole('listitem').first()).toContainText(/ h$/)
  await page.goto(`/?stretch=${bucketKey(6)}`)
  const proof = page.getByTestId('stretch-proof')
  // the hour that was corrected: the correction shows, and what the rule had said
  await expect(proof).toContainText('merge line')
  await expect(proof).toContainText('the merge window was held by one stuck land')
  await expect(proof).toContainText("the rule said the mini's processor")
})

test('with no judged hour there is no band', async ({ page }) => {
  await serveNow(page)
  await serveBand(page, {
    limits: (hours) => ({
      hours,
      limits: limitsFixture(hours).limits.map((l) => ({ ...l, judged: false, kind: null, corrected: null })),
    }),
  })
  await page.goto('/')
  await expect(page.getByTestId('overview-hour')).toBeVisible()
  await expect(page.getByTestId('overview-changes')).toBeVisible()
  await expect(page.getByTestId('overview-band')).toHaveCount(0)
})

test('twelve changes in a day stand as numbers, neighbours as one with a count', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/')
  const points = page.getByTestId('overview-changes')
  await expect(points.getByTestId('change-group').first()).toBeVisible()
  // nine numbered points at most, a merged one among them
  expect(await points.locator('span:not([data-order])[class*="left-"] > *').count()).toBeLessThanOrEqual(9)
  await points.getByTestId('change-group').first().click()
  await expect(page.getByRole('dialog').getByRole('link').first()).toBeVisible()
})

test('a number opens the panel beside the clock; an order has its Undo there', async ({ page }) => {
  const undone: string[] = []
  await page.route('**/v1/queue/next/*', (route) => {
    undone.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    return route.fulfill({ json: {} })
  })
  await serveNow(page)
  await serveBand(page)
  await page.goto('/')
  await page
    .getByTestId('overview-changes')
    .getByRole('link', { name: /queue next: Issue 42/ })
    .click()
  await expect(page).toHaveURL(/change=act-13/)
  const panel = page.getByRole('dialog')
  await expect(panel.getByTestId('change-verdict')).toHaveText('Waiting for proof')
  await expect(panel).toContainText('no figure')
  await panel.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => undone).toEqual(['DELETE /v1/queue/next/42'])
  await expect(panel.getByRole('link', { name: 'Open its page' })).toBeVisible()
})

test('a row of the list opens the page of its change on a desk', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/changes')
  await page.getByRole('link', { name: /change 1 to the window/ }).click()
  await expect(page).toHaveURL(/\/changes\/act-1$/)
  await expect(page.getByTestId('change-detail')).toBeVisible()
})

test('a cold link to a change shows what was changed, the verdict and the figure before and after', async ({
  page,
}) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/changes/act-1')
  const detail = page.getByTestId('change-detail')
  await expect(detail).toContainText('change 1 to the window')
  await expect(page.getByTestId('change-verdict').first()).toHaveText('It worked')
  await expect(detail).toContainText('14 min')
  await expect(detail).toContainText('6 min')
  await expect(detail.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await page.goto('/changes/act-999')
  await expect(page.locator('main')).toContainText('No change act-999')
})

test('the list counts each verdict and filters by it', async ({ page }) => {
  await serveBand(page, {
    changes: () => [
      ...changesFixture().filter((c) => c.kind === 'tuning'),
      change(99, 30, { origin: 'loop', id: null, issue: 'issue_7', verdict: 'worse' }),
    ],
  })
  await page.goto('/changes')
  const counts = page.getByTestId('change-counts')
  for (const word of ['It worked', 'No effect', 'Worse', 'Taken back', 'Waiting for proof', 'Never measured'])
    await expect(counts.getByRole('button', { name: new RegExp(`^${word} \\d`) })).toBeVisible()
  await counts.getByRole('button', { name: /^Worse/ }).click()
  await expect(page).toHaveURL(/verdict=worse/)
  await expect(page.getByRole('list', { name: 'Changes' }).getByRole('listitem')).toHaveCount(3)
})

test('on a phone the numbers are a list under the band', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page, nowFixture())
  await serveBand(page)
  await page.goto('/')
  await expect(page.getByRole('list', { name: 'Changed on the machine' })).toBeVisible()
  await expect(page.getByTestId('overview-changes')).toHaveCount(0)
  await page.getByRole('list', { name: 'Changed on the machine' }).getByRole('link').first().click()
  await expect(page).toHaveURL(/\/changes\/act-/)
})
