import type { Page } from '@playwright/test'
import { PulseModel, runwayHoursWords } from '@software-factory/contract'
import { laterLine, planNext, runwayRows, runwayWords, shippedIn } from '../../apps/console/src/lib/runway.ts'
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

interface Pulse {
  headline: { parts: { text: string; target: 'board' | 'needs' | 'capacity' | null }[] }
}

const LISTS = ['pulse-runway', 'pulse-waits', 'pulse-read'] as const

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
] as const

test('the headline stands under the title, each part a link to what it counts', async ({ page, apiUrl }) => {
  const { headline } = await api<Pulse>(apiUrl, '/v1/pulse')
  await page.goto('/')
  const head = page.getByTestId('pulse-head')
  await expect(head.getByRole('link')).toHaveCount(headline.parts.filter((part) => part.target).length)
})

test('at the desk the roadmap stands left of the lists, which stand beside it', async ({ page }) => {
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
  const roadmap = await box('pulse-main')
  for (const id of LISTS) expect((await box(id)).x).toBeGreaterThan(roadmap.x + roadmap.width)
  // the runway stands on top of the right column, Waits on you above To read
  expect((await box('pulse-waits')).y).toBeGreaterThan((await box('pulse-runway')).y)
  expect((await box('pulse-read')).y).toBeGreaterThan((await box('pulse-waits')).y)
  for (const id of REMOVED) await expect(page.getByTestId(id)).toHaveCount(0)
})

/** A line of Waits on you: his own switches are not on it. */
const isLine = (line: { kind: string }): boolean => !['switch', 'pause'].includes(line.kind)

/** The integer a count of the line says. */
const figure = async (page: Page, id: string): Promise<number> => {
  const text = await page.getByTestId('pulse-counts').locator(`[data-count="${id}"]`).innerText()
  return Number.parseInt(text, 10)
}

test('the runway shows the total and a row per project of the read, the shortest first', async ({ page }) => {
  await routePlans(page)
  // the card draws the runway of the pulse answer, the one the headline was built from: the screen is held to that one
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/pulse'))
  await page.goto('/')
  const pulse = PulseModel.parse(await (await read).json())
  const model = pulse.runway
  if (model.all.hours !== null)
    await expect(page.getByText(`work for ${runwayHoursWords(model.all.hours)}, then idle`)).toBeVisible()
  const card = page.getByTestId('pulse-runway')
  const total = card.getByTestId('runway-total')
  const figure = (id: string) => total.locator(`[data-figure="${id}"] span`).first()
  await expect(figure('runway')).toHaveText(runwayWords(model.all))
  await expect(figure('running')).toHaveText(String(model.all.running))
  // the headline says what shipped in 24 h: the card does not repeat it
  await expect(total.locator('[data-figure="shipped24h"]')).toHaveCount(0)
  await expect(figure('shipped7d')).toHaveText(String(shippedIn(model.all, 7)))

  const { dry, queued } = runwayRows(model)
  expect(queued.length).toBeGreaterThan(0)
  expect(dry.length).toBeGreaterThan(0)
  await card.getByTestId('runway-dry').click()
  const rows = card.getByTestId('runway-row')
  await expect(rows).toHaveCount(model.projects.length)
  // nothing queued is the shortest, then the queued by the low end of the range
  expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-project')))).toEqual(
    [...dry, ...queued].map((p) => p.project),
  )
  const lows = queued.map((p) => p.days?.low ?? Infinity)
  expect(lows).toEqual([...lows].sort((a, b) => a - b))
  for (const project of queued) {
    const row = card.locator(`[data-testid="runway-row"][data-project="${project.project}"]`)
    await expect(row.getByTestId('runway-range')).toHaveText(runwayWords(project))
    await expect(row.locator('[data-count="ready"]')).toHaveText(String(project.ready))
    await expect(row.getByTestId('runway-plan')).toHaveCount(planNext(project) ? 1 : 0)
  }

  // a row that waits for a date is in the line under the block and in no count: quartz holds dated rows alone
  expect(model.later.filter((one) => one.kind === 'date' && one.project === 'quartz').length).toBeGreaterThan(0)
  expect(model.projects.find((p) => p.project === 'quartz')).toMatchObject({ ready: 0, blocked: 0 })
  await expect(card.getByTestId('runway-later')).toHaveText(laterLine(model.later) ?? '')
})

test('with 15 projects with work, both lists under the runway end on the desk screen', async ({ page, apiUrl }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  // both lists full and holding more than they show, so each card is as high as it gets
  for (const n of [1, 2, 3, 4, 5])
    await api(apiUrl, '/v1/artifacts', { repo: 'ember', title: `Pulse fold ${n}`, content: '# Fold\n' })
  const { next } = await api<{ next: { kind: string }[] }>(apiUrl, '/v1/needs')
  await page.route('**/v1/pulse', async (route) => {
    const response = await route.fetch()
    const pulse = PulseModel.parse(await response.json())
    const model = pulse.runway
    const { dry, queued } = runwayRows(model)
    const one = queued[0]
    if (!one) throw new Error('the seeded runway has no project with work')
    const many = Array.from({ length: 15 }, (_, i) => ({ ...one, project: `project-${String(i).padStart(2, '0')}` }))
    const runway = { ...model, queueRead: false, projects: [...dry, ...many] }
    await route.fulfill({ response, json: { ...pulse, runway } })
  })
  await routePlans(page)
  await page.goto('/')
  const card = page.getByTestId('pulse-runway')
  const rows = card.getByTestId('runway-row')
  await expect(rows).toHaveCount(7)
  await expect(page.getByTestId('waits-line')).toHaveCount(Math.min(4, next.filter(isLine).length))
  await expect(page.getByTestId('read-line')).toHaveCount(4)
  await networkQuiet(page)
  for (const id of ['pulse-waits', 'pulse-read']) {
    const box = await page.getByTestId(id).boundingBox()
    expect(box ? box.y + box.height : Infinity, id).toBeLessThanOrEqual(1200)
  }
  // the folded rows are all there on a click, and the line says how many
  await expect(card.getByTestId('runway-rest')).toContainText('8 more last longer')
  await card.getByTestId('runway-rest').click()
  await expect(rows).toHaveCount(15)
})

test('the runway columns stand at one x in every row and under their heading, at 1440 and 1800', async ({ page }) => {
  await routePlans(page)
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1800, height: 1200 },
  ]) {
    await page.setViewportSize(size)
    await page.goto('/')
    await networkQuiet(page)
    const card = page.getByTestId('pulse-runway')
    await expect(card.getByTestId('runway-head')).toBeVisible()
    // the right edge of each count column: the header's span (Running, Ready, Blocked, Shipped) and every row's count in it
    const right = (locator: ReturnType<typeof card.locator>) =>
      locator.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)))
    const heads = await right(card.getByTestId('runway-head').locator('span'))
    const columns = { running: 1, ready: 2, blocked: 3, shipped: 4 } as const
    for (const [id, index] of Object.entries(columns)) {
      const edges = await right(card.locator(`[data-testid="runway-row"] [data-count="${id}"]`))
      expect(edges.length, id).toBeGreaterThan(1)
      const head = heads[index] ?? Number.NaN
      for (const edge of edges) expect(Math.abs(edge - head), `${id} at ${size.width}`).toBeLessThanOrEqual(1)
    }
    // no heading runs into the next one
    const spans = await card
      .getByTestId('runway-head')
      .locator('span')
      .evaluateAll((els) =>
        els
          .filter((el) => !el.querySelector('span'))
          .map((el) => {
            const box = el.getBoundingClientRect()
            return { left: box.left, right: box.left + Math.max(box.width, el.scrollWidth) }
          }),
      )
    for (const [index, span] of spans.entries()) {
      const next = spans[index + 1]
      if (next)
        expect(span.right, `heading ${index} runs into the next at ${size.width}`).toBeLessThanOrEqual(next.left + 0.5)
    }
    // a row's range words stay inside the row, whatever their length
    const past = await card.getByTestId('runway-row').evaluateAll((rows) =>
      rows.map((row) => {
        const range = row.querySelector('[data-testid="runway-range"]')
        return range ? range.getBoundingClientRect().right - row.getBoundingClientRect().right : 0
      }),
    )
    expect(Math.max(0, ...past), `range words past their row at ${size.width}`).toBeLessThanOrEqual(0.5)
  }
})

test('the counts line equals Reading and the shipped read, and the page only reads', async ({ page, apiUrl }) => {
  // a Report of its own, so To read holds a line whatever other files marked read
  await api(apiUrl, '/v1/artifacts', { repo: 'ember', title: 'Pulse to-read line', content: '# Pulse to-read line\n' })
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`)
  })
  await routePlans(page)
  await page.goto('/')
  const counts = page.getByTestId('pulse-counts')
  await expect(counts.locator('[data-count="read"]')).toBeVisible()
  await expect(counts.locator('[data-count="shipped"]')).toBeVisible()
  await networkQuiet(page)
  // what waits on him is the headline's and the nav badge's figure, not a third on this line
  await expect(counts.locator('[data-count="waits"]')).toHaveCount(0)
  const since = await api<{ categories: { shipped: { count: number } } }>(apiUrl, '/v1/since')
  expect(await figure(page, 'shipped')).toBe(since.categories.shipped.count)
  const toRead = await figure(page, 'read')
  expect(toRead).toBeGreaterThan(0)
  expect(writes).toEqual([])
  // Reading's For you tab marks the same rows unread
  await page.goto('/reading')
  await expect(page.locator('[data-reading-list] [data-unread]')).toHaveCount(toRead)
})

test('Waits on you and To read show their lines and open the right item', async ({ page, apiUrl }) => {
  await api(apiUrl, '/v1/artifacts', { repo: 'ember', title: 'Pulse opens this one', content: '# Opens\n' })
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
  const reads = page.getByTestId('read-line')
  await expect(reads.first()).toBeVisible()
  expect(await reads.count()).toBeLessThanOrEqual(4)
  // no line carries a second line of words: each is one row of its card
  for (const line of [...(await waits.all()), ...(await reads.all())]) {
    expect((await line.boundingBox())?.height ?? 99).toBeLessThan(44)
  }
  if (act) {
    await waits.locator(`a[href*="item="]`).first().click()
    await expect(page).toHaveURL(/\/needs-you\?.*item=/)
    await page.goBack()
  }
  const link = reads.filter({ hasText: 'Pulse opens this one' }).getByRole('link')
  const id = (await link.getAttribute('href'))?.split('/').pop() ?? ''
  await link.click()
  await expect(page).toHaveURL(new RegExp(id))
})

test("What I'm building lists a line for each plan: name, outcome, built, phase, end date and the plans done lately", async ({
  page,
}) => {
  await routePlans(page)
  await page.goto('/')
  const rows = page.getByTestId('building-row')
  await expect(rows).toHaveCount(4)
  const launch = rows.filter({ hasText: 'Launch the export' })
  await expect(launch).toContainText('Customers export their data in one click')
  await expect(launch.getByTestId('building-built')).toHaveText('5/8')
  await expect(launch).toContainText('Building')
  // the estimate counted from now ends it on a day
  await expect(launch.getByTestId('building-end')).not.toHaveText('No estimate')
  const billing = rows.filter({ hasText: 'Billing on the new ledger' })
  await expect(billing).toContainText('Proving until')
  await expect(billing.getByTestId('building-built')).toHaveText('3/3')
  await expect(billing.getByTestId('building-end')).not.toHaveText('No estimate')
  await expect(rows.filter({ hasText: 'Move the queue to the new broker' })).toContainText('Paused by you')
  await expect(page.getByTestId('building-done')).toHaveText('3 plans done in the last 14 days')
  // the name opens the plan; the switch turns the same plans into the time axis
  await launch.getByRole('link', { name: 'Launch the export', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/alpha\/plan$/)
  await page.goto('/')
  await page.getByTestId('pulse-building').getByRole('button', { name: 'Timeline' }).click()
  await expect(page).toHaveURL(/w\.building\.view=timeline/)
  await expect(page.getByTestId('roadmap-row')).toHaveCount(4)
  await expect(rows).toHaveCount(0)
})

test('the timeline view draws a row for each plan with an open row: its chunks open, a gate is a diamond, a legend keys the marks', async ({
  page,
}) => {
  await routePlans(page)
  await page.goto('/?w.building.view=timeline')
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
  // the card made the read itself: a wrong path or a dropped hook would leave it in its loading frame, not in a state of the read
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/plan-roadmap'))
  await page.goto('/')
  expect((await read).ok()).toBe(true)
  const card = page.getByTestId('pulse-building')
  await expect(card).toBeVisible()
  if (open.length === 0 && roadmap.folded.count === 0 && roadmap.doneRecently === 0)
    await expect(card).toContainText('No plan has an open row')
  else await expect(page.getByTestId('building-row')).toHaveCount(open.length)
})

test.describe('twelve plans on the tablet', () => {
  test.use({ viewport: { width: 1180, height: 820 } })

  test('every plan state and the lists stand on one screen, and no line crosses a count', async ({ page }) => {
    await page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: manyPlansOf(Date.now()) }))
    await page.goto('/?w.building.view=timeline')
    const rows = page.getByTestId('roadmap-row')
    await expect(rows).toHaveCount(12)
    await networkQuiet(page)
    for (const id of ['pulse-waits', 'pulse-read']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
    await expect(rows.last()).toBeInViewport({ ratio: 1 })
    const line = await rows.first().getByTestId('roadmap-estimate').boundingBox()
    const count = await rows.first().getByTestId('roadmap-beyond').boundingBox()
    if (!line || !count) throw new Error('the row draws no estimate or no count')
    expect(line.x + line.width).toBeLessThanOrEqual(count.x)
  })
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
    viewports: 1.6,
  },
  {
    width: 1180,
    height: 820,
    ids: ['pulse-building', ...LISTS],
    absent: REMOVED,
    // the two lists above the roadmap add a row
    viewports: 1.6,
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
      await expect(page.getByTestId('pulse-head')).toBeVisible()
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
    let scroller = document.querySelector('[data-testid="pulse-head"]')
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
      await expect(page.getByTestId('pulse-head')).toBeVisible()
      await networkQuiet(page)
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
    })
  }
})

test('7 days by the day is no range of the read', async ({ apiUrl }) => {
  await expect(api(apiUrl, '/v1/flow/trend?window=7d&bucket=day')).rejects.toThrow(/4\d\d/)
})

test('the page bar links to the Where we stand view once it is filed', async ({ page, apiUrl }) => {
  // by its id: To read lists the unread view under the same title
  const action = page.locator('[data-action-id="where-we-stand"]')
  const listed = page.waitForResponse((response) => response.url().includes('/v1/artifacts?'))
  await page.goto('/')
  await listed
  await networkQuiet(page)
  await expect(page.getByTestId('pulse-head')).toBeVisible()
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
  // the tablet's twelve plans still stand on one screen under the band the action adds
  await page.route('**/v1/plan-roadmap', (route) => route.fulfill({ json: manyPlansOf(Date.now()) }))
  await page.setViewportSize({ width: 1180, height: 820 })
  await page.goto('/?w.building.view=timeline')
  const rows = page.getByTestId('roadmap-row')
  await expect(rows).toHaveCount(12)
  await expect(action).toBeVisible()
  await networkQuiet(page)
  for (const id of ['pulse-waits', 'pulse-read']) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
  await expect(rows.last()).toBeInViewport({ ratio: 1 })

  await action.click()
  await expect(page).toHaveURL(new RegExp(made.artifact.id))
})
