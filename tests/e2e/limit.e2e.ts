import { limitNowWords } from '@software-factory/contract'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { bottleneckFixture, cureFixture, serveLimit } from './limit-fixture.ts'

/** The room behind the limit (plan row overview/ov-limit-room). */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const part = (page: Page, name: string) => page.locator(`[data-part="${name}"]`)
const main = (page: Page) => page.getByRole('main')
/** The panel of the limit of this minute. */
const panel = (page: Page) => page.getByTestId('limit-panel')
const title = (page: Page) => part(page, 'head').getByRole('heading', { level: 2 })
const NOW = '/limits?at=now'

const KINDS = [
  ['processor', 'Cores by kind of work'],
  ['memory', 'Memory by kind of work'],
  ['merge', 'Three changes, a sketch'],
  ['places', 'In line for one'],
  ['ci', '39 of 40 jobs at once'],
  ['accounts', 'Subscriptions'],
  ['ramp', 'Issues waiting for room'],
] as const

// one test per kind: a slow host runs seven page loads past one test's time
for (const [kind, words] of KINDS)
  test(`${kind} has its form, the rest has its figures and the page its hours`, async ({ page }) => {
    await serveLimit(page, () => bottleneckFixture(kind))
    await page.goto('/limits')
    await expect(title(page)).toHaveText(/^Held back by /)
    await expect(part(page, 'held')).toContainText(/ \d+ h/)
    await expect(part(page, 'cure')).toContainText('Against it')
    await expect(main(page).getByRole('link', { name: 'Tried before' })).toHaveAttribute('href', /open=changes/)
    await page.goto(NOW)
    await expect(part(page, 'uses')).toContainText(words)
    await expect(part(page, 'rest')).toContainText('held nothing')
  })

test('3 days shows the hours of all three', async ({ page }) => {
  await serveLimit(page, () => bottleneckFixture('merge'))
  await page.goto('/limits')
  await expect(part(page, 'held')).not.toContainText('36 h')
  await page.getByRole('button', { name: '3 days' }).click()
  await expect(part(page, 'held')).toContainText(' h')
})

test('one core is said in the singular', async ({ page }) => {
  await serveLimit(page, () =>
    bottleneckFixture('processor', {
      uses: { form: 'classes', unit: 'cores', total: 1, rows: [{ name: 'Agents', value: 1 }] },
    }),
  )
  await page.goto(NOW)
  await expect(part(page, 'uses')).toContainText('1 core')
  await expect(part(page, 'uses')).not.toContainText('1 cores')
})

test('one place is said in the singular in the head', async ({ page }) => {
  await serveLimit(page, () =>
    bottleneckFixture('places', {
      words: limitNowWords('places', { product: 'Argo', count: { places: 1, ruled: true } }),
      uses: { form: 'places', places: 1, ruled: 1, by: 'your project file', override: null, waiting: 22, max: 64 },
    }),
  )
  await page.goto('/limits')
  await expect(title(page)).toHaveText('Held back by your rule: 1 agent at once in Argo')
})

test('only a repair that still waits can be built next', async ({ page }) => {
  await serveLimit(page, () => bottleneckFixture('merge'))
  await page.goto(NOW)
  const tried = part(page, 'repairs')
  await expect(tried.getByText('A shorter check before the merge window')).toBeVisible()
  await expect(tried.getByText('Being built')).toBeVisible()
  await expect(tried.getByRole('button', { name: 'Build it next' })).toHaveCount(1)
})

test('an old hour says what it held and both words of a correction', async ({ page }) => {
  await serveLimit(page, () =>
    bottleneckFixture('memory', {
      hour: '2026-12-20T03:00:00.000Z',
      corrected: {
        from: "the mini's processor",
        to: "the mini's memory",
        why: 'swap was full',
        by: 'owner',
        at: '2026-12-20T09:00:00.000Z',
      },
    }),
  )
  await page.goto('/limits?at=2026-12-20T03')
  await expect(panel(page)).toContainText('Was held back by host memory')
  await expect(part(page, 'proof')).toContainText("The rule said the mini's processor. Owner corrected it to")
})

test('an hour nobody judged is not known, and offers nothing', async ({ page }) => {
  await serveLimit(page, () => bottleneckFixture('unknown', { hour: '2026-12-20T03:00:00.000Z' }))
  await page.goto('/limits?at=2026-12-20T03')
  await expect(panel(page)).toContainText('Not known')
  await expect(part(page, 'uses')).toHaveText('Nothing uses it.')
  await expect(panel(page).locator('[data-act]')).toHaveCount(0)
})

test('a limit without a cure says so', async ({ page }) => {
  await serveLimit(page, () => bottleneckFixture('ci', { cure: 'none', others: [] }))
  await page.goto('/limits')
  await expect(part(page, 'cure')).toContainText('No repair is written yet; the throughput agent is on it.')
})

for (const [button, on, after] of [
  ['Yes, lend', true, 'Lending is on for Argo'],
  ['No, keep off', false, 'you said no on'],
] as const) {
  test(`the question about lending answered ${button}`, async ({ page }) => {
    let answered = false
    let body: unknown = null
    const before = bottleneckFixture('places').lend
    await serveLimit(page, () =>
      bottleneckFixture('places', {
        lend: before && (answered ? { ...before, on, ask: false, since: new Date().toISOString(), by: 'you' } : before),
      }),
    )
    await page.route('**/v1/queue/lend', (route) => {
      body = route.request().postDataJSON()
      answered = true
      return route.fulfill({ json: { on, project: 'argo', by: 'owner', why: null, at: new Date().toISOString() } })
    })
    await page.goto(NOW)
    const lend = page.getByTestId('limit-lend')
    await expect(lend).toContainText('Lend places when nobody else could start?')
    await expect(lend).toContainText('22 changes waited')
    await expect(lend).toContainText('ending is on for Shutterflow')
    await lend.getByRole('button', { name: button, exact: true }).click()
    await expect(lend).toContainText(after)
    await expect(lend).not.toContainText('Lend places when nobody else could start?')
    expect(body).toEqual({ on, project: 'argo' })
  })
}

test('3 places until 08:00 is set and taken back', async ({ page }) => {
  let override: { places: number; until: string } | null = null
  await serveLimit(page, () =>
    bottleneckFixture('places', {
      uses: { form: 'places', places: 2, ruled: 2, by: 'your project file', override, waiting: 22, max: 64 },
    }),
  )
  await page.route('**/v1/queue/places/argo', (route) => {
    override = route.request().method() === 'PUT' ? { places: 3, until: route.request().postDataJSON().until } : null
    return route.fulfill({ json: { project: 'argo', override: null, stored: true, notice: null } })
  })
  await page.goto(NOW)
  await panel(page).getByRole('button', { name: '3 places until 08:00' }).click()
  await expect(part(page, 'uses')).toContainText('3 places until 08:00')
  await part(page, 'uses').getByRole('button', { name: 'Undo' }).click()
  await expect(panel(page).getByRole('button', { name: '3 places until 08:00' })).toBeVisible()
})

test('a stretch of the strip opens the panel of that hour', async ({ page }) => {
  await serveLimit(page, () => bottleneckFixture('merge'))
  await page.goto('/limits')
  const strip = part(page, 'held').getByRole('img', { name: /limit of each hour/ })
  await strip.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=\d{4}-/)
  await expect(panel(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await strip.focus()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=now/)
})

test('the cure on the page is taken back with Undo and offers Build it next', async ({ page }) => {
  let undone = false
  await serveLimit(page, () =>
    bottleneckFixture('merge', {
      cure: cureFixture(undone ? { state: 'waiting', since: null, auto: false, undone: true } : {}),
    }),
  )
  await page.route('**/v1/queue/next/*', (route) => {
    undone = true
    return route.fulfill({ json: { entry: null, stored: true, notice: null } })
  })
  await page.goto('/limits')
  await part(page, 'cure').getByRole('button', { name: 'Undo' }).click()
  await expect(part(page, 'cure').getByRole('button', { name: 'Build it next' })).toBeVisible()
})
