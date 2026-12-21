import type { Page } from '@playwright/test'
import { PulseModel } from '@software-factory/contract'
import { planNext, runwayRows, runwayWords } from '../../apps/console/src/lib/runway.ts'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { manyPlansOf, routePlans } from './roadmap-fixture.ts'
import { api } from './seed.ts'

/**
 * The Pulse against the seeded server: its regions in the three window classes. The files run in order (`artifact`,
 * `flow`, `needs-you`, ...): the live test adds Issues, and the others read the counts from the API at the moment they run.
 */
const STATES = ['settling', 'queued', 'working', 'waiting', 'watching'] as const

interface Flow {
  states: Record<(typeof STATES)[number], { issues: { title: string }[] }>
  closedRecently: { title: string }[]
}

const LISTS = ['pulse-strip', 'pulse-activity', 'pulse-runway', 'pulse-waits'] as const

/** The blocks the Pulse no longer draws: the Products board, Done, the Engine card, To plan, the week grid and the old ones. */
const REMOVED = [
  'pulse-board',
  'pulse-done',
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

test('the strip says the runway, shipped in 24 h and what is not started, from the pulse read', async ({ page }) => {
  await routePlans(page)
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/pulse'))
  await page.goto('/')
  const { runway } = PulseModel.parse(await (await read).json())
  const strip = page.getByTestId('pulse-strip')
  await expect(strip).toContainText(runwayWords(runway.all))
  await expect(strip).toContainText(String(runway.shipped24h))
  await expect(strip).toContainText(String(runway.all.ready + runway.all.blocked))
  // the act it asks for stands above it while the work lasts under a day
  await expect(page.getByTestId('pulse-plan-more')).toHaveCount(planNext(runway.all) ? 1 : 0)
})

test('at the desk the activity chart and the plans stand left of the runway and Needs you', async ({ page }) => {
  await routePlans(page)
  await page.goto('/')
  // the roadmap's read settles first, so no block moves under a box that was measured
  await expect(page.getByTestId('building-row').first()).toBeVisible()
  await networkQuiet(page)
  const box = async (id: string) => {
    await expect(page.getByTestId(id)).toBeVisible()
    const found = await page.getByTestId(id).boundingBox()
    if (!found) throw new Error(`${id} has no box`)
    return found
  }
  const main = await box('pulse-main')
  for (const id of ['pulse-runway', 'pulse-waits']) expect((await box(id)).x).toBeGreaterThan(main.x + main.width)
  // the strip spans the page above both columns; the chart stands over the plans, the runway over Needs you
  expect((await box('pulse-strip')).y).toBeLessThan(main.y)
  expect((await box('pulse-activity')).y).toBeLessThan((await box('pulse-building')).y)
  expect((await box('pulse-waits')).y).toBeGreaterThan((await box('pulse-runway')).y)
  for (const id of REMOVED) await expect(page.getByTestId(id)).toHaveCount(0)
})

/** A line of Needs you: his own switches are not on it. */
const isLine = (line: { kind: string }): boolean => !['switch', 'pause'].includes(line.kind)

test('the runway table holds a row per project with work, the shortest first, and its two facts', async ({ page }) => {
  await routePlans(page)
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/pulse'))
  await page.goto('/')
  const model = PulseModel.parse(await (await read).json()).runway
  const { dry, queued } = runwayRows(model)
  expect(queued.length).toBeGreaterThan(0)
  const card = page.getByTestId('pulse-runway')
  const rows = card.locator('tbody tr')
  await expect(rows).toHaveCount(Math.min(queued.length, 7))
  for (const [index, project] of queued.slice(0, 7).entries())
    await expect(rows.nth(index)).toContainText(project.project)
  const lows = queued.map((p) => p.days?.low ?? Infinity)
  expect(lows).toEqual([...lows].sort((a, b) => a - b))
  // what waits for a date is in no row: quartz holds dated rows alone, and the footer counts them
  expect(model.projects.find((p) => p.project === 'quartz')).toMatchObject({ ready: 0, blocked: 0 })
  await expect(card).toContainText('Projects with no work')
  await expect(card).toContainText(String(dry.length))
  const dated = model.later.filter((one) => one.kind === 'date').length
  await expect(card).toContainText('Dated checks')
  await expect(card).toContainText(String(dated))
})

test('the Pulse only reads', async ({ page }) => {
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`)
  })
  await routePlans(page)
  await page.goto('/')
  await expect(page.getByTestId('pulse-strip')).toBeVisible()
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
  await page.goto('/')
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

test("What I'm building lists a line for each plan: name, outcome, built, phase, end date and the plans done lately", async ({
  page,
}) => {
  await routePlans(page)
  // Building is the default: the proving and the paused plans stand back, and one line names them
  await page.goto('/')
  const rows = page.getByTestId('building-row')
  await expect(rows.first()).toBeVisible()
  await expect(rows.filter({ hasText: 'Billing on the new ledger' })).toHaveCount(0)
  await expect(page.getByTestId('building-done')).toContainText('under All')
  await page.getByTestId('pulse-building').getByRole('button', { name: 'All' }).click()
  await expect(page).toHaveURL(/w\.building\.show=all/)
  await expect(rows).toHaveCount(4)
  const launch = rows.filter({ hasText: 'Launch the export' })
  await expect(launch).toContainText('Customers export their data in one click')
  await expect(launch.getByTestId('building-built')).toHaveText('5/8 built')
  await expect(launch).toContainText('Building')
  // the estimate counted from now ends it on a day
  await expect(launch.getByTestId('building-end')).not.toHaveText('No estimate')
  const billing = rows.filter({ hasText: 'Billing on the new ledger' })
  await expect(billing).toContainText('Proving until')
  await expect(billing.getByTestId('building-built')).toHaveText('3/3 built')
  await expect(billing.getByTestId('building-end')).not.toHaveText('No estimate')
  await expect(rows.filter({ hasText: 'Move the queue to the new broker' })).toContainText('Paused by you')
  await expect(page.getByTestId('building-done')).toHaveText('3 plans done in the last 14 days')
  // the name opens the plan; the switch turns the same plans into the time axis
  await launch.getByRole('link', { name: 'Launch the export', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/alpha\/plan$/)
  await page.goto('/?w.building.show=all')
  await page.getByTestId('pulse-building').getByRole('button', { name: 'Timeline' }).click()
  await expect(page).toHaveURL(/w\.building\.view=timeline/)
  await expect(page.getByTestId('roadmap-row')).toHaveCount(4)
  await expect(rows).toHaveCount(0)
})

test('the timeline view draws a row for each plan with an open row: its chunks open, a gate is a diamond, a legend keys the marks', async ({
  page,
}) => {
  await routePlans(page)
  await page.goto('/?w.building.view=timeline&w.building.show=all')
  const rows = page.getByTestId('roadmap-row')
  await expect(rows).toHaveCount(4)
  const launch = rows.filter({ has: page.getByRole('link', { name: 'Launch the export', exact: true }) })
  await expect(launch.getByTestId('roadmap-chunk')).toHaveCount(0)
  await launch.getByRole('button', { name: 'Chunks of Launch the export' }).click()
  await expect(launch.getByTestId('roadmap-chunk')).toHaveCount(2)
  // the badge says the phase, the same word as the Plans view
  await expect(launch).toContainText('Building')
  await expect(rows.nth(1)).toContainText('Proving until')
  await expect(rows.nth(2)).toContainText('Paused by you')
  const billing = rows.nth(1)
  await expect(billing.getByTestId('roadmap-gate')).toBeVisible()
  await expect(billing.getByTestId('roadmap-read')).toBeVisible()
  await expect(billing.getByTestId('roadmap-estimate')).toBeVisible()
  await expect(page.getByTestId('roadmap-legend').getByRole('listitem')).toHaveCount(5)
  // the gate has its row's title and its date in a tooltip
  // the chunks above are still opening: the pointer is put on the gate again until the tooltip shows
  const tip = page
    .locator('[data-slot="tooltip"]')
    .filter({ hasText: 'Switch billing to the ledger: waits on you until' })
  await expect(async () => {
    await billing.getByTestId('roadmap-gate').hover()
    await expect(tip).toBeVisible({ timeout: 1500 })
  }).toPass()
  await launch.getByRole('link', { name: 'Launch the export', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/alpha\/plan$/)
})

test('the roadmap reads the seeded world: a row for each plan of the live read', async ({ page, apiUrl }) => {
  const roadmap = await api<{ entries: { phase: string }[]; folded: { count: number }; doneRecently: number }>(
    apiUrl,
    '/v1/plan-roadmap',
  )
  const open = roadmap.entries.filter((entry) => entry.phase !== 'done')
  // Show Building, the default, lists the plans a lead builds
  const building = open.filter((entry) => entry.phase === 'building')
  // the card made the read itself: a wrong path or a dropped hook would leave it in its loading frame, not in a state of the read
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/plan-roadmap'))
  await page.goto('/')
  expect((await read).ok()).toBe(true)
  const card = page.getByTestId('pulse-building')
  await expect(card).toBeVisible()
  if (open.length === 0 && roadmap.folded.count === 0 && roadmap.doneRecently === 0)
    await expect(card).toContainText('No plan has an open row')
  else await expect(page.getByTestId('building-row')).toHaveCount(building.length)
})

test('with twelve plans the desk still shows the alert, the strip, the chart and the runway on its first screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: manyPlansOf(Date.now()) }))
  await page.goto('/')
  await expect(page.getByTestId('building-row')).toHaveCount(12)
  await networkQuiet(page)
  for (const id of ['pulse-strip', 'pulse-activity', 'pulse-runway'])
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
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
    ids: ['pulse-building', ...LISTS],
    absent: REMOVED,
    viewports: 1,
  },
  {
    width: 1280,
    height: 800,
    ids: ['pulse-building', ...LISTS],
    absent: REMOVED,
    // the right column is higher than a screen of 800
    viewports: 1.8,
  },
  {
    width: 1180,
    height: 820,
    ids: ['pulse-building', ...LISTS],
    absent: REMOVED,
    // one column: the strip, Needs you, the chart, the plans and the runway
    viewports: 2.4,
  },
  {
    width: 390,
    height: 844,
    ids: ['pulse-building', ...LISTS],
    absent: REMOVED,
  },
] as const) {
  test.describe(`the Pulse at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } })

    test('shows the regions of its window class, and nothing scrolls sideways', async ({ page }) => {
      await routePlans(page)
      await page.goto('/')
      await expect(page.getByTestId('pulse-strip')).toBeVisible()
      for (const id of ids) await expect(page.getByTestId(id)).toBeVisible()
      for (const id of absent) await expect(page.getByTestId(id)).toHaveCount(0)
      await expect(page.getByTestId('building-row').first()).toBeVisible()
      await networkQuiet(page)
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
      if (viewports) expect(await pageHeight(page)).toBeLessThanOrEqual(height * viewports)
    })

    test('the timeline draws its time axis only where there is room for one', async ({ page }) => {
      await routePlans(page)
      await page.goto('/?w.building.view=timeline')
      await expect(page.getByTestId('roadmap-row').first()).toBeVisible()
      const track = page.getByTestId('roadmap-track').first()
      if (width < 840) await expect(track).toBeHidden()
      else await expect(track).toBeVisible()
    })
  })
}

/** The window's height less the scroller's own, plus all it holds: the height the document would have. */
const pageHeight = (page: Page): Promise<number> =>
  page.evaluate<number>(`(() => {
    let scroller = document.querySelector('[data-testid="pulse-strip"]')
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    return scroller ? window.innerHeight - scroller.clientHeight + scroller.scrollHeight : 0
  })()`)

test.describe('content as long as the live data', () => {
  const LONG = `Console: phone clipping still live on Improve and every other screen, ${'unbreakable_'.repeat(8)}`
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    test(`the Pulse does not scroll sideways at ${viewport.width}x${viewport.height} with long titles`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      await page.route('**/v1/flow', async (route) => {
        const response = await route.fetch()
        const body = (await response.json()) as Flow
        for (const state of STATES)
          for (const item of body.states[state].issues) {
            item.title = LONG
          }
        for (const item of body.closedRecently) item.title = LONG
        await route.fulfill({ response, json: body })
      })
      await page.goto('/')
      await expect(page.getByTestId('pulse-strip')).toBeVisible()
      await networkQuiet(page)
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
  const month = await api<{ buckets: unknown[] }>(apiUrl, '/v1/flow/trend?window=30d&bucket=3h')
  expect(month.buckets).toHaveLength(240)
})

test('the page bar links to the Where we stand view once it is filed', async ({ page, apiUrl }) => {
  // by its id: Reading lists the unread view under the same title
  const action = page.locator('[data-action-id="where-we-stand"]')
  const listed = page.waitForResponse((response) => response.url().includes('/v1/artifacts?'))
  await page.goto('/')
  await listed
  await networkQuiet(page)
  await expect(page.getByTestId('pulse-strip')).toBeVisible()
  await expect(action).toHaveCount(0)

  const spec = { version: 1, title: 'Where we stand', blocks: [{ block: 'Headline', text: 'Where we stand, a test' }] }
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title: 'Where we stand',
    contentFormat: 'view',
    content: JSON.stringify(spec),
    key: 'where-we-stand-e2e',
  })
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1800, height: 1200 },
  ]) {
    await page.setViewportSize(viewport)
    await page.reload()
    await expect(action).toHaveAccessibleName('Where we stand')
    await expect(action).toBeInViewport()
  }
  // the Console opens a plain click on an artifact's address in the panel over the page it was on
  await expect(action).toHaveAttribute('href', `/artifacts/${made.artifact.id}`)
  await action.click()
  await expect(page).toHaveURL(new RegExp(made.artifact.id))
})
