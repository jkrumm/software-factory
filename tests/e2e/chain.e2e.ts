import { whenWords } from '@software-factory/contract'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

/**
 * The Chain screen against the seeded chain (tests/e2e/seed-chain.ts): gate (pearl) blocks middle (orion) blocks last
 * (pearl), middle followed a cancelled blocker (a satisfied edge), and plan rows not yet filed: two chained on a far date and
 * the burn-in shape (report 1, report 2 after it, report 3 forty days out). `GET /v1/chain` is the truth.
 */
interface Chain {
  nodes: {
    id: string
    kind: 'issue' | 'row'
    repo: string | null
    title: string
    state: string
    notBefore: string | null
  }[]
  edges: { from: string; to: string; closed: boolean }[]
}

const NO_IDS = /issue_\d+|row:|lead-\d+/

const chainOf = (apiUrl: string) => api<Chain>(apiUrl, '/v1/chain')
// basalt-ui's ChainView: the drawn graph (its narrow list is a second set of slots, `chain-list-node`)
const graph = (page: Page) => page.locator('[data-slot="chain-view"]')
const nodes = (page: Page) => graph(page).locator('[data-slot="chain-node"]')
const edges = (page: Page) => graph(page).locator('[data-slot="chain-edge"]')
// by the node's own title: another node's line for a reader can name it ("Waits on ...")
const node = (page: Page, title: string) =>
  nodes(page).filter({ has: page.locator('[data-slot="chain-title"]').getByText(title, { exact: true }) })
const panel = (page: Page) => page.getByRole('dialog').and(page.locator('[data-slot="peek"]'))
const schedule = (page: Page) => page.getByRole('region', { name: 'Schedule' })
const DATE = /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}( \d{4})?, \d{1,2}:\d{2}$/
const linked = (chain: Chain) => new Set(chain.edges.flatMap((edge) => [edge.from, edge.to]))

test('one node per linked API node, with its title, project, number and state as a word', async ({ page, apiUrl }) => {
  const chain = await chainOf(apiUrl)
  await page.goto('/work?as=chain')
  await expect(graph(page)).toBeVisible()
  const drawn = chain.nodes.filter((n) => linked(chain).has(n.id))
  expect(drawn.length).toBeGreaterThanOrEqual(6)
  await expect(nodes(page)).toHaveCount(drawn.length)
  for (const n of drawn) {
    const card = node(page, n.title)
    await expect(card).toHaveCount(1)
    await expect(card).toContainText(n.repo ?? '')
    // an Issue shows its number; a plan row has none and is Planned
    // the number leads the line, so a long project name cuts off after it
    if (n.kind === 'issue') await expect(card).toContainText(`#${n.id.replace('issue_', '')} · ${n.repo}`)
    else {
      await expect(card).not.toContainText('#')
      await expect(card).toContainText('Planned')
    }
  }
  await expect(node(page, 'Choose the export format')).toContainText('Can start')
  await expect(node(page, 'Add a retry to the export job')).toContainText('Cannot yet')
})

test('one edge per API edge; a blocked edge reads differently from a satisfied one', async ({ page, apiUrl }) => {
  const chain = await chainOf(apiUrl)
  await page.goto('/work?as=chain')
  await expect(edges(page)).toHaveCount(chain.edges.length)
  const blocked = chain.edges.filter((e) => !e.closed).length
  expect(blocked).toBeGreaterThanOrEqual(1)
  expect(chain.edges.length - blocked).toBeGreaterThanOrEqual(1)
  const solid = graph(page).locator('[data-slot="chain-edge"][data-state="blocks"]')
  const dashed = graph(page).locator('[data-slot="chain-edge"][data-state="done"]')
  await expect(solid).toHaveCount(blocked)
  await expect(dashed).toHaveCount(chain.edges.length - blocked)
  await expect(solid.first()).not.toHaveAttribute('stroke-dasharray', /.+/)
  await expect(dashed.first()).toHaveAttribute('stroke-dasharray', /.+/)
  // the legend names both
  await expect(graph(page).locator('[data-slot="chain-legend"]')).toHaveText(/Blocks.*Done/)
})

test('the layout runs left to right: a blocker sits left of what waits for it', async ({ page, apiUrl }) => {
  const chain = await chainOf(apiUrl)
  await page.goto('/work?as=chain')
  await expect(edges(page)).toHaveCount(chain.edges.length)
  const titleOf = (id: string) => chain.nodes.find((n) => n.id === id)?.title ?? ''
  for (const edge of chain.edges) {
    const blocker = await node(page, titleOf(edge.to)).boundingBox()
    const waiting = await node(page, titleOf(edge.from)).boundingBox()
    if (!blocker || !waiting) throw new Error(`no box for ${edge.from} or ${edge.to}`)
    expect(blocker.x).toBeLessThan(waiting.x)
  }
})

test('the project filter is in the URL and narrows the nodes to the project and what it is joined to', async ({
  page,
  apiUrl,
}) => {
  const chain = await chainOf(apiUrl)
  await page.goto('/work?as=chain')
  await expect(nodes(page).first()).toBeVisible()
  const all = await nodes(page).count()
  await page.goto('/work?as=chain&project=quartz')
  const quartz = new Set(chain.nodes.flatMap((n) => (n.repo === 'quartz' ? [n.id] : [])))
  const keep = new Set(chain.edges.flatMap((e) => (quartz.has(e.from) || quartz.has(e.to) ? [e.from, e.to] : [])))
  expect(keep.size).toBeGreaterThanOrEqual(2)
  expect(keep.size).toBeLessThan(all)
  await expect(nodes(page)).toHaveCount(keep.size)
  await expect(node(page, 'Draft the export schema')).toHaveCount(1)
  await expect(node(page, 'Choose the export format')).toHaveCount(0)

  await page.goto('/work?as=chain&project=pearl')
  await expect(page.getByRole('main')).toContainText('pearl')
  await expect(node(page, 'Choose the export format')).toHaveCount(1)
  // the cross-project neighbour stays
  await expect(node(page, 'Add a retry to the export job')).toHaveCount(1)
  await expect(node(page, 'Draft the export schema')).toHaveCount(0)
})

test('an Issue node opens its Issue in the peek, and its page from there', async ({ page }) => {
  await page.goto('/work?as=chain')
  await node(page, 'Choose the export format').getByRole('button').click()
  await expect(panel(page).getByRole('heading', { level: 1, name: 'Choose the export format' })).toBeVisible()
  await panel(page).getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(/\/issues\/\d+$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Choose the export format' })).toBeVisible()
})

test('a plan row has no Issue: its node opens its project', async ({ page }) => {
  await page.goto('/work?as=chain')
  await node(page, 'Draft the export schema').getByRole('button').click()
  await expect(page).toHaveURL(/\/products\/quartz$/)
})

test('no internal id is on the page (a card shows its number)', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(nodes(page).first()).toBeVisible()
  expect(await page.locator('body').innerText()).not.toMatch(NO_IDS)
  const labels = await page.locator('[aria-label]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  for (const label of labels) expect(label).not.toMatch(NO_IDS)
})

test('the graph fills the content width, with the schedule on the screen', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(nodes(page).first()).toBeVisible()
  const main = await page.locator('main').boundingBox()
  const region = await graph(page).boundingBox()
  if (!main || !region) throw new Error('no box for main or the graph')
  expect(region.width).toBeGreaterThanOrEqual(main.width * 0.9)
  expect(page.viewportSize()).toEqual({ width: 1800, height: 1200 })
  await expect(schedule(page)).toBeInViewport()
})

test('the graph fits again when the window changes size', async ({ page }) => {
  await page.goto('/work?as=chain')
  const first = nodes(page).first()
  await expect(first).toBeVisible()
  const before = await first.boundingBox()
  // narrower than the seeded graph, wider than the list's breakpoint: the graph is scaled down to the width
  await page.setViewportSize({ width: 720, height: 900 })
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeLessThan(before?.width ?? 0)
  const region = await graph(page).boundingBox()
  if (!region) throw new Error('no box')
  for (const box of await Promise.all((await nodes(page).all()).map((n) => n.boundingBox()))) {
    if (!box) throw new Error('no box')
    expect(box.x + box.width).toBeLessThanOrEqual(region.x + region.width)
  }
})

test('the schedule lists the dated plan rows in date order; a far date is in Later', async ({ page, apiUrl }) => {
  const chain = await chainOf(apiUrl)
  const dated = chain.nodes
    .filter((n) => n.notBefore !== null)
    .sort((a, b) => Date.parse(a.notBefore ?? '') - Date.parse(b.notBefore ?? ''))
  expect(dated.map((n) => n.title)).toEqual([
    'Burn-in report, week 1',
    'Burn-in report, week 2',
    'Burn-in report, week 6',
    'Draft the export schema',
  ])
  await page.goto('/work?as=chain')
  const items = schedule(page).getByTestId('schedule-item')
  await expect(items).toHaveCount(dated.length)
  const timeZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  for (const [i, n] of dated.entries()) {
    const item = items.nth(i)
    await expect(item).toContainText(n.title)
    await expect(item).toContainText(n.repo ?? '')
    await expect(item.locator('time')).toHaveText(DATE)
    await expect(item.locator('time')).toHaveAttribute('title', whenWords(n.notBefore ?? '', { timeZone }))
  }
  await expect(items.nth(0)).toContainText(/in [12] days?/)
  await expect(items.nth(1)).toContainText(/in [89] days/)
  const later = schedule(page)
    .locator('[data-slot="section"]', { has: page.locator('h3', { hasText: 'Later' }) })
    .last()
  await expect(later.getByTestId('schedule-item')).toHaveCount(1)
  await expect(later).toContainText('Draft the export schema')
  await expect(later).toContainText('2099')
  await expect(schedule(page).getByText('Now', { exact: true })).toBeVisible()
  // the text equivalent
  await expect(schedule(page).getByRole('table')).toContainText('Burn-in report, week 6')
})

test('the schedule follows the project filter', async ({ page }) => {
  await page.goto('/work?as=chain&project=pearl')
  await expect(graph(page)).toBeVisible()
  await expect(schedule(page)).toHaveCount(0)
  await page.goto('/work?as=chain&project=quartz')
  await expect(schedule(page).getByTestId('schedule-item')).toHaveCount(4)
})

test('a node that waits on an open blocker is marked and names its blockers for a reader', async ({ page }) => {
  await page.goto('/work?as=chain')
  const waiting = node(page, 'Add a retry to the export job')
  await expect(waiting).toContainText(/Waits on .*Choose the export format/)
  await expect(waiting.locator('[data-blocked]')).toHaveCount(1)
  await expect(node(page, 'Show the retry count on the dashboard')).toContainText(
    'Waits on Add a retry to the export job',
  )
  await expect(node(page, 'Publish the export schema')).toContainText('Waits on Draft the export schema')
  await expect(node(page, 'Choose the export format').locator('[data-blocked]')).toHaveCount(0)
})

test('a scheduled row without an edge is on the schedule only', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(node(page, 'Burn-in report, week 2')).toHaveCount(1)
  await expect(node(page, 'Burn-in report, week 6')).toHaveCount(0)
})

test('on a phone the page does not scroll sideways and the chain is a list', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/work?as=chain')
  await expect(page.locator('[data-slot="chain-list-node"]').first()).toBeVisible()
  await expect(page.locator('[data-slot="chain-graph"]')).toBeHidden()
  const overflow = await page.evaluate<number>(
    'document.documentElement.scrollWidth - document.documentElement.clientWidth',
  )
  expect(overflow).toBeLessThanOrEqual(0)
  await expect(schedule(page).getByTestId('schedule-item').first()).toBeAttached()
  expect(await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})

test('a project without a dependency says so', async ({ page }) => {
  await page.goto('/work?as=chain&project=atlas')
  await expect(page.getByText('No dependencies', { exact: true })).toBeVisible()
})

test('the schedule axis labels do not touch each other or Now', async ({ page }) => {
  await page.goto('/work?as=chain')
  const axis = schedule(page).locator(
    'div[aria-hidden="true"] > div.font-mono, div[aria-hidden="true"] > div > div.font-mono',
  )
  await expect(axis.first()).toBeVisible()
  const boxes = (
    await Promise.all(
      (await axis.all()).map(async (label) => ({ text: await label.innerText(), box: await label.boundingBox() })),
    )
  ).filter((label) => label.box !== null && label.text !== '')
  expect(boxes.some((label) => label.text === 'Now')).toBe(true)
  const sorted = boxes.toSorted((a, b) => (a.box?.x ?? 0) - (b.box?.x ?? 0))
  for (const [i, label] of sorted.entries()) {
    const next = sorted[i + 1]
    if (!next?.box || !label.box) continue
    expect(next.box.x - (label.box.x + label.box.width), `${label.text} and ${next.text}`).toBeGreaterThanOrEqual(4)
  }
})

test('Needs you to Work: the graph chunk is fetched before the click, its data only by it', async ({ page }) => {
  const RUNS = 7
  const times: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const loaded: string[] = []
    const asked: string[] = []
    const onRead = (request: { url(): string }) => {
      if (request.url().includes('/v1/chain')) asked.push(request.url())
    }
    page.on('request', onRead)
    await page.goto('/needs-you')
    await shellReady(page)
    // the idle preload has run: the graph's code came without anybody asking for the screen
    await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/graph-')))
    await networkQuiet(page)
    expect(asked, 'no page reads Work before it is opened').toEqual([])
    page.off('request', onRead)
    const onRequest = (request: { url(): string }) => {
      if (request.url().endsWith('.js')) loaded.push(request.url())
    }
    page.on('request', onRequest)
    const ms = await page.evaluate<number>(`(async () => {
      const link = [...document.querySelectorAll('nav[aria-label="Primary"] a')].find((a) => a.textContent.includes('Work'))
      const t0 = performance.now()
      link.click()
      for (;;) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const card = document.querySelector('main [data-activatable]')
        if (card && card.getBoundingClientRect().width > 0) return performance.now() - t0
        if (performance.now() - t0 > 5000) return -1
      }
    })()`)
    expect(ms).toBeGreaterThan(0)
    page.off('request', onRequest)
    expect(loaded, 'no script is fetched by the click').toEqual([])
    times.push(ms)
  }
  const median = times.toSorted((a, b) => a - b)[Math.floor(RUNS / 2)] ?? 0
  test.info().annotations.push({
    type: 'needs-you-to-work',
    description: `median ${median.toFixed(0)} ms over ${RUNS} runs: ${times.map((t) => t.toFixed(0)).join(', ')}`,
  })
  console.log(
    `Needs you -> Work: median ${median.toFixed(0)} ms over ${RUNS} runs (${times.map((t) => t.toFixed(0)).join(', ')})`,
  )
})
