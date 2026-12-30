import type { Page } from '@playwright/test'
import type { AtWork } from '@software-factory/contract'
import { expect, suiteNow, test } from './fixtures.ts'
import { flowWorkFixture, movedOn, serveFlow } from './flow-map-fixture.ts'
import { shippedFixture } from './shipped-fixture.ts'
import { networkQuiet } from './network.ts'
import { expectLive } from './shell-support.ts'
import { ship } from './ship.ts'
import { pushAtWork } from './stream-at-work.ts'

/** Flow (`docs/design/flow.md`): the factory as one band that moves when the record does. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const station = (page: Page, id: string) => page.locator(`[data-station="${id}"]`)
const dots = (page: Page) => page.locator('[data-station] [data-square]')
const card = (page: Page, id: string) => page.locator(`[data-standing="${id}"]`)

test('a quiet factory: nothing is at work, every station stands', async ({ page }) => {
  await serveFlow(page, { quiet: true })
  await page.goto('/work/flow')
  await expect(page.locator('[data-station]')).toHaveCount(6)
  await expect(dots(page)).toHaveCount(0)
})

test('a day with work: the counts are the Overview’s and every one opens its list', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await expect(page.getByTestId('flow-queue')).toContainText('212')
  await expect(page.getByTestId('flow-live')).toContainText('216')
  await expect(station(page, 'building')).toContainText('11')
  await expect(page.getByRole('navigation', { name: 'Work' }).getByRole('link').nth(1)).toHaveText('Flow')

  await page.locator('[data-source="plans"]').click()
  await expect(page).toHaveURL(/\/work\/flow\?list=plans/)
  await expect(page.getByTestId('flow-list').getByRole('listitem')).toHaveCount(12)
  await page.goBack()
  await expect(page.getByTestId('flow-list')).toHaveCount(0)
  await page.locator('[data-back="red_landings"]').click()
  await expect(page.getByRole('dialog')).toContainText('Landings refused by their tests')
})

test('what just moved stands below, and a row opens its change', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await expect(page.getByTestId('flow-moved')).toContainText('Change 911')
  await page.getByTestId('flow-moved').getByText('Change 911').click()
  await expect(page).toHaveURL(/peek=issues%2F911|peek=issues\/911/)
})

test('the lists and the standing agents of the seeded world answer', async ({ page }) => {
  await page.goto('/work/flow?list=all')
  await expect(page.getByTestId('flow-list')).toContainText('within the last 24 hours')
  await page.goto('/work/flow?agent=queue-manager')
  await expect(page.getByTestId('flow-agent')).toContainText('stale waits 28 to 3')
  await expect(page.getByTestId('flow-agent')).toContainText('Its charter')
  await page.goto('/work/flow?agent=hygiene')
  await expect(page.getByTestId('flow-agent')).toContainText('It has no charter')
})

test('40 agents: a dot each, and one opens its change', async ({ page }) => {
  await serveFlow(page, { crowd: true })
  await page.goto('/work/flow')
  await expect(page.locator('[data-station]:not([data-station="proving"]) [data-square]')).toHaveCount(40)
  await expect(dots(page).first()).toHaveAttribute('href', /^\/issues\/\d+$/)
})

test('a standing agent says why it is paused, and a press opens its panel', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  const paused = card(page, 'basalt-maintainer')
  await expect(paused).toHaveAttribute('data-state', 'paused')
  await expect(paused).toContainText('Weekly budget spent')
  await card(page, 'queue-manager').click()
  await expect(page).toHaveURL(/agent=queue-manager/)
  await expect(page.getByTestId('flow-agent')).toContainText('Its last shifts')
  await expect(page.getByTestId('flow-agent')).toContainText('Its charter')
})

test('an old reading is grey with its time', async ({ page }) => {
  const now = Date.now() - 2 * 3_600_000
  await serveFlow(page, { now })
  await page.goto('/work/flow')
  await expect(page.locator('[data-part="flow"]')).toHaveAttribute('data-reading', 'old')
  await expect(page.locator('[data-part="flow"]')).toContainText(/read .*\d{1,2}:\d\d/)
})

/** The page with a change at going live, and what makes the record say it moved on. */
async function withMover(page: Page) {
  const first = flowWorkFixture()
  const issue = first.agents.find((agent) => agent.station === 'going_live')?.issue ?? ''
  let work: AtWork = first
  await serveFlow(page, {}, () => ({ ...work, at: new Date().toISOString() }))
  await page.goto('/work/flow')
  await expectLive(page)
  await expect(station(page, 'going_live').locator(`[data-square="${issue}"]`)).toBeVisible()
  await networkQuiet(page)
  // kept by the page: a square is seen moving for a moment only
  await page.evaluate(`window.__moved = []; new MutationObserver((all) => {
    for (const one of all) if (one.target.dataset.moving) window.__moved.push(one.target.dataset.square + ' from ' + one.target.dataset.moving)
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-moving'] })`)
  return {
    issue,
    // the stream says where the agents stand, and any change on it reads the page's other answers again
    move: async (next: (work: AtWork) => AtWork) => {
      work = next(work)
      await pushAtWork(page, { ...work, at: new Date().toISOString() })
      await ship()
    },
    moved: () => page.evaluate<string[]>('window.__moved'),
  }
}

test('a change that ships while the page is open moves to proving within 5 seconds', async ({ page }) => {
  const { issue, move, moved } = await withMover(page)
  await move((work) => movedOn(work, issue, 'live'))
  await expect(station(page, 'proving').locator(`[data-square="${issue}"]`)).toBeVisible({ timeout: 5_000 })
  expect(await moved()).toEqual([`${issue} from going_live`])
  // it arrives and stands
  await expect(page.locator('[data-moving]')).toHaveCount(0)
})

test('at most ten marks move at once', async ({ page }) => {
  const { move, moved } = await withMover(page)
  await move((work) => ({
    ...work,
    agents: work.agents.map((agent) => ({
      ...agent,
      station: agent.station === 'building' ? 'checking' : agent.station,
    })),
  }))
  await expect(station(page, 'building').locator('[data-square]')).toHaveCount(0)
  expect(await moved()).toHaveLength(10)
})

test.describe('reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })
  test('nothing moves', async ({ page }) => {
    const { issue, move, moved } = await withMover(page)
    await move((work) => movedOn(work, issue, 'live'))
    await expect(station(page, 'proving').locator(`[data-square="${issue}"]`)).toBeVisible()
    expect(await moved()).toEqual([])
  })
})

test('a hidden tab asks nothing, and is right again when it is back', async ({ page }) => {
  const { issue, move } = await withMover(page)
  const show = (state: 'hidden' | 'visible') =>
    page.evaluate(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${state}' });
      document.dispatchEvent(new Event('visibilitychange'))`)
  await show('hidden')
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await move((work) => movedOn(work, issue, 'live'))
  await page.waitForTimeout(6_000)
  expect(asked.filter((path) => path.startsWith('/v1/flow-map') || path === '/v1/at-work')).toEqual([])
  await show('visible')
  await expect(station(page, 'proving').locator(`[data-square="${issue}"]`)).toBeVisible()
})

test('a right click on a dot gives the acts of its change', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await dots(page).first().click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
})

test('each ribbon of what shipped ends at its name, also with few groups', async ({ page }) => {
  await serveFlow(page)
  await page.route('**/v1/shipped*', (route) => {
    const none = { others: 0, him: 2, library: 0, notSaid: 0, agents: 1, nobody: 0 }
    const shipped = shippedFixture(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: { ...shipped, total: 3, otherWork: 0, counts: none, lines: [] } })
  })
  await page.goto('/work/flow')
  const live = page.getByTestId('flow-live')
  await expect(live.locator('[data-out]')).toHaveCount(2)
  const names = await live.locator('ul').boundingBox()
  const ribbons = await live.locator('svg').boundingBox()
  expect(names?.y).toBeCloseTo(ribbons?.y ?? 0, 0)
  // no ribbon leaves the fan upwards, however large its group
  for (const path of await live.locator('svg path').all())
    expect((await path.boundingBox())?.y).toBeGreaterThanOrEqual((ribbons?.y ?? 0) - 0.5)
})

test('a failed read of who sees what shipped leaves the picture and says so', async ({ page }) => {
  await serveFlow(page)
  await page.route('**/v1/shipped*', (route) => route.fulfill({ status: 500, json: {} }))
  await page.goto('/work/flow')
  await expect(page.getByTestId('flow-live')).toContainText('who sees it: not read')
  await expect(page.getByTestId('flow-queue')).toBeVisible()
})

test('the head is the Overview’s sentence, word for word', async ({ page }) => {
  // both loads read the same instant: the head moves with the hour buckets the clock has turned through
  await serveFlow(page, { now: suiteNow() })
  const head = page.getByTestId('overview-sentence').getByRole('heading', { level: 2 })
  await page.goto('/')
  // until the read lands the head says the page's name
  await expect(head).not.toHaveText('Overview')
  const words = await head.innerText()
  await page.goto('/work/flow')
  await expect(head).toHaveText(words)
})

test('the way back has a row of its own under the names, at a desk and on a tablet', async ({ page }) => {
  for (const [width, height] of [
    [1800, 1200],
    [800, 1100],
  ] as const) {
    await page.setViewportSize({ width, height })
    await serveFlow(page)
    await page.goto('/work/flow')
    const names = page.locator('[data-station] a[href*="issues/"]:not([data-square])')
    await expect(names.first()).toBeVisible()
    const refused = page.locator('[data-back="red_landings"]')
    await expect(refused).toBeVisible()
    const box = await refused.boundingBox()
    expect(box).not.toBeNull()
    for (const name of await names.all()) {
      const own = await name.boundingBox()
      expect((own?.y ?? Number.MAX_SAFE_INTEGER) + (own?.height ?? 0)).toBeLessThanOrEqual(box?.y ?? 0)
    }
    await expect(station(page, 'building')).toContainText('usually')
    await expect(page.locator('main')).not.toContainText('9 in 10')
  }
})

test('the arrow keys walk the dots', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await dots(page).first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(dots(page).nth(1)).toBeFocused()
})

test.describe('by touch on a tablet', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true })

  test('a count keeps the space before its words', async ({ page }) => {
    await serveFlow(page)
    await page.goto('/work/flow')
    await expect(page.locator('[data-testid="flow-back"] a').first()).toHaveText(/\d faults? filed/, {
      useInnerText: true,
    })
  })

  test('a tap on the refused landings opens their list, not the station under them', async ({ page }) => {
    await serveFlow(page)
    await page.goto('/work/flow')
    await page.locator('[data-back="red_landings"]').tap()
    await expect(page).toHaveURL(/list=red_landings/)
  })
})

test.describe('by touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('the picture runs from top to bottom and a tap on a source opens its list', async ({ page }) => {
    await serveFlow(page, { jam: true })
    await page.goto('/work/flow')
    const box = async (id: string) => (await page.getByTestId(id).boundingBox()) ?? { y: -1 }
    await expect(station(page, 'landing')).toBeVisible()
    expect((await box('flow-queue')).y).toBeLessThan((await box('flow-live')).y)
    await page.locator('[data-source="plans"]').tap()
    await expect(page).toHaveURL(/list=plans/)
  })
})
