import type { Page } from '@playwright/test'
import { type PlanRoadmapModel, PulseModel } from '@software-factory/contract'
import { isBuilding } from '../../apps/console/src/lib/plan-roadmap.ts'
import { lowEndWords, runwayRows } from '../../apps/console/src/lib/runway.ts'
import { expect, test } from './fixtures.ts'
import { fullLeft, routeLeft } from './left-fixture.ts'
import { networkQuiet } from './network.ts'
import { manyPlansOf, roadmapOf, routePlans } from './roadmap-fixture.ts'
import { api } from './seed.ts'

/**
 * The Pulse against the seeded server: its regions in the three window classes. The files run in order (`artifact`,
 * `needs-you`, `pulse`, ...): the live test adds Issues, and the others read the counts from the API at the moment they run.
 */
const LISTS = ['pulse-activity', 'pulse-runway', 'pulse-building', 'pulse-done', 'pulse-waits'] as const

/** The blocks the Pulse no longer draws: the Products board, the Engine card, To plan, the week grid and the old ones. */
const REMOVED = [
  'pulse-board',
  'pulse-strip',
  'pulse-engine',
  'pulse-week',
  'pulse-to-plan',
  'pulse-work',
  'flow-trend',
  'pulse-needs',
  'pulse-head',
  'pulse-counts',
  'pulse-read',
] as const

test("the runway's figures say how long the work lasts, shipped in 24 h and what is up next, from the pulse read", async ({
  page,
}) => {
  await routePlans(page)
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/pulse'))
  await page.goto('/pulse')
  const { runway } = PulseModel.parse(await (await read).json())
  const strip = page.getByTestId('pulse-runway')
  await expect(strip).toContainText(lowEndWords(runway.all))
  await expect(strip).toContainText(String(runway.shipped24h))
  await expect(strip).toContainText(String(runway.all.ready + runway.all.blocked))
  // the alert that asked for a plan is gone: Needs you carries a product that runs dry
  await expect(page.getByTestId('pulse-plan-more')).toHaveCount(0)
})

test('at the desk Activity, Building, Done and Later stand left of the runway and Needs you, with no page action', async ({
  page,
}) => {
  await routePlans(page)
  await page.goto('/pulse')
  // the roadmap's read settles first, so no block moves under a box that was measured
  await expect(page.getByTestId('pulse-building').locator('tbody tr').first()).toBeVisible()
  await networkQuiet(page)
  const box = async (id: string) => {
    await expect(page.getByTestId(id)).toBeVisible()
    const found = await page.getByTestId(id).boundingBox()
    if (!found) throw new Error(`${id} has no box`)
    return found
  }
  const main = await box('pulse-main')
  for (const id of ['pulse-runway', 'pulse-waits']) expect((await box(id)).x).toBeGreaterThan(main.x + main.width)
  // the chart stands over the plans being built, those over the ones done; the runway over Needs you
  expect((await box('pulse-activity')).y).toBeLessThan((await box('pulse-building')).y)
  expect((await box('pulse-building')).y).toBeLessThan((await box('pulse-done')).y)
  expect((await box('pulse-done')).y).toBeLessThan((await box('pulse-later')).y)
  // the initiative's plan leads, the rest follow by product
  const later = page.getByTestId('pulse-later').locator('tbody tr')
  await expect(later).toHaveCount(2)
  await expect(later.nth(0)).toContainText('Audit log')
  await expect(later.nth(0)).toContainText('Trusted by teams')
  await expect(later.nth(0)).toContainText('Jul to Dec 2027')
  await expect(later.nth(1)).toContainText('when the broker is moved')
  expect((await box('pulse-waits')).y).toBeGreaterThan((await box('pulse-runway')).y)
  for (const id of REMOVED) await expect(page.getByTestId(id)).toHaveCount(0)
  await expect(page.locator('[data-action-id="where-we-stand"]')).toHaveCount(0)
})

/** A line of Needs you: his own switches are not on it. */
const isLine = (line: { kind: string }): boolean => !['switch', 'pause'].includes(line.kind)

test('the runway table holds every project with work filed, the soonest dry first, its planned rows, and its two facts', async ({
  page,
}) => {
  await routePlans(page)
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/pulse'))
  await page.goto('/pulse')
  const model = PulseModel.parse(await (await read).json()).runway
  const { dry, queued } = runwayRows(model)
  expect(queued.length).toBeGreaterThan(0)
  const card = page.getByTestId('pulse-runway')
  const rows = card.locator('tbody tr')
  await expect(rows).toHaveCount(queued.length)
  for (const [index, project] of queued.entries()) await expect(rows.nth(index)).toContainText(project.project)
  await expect(card).toContainText('Runs dry in')
  await expect(card).toContainText('Planned')
  const lows = queued.map((p) => p.days?.low ?? Infinity)
  expect(lows).toEqual([...lows].sort((a, b) => a - b))
  // what waits for a date is in no row: quartz holds dated rows alone, and the footer counts them; its planned rows wait in its plan
  expect(model.projects.find((p) => p.project === 'quartz')).toMatchObject({ ready: 0, blocked: 0 })
  await expect(rows.filter({ hasText: 'quartz' })).toHaveCount(0)
  await expect(card).toContainText('Projects with no work')
  await expect(card).toContainText(String(dry.length))
  const dated = model.dated.filter((one) => one.kind === 'date').length
  await expect(card).toContainText('Dated checks')
  await expect(card).toContainText(String(dated))
})

test('with no plan waiting there is no Later block', async ({ page }) => {
  await page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: { ...roadmapOf(Date.now()), later: [] } }))
  await page.goto('/pulse')
  await expect(page.getByTestId('pulse-done').locator('tbody tr').first()).toBeVisible()
  await expect(page.getByTestId('pulse-later')).toHaveCount(0)
})

test('the Pulse only reads', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`)
  })
  await routePlans(page)
  await page.goto('/pulse')
  await expect(page.getByTestId('pulse-runway')).toBeVisible()
  await networkQuiet(page)
  expect(writes).toEqual([])
})

test('Needs you shows his lines and opens the right item', async ({ page, apiUrl }) => {
  const { next, counts } = await api<{ next: { kind: string; ref: string }[]; counts: { yours: number } }>(
    apiUrl,
    '/v1/needs',
  )
  const act = next.find((line) => ['errand', 'decision', 'review', 'gate', 'comment'].includes(line.kind))
  await routePlans(page)
  await page.goto('/pulse')
  const waits = page.getByTestId('waits-line')
  await expect(waits).toHaveCount(Math.min(4, next.filter(isLine).length))
  // the lit lines and the "N more" under them add up to Needs you's own count
  const lit = next.filter((line) => ['errand', 'decision', 'review', 'gate', 'comment'].includes(line.kind)).length
  const more = page.getByTestId('pulse-waits').getByRole('link', { name: /more on Needs you/ })
  const rest = counts.yours - Math.min(4, lit)
  if (rest > 0) await expect(more).toHaveText(`${rest} more on Needs you`)
  else await expect(more).toHaveCount(0)
  // no line carries a second line of words: each is one row of its card
  for (const line of await waits.all()) {
    expect((await line.boundingBox())?.height ?? 99).toBeLessThan(44)
  }
  if (act) {
    await waits.locator(`a[href*="item="]`).first().click()
    await expect(page).toHaveURL(/\/needs-you\?.*item=/)
  }
})

test('Building lists the plans a lead builds: name, product, built, in work and the end', async ({ page }) => {
  await routeLeft(page, () => fullLeft('issue_1'))
  await routePlans(page)
  await page.goto('/pulse')
  const card = page.getByTestId('pulse-building')
  const rows = card.locator('tbody tr')
  // the proving plan, the waiting one and the paused one are not built any more
  await expect(rows).toHaveCount(1)
  const launch = rows.filter({ hasText: 'Launch the export' })
  await expect(launch).toContainText('alpha')
  await expect(launch).toContainText('5 of 8 shipped')
  await expect(launch).not.toContainText('No estimate')
  await expect(card).toContainText('Plans paused')
  // the row opens the plan beside the page: what it is for, its rows by where they stand, what lies ahead
  await launch.click()
  const detail = page.getByTestId('plan-detail')
  await expect(detail).toBeVisible()
  await expect(detail).toContainText('Customers export their data in one click')
  await expect(detail).toContainText('5 of 8 shipped')
  await expect(detail).toContainText('Schema')
  await expect(detail.getByRole('link', { name: 'Every row of the plan' })).toHaveAttribute(
    'href',
    '/projects/alpha/plan',
  )
  // what it left so far, the card a finished plan shows too: each document opens in the Console
  await expect(
    detail.getByRole('region', { name: 'What it left' }).getByRole('link', { name: 'Launch the export' }).first(),
  ).toHaveAttribute('href', '/artifacts/artifact_launch_2')
  await page.screenshot({ path: 'tests/e2e/out/screenshots/plan-documents.png', fullPage: true })
})

test('Done lists the plans finished lately, latest first, then the ones built or set for a date by date', async ({
  page,
}) => {
  await routeLeft(page, () => fullLeft('issue_1'))
  await routePlans(page)
  await page.goto('/pulse')
  const card = page.getByTestId('pulse-done')
  const rows = card.locator('tbody tr')
  await expect(rows).toHaveCount(5)
  await expect(rows.nth(0)).toContainText('Search')
  await expect(rows.nth(0)).toContainText('Over')
  await expect(rows.nth(0)).toContainText('12 of 12 shipped')
  await expect(rows.nth(3)).toContainText('Billing on the new ledger')
  await expect(rows.nth(3)).toContainText('Proving')
  await expect(rows.nth(3)).toContainText('until')
  await expect(rows.filter({ hasText: 'A plan whose title' })).toContainText('Waiting')
  await expect(card).toContainText('Finished in 14 days')
  await expect(rows.filter({ hasText: 'Move the queue to the new broker' })).toHaveCount(0)
  // a finished plan opens too, with when it finished and what it shipped
  await rows.nth(0).click()
  const finished = page.getByTestId('plan-detail')
  await expect(finished).toContainText('Issues shipped')
  await expect(finished).toContainText('Verdictmissed')
  await expect(finished).toContainText('Median search time: 2.4 s before, target 1 s, now 0.8 s, met')
  await expect(finished).toContainText('cancelled, the index is rebuilt next quarter')
  await expect(finished).toContainText('Approve the larger search index')
})

test('the roadmap reads the seeded world: a row for each plan of the live read', async ({ page, apiUrl }) => {
  const roadmap = await api<PlanRoadmapModel>(apiUrl, '/v1/plan-roadmap')
  const open = roadmap.entries.filter((entry) => entry.phase !== 'done')
  const building = roadmap.entries.filter(isBuilding)
  // the card made the read itself: a wrong path or a dropped hook would leave it in its loading frame, not in a state of the read
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/plan-roadmap'))
  await page.goto('/pulse')
  expect((await read).ok()).toBe(true)
  const card = page.getByTestId('pulse-building')
  await expect(card).toBeVisible()
  if (building.length === 0) await expect(card).toContainText('No plan is being built')
  else await expect(card.locator('tbody tr')).toHaveCount(building.length)
  expect(open.length).toBeGreaterThanOrEqual(building.length)
})

test('with twelve plans the desk still shows the alert, the chart and the runway on its first screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: manyPlansOf(Date.now()) }))
  await page.goto('/pulse')
  await expect(page.getByTestId('pulse-building').locator('tbody tr')).toHaveCount(12)
  await networkQuiet(page)
  for (const id of ['pulse-activity', 'pulse-runway']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
})

interface Reach {
  scrollWidth: number
  innerWidth: number
  mainScroll: number
  mainClient: number
}

/** How far the page reaches: the document, and the Shell's `main` (the real scroller on this layout). */
const reach = (page: Page): Promise<Reach> =>
  page.evaluate<Reach>(`(() => {
    const main = document.querySelector('main')
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      mainScroll: main ? main.scrollWidth : -1,
      mainClient: main ? main.clientWidth : -2,
    }
  })()`)

/**
 * The three window classes: what each shows, that nothing scrolls sideways and how far the page runs. The page never
 * scrolls the document; the Shell's `main` is the real scroller.
 */
for (const { width, height, ids, absent, viewports } of [
  {
    width: 1800,
    height: 1200,
    ids: LISTS,
    absent: REMOVED,
    viewports: 1.4,
  },
  {
    width: 1280,
    height: 800,
    ids: LISTS,
    absent: REMOVED,
    // the stacked blocks are higher than a screen of 800
    viewports: 3.2,
  },
  {
    width: 1180,
    height: 820,
    ids: LISTS,
    absent: REMOVED,
    // one column: Needs you, the runway, the chart, Building and Done
    viewports: 3.6,
  },
  {
    width: 390,
    height: 844,
    ids: LISTS,
    absent: REMOVED,
  },
] as const) {
  test.describe(`the Pulse at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } })

    test('shows the regions of its window class, and nothing scrolls sideways', async ({ page }) => {
      await routePlans(page)
      await page.goto('/pulse')
      await expect(page.getByTestId('pulse-runway')).toBeVisible()
      for (const id of ids) await expect(page.getByTestId(id)).toBeVisible()
      for (const id of absent) await expect(page.getByTestId(id)).toHaveCount(0)
      await expect(page.getByTestId('pulse-building').locator('tbody tr').first()).toBeVisible()
      await networkQuiet(page)
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
      if (viewports) expect(await pageHeight(page)).toBeLessThanOrEqual(height * viewports)
    })
  })
}

/** The window's height less the scroller's own, plus all it holds: the height the document would have. */
const pageHeight = (page: Page): Promise<number> =>
  page.evaluate<number>(`(() => {
    let scroller = document.querySelector('[data-testid="pulse-runway"]')
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    return scroller ? window.innerHeight - scroller.clientHeight + scroller.scrollHeight : 0
  })()`)

/** A read with every string under one of `keys` replaced by `long`. */
const lengthenedWith = (long: string, value: unknown, keys: string[]): unknown => {
  if (Array.isArray(value)) return value.map((item) => lengthenedWith(long, item, keys))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      keys.includes(key) && typeof inner === 'string' ? long : lengthenedWith(long, inner, keys),
    ]),
  )
}

test.describe('content as long as the live data', () => {
  const LONG = `Console: phone clipping still live on Improve and every other screen, ${'unbreakable_'.repeat(8)}`
  const lengthened = (read: unknown, keys: string[]) => lengthenedWith(LONG, read, keys)
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`the Pulse does not scroll sideways at ${viewport.width}x${viewport.height} with long titles`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      // the reads the Pulse draws; the roadmap is the fixture's (the seeded world has no plan folder), then lengthened too
      for (const read of ['/v1/needs', '/v1/pulse'])
        await page.route(`**${read}`, async (route) => {
          const response = await route.fetch()
          await route.fulfill({ response, json: lengthened(await response.json(), ['title', 'words']) })
        })
      await page.route('**/v1/plan-roadmap', (route) =>
        route.fulfill({ json: lengthened(roadmapOf(Date.now()), ['title', 'name']) }),
      )
      await page.goto('/pulse')
      await expect(page.getByTestId('pulse-runway')).toBeVisible()
      await networkQuiet(page)
      for (const id of ['pulse-building', 'pulse-done', 'pulse-waits']) {
        const titles = page.getByTestId(id).getByText(LONG)
        await expect(titles.first()).toBeVisible()
        // a card clips what it holds, so the page never scrolls for a title: each one must wrap or end in an ellipsis
        const cut = await titles.evaluateAll((elements, card) => {
          const right = document.querySelector(`[data-testid="${card}"]`)?.getBoundingClientRect().right ?? 0
          return elements.filter(
            (element) =>
              element.getBoundingClientRect().right > right + 1 ||
              (element.scrollWidth > element.clientWidth + 1 &&
                element.clientWidth > 0 &&
                getComputedStyle(element).textOverflow !== 'ellipsis'),
          ).length
        }, id)
        expect(cut, `long titles cut off in ${id}`).toBe(0)
      }
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
    })
  }
})

test('7 days by the day is no range of the read; 24 h in 20 minutes and 30 days in 3 hours are', async ({ apiUrl }) => {
  await expect(api(apiUrl, '/v1/flow/trend?window=7d&bucket=day')).rejects.toThrow(/4\d\d/)
  const fine = await api<{ buckets: { shipped: number }[] }>(apiUrl, '/v1/flow/trend?window=24h&bucket=20m')
  expect(fine.buckets).toHaveLength(72)
  // the Pulse reads a week in 3-hour buckets
  expect((await api<{ buckets: unknown[] }>(apiUrl, '/v1/flow/trend?window=7d&bucket=3h')).buckets).toHaveLength(56)
  const month = await api<{ buckets: unknown[] }>(apiUrl, '/v1/flow/trend?window=30d&bucket=3h')
  expect(month.buckets).toHaveLength(240)
})
