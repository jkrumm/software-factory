import type { Page } from '@playwright/test'
import type { AtWork } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { flowWorkFixture, movedOn, serveFlow } from './flow-map-fixture.ts'
import { networkQuiet } from './network.ts'
import { expectLive } from './shell-support.ts'
import { ship } from './ship.ts'
import { pushAtWork } from './stream-at-work.ts'

/** The Flow room (`docs/design/flow.md`): the factory as one picture that moves when the record does. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const head = (page: Page) => page.getByTestId('flow-head')
const station = (page: Page, id: string) => page.locator(`[data-station="${id}"]`)
const squares = (page: Page) => page.locator('[data-station] [data-square]')
const card = (page: Page, id: string) => page.locator(`[data-standing="${id}"]`).filter({ visible: true })

test('a quiet factory: nothing is at work, every place keeps its box', async ({ page }) => {
  await serveFlow(page, { quiet: true })
  await page.goto('/work/flow')
  await expect(head(page)).toHaveText('Nothing is at work')
  await expect(page.locator('[data-station]')).toHaveCount(5)
  await expect(squares(page)).toHaveCount(0)
  await expect(page.locator('[data-jam]')).toHaveCount(0)
  await expect(page.getByTestId('flow-came-in')).toHaveText('0')
})

test('a day with work: everything moves, and every count opens the list it counted', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await expect(head(page)).toHaveText('Everything moves')
  await expect(page.getByRole('navigation', { name: 'Work' }).getByRole('link').nth(3)).toHaveText('Flow')
  const href = (name: string | RegExp, within = page.getByTestId('flow-picture')) =>
    within.getByRole('link', { name, exact: true }).first().getAttribute('href')
  expect(await href('147')).toBe('/work/queued')
  expect(await href('11', station(page, 'building'))).toBe('/work/at-work?station=building')
  expect(await href('216')).toBe('/results')
  expect(await href('4', page.getByTestId('flow-queue'))).toBe('/work/at-work')

  await page.locator('[data-source="plans"]').click()
  await expect(page).toHaveURL(/\/work\/flow\?list=plans/)
  await expect(page.getByRole('dialog')).toContainText('Plans')
  await expect(page.getByTestId('flow-list').getByRole('listitem')).toHaveCount(12)
  await expect(page.getByTestId('flow-list')).toContainText('2 of other work')
  await page.goBack()
  await expect(page.getByTestId('flow-list')).toHaveCount(0)
  await page.locator('[data-back="red_landings"]').click()
  await expect(page.getByRole('dialog')).toContainText('Landings refused by their tests')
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

test('60 agents: a square each, and one opens its change', async ({ page }) => {
  await serveFlow(page, { crowd: true })
  await page.goto('/work/flow')
  await expect(squares(page)).toHaveCount(60)
  await expect(squares(page).first()).toHaveAttribute('href', /^\/issues\/\d+$/)
})

test.describe('by touch', () => {
  test.use({ viewport: { width: 800, height: 1280 }, hasTouch: true })

  test('a tap on a square opens the list of its station', async ({ page }) => {
    await serveFlow(page, { jam: true })
    await page.goto('/work/flow')
    const square = station(page, 'landing').locator('[data-square]').first()
    await square.evaluate((element) => element.scrollIntoView({ block: 'center' }))
    const box = await square.boundingBox()
    if (!box) throw new Error('no square at landing')
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page).toHaveURL(/\/work\/at-work\?station=landing/)
  })
})

test('a jam is named in the head and outlined where it stands', async ({ page }) => {
  await serveFlow(page, { jam: true })
  await page.goto('/work/flow')
  await expect(head(page)).toHaveText('9 changes at landing are over their usual 8 minutes, the longest 31 minutes')
  await expect(page.locator('[data-jam]')).toHaveCount(1)
  await expect(station(page, 'landing')).toContainText('It jams here')
})

test('a standing agent stands at its place; a paused one says why and until when; a click opens it', async ({
  page,
}) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  const paused = card(page, 'basalt-maintainer')
  await expect(paused).toHaveAttribute('data-state', 'paused')
  await expect(paused).toContainText('Weekly budget spent')
  await expect(paused).toContainText('until Monday 00:00')
  await expect(page.locator('[data-panel="queue"]').filter({ visible: true })).toContainText('Queue Manager')
  await expect(card(page, 'queue-manager')).toContainText('Awake')
  await page.getByRole('link', { name: 'Queue Manager' }).filter({ visible: true }).click()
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

test('a change that ships while the page is open moves to live within 5 seconds', async ({ page }) => {
  const { issue, move, moved } = await withMover(page)
  await move((work) => movedOn(work, issue, 'live'))
  await expect(page.getByTestId('flow-live').locator(`[data-square="${issue}"]`)).toBeVisible({ timeout: 5_000 })
  expect(await moved()).toEqual([`${issue} from going_live`])
  // it arrives and stands
  await expect(page.locator('[data-moving]')).toHaveCount(0)
})

test('at most ten squares move at once', async ({ page }) => {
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

test('held still, a square changes place without a move', async ({ page }) => {
  const { issue, move, moved } = await withMover(page)
  await page.getByRole('button', { name: 'Hold still' }).click()
  await move((work) => movedOn(work, issue, 'live'))
  await expect(page.getByTestId('flow-live').locator(`[data-square="${issue}"]`)).toBeVisible()
  expect(await moved()).toEqual([])
})

test.describe('reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } })
  test('nothing moves', async ({ page }) => {
    const { issue, move, moved } = await withMover(page)
    await move((work) => movedOn(work, issue, 'live'))
    await expect(page.getByTestId('flow-live').locator(`[data-square="${issue}"]`)).toBeVisible()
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
  await expect(page.getByTestId('flow-live').locator(`[data-square="${issue}"]`)).toBeVisible()
})

test('the arrow keys walk the squares', async ({ page }) => {
  await serveFlow(page)
  await page.goto('/work/flow')
  await squares(page).first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(squares(page).nth(1)).toBeFocused()
})

for (const [width, beside] of [
  [800, true],
  [390, false],
] as const)
  test(`at ${width} the picture runs from top to bottom, the standing agents ${beside ? 'beside' : 'under'} their place`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1280 })
    await serveFlow(page, { jam: true })
    await page.goto('/work/flow')
    const box = async (of: ReturnType<typeof card>) => (await of.boundingBox()) ?? { x: -1, y: -1, width: 0, height: 0 }
    await expect(station(page, 'landing')).toBeVisible()
    const [queue, building, live] = [
      await box(page.getByTestId('flow-queue')),
      await box(station(page, 'building')),
      await box(page.getByTestId('flow-live')),
    ]
    expect(queue.y).toBeLessThan(building.y)
    expect(building.y).toBeLessThan(live.y)
    const manager = await box(card(page, 'queue-manager'))
    if (beside) expect(manager.x).toBeGreaterThan(queue.x + queue.width)
    else expect(manager.y).toBeGreaterThan(queue.y + queue.height)
  })
