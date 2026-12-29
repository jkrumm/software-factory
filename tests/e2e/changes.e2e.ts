import { change, changesFixture, limitsFixture, serveBand } from './band-fixture.ts'
import { expect, test } from './fixtures.ts'
import { nowFixture, serveNow } from './now-fixture.ts'
import { openFilter } from './shell-support.ts'
import { TOUCH } from './touch.ts'

/** The band under the clock, the changes as numbers on it, and `/results/changes` (`docs/design/overview.md`). */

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
  // one stretch, one word: the long one where it fits, as under a clock as wide as the page, else the short one
  await expect(band.locator('text', { hasText: /^merge( line)?$/ })).toHaveCount(1)
  // the clock runs a third of its window past the present; the band stops at the present
  const [strip, axis] = await Promise.all([
    band.locator('svg').first().boundingBox(),
    page.getByTestId('overview-changes').boundingBox(),
  ])
  expect((strip?.x ?? 0) + (strip?.width ?? 0)).toBeLessThan((axis?.x ?? 0) + (axis?.width ?? 0) * 0.85)
  await expect(page.getByTestId('overview-held').getByRole('listitem').first()).toContainText(/ h$/)
  await page.goto(`/?stretch=${bucketKey(6)}`)
  const proof = page.getByTestId('stretch-proof')
  await expect(proof.getByRole('link', { name: 'Open this hour' })).toHaveAttribute('href', /\/limits\?at=/)
  // the hour that was corrected: the correction shows, and what the rule had said
  await expect(proof).toContainText('merge line')
  await expect(proof).toContainText('the merge window was held by one stuck land')
  await expect(proof).toContainText("the rule said the mini's processor")
})

test('with no judged hour there is no band', async ({ page }) => {
  await serveNow(page)
  await serveBand(page, {
    limits: (hours) => ({
      ...limitsFixture(hours),
      limits: limitsFixture(hours).limits.map((l) => ({ ...l, judged: false, kind: null, corrected: null })),
    }),
  })
  await page.goto('/')
  await expect(page.getByTestId('overview-hour')).toBeVisible()
  await expect(page.getByTestId('overview-changes')).toBeVisible()
  // the row says what it counts
  await expect(page.getByTestId('overview-changes').getByText('Changes', { exact: true })).toBeVisible()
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

test.describe('on an upright tablet by touch', () => {
  test.use({ viewport: { width: 800, height: 1280 }, ...TOUCH })

  test('no change point lies on its neighbour, drawn or as a target', async ({ page }) => {
    await serveNow(page)
    // hours ago: two neighbourhoods that merge, and single points between them
    await serveBand(page, {
      changes: () => [
        ...[22, 21.6, 21.2, 14, 7, 6.6, 1].map((age, i) => change(i + 1, age)),
        // an order on the line under the numbers, at the time of a number
        change(8, 14, { kind: 'order' }),
      ],
    })
    await page.goto('/')
    const points = page.getByTestId('overview-changes')
    await expect(points.getByTestId('change-group').first()).toBeVisible()
    await expect(points.getByRole('link').first()).toBeVisible()
    // the drawn mark and the 44 px target of every point, single and grouped
    const boxes = await points.locator(':is(a, button) > span:first-child').evaluateAll((marks) =>
      marks.map((mark) => {
        const { x, y, width, height } = mark.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2, size: width }
      }),
    )
    expect(boxes.length).toBeGreaterThan(2)
    for (const [i, one] of boxes.entries()) {
      expect(one.size).toBeLessThanOrEqual(24)
      for (const other of boxes.slice(i + 1))
        expect(Math.max(Math.abs(one.x - other.x), Math.abs(one.y - other.y))).toBeGreaterThanOrEqual(43.5)
    }
    await page.getByTestId('overview-clock').screenshot({ path: test.info().outputPath('change-points.png') })
  })
})

test('the card in the rail takes the same band, an hour under each bar', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/work')
  const line = page.getByTestId('factory-card').locator('[data-slot="card-band"]')
  await expect(line.locator('span')).toHaveCount(24)
  await expect(line.locator('span[data-state="merge"]').first()).toBeVisible()
  // the hue is named in words under the band
  const causes = page.getByTestId('factory-card').getByRole('list', { name: 'What limited each hour' })
  await expect(causes.getByRole('listitem').filter({ hasText: 'merge' })).toBeVisible()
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
  const point = page.getByTestId('overview-changes').getByRole('link', { name: /queue next: Issue 42/ })
  await point.hover()
  await expect(page.getByRole('tooltip').filter({ hasText: 'queue next: Issue 42' })).toBeVisible()
  await point.click()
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
  await page.goto('/results/changes')
  await page.getByRole('link', { name: /change 1 to the window/ }).click()
  await expect(page).toHaveURL(/\/results\/changes\/act-1$/)
  await expect(page.getByTestId('change-detail')).toBeVisible()
})

test('an old reading of the changes offers no Undo and says when it was read', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.route('**/v1/changes?*', (route) =>
    route.fulfill({
      json: { days: 365, readAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), changes: changesFixture() },
    }),
  )
  await page.goto('/results/changes/act-13')
  await expect(page.getByTestId('change-detail')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0)
  // past midnight a reading two hours old carries its day
  await expect(page.getByText(/read .*\d\d:\d\d/).first()).toBeVisible()
})

test('a cold link to a change shows what was changed, the verdict and the figure before and after', async ({
  page,
}) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/results/changes/act-1')
  const detail = page.getByTestId('change-detail')
  await expect(page.getByTestId('page-head')).toContainText('change 1 to the window')
  await expect(page.getByTestId('change-verdict').first()).toHaveText('It worked')
  await expect(detail).toContainText('14 min')
  await expect(detail).toContainText('6 min')
  await expect(page.getByTestId('page-head').getByRole('button', { name: 'Undo' })).toHaveCount(0)
  await page.goto('/results/changes/act-999')
  await expect(page.locator('main')).toContainText('No change act-999')
})

test('the list counts each verdict and filters by it', async ({ page }) => {
  await serveBand(page, {
    changes: () => [
      ...changesFixture().filter((c) => c.kind === 'tuning'),
      change(99, 30, { origin: 'loop', id: null, issue: 'issue_7', verdict: 'worse' }),
    ],
  })
  await page.goto('/results/changes')
  await (await openFilter(page, 'Verdict')).getByRole('combobox', { name: 'Verdict' }).click()
  for (const word of ['It worked', 'No effect', 'Worse', 'Taken back', 'Waiting for proof', 'Never measured'])
    await expect(page.getByRole('option', { name: new RegExp(`^${word}.*\\d`) })).toBeVisible()
  await page.getByRole('option', { name: /^Worse/ }).click()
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
  await expect(page).toHaveURL(/\/results\/changes\/act-/)
})
