import { change, changesFixture, limitsFixture, serveBand } from './band-fixture.ts'
import { expect, test } from './fixtures.ts'
import { nowFixture, serveNow } from './now-fixture.ts'
import { networkQuiet } from './network.ts'
import { TOUCH } from './touch.ts'

/** The band under the clock, the changes as numbers on it, and `/results/changes` (`docs/design/overview.md`). */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

test('neighbouring hours are one stretch with its word, and a press on the band opens Results', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/')
  const band = page.getByTestId('overview-band')
  await expect(band.getByText('Held back by', { exact: true })).toBeVisible()
  await expect(band.locator('text', { hasText: /load/ }).first()).toBeVisible()
  // one stretch, one word: the long one where it fits, as under a clock as wide as the page, else the short one
  await expect(band.locator('text', { hasText: /^(waiting to land|landing)(, \d+ h)?$/ })).toHaveCount(1)
  await band.locator('text', { hasText: /load/ }).first().click()
  await expect(page).toHaveURL(/\/results\?.*from=/)
})

test('a stretch of one hour says its cause at 1800, with a part hour at both ends', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  const half = new Date()
  half.setHours(10, 30, 0, 0)
  const now = half.getTime()
  await page.clock.setFixedTime(now)
  await serveNow(page, { now })
  // every cause in turn, so no two neighbouring hours make one stretch
  const kinds = ['quiet', 'idle', 'memory', 'accounts', 'places', 'merge', 'ci', 'processor', 'ramp', 'other'] as const
  await serveBand(page, {
    now,
    limits: (hours) => {
      const view = limitsFixture(hours, now)
      return {
        ...view,
        limits: view.limits.map((l, i) => ({
          ...l,
          judged: true,
          kind: kinds[i % kinds.length],
          corrected: null,
        })),
      }
    },
  })
  await page.goto('/')
  const words = page.getByTestId('overview-band').locator('text')
  await expect(words.first()).toBeVisible()
  const said = await words.allTextContents()
  // the two ends are part hours and may be too narrow; the 23 whole hours between them all say their word
  expect(said.length).toBeGreaterThanOrEqual(23)
  for (const word of ['quiet', 'idle', 'memory', 'agents', 'landing', 'GitHub', 'load', 'starts'])
    expect(said.join(' ')).toContain(word)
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
  await expect(page.getByTestId('overview-changes')).toBeVisible()
  // the row says what it counts
  await expect(page.getByTestId('overview-changes').getByText('Factory changed', { exact: true })).toBeVisible()
  await expect(page.getByTestId('overview-band')).toHaveCount(0)
})

test('twelve changes in a day stand as numbers, neighbours as one with a count', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/')
  const points = page.getByTestId('overview-changes')
  await expect(points.getByTestId('change-group').first()).toBeVisible()
  // nine points at most, a merged one among them
  expect(await points.locator('span[class*="left-"] > *').count()).toBeLessThanOrEqual(9)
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

test('a number opens the panel beside the clock; an order has its Undo there', async ({ page }) => {
  const undone: string[] = []
  await page.route('**/v1/queue/next/*', (route) => {
    undone.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    return route.fulfill({ json: {} })
  })
  await serveNow(page)
  // alone in its hours, so it stands as its own point; among neighbours it is a line of their list
  await serveBand(page, { changes: () => changesFixture().filter((c) => c.kind === 'order') })
  await page.goto('/')
  const point = page.getByTestId('overview-changes').getByRole('link', { name: /queue next: Issue 42/ })
  // the blocks above arrive on their own and would move the mark from under the pointer
  await networkQuiet(page)
  await point.hover()
  await expect(page.getByRole('tooltip').filter({ hasText: 'queue next: Issue 42' })).toBeVisible()
  await point.click()
  await expect(page).toHaveURL(/change=act-13/)
  const panel = page.getByRole('dialog')
  await expect(panel.getByTestId('change-verdict')).toHaveText('Stands')
  await expect(panel).toContainText('no figure')
  await panel.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => undone).toEqual(['DELETE /v1/queue/next/42'])
  await expect(panel.getByRole('link', { name: 'Open its page' })).toBeVisible()
})

test('a row of the list opens the page of its change on a desk', async ({ page }) => {
  await serveNow(page)
  await serveBand(page)
  await page.goto('/results/fast?open=changes')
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
  await page.goto('/results/fast?open=changes')
  const fold = page.getByTestId('fast-fold-changes')
  for (const word of ['It worked', 'No effect', 'Worse', 'Taken back', 'Waiting for proof', 'Never measured'])
    await expect(fold.getByRole('button', { name: new RegExp(`^${word}.*\\d`) })).toBeVisible()
  await fold.getByRole('button', { name: /^Worse/ }).click()
  await expect(page).toHaveURL(/verdict=worse/)
  await expect(fold.getByRole('list', { name: 'Factory changes' }).getByRole('listitem')).toHaveCount(3)
})

test('an order stands or has ended in the list, and no verdict counts it', async ({ page }) => {
  await serveBand(page)
  await page.goto('/results/fast?open=changes')
  const fold = page.getByTestId('fast-fold-changes')
  const rows = fold.getByRole('list', { name: 'Factory changes' }).getByRole('listitem')
  await expect(rows.filter({ hasText: 'queue next: Issue 42' })).toContainText('Stands')
  await expect(rows.filter({ hasText: 'queue places: argo 3' })).toContainText('Ended')
  await expect(fold.getByRole('button', { name: /^All.*12$/ })).toBeVisible()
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
