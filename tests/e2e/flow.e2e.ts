import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { routePlans } from './roadmap-fixture.ts'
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

const LISTS = ['pulse-waits', 'pulse-read', 'pulse-to-plan'] as const

test('the headline stands under the title, each part a link to what it counts', async ({ page, apiUrl }) => {
  const { headline } = await api<Pulse>(apiUrl, '/v1/pulse')
  await page.goto('/')
  const head = page.getByTestId('pulse-head')
  await expect(head.getByRole('link')).toHaveCount(headline.parts.filter((part) => part.target).length)
  await head.getByRole('link', { name: /limit/ }).click()
  await expect(page).toHaveURL(/\/factory$/)
})

test('at the desk the board stands left of the lists, with Done and the engine under it', async ({ page }) => {
  await routePlans(page)
  await page.goto('/')
  // the roadmap stands above the board: its read settles first, so no block moves under a box that was measured
  await expect(page.getByTestId('roadmap-row').first()).toBeVisible()
  await networkQuiet(page)
  const box = async (id: string) => {
    await expect(page.getByTestId(id)).toBeVisible()
    const found = await page.getByTestId(id).boundingBox()
    if (!found) throw new Error(`${id} has no box`)
    return found
  }
  const board = await box('pulse-board')
  const done = await box('pulse-done')
  const engine = await box('pulse-engine')
  for (const id of LISTS) expect((await box(id)).x).toBeGreaterThan(board.x + board.width)
  expect(done.y).toBeGreaterThan(board.y + board.height)
  expect(Math.round(engine.y)).toBe(Math.round(done.y))
  // the week grid stands last in the right column
  expect((await box('pulse-week')).y).toBeGreaterThan((await box('pulse-read')).y)
  // the old blocks are gone
  for (const id of ['pulse-work', 'flow-trend', 'pulse-needs']) await expect(page.getByTestId(id)).toHaveCount(0)
})

/** The integer a count of the line says. */
const figure = async (page: Page, id: string): Promise<number> => {
  const text = await page.getByTestId('pulse-counts').locator(`[data-count="${id}"]`).innerText()
  return Number.parseInt(text, 10)
}

test('the counts line equals Needs you, Reading and the shipped read, and the page only reads', async ({
  page,
  apiUrl,
}) => {
  // a Report of its own, so To read holds a line whatever other files marked read
  await api(apiUrl, '/v1/artifacts', { repo: 'ember', title: 'Pulse to-read line', content: '# Pulse to-read line\n' })
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`)
  })
  await routePlans(page)
  await page.goto('/')
  const counts = page.getByTestId('pulse-counts')
  await expect(counts.locator('[data-count="waits"]')).toBeVisible()
  await expect(counts.locator('[data-count="read"]')).toBeVisible()
  await expect(counts.locator('[data-count="shipped"]')).toBeVisible()
  await networkQuiet(page)
  const needs = await api<{ counts: { yours: number } }>(apiUrl, '/v1/needs')
  const since = await api<{ categories: { shipped: { count: number } } }>(apiUrl, '/v1/since')
  expect(await figure(page, 'waits')).toBe(needs.counts.yours)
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
  const { next } = await api<{ next: { kind: string; ref: string }[] }>(apiUrl, '/v1/needs')
  const act = next.find((line) => ['errand', 'decision', 'review', 'gate', 'comment'].includes(line.kind))
  await routePlans(page)
  await page.goto('/')
  const waits = page.getByTestId('waits-line')
  await expect(waits).toHaveCount(Math.min(5, next.length))
  const reads = page.getByTestId('read-line')
  await expect(reads.first()).toBeVisible()
  expect(await reads.count()).toBeLessThanOrEqual(5)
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

test('the roadmap draws a row for each plan with an open row: its chunks open, a gate is a diamond, the date-only plans are one line', async ({
  page,
}) => {
  await routePlans(page)
  await page.goto('/')
  const rows = page.getByTestId('roadmap-row')
  await expect(rows).toHaveCount(4)
  const launch = rows.filter({ has: page.getByRole('link', { name: 'Launch the export', exact: true }) })
  await expect(launch.getByTestId('roadmap-chunk')).toHaveCount(0)
  await launch.getByRole('button', { name: 'Chunks of Launch the export' }).click()
  await expect(launch.getByTestId('roadmap-chunk')).toHaveCount(2)
  // paused and waits on you are the warn states; the others are neutral words
  await expect(rows.nth(1)).toContainText('Waits on you')
  await expect(rows.nth(2)).toContainText('Paused')
  const billing = rows.nth(1)
  await expect(billing.getByTestId('roadmap-gate')).toBeVisible()
  await expect(billing.getByTestId('roadmap-read')).toBeVisible()
  await expect(billing.getByTestId('roadmap-estimate')).toBeVisible()
  await expect(page.getByTestId('roadmap-folded')).toContainText('2 plans wait for a date, the next read is on')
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
  const roadmap = await api<{ entries: unknown[]; folded: { count: number } }>(apiUrl, '/v1/plan-roadmap')
  // the card made the read itself: a wrong path or a dropped hook would leave it in its loading frame, not in a state of the read
  const read = page.waitForResponse((response) => response.url().endsWith('/v1/plan-roadmap'))
  await page.goto('/')
  expect((await read).ok()).toBe(true)
  const card = page.getByTestId('pulse-roadmap')
  await expect(card).toBeVisible()
  if (roadmap.entries.length === 0 && roadmap.folded.count === 0)
    await expect(card).toContainText('No plan has an open row')
  else await expect(page.getByTestId('roadmap-row')).toHaveCount(roadmap.entries.length)
})

const productsOf = async (apiUrl: string) => {
  const roadmap = await api<{ groups: { products: { name: string; homeProjects: string[] }[] }[] }>(
    apiUrl,
    '/v1/roadmap',
  )
  return roadmap.groups.flatMap((group) => group.products)
}

test('at the desk a row of the board opens its plan rows in place, kept in the address', async ({ page, apiUrl }) => {
  const products = await productsOf(apiUrl)
  await page.goto('/')
  const rows = page.getByTestId('board-row')
  await expect(rows).toHaveCount(products.length)
  const product = products[0]
  expect(product).toBeDefined()
  const row = rows.getByRole('link', { name: product?.name ?? '', exact: true })
  await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  expect(new URL(page.url()).searchParams.get('open')).toBe(product?.name ?? '')
  const plan = page.getByTestId('board-plan')
  await expect(plan.getByTestId('plan-line').first()).toBeVisible()
  await page.reload()
  await expect(plan.getByTestId('plan-line').first()).toBeVisible()
  await plan.getByRole('link', { name: 'Open in Work' }).click()
  await expect(page).toHaveURL(/\/work\?project=/)
  expect(new URL(page.url()).searchParams.get('project')).toBe((product?.homeProjects ?? []).join(','))
  const filters = page.getByRole('list', { name: 'Active filters' })
  await expect(filters).toContainText(`Project is ${product?.homeProjects[0]}`)
  // a product with two projects names both in one filter
  await page.goto('/work?project=argo,orion')
  await expect(filters).toContainText('argo')
  await expect(filters).toContainText('orion')
})

test.describe('on a tablet', () => {
  test.use({ viewport: { width: 1180, height: 820 } })

  test('the same click opens the plan rows in a peek, and Escape is one step back', async ({ page, apiUrl }) => {
    const product = (await productsOf(apiUrl))[0]
    await page.goto('/')
    await page
      .getByTestId('board-row')
      .getByRole('link', { name: product?.name ?? '', exact: true })
      .click()
    const peek = page.getByRole('dialog', { name: /^Plan of / })
    await expect(peek.getByTestId('plan-line').first()).toBeVisible()
    await expect(page.getByTestId('board-plan')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(peek).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)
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
    ids: ['pulse-roadmap', 'pulse-board', ...LISTS, 'pulse-done', 'pulse-engine', 'pulse-week'],
    absent: [],
    viewports: 1,
  },
  {
    width: 1180,
    height: 820,
    ids: ['pulse-roadmap', 'pulse-board', ...LISTS, 'pulse-done'],
    absent: ['pulse-engine', 'pulse-team', 'pulse-week'],
    // the two lists above the roadmap add a row; the board and Done leave in cs-pulse-clean, which restores 1.25
    viewports: 1.6,
  },
  {
    width: 390,
    height: 844,
    ids: ['pulse-roadmap', 'pulse-board', 'pulse-waits', 'pulse-read'],
    absent: ['pulse-engine', 'pulse-done', 'pulse-team', 'pulse-to-plan', 'pulse-week'],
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
      // the phone's roadmap rows are name, bar and state: the axis is left out
      const tracks = page.getByTestId('roadmap-track')
      if (width < 840) await expect(tracks.first()).toBeHidden()
      else await expect(tracks.first()).toBeVisible()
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
