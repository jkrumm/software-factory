import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { scaleModel, SCALE_PROJECT } from './seed-scale-chain.ts'

/**
 * The Chain against a seeded chain of 400 nodes in one project (tests/e2e/seed-scale-chain.ts), answered for
 * `GET /v1/chain`: the default view is the open Issues, the rows that may file now and a few group nodes; a group opens in
 * place; the project filter and the schedule keep working; the graph answers in under 100 ms.
 */
const MAX_NODES = 40
// basalt-ui's ChainView; a folded group is a node of its own, told by its id
const graph = (page: Page) => page.locator('[data-slot="chain-view"]')
const cards = (page: Page) => graph(page).locator('[data-slot="chain-node"]:not([data-id^="group:"])')
const groups = (page: Page) => graph(page).locator('[data-slot="chain-node"][data-id^="group:"]')
// the plan rows one step from filing
const FIRST_STEP = '[data-slot="chain-node"][data-id="group:basalt-ui:step-1"]'

test.beforeEach(async ({ page }) => {
  const model = scaleModel()
  await page.route('**/v1/chain', (route) => route.fulfill({ json: model }))
})

test('400 nodes open as about 40 cards plus a few groups', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(groups(page).first()).toBeVisible()
  const nodes = await cards(page).count()
  const folded = await groups(page).count()
  expect(nodes).toBeGreaterThanOrEqual(8)
  expect(nodes).toBeLessThanOrEqual(MAX_NODES)
  expect(folded).toBeGreaterThanOrEqual(2)
  expect(folded).toBeLessThanOrEqual(8)
  await expect(page.getByText(/of 400 nodes are folded into \d+ groups/)).toBeVisible()
  // a group says how many it holds, whose they are and where they stand
  const first = graph(page).locator(FIRST_STEP)
  await expect(first).toContainText('44 plan rows')
  await expect(first).toContainText('basalt-ui')
  await expect(first).toContainText('Planned')
  // nothing in the node is cut off
  const outer = await first.boundingBox()
  for (const part of [first.locator('[data-slot="chain-title"]'), first.getByText('Planned', { exact: true })]) {
    const box = await part.boundingBox()
    if (!outer || !box) throw new Error('no box in the group node')
    expect(box.y).toBeGreaterThanOrEqual(outer.y)
    expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5)
  }
  expect(await page.locator('body').innerText()).not.toMatch(/issue_\d+|row:|group:/)
})

test('a group opens in place into its rows and Fold all closes it again', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(cards(page).first()).toBeVisible()
  const before = await cards(page).count()
  const folded = await groups(page).count()
  const target = graph(page).locator(FIRST_STEP)
  await expect(target).toBeVisible()
  await target.getByRole('button').click()
  await expect(groups(page)).toHaveCount(folded - 1)
  await expect.poll(() => cards(page).count()).toBeGreaterThan(before)
  await expect(page.getByText('1 group is open')).toBeVisible()
  await page.getByRole('button', { name: 'Fold all' }).click()
  await expect(groups(page)).toHaveCount(folded)
  await expect(cards(page)).toHaveCount(before)
})

test('opening a group answers in under 100 ms', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(groups(page).first()).toBeVisible()
  const folded = await groups(page).count()
  // time from the click to the frame that paints the opened rows
  const open = () =>
    page.evaluate<number>(`(async () => {
      const group = document.querySelector('${FIRST_STEP}')
      const before = document.querySelectorAll('[data-slot="chain-node"]').length
      const t0 = performance.now()
      group.querySelector('button').click()
      for (;;) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
        if (document.querySelectorAll('[data-slot="chain-node"]').length > before) return performance.now() - t0
        if (performance.now() - t0 > 5000) return -1
      }
    })()`)
  // five open and fold cycles, the median judged: one stall of a shared CI runner (102 ms once, with 18 ms
  // frames in the next test) is not a slow screen, a screen that is slow is slow in most of them
  const runs: number[] = []
  for (let i = 0; i < 5; i++) {
    runs.push(await open())
    await page.getByRole('button', { name: 'Fold all' }).click()
    await expect(groups(page)).toHaveCount(folded)
  }
  const ms = [...runs].sort((a, b) => a - b)[2] ?? -1
  const all = runs.map((run) => run.toFixed(0)).join(', ')
  console.log(`opening a group of 44 rows: median ${ms.toFixed(0)} ms of ${all}`)
  test.info().annotations.push({ type: 'open-group', description: `median ${ms.toFixed(0)} ms of ${all}` })
  expect(Math.min(...runs)).toBeGreaterThan(0)
  expect(ms).toBeLessThan(100)
})

test('panning and zooming the default view stay under 100 ms a frame', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(groups(page).first()).toBeVisible()
  const region = await graph(page).boundingBox()
  if (!region) throw new Error('no box for the graph')
  const worst = await page.evaluate<number>(`(async () => {
    let worst = 0
    let last = performance.now()
    const stop = performance.now() + 600
    while (performance.now() < stop) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
    }
    return worst
  })()`)
  const box = { x: region.x + region.width / 2, y: region.y + region.height / 2 }
  await page.mouse.move(box.x, box.y)
  const frames = page.evaluate<number>(`(async () => {
    let worst = 0
    let last = performance.now()
    const stop = performance.now() + 800
    while (performance.now() < stop) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const now = performance.now()
      worst = Math.max(worst, now - last)
      last = now
    }
    return worst
  })()`)
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, -120)
    await page.mouse.down()
    await page.mouse.move(box.x + 10 * i, box.y + 6 * i)
    await page.mouse.up()
  }
  const busy = await frames
  console.log(`worst frame while idle ${worst.toFixed(0)} ms, while panning and zooming ${busy.toFixed(0)} ms`)
  expect(busy).toBeLessThan(100)
})

test('the project filter and the schedule keep working', async ({ page }) => {
  await page.goto(`/chain?project=${SCALE_PROJECT}`)
  await expect(groups(page).first()).toBeVisible()
  await expect(page.getByRole('main')).toContainText('basalt-ui')
  const dated = page.getByRole('region', { name: 'Schedule' }).getByTestId('schedule-item')
  await expect(dated.first()).toBeVisible()
  // one dated row in each step: the schedule lists them from the whole chain, not from what is drawn
  await expect(dated).toHaveCount(8)
})

test('1280x800 and a phone do not break', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/work?as=chain')
  await expect(groups(page).first()).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(cards(page).first()).toBeAttached()
  // the chain lays itself out again after the resize
  await expect
    .poll(() => page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    .toBeLessThanOrEqual(0)
})

const OUT = join(import.meta.dir, 'out', 'screenshots')
const VARIANTS = [
  { name: 'desktop-xl-dark', viewport: { width: 1800, height: 1200 }, colorScheme: 'dark' },
  { name: 'desktop-xl-light', viewport: { width: 1800, height: 1200 }, colorScheme: 'light' },
  { name: 'desktop-dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' },
  { name: 'phone-dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
] as const

// the Issue's evidence: the collapsed default and a group opened, in each variant
for (const variant of VARIANTS) {
  test.describe(`screenshots ${variant.name}`, () => {
    test.use({ viewport: variant.viewport, colorScheme: variant.colorScheme })

    test('the collapsed chain and an opened group', async ({ page }) => {
      const shot = (name: string) =>
        page.screenshot({ path: join(OUT, `${variant.name}-chain-scale-${name}.png`), animations: 'disabled' })
      await page.goto('/work?as=chain')
      // on a phone the chain is the part's list, not the drawn graph
      const drawn = variant.viewport.width < 600 ? page.locator('[data-slot="chain-list-node"]') : cards(page)
      await expect(drawn.first()).toBeVisible()
      await networkQuiet(page)
      await shot('collapsed')
      // below the list's breakpoint the graph is hidden: open the group by its button in whichever is shown
      await page.locator(`${FIRST_STEP} button`).dispatchEvent('click')
      await expect(page.getByRole('button', { name: 'Fold all' })).toBeVisible()
      await page.waitForTimeout(300)
      await shot('opened')
    })
  })
}
