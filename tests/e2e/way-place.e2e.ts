import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { serveMachines } from './machines-fixture.ts'
import { githubFixture } from './now-fixture.ts'
import { macbookFixture, servePlaces } from './places-fixture.ts'

// One place of the Machines room: its head, what runs and waits, the mini's checks, the MacBook's switch, GitHub's reads.

/** The MacBook answers the mode it was last set to; the posts are kept. */
async function serveMacbook(page: Page, over: Parameters<typeof macbookFixture>[0] = {}) {
  const posted: string[] = []
  let now = macbookFixture(over)
  await page.route('**/v1/machines/macbook/mode', (route) => {
    if (route.request().method() === 'POST') {
      const { mode } = route.request().postDataJSON() as { mode: 'on' | 'auto' | 'off' }
      posted.push(mode)
      now = macbookFixture({ mode, changed: true, ...(mode === 'off' ? { state: 'off', offered: 0 } : {}) })
    }
    return route.fulfill({ json: now })
  })
  return posted
}

test('the mini says how full it is, what runs, what waits and why, and the repair of a check', async ({ page }) => {
  await servePlaces(page)
  await serveMachines(page)
  await page.goto('/limits/machines')
  await page.getByTestId('place-mini').getByRole('link', { name: 'Mini' }).click()
  await expect(page).toHaveURL(/\/limits\/machines\/mini/)
  await expect(page.getByRole('navigation', { name: 'Limits' }).locator('[aria-current="page"]')).toHaveText('Machines')
  const head = page.getByTestId('page-head')
  await expect(head).toContainText('92 %')
  await expect(head).toContainText(/full for 5 hours of the last 24/i)
  await expect(page.getByText('software-factory').first()).toBeVisible()
  await expect(page.getByText('for memory; 2 of them need something only the mini has')).toBeVisible()
  await expect(page.getByTestId('mini-checks')).toContainText(
    'Repair: Throughput: let the steps leave the mini in argo',
  )
})

test('the MacBook is switched from the page, and Undo sets the mode it was', async ({ page }) => {
  await servePlaces(page)
  const posted = await serveMacbook(page)
  await page.goto('/limits/machines/macbook')
  const panel = page.getByTestId('macbook-switch')
  await expect(panel).toContainText('Automatic decides for now: it offers 4 places.')
  await panel.getByRole('button', { name: 'Off' }).click()
  await expect(panel).toContainText('Switched off until 06:00. It takes no work.')
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(panel).toContainText('Automatic decides for now')
  expect(posted).toEqual(['off', 'auto'])
})

test('a MacBook away says since when and takes no switch', async ({ page }) => {
  await servePlaces(page)
  await serveMacbook(page, {
    reachable: false,
    mode: null,
    state: null,
    offered: null,
    since: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  })
  await page.goto('/limits/machines/macbook')
  const panel = page.getByTestId('macbook-switch')
  await expect(panel).toContainText('Not reachable since')
  await expect(panel.getByRole('button', { name: 'On' })).toBeDisabled()
})

test("GitHub's reads say who used them and when the next hour starts", async ({ page }) => {
  await servePlaces(page)
  await page.route('**/v1/host', async (route) => {
    const answer = await route.fetch()
    await route.fulfill({ json: { ...((await answer.json()) as object), github: githubFixture() } })
  })
  await page.goto('/limits/machines/github-reads')
  const callers = page.getByTestId('github-callers')
  await expect(callers).toContainText('The next hour starts in')
  await expect(callers.getByRole('listitem').first()).toContainText('merge wait')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the head, the switch and what runs stand first, and nothing is wider than the screen', async ({ page }) => {
    await servePlaces(page)
    await serveMacbook(page)
    await page.goto('/limits/machines/macbook')
    await expect(page.getByTestId('macbook-switch')).toBeInViewport()
    await expect(page.getByRole('heading', { name: 'Runs now' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Load, last 24 hours' })).toBeVisible()
    expect(
      await page.evaluate<number>(
        '(() => { const m = document.querySelector("main"); return m.scrollWidth - m.clientWidth })()',
      ),
    ).toBeLessThanOrEqual(0)
  })
})
