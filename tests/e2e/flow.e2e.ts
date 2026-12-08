import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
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

const LISTS = ['pulse-next', 'pulse-to-plan', 'pulse-open'] as const

test('the headline stands under the title, each part a link to what it counts', async ({ page, apiUrl }) => {
  const { headline } = await api<Pulse>(apiUrl, '/v1/pulse')
  await page.goto('/')
  const head = page.getByTestId('pulse-head')
  await expect(head.getByRole('link')).toHaveCount(headline.parts.filter((part) => part.target).length)
  await head.getByRole('link', { name: /limit/ }).click()
  await expect(page).toHaveURL(/\/capacity$/)
})

test('at the desk the board stands left of the lists, with Done and the engine under it', async ({ page }) => {
  await page.goto('/')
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
  // the team's lines stand under the engine, one per member
  expect((await box('pulse-team')).y).toBeGreaterThan(engine.y + engine.height)
  await expect(page.getByTestId('team-line')).toHaveCount(2)
  // the week grid stands last in the right column
  expect((await box('pulse-week')).y).toBeGreaterThan((await box('pulse-open')).y)
  // the old blocks are gone
  for (const id of ['pulse-work', 'flow-trend', 'pulse-needs']) await expect(page.getByTestId(id)).toHaveCount(0)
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
    ids: ['pulse-board', ...LISTS, 'pulse-done', 'pulse-engine', 'pulse-team', 'pulse-week'],
    absent: [],
    viewports: 1,
  },
  {
    width: 1180,
    height: 820,
    ids: ['pulse-board', ...LISTS, 'pulse-done', 'pulse-team'],
    absent: ['pulse-engine', 'pulse-week'],
    viewports: 1.25,
  },
  {
    width: 390,
    height: 844,
    ids: ['pulse-board', 'pulse-next'],
    absent: ['pulse-engine', 'pulse-done', 'pulse-team', 'pulse-to-plan', 'pulse-open', 'pulse-week'],
  },
] as const) {
  test.describe(`the Pulse at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } })

    test('shows the regions of its window class, and nothing scrolls sideways', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByTestId('pulse-head')).toBeVisible()
      for (const id of ids) await expect(page.getByTestId(id)).toBeVisible()
      for (const id of absent) await expect(page.getByTestId(id)).toHaveCount(0)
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
