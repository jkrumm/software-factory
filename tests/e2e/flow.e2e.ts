import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { expectHint } from './hints.ts'
import { api } from './seed.ts'

/**
 * The Pulse against the seeded server: its answers and the time chart; the Issues themselves are Work's. The files
 * run in order (`artifact`, `flow`, `needs-you`, ...): the live test adds Issues, and the others read the counts from the
 * API at the moment they run.
 */
const STATES = ['settling', 'queued', 'working', 'waiting', 'watching'] as const

interface Flow {
  states: Record<(typeof STATES)[number], { issues: { title: string }[] }>
  closedRecently: { title: string }[]
}

interface Pulse {
  states: Record<'running' | 'waiting' | 'ready' | 'held', { count: number; issues: string[] }>
  flow: { shippedLast24h: number }
}
const pulseOf = (apiUrl: string) => api<Pulse>(apiUrl, '/v1/pulse')
const open4 = (pulse: Pulse) => Object.values(pulse.states).reduce((total, state) => total + state.count, 0)

test('the Pulse answers in order, side by side at 1800, and the 13 cards, digests and list are gone', async ({
  page,
  apiUrl,
}) => {
  const pulse = await pulseOf(apiUrl)
  await page.goto('/')
  const answers = page.getByTestId('pulse-answers')
  for (const id of ['work', 'oldest', 'limit', 'runway', 'shipped', 'subscriptions', 'machines'])
    await expect(answers.getByTestId(`pulse-${id}`)).toBeVisible()
  await expect(page.getByTestId('pulse-head')).toBeVisible()
  await expect(page.getByTestId('pulse-work')).toContainText(`${open4(pulse)} Issues, each in one state`)
  await expect(page.getByRole('group', { name: 'Totals' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: 'Project digests' })).toHaveCount(0)
  await expect(page.getByTestId('flow-list')).toHaveCount(0)
  // side by side: the work card and the oldest waits share a row, as do the limit, the runway and shipped
  const y = async (id: string) => Math.round((await page.getByTestId(`pulse-${id}`).boundingBox())?.y ?? -1)
  expect(await y('work')).toBe(await y('oldest'))
  expect(await y('limit')).toBe(await y('runway'))
  expect(await y('limit')).toBe(await y('shipped'))
})

test('each state of the work bar opens Work on its Issues', async ({ page, apiUrl }) => {
  const pulse = await pulseOf(apiUrl)
  await page.goto('/')
  const work = page.getByTestId('pulse-work')
  for (const state of ['running', 'waiting', 'ready', 'held'] as const) {
    // the bar's legend holds the count, the line under it opens the Issues
    const word = state.charAt(0).toUpperCase() + state.slice(1)
    await expect(work.locator('[data-meter-legend]')).toContainText(`${pulse.states[state].count} ${word}`)
    await expect(work.locator(`[data-segment="${state}"]`)).toBeVisible()
  }
  // the bar's own parts open the same address as the lines
  await expect(work.locator('[data-meter-legend] a')).toHaveCount(4)
  await work.locator('[data-meter-legend] a').filter({ hasText: 'Ready' }).click()
  await expect(page).toHaveURL(/\/work\?state=ready$/)
  await page.goBack()
  await work.locator('[data-segment="waiting"]').click()
  await expect(page).toHaveURL(/\/work\?state=waiting$/)
  await expect(page.locator('main [data-activatable][tabindex]')).toHaveCount(pulse.states.waiting.count)
})

test('shipped and the runway carry their hints', async ({ page }) => {
  await page.goto('/')
  await expectHint(page.getByTestId('pulse-shipped'), 'shipped in 24 h', 'Shipped')
  await expectHint(page.getByTestId('pulse-runway'), 'runway', 'Runway')
})

test('a row of the board opens Work on the projects of its product', async ({ page, apiUrl }) => {
  const roadmap = await api<{ groups: { products: { name: string; homeProjects: string[] }[] }[] }>(
    apiUrl,
    '/v1/roadmap',
  )
  const products = roadmap.groups.flatMap((group) => group.products)
  await page.goto('/')
  const rows = page.getByTestId('board-row')
  await expect(rows).toHaveCount(products.length)
  const product = products[0]
  expect(product).toBeDefined()
  await rows.getByRole('link', { name: product?.name ?? '', exact: true }).click()
  await expect(page).toHaveURL(/\/work\?project=/)
  expect(new URL(page.url()).searchParams.get('project')).toBe((product?.homeProjects ?? []).join(','))
  const filters = page.getByRole('list', { name: 'Active filters' })
  await expect(filters).toContainText(`Project is ${product?.homeProjects[0]}`)
  // a product with two projects names both in one filter
  await page.goto('/work?project=argo,orion')
  await expect(filters).toContainText('argo')
  await expect(filters).toContainText('orion')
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
 * The page never scrolls sideways: not the document, not the Shell's `main` (the real scroller, so `document.scrollWidth`
 * alone says nothing); a table too wide for the screen scrolls inside its own container.
 */
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport })

    test('document.scrollWidth equals the viewport width on the Pulse, and main does not scroll sideways', async ({
      page,
    }) => {
      await page.goto('/')
      await expect(page.getByTestId('pulse-head')).toBeVisible()
      await networkQuiet(page)
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
    })
  })
}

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

interface Trend {
  window: string
  bucket: string
  buckets: { at: string; waiting: { peak: number; avg: number }; running: { peak: number; avg: number } }[]
}

test('the answers over the time chart draw their series, the URL keeps the choice and the window', async ({
  page,
  apiUrl,
}) => {
  await page.goto('/')
  const chart = page.getByTestId('flow-trend')
  const tabs = chart.getByRole('tab')
  await expect(tabs).toHaveText([/^Shipped/, /^Running/, /^Waiting/, /^Not started/])
  await expect(chart.getByRole('tab', { name: /^Shipped/ })).toHaveAttribute('aria-selected', 'true')
  await expect(chart.getByText('closed done in the window')).toBeVisible()
  const ranges = chart.getByRole('group', { name: 'Window' })
  await expect(ranges.getByRole('button')).toHaveText(['24 h', '7 d', '30 d'])
  await expect(ranges.getByRole('button', { name: '7 d' })).toHaveAttribute('aria-pressed', 'true')
  // the read's own default is the same window by the same bucket
  const byDefault = await api<Trend>(apiUrl, '/v1/flow/trend')
  expect(byDefault).toMatchObject({ window: '7d', bucket: 'hour' })
  expect(byDefault.buckets).toHaveLength(168)

  await chart.getByRole('tab', { name: /^Waiting/ }).click()
  await expect(page).toHaveURL(/series=waiting/)
  for (const [label, window, bucket, length] of [
    ['24 h', '24h', 'hour', 24],
    ['7 d', '7d', 'hour', 168],
    ['30 d', '30d', 'day', 30],
  ] as const) {
    await ranges.getByRole('button', { name: label, exact: true }).click()
    await expect(ranges.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true')
    const trend = await api<Trend>(apiUrl, `/v1/flow/trend?window=${window}&bucket=${bucket}`)
    expect(trend.buckets).toHaveLength(length)
    const peak = Math.max(0, ...trend.buckets.map((b) => b.waiting.peak))
    await expect(chart.getByText('peak waiting in the window')).toBeVisible()
    await expect(chart.locator('[data-slot="chart-figure"]').getByText(String(peak), { exact: true })).toBeVisible()
  }
  await page.reload()
  await expect(chart.getByRole('tab', { name: /^Waiting/ })).toHaveAttribute('aria-selected', 'true')
  await expect(ranges.getByRole('button', { name: '30 d' })).toHaveAttribute('aria-pressed', 'true')
  // the shipped card draws what shipped again; pressed at its head, since its bars take the pointer for their own reading
  await page
    .getByTestId('pulse-shipped')
    .getByRole('button', { name: 'Shipped', exact: true })
    .click({ position: { x: 24, y: 24 } })
  await expect(chart.getByRole('tab', { name: /^Shipped/ })).toHaveAttribute('aria-selected', 'true')
})

test('7 days by the day is no range of the read', async ({ apiUrl }) => {
  await expect(api(apiUrl, '/v1/flow/trend?window=7d&bucket=day')).rejects.toThrow(/4\d\d/)
})

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
]) {
  test.describe(`the Pulse at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport })

    test('shows every answer and the time chart, and nothing scrolls sideways', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByTestId('pulse-head')).toBeVisible()
      await expect(page.getByTestId('flow-trend')).toBeVisible()
      const phone = viewport.width < 600
      const ids = phone
        ? ['answer-work', 'answer-limit', 'answer-runway', 'answer-shipped', 'answer-capacity']
        : ['work', 'oldest', 'limit', 'runway', 'shipped', 'subscriptions', 'machines'].map((id) => `pulse-${id}`)
      for (const id of ids) await expect(page.getByTestId(id)).toBeVisible()
      await networkQuiet(page)
      const measured = await reach(page)
      expect(measured.scrollWidth).toBe(measured.innerWidth)
      expect(measured.mainScroll).toBe(measured.mainClient)
      // at the owner's screen size every answer is there without scrolling
      if (viewport.width === 1800) {
        for (const id of ids) {
          const box = await page.getByTestId(id).boundingBox()
          expect(box && box.y + box.height, id).toBeLessThanOrEqual(viewport.height)
        }
      }
    })
  })
}

/** The gaps of the Pulse's card rows: cards of one row that end on different lines, and rows that stop short. */
const rowFaults = (page: Page) =>
  page.evaluate<string[]>(`(() => {
    const faults = []
    for (const grid of document.querySelectorAll('[data-testid="pulse-answers"] [data-slot="card-grid"]')) {
      const right = grid.getBoundingClientRect().right
      const rows = new Map()
      for (const cell of grid.children) {
        const card = cell.matches('[data-slot$="card"]') ? cell : cell.querySelector('[data-slot$="card"]')
        const box = card.getBoundingClientRect()
        const top = Math.round(box.top)
        rows.set(top, [...(rows.get(top) ?? []), box])
      }
      for (const [top, boxes] of rows) {
        const ends = new Set(boxes.map((box) => Math.round(box.bottom)))
        if (ends.size > 1) faults.push('row at ' + top + ' ends on ' + [...ends].join(', '))
        const end = Math.max(...boxes.map((box) => box.right))
        if (right - end > 1) faults.push('row at ' + top + ' stops ' + Math.round(right - end) + ' px short')
      }
    }
    return faults
  })()`)

// 600 and 768 sit between the phone's sentences and the rail, where three cards must not break two and one
for (const width of [600, 768, 840, 900, 1180, 1440, 1800]) {
  test.describe(`the Pulse's rows at ${width}`, () => {
    test.use({ viewport: { width, height: 1200 } })

    test('every row of cards ends on one line and fills the width', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByTestId('pulse-answers')).toBeVisible()
      await networkQuiet(page)
      // three rows of cards: without them the check below would have nothing to fail on
      await expect(page.getByTestId('pulse-answers').locator('[data-slot="card-grid"]')).toHaveCount(3)
      expect(await rowFaults(page)).toEqual([])
    })
  })
}

test.describe('on the phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the answers are sentences on one screen, and a tap opens the detail in a sheet', async ({ page }) => {
    // the Overnight card shows in the morning and pushes the answers down: pin an afternoon clock to measure the answers
    await page.clock.setFixedTime(new Date('2026-12-05T14:00:00'))
    await page.goto('/')
    const phone = page.getByTestId('pulse-phone')
    await expect(phone).toBeVisible()
    await expect(page.getByTestId('pulse-answers')).toBeHidden()
    for (const id of ['work', 'limit', 'runway', 'shipped', 'capacity']) {
      const tile = await page.getByTestId(`answer-${id}`).boundingBox()
      expect(tile && tile.y + tile.height, id).toBeLessThanOrEqual(844)
    }
    // a state's line in the work sheet opens Work on its Issues, with the sheet gone
    await page.getByTestId('answer-work').click()
    await page.getByRole('dialog').locator('[data-segment="waiting"]').click()
    await expect(page).toHaveURL(/\/work\?state=waiting/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('main [data-activatable][tabindex]').first()).toBeVisible()
    await page.goto('/')
    await page.getByTestId('answer-capacity').click()
    const sheet = page.getByRole('dialog', { name: 'Capacity' })
    await expect(sheet.getByTestId('pulse-subscriptions')).toBeVisible()
    await expect(sheet.getByTestId('pulse-machines')).toBeVisible()
  })
})
