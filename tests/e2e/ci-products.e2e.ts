import { CiProductsModel } from '@software-factory/contract'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { bottleneckFixture, serveLimit } from './limit-fixture.ts'

/** CI by product on Limits (plan row dense/dn-ci-products). */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const row = (repo: string, median: number | null, usual: number | null, job: string | null, red = 0) => ({
  repo,
  greenRuns: median === null ? 0 : 6,
  medianMinutes: median,
  usualMinutes: usual,
  changeMinutes: median === null || usual === null ? null : Math.round((median - usual) * 10) / 10,
  runs: 14,
  red,
  minutesPerShipped: median === null ? null : Math.round(median * 3),
  slowestJob: job === null || median === null ? null : { name: job, minutes: Math.round(median * 0.6 * 10) / 10 },
})

const jobs = [
  ['pages', 0.4],
  ['e2e (2)', 6.4],
  ['unit (1)', 3.9],
  ['scenarios', 3.1],
  ['static', 2.2],
  ['build', 1.4],
  ['guard', 0.6],
] as const

function answer(asked: string | null) {
  return CiProductsModel.parse({
    from: new Date(Date.now() - 86_400_000).toISOString(),
    to: new Date().toISOString(),
    named: 'software-factory',
    rows: [
      row('software-factory', 11, 8, 'e2e (2)', 2),
      row('basalt-ui', 6.2, 6, 'visual'),
      row('free-planning-poker', 4, 4.5, 'e2e'),
      row('private', 7, null, null),
      row('dotfiles', null, null, null),
    ],
    detail:
      asked === null
        ? null
        : {
            repo: asked,
            jobs: jobs.map(([name, median]) => ({
              name,
              runs: 30,
              medianMinutes: median,
              // a job of one day draws no bar
              days:
                name === 'pages'
                  ? [null, null, null, null, null, null, median]
                  : [median, median, null, median * 1.1, median, median * 1.3, median * 1.2],
            })),
            steps: [
              {
                step: 'software-factory unit',
                machines: [
                  { host: 'mini', medianMinutes: 2.1, runs: 40 },
                  { host: 'vps', medianMinutes: 5.3, runs: 22 },
                ],
              },
              { step: 'software-factory scenarios', machines: [{ host: 'mini', medianMinutes: 4.2, runs: 12 }] },
            ],
          },
  })
}

async function serve(page: Page) {
  await serveLimit(page, () => bottleneckFixture('merge'))
  await page.route('**/v1/ci-products*', (route) =>
    route.fulfill({ json: answer(new URL(route.request().url()).searchParams.get('repo')) }),
  )
}

const SIZES = [
  ['desk', 1800, 1200],
  ['phone', 390, 844],
] as const

for (const [size, width, height] of SIZES)
  for (const scheme of ['light', 'dark'] as const)
    test(`from Limits the slowest job of a product is two clicks away (${size}, ${scheme})`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: scheme })
      await serve(page)
      await page.goto('/limits')
      const line = page.getByRole('button', { name: 'CI: software-factory 11 min, usually 8' })
      await line.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `tests/e2e/out/look/ci-line-${size}-${scheme}.png`, animations: 'disabled' })
      await line.click()
      const panel = page.getByTestId('ci-panel')
      await expect(panel).toContainText('e2e (2)')
      await expect(panel).toContainText('Work repos')
      await expect(panel).not.toContainText('dotfiles')
      await panel.getByRole('button', { name: '1 without a green run today' }).click()
      await expect(panel).toContainText('dotfiles')
      await page.screenshot({ path: `tests/e2e/out/look/ci-table-${size}-${scheme}.png`, animations: 'disabled' })
      await panel.getByText('software-factory', { exact: true }).click()
      await expect(panel).toContainText('e2e (2)')
      await expect(panel).toContainText('software-factory unit')
      await expect(panel).toContainText('5.3 min')
      await page.screenshot({ path: `tests/e2e/out/look/ci-product-${size}-${scheme}.png`, animations: 'disabled' })
      await panel.getByRole('button', { name: 'All products' }).click()
      await expect(panel).toContainText('basalt-ui')
    })
