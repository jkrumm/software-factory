import { join } from 'node:path'
import type { Page } from '@playwright/test'
import {
  type CapacityLoopModel,
  limitName,
  type MachinesModel,
  type PulseModel,
  type ThroughputModel,
} from '@software-factory/contract'
import { limitHeadline, STATE_WORDS } from '../../apps/console/src/lib/capacity.ts'
import { classRows, hoursWords, mibWords, windowName } from '../../apps/console/src/lib/throughput.ts'
import { expect, test } from './fixtures.ts'
import { expectAbout } from './hints.ts'
import { machinesFixture, serveMachines } from './machines-fixture.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

const OUT = join(import.meta.dir, 'out', 'screenshots')

const read = (apiUrl: string, hours: number) => api<ThroughputModel>(apiUrl, `/v1/throughput?hours=${hours}`)
const table = (page: Page, name: string) => page.getByRole('table', { name })
const open = (page: Page, title: RegExp) => page.getByRole('button', { name: title }).click()
const controls = (page: Page) =>
  page
    .locator('[data-slot="section"]')
    .filter({ has: page.getByRole('heading', { name: 'Machines', level: 2 }) })
    .locator('[data-slot="section-controls"]')
const settled = async (page: Page) => {
  await expect(page.getByRole('heading', { name: 'Figures', level: 1 })).toBeVisible()
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await networkQuiet(page)
}
const OVERHANG = `[...document.querySelectorAll('main *')].filter((el) => !el.closest('.sr-only, [data-slot^="scroll-area"]') && el.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 5).map((el) => el.tagName + '.' + String(el.className).slice(0, 60))`

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1180, height: 820 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
]) {
  for (const scheme of ['dark', 'light'] as const) {
    test(`the page reads inside ${viewport.width}x${viewport.height}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize(viewport)
      await page.goto('/factory')
      await settled(page)
      await expect(page.getByTestId('factory-limit')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'CPU hours by machine', level: 3 })).toBeVisible()
      await expect(page.getByTestId('page-head').getByRole('link', { name: 'Subscriptions' })).toBeVisible()
      expect(await page.evaluate(OVERHANG)).toEqual([])
      await page.screenshot({
        path: join(OUT, `factory-${viewport.width}-${scheme}.png`),
        fullPage: true,
        animations: 'disabled',
      })
    })
  }
}

test('busy machines cut no row text on a phone, and say why under the list', async ({ page }) => {
  const reason = 'memory pressure is warning, and the swapout rate is over its ceiling'
  const busy = machinesFixture()
  await serveMachines(page)
  await page.route('**/v1/machines', (route) =>
    route.fulfill({
      json: { ...busy, machines: busy.machines.map((m) => ({ ...m, state: 'constrained', reason })) },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/factory')
  await settled(page)
  await expect(page.getByRole('main')).toContainText(reason)
  const cut = await page.evaluate(
    `[...document.querySelectorAll('[data-slot="row-list-label"], [data-slot="row-list-detail"], [data-slot="row-list-value"]')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)`,
  )
  expect(cut).toEqual([])
})

const card = (page: Page, name: string) =>
  page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name, level: 3 }) })

test('three machines: the shares, the rows, the away stretch and what stays on the mini, all in the window', async ({
  page,
}) => {
  await serveMachines(page)
  await page.goto('/factory')
  await settled(page)
  const shares = page.getByTestId('factory-shares')
  await expect(shares).toHaveText(
    'Over 24 hours the mini did 60 % of the test work, the VPS 30 % and the MacBook 10 %.',
  )
  const rows = card(page, 'Who does the work')
  await expect(rows).toContainText('VPS')
  await expect(rows).toContainText('MacBook')
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.screenshot({ path: join(OUT, 'factory-three-machines-1800.png'), animations: 'disabled' })
  // the machines' share of the work is in view without scrolling
  await expect(shares).toBeInViewport({ ratio: 1 })
  await expect(rows).toContainText('2/6 steps · 1 red run')
  // the shares stand once, in the sentence
  await expect(rows).not.toContainText('share')
  await expect(rows).toContainText('Away')
  await expect(rows).toContainText('seen 3 h ago')
  await expect(page.getByTestId('away-macbook')).toContainText('MacBook: when it took steps')
  await expect(page.getByTestId('away-macbook')).toContainText('Away, off or full')
  await expect(card(page, 'CPU hours by machine')).toContainText('over 24 hours')
  const stays = card(page, 'Still on the mini')
  await expect(stays).toContainText('Needs something only the mini has')
  await page.getByRole('button', { name: /^Largest steps of each/ }).click()
  await expect(page.getByText('argo e2e')).toBeVisible()
  await controls(page).getByRole('button', { name: '7 days', exact: true }).click()
  await expect(shares).toContainText('the mini did 72 % of the test work')
  await expect(card(page, 'Who does the work')).toContainText('CPU, red runs: 7 days')
  await expect(card(page, 'CPU hours by machine')).toContainText('over 7 days')
  await expect(stays).toContainText('CPU over 7 days')
  expect(await page.locator('main').innerText()).not.toMatch(/placement|\bbench\b|slot aim/i)
})

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1180, height: 820 },
  { width: 390, height: 844 },
]) {
  for (const scheme of ['dark', 'light'] as const) {
    test(`the machines of three read inside ${viewport.width}x${viewport.height}, ${scheme}`, async ({ page }) => {
      await serveMachines(page)
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize(viewport)
      await page.goto('/factory?hours=7d')
      await settled(page)
      expect(await page.evaluate(OVERHANG)).toEqual([])
      const section = page
        .locator('[data-slot="section"]')
        .filter({ has: page.getByRole('heading', { name: 'Machines', level: 2 }) })
        .first()
      // every strip starts and ends where the chart's plot does: one time axis
      const extents = await section.evaluate((root) => {
        const card = [...root.querySelectorAll('[data-slot="chart-card"]')].at(0) as HTMLElement
        return [...card.querySelectorAll('[data-basalt-chart]')].map((chart) => {
          const rects = [...chart.querySelectorAll('svg line, svg rect, svg path')].map((n) =>
            n.getBoundingClientRect(),
          )
          const wide = rects.filter((r) => r.width > 0)
          const c = chart.getBoundingClientRect()
          return {
            left: Math.round(Math.min(...wide.map((r) => r.left)) - c.left),
            right: Math.round(c.right - Math.max(...wide.map((r) => r.right))),
            x: Math.round(c.left),
            w: Math.round(c.width),
          }
        })
      })
      // the strips leave the bars their room
      expect((await section.locator('[data-slot="chart-card"] svg').first().boundingBox())?.height).toBeGreaterThan(100)
      const [chart, ...strips] = extents.map((e) => ({ from: e.x + e.left, to: e.x + e.w - e.right }))
      expect(strips).toHaveLength(2)
      for (const strip of strips) {
        expect(Math.abs(strip.from - (chart?.from ?? 0))).toBeLessThanOrEqual(2)
        expect(Math.abs(strip.to - (chart?.to ?? 0))).toBeLessThanOrEqual(2)
      }
      await section.screenshot({ path: join(OUT, `machines-${viewport.width}-${scheme}.png`), animations: 'disabled' })
    })
  }
}

test('the machine reads say when they are empty and when they failed', async ({ page }) => {
  await serveMachines(page)
  await page.route('**/v1/machine-use?**', (route) =>
    route.fulfill({
      json: {
        at: new Date().toISOString(),
        hours: 24,
        from: new Date().toISOString(),
        machines: [],
        series: { bucket: 'hour', points: [] },
        miniCauses: [],
      },
    }),
  )
  await page.goto('/factory')
  await settled(page)
  await expect(page.getByTestId('factory-shares')).toHaveText('Over 24 hours no test work was measured.')
  await expect(card(page, 'CPU hours by machine')).toContainText('No step ran in this window.')
  await expect(page.getByRole('main')).toContainText('No step ran on the mini in this window.')
  await page.route('**/v1/machine-use?**', (route) => route.fulfill({ status: 500, json: {} }))
  // the snapshot of the empty answer would stand in for the failed one
  await page.addInitScript(() => localStorage.clear())
  await page.reload()
  // the cards of one read share its Retry; each says it failed
  for (const name of ['Who does the work', 'CPU hours by machine', 'Still on the mini'])
    await expect(page.getByText(`Could not load “${name}”.`)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('main').getByRole('button', { name: /retry/i }).first()).toBeVisible()
})

test('each machine says its state, and the likely limit is the pulse’s', async ({ page, apiUrl }) => {
  const machines = await api<MachinesModel>(apiUrl, '/v1/machines')
  const pulse = await api<PulseModel>(apiUrl, '/v1/pulse')
  await page.goto('/factory')
  await settled(page)
  const rows = card(page, 'Who does the work')
  for (const machine of machines.machines) {
    await expect(rows).toContainText(machine.name)
    await expect(rows).toContainText(STATE_WORDS[machine.state])
  }
  await expect(page.getByRole('main')).toContainText(limitHeadline(pulse.limit))
  expect(await page.locator('main').innerText()).not.toMatch(/issue_\d+|lead-\d+/)
})

test('the host detail holds the five charts and the largest processes, and opens on request', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 24)
  await page.goto('/factory')
  await open(page, /^Host history/)
  await expect(page.getByRole('heading', { name: 'mini: CPU and memory', level: 3 })).toBeVisible()
  for (const name of ['CPU busy', 'Memory used', 'Swap used', 'Memory pressure', 'Load average'])
    await expect(page.getByRole('img', { name: new RegExp(`^${name}.*, last \\d+ h$`) })).toBeVisible()
  const processes = table(page, 'Notable processes')
  await expect(processes.locator('tbody tr')).toHaveCount(Math.min(5, model.host.topProcesses.length))
})

test('the queue over time is drawn only once opened, with its own series and 30 days', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto('/factory')
  await settled(page)
  await expect(page.getByTestId('flow-trend')).toHaveCount(0)
  await open(page, /^Queue over time/)
  const chart = page.getByTestId('flow-trend')
  await expect(chart.getByRole('heading', { name: 'Shipped over time' })).toBeVisible()
  await chart.getByRole('tab', { name: 'Waiting' }).click()
  await chart.getByRole('button', { name: '30 d', exact: true }).click()
  await expect(page).toHaveURL(/series=waiting/)
  await expect(page).toHaveURL(/w\.trend\.window=30d/)
  await expect(chart.getByRole('heading', { name: 'Waiting over time' })).toBeVisible()
  await networkQuiet(page)
  await chart.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(OUT, 'factory-1800-queue-over-time.png'), animations: 'disabled' })
})

test('the queue detail lists each reason with its hours', async ({ page, apiUrl }) => {
  const model = await read(apiUrl, 24)
  await page.goto('/factory')
  await open(page, /^Queue and lead time/)
  const rows = table(page, 'Queue hours by reason').locator('tbody tr')
  await expect(rows).toHaveCount(model.answers.queue.byReason.length)
  for (const reason of model.answers.queue.byReason) {
    const line = rows.filter({ hasText: limitName(reason.kind) })
    await expect(line).toContainText(hoursWords(reason.hours))
  }
  if (model.lead.closed === 0) await expect(page.getByText('No Issue with a lead closed in this window.')).toBeVisible()
  else await expect(table(page, 'Lead time split')).toBeVisible()
})

test('the cost detail: the eight classes with the API figures, and a project opens its page', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 24)
  await page.goto('/factory')
  await open(page, /^Memory by class and tenant/)
  const classes = table(page, 'Footprint by process class').locator('tbody tr')
  await expect(classes).toHaveCount(8)
  for (const row of classRows(model)) {
    const line = classes.filter({ hasText: row.label })
    await expect(line.first()).toContainText(mibWords(row.footprintMib))
  }
  await expect(table(page, 'Memory by tenant').locator('tbody tr')).toHaveCount(model.host.byTenant.length)
  await table(page, 'Memory by project').getByRole('link', { name: 'argo' }).click()
  await expect(page).toHaveURL(/\/products\/argo$/)
})

test('the scorecard, the improvements ledger and the capacity loop list what the API computed', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 168)
  const loop = await api<CapacityLoopModel>(apiUrl, '/v1/capacity-loop?days=7')
  await page.goto('/factory?hours=168')
  await open(page, /^Project scorecard/)
  await expect(table(page, 'One row per project').locator('tbody tr')).toHaveCount(model.project.length)
  await open(page, /^Improvements ledger/)
  await expect(table(page, 'Improvement findings').locator('tbody tr')).toHaveCount(model.improvements.length)
  await open(page, /^Capacity loop/)
  await expect(table(page, 'Peak memory by step').locator('tbody tr')).toHaveCount(loop.topSteps.length)
  await expect(page.getByText(`${loop.reaped.total} processes of closed attempts ended by the`)).toBeVisible()
})

test('the window switch sets the URL; the fortnight is cut by the epoch and says where it starts', async ({
  page,
  apiUrl,
}) => {
  const day = await read(apiUrl, 24)
  const fortnight = await read(apiUrl, 336)
  if (!day.epoch) throw new Error('Expected a counting epoch')
  expect(fortnight.epoch?.cut).toBe(true)
  await page.goto('/factory')
  const since = await page.evaluate(
    (at) =>
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(at)),
    day.epoch.at,
  )
  await expectAbout(page, 'Machines', `Counting since ${since}.`)
  await controls(page).getByRole('button', { name: '14 days', exact: true }).click()
  await expect(page).toHaveURL(/\/factory\?hours=14d$/)
  await expectAbout(page, 'Machines', `the ${windowName(336)} window starts there`)
  await page.goto('/capacity?hours=5')
  await expectAbout(page, 'Machines', `Counting since ${since}.`)
})

test('the old addresses redirect with their filters', async ({ page }) => {
  await page.goto('/throughput?hours=168')
  await expect(page).toHaveURL(/\/factory\?hours=7d$/)
  await expect(controls(page).getByRole('button', { name: '7 days', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.goto('/accounts?lane=interactive')
  await expect(page).toHaveURL(/\/limits\/subscriptions/)
  await page.goto('/improve?days=30')
  await expect(page).toHaveURL(/\/factory\?days=30d$/)
  await page.goto('/capacity?hours=336&lane=bulk')
  await expect(page).toHaveURL(/\/factory\?hours=14d/)
  await page.goto('/targets?days=90')
  await expect(page).toHaveURL(/\/factory\?days=90d$/)
})
