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
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

const OUT = join(import.meta.dir, 'out', 'screenshots')

const read = (apiUrl: string, hours: number) => api<ThroughputModel>(apiUrl, `/v1/throughput?hours=${hours}`)
const table = (page: Page, name: string) => page.getByRole('table', { name })
const open = (page: Page, title: RegExp) => page.getByRole('button', { name: title }).click()
const controls = (page: Page) => page.locator('[data-slot="page-bar-controls"]')
const settled = async (page: Page) => {
  await expect(page.getByRole('heading', { name: 'Capacity', level: 1 })).toBeVisible()
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await networkQuiet(page)
}
const OVERHANG = `[...document.querySelectorAll('main *')].filter((el) => !el.closest('.sr-only, [data-slot^="scroll-area"]') && el.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 5).map((el) => el.tagName + '.' + String(el.className).slice(0, 60))`

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
]) {
  for (const scheme of ['dark', 'light'] as const) {
    test(`the page reads inside ${viewport.width}x${viewport.height}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize(viewport)
      await page.goto('/capacity')
      await settled(page)
      await expect(page.getByRole('heading', { name: 'Likely limit', level: 3 })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'mini: CPU and memory', level: 3 })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Subscriptions' })).toBeVisible()
      expect(await page.evaluate(OVERHANG)).toEqual([])
      await page.screenshot({
        path: join(OUT, `capacity-${viewport.width}-${scheme}.png`),
        fullPage: true,
        animations: 'disabled',
      })
    })
  }
}

for (const viewport of [
  { width: 1800, height: 1200 },
  { width: 1280, height: 800 },
  { width: 900, height: 1200 },
  { width: 390, height: 844 },
]) {
  for (const scheme of ['dark', 'light'] as const) {
    test(`Targets under its new name inside ${viewport.width}x${viewport.height}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize(viewport)
      await page.goto('/targets')
      await expect(page.getByRole('heading', { name: 'Targets', level: 1 })).toBeVisible()
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
      await networkQuiet(page)
      expect(await page.evaluate(OVERHANG)).toEqual([])
      await page.screenshot({
        path: join(OUT, `targets-${viewport.width}-${scheme}.png`),
        fullPage: true,
        animations: 'disabled',
      })
    })
  }
}

test('busy machines cut no row text on a phone, and say why under the list', async ({ page }) => {
  const reason = 'memory pressure is warning, and the swapout rate is over its ceiling'
  const entry = (name: string, role: string, state: string, why: string | null) => ({
    name,
    role,
    state,
    reason: why,
    usage: { cpuBusyPct: 100, memoryUsedPct: 100, memoryPressure: 'warning' },
    load: 127.2,
    loadCeiling: 36,
    swapUsedPct: 12,
    steps: { running: [], waiting: ['a step'], slots: 4 },
    lastContactAt: new Date(Date.now() - 40 * 60_000).toISOString(),
  })
  await page.route('**/v1/machines', (route) =>
    route.fulfill({
      json: {
        at: new Date().toISOString(),
        machines: [
          entry('mini', 'factory', 'constrained', reason),
          entry('vps', 'step-host', 'constrained', 'load 14 is over its ceiling of 12'),
          entry('macbook', 'runner-mode', 'off', 'no answer for 40 min'),
        ],
      },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/capacity')
  await settled(page)
  await expect(page.getByRole('main')).toContainText(reason)
  const cut = await page.evaluate(
    `[...document.querySelectorAll('[data-slot="row-list-label"], [data-slot="row-list-detail"], [data-slot="row-list-value"]')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)`,
  )
  expect(cut).toEqual([])
  await page.screenshot({ path: join(OUT, 'capacity-390-busy.png'), animations: 'disabled' })
})

test('each resource says available, constrained or off, and the likely limit is the pulse’s', async ({
  page,
  apiUrl,
}) => {
  const machines = await api<MachinesModel>(apiUrl, '/v1/machines')
  const pulse = await api<PulseModel>(apiUrl, '/v1/pulse')
  await page.goto('/capacity')
  await settled(page)
  const resources = page.locator('[data-slot="card"]').filter({ has: page.getByRole('heading', { name: 'Resources' }) })
  for (const machine of machines.machines) {
    await expect(resources).toContainText(machine.name)
    await expect(resources).toContainText(STATE_WORDS[machine.state])
  }
  await expect(resources).toContainText('Subscriptions')
  await expect(page.getByRole('main')).toContainText(limitHeadline(pulse.limit))
  await expect(page.getByRole('main')).toContainText(
    `${pulse.states.waiting.count} in work on a wait, ${pulse.states.held.count} cannot start`,
  )
  await expect(page.getByRole('link', { name: 'Open Work' })).toBeVisible()
  await expect(page.getByText(/issue_\d+|lead-\d+/)).toHaveCount(0)
})

test('the host detail holds the five charts and the largest processes, and opens on request', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 24)
  await page.goto('/capacity')
  await open(page, /^Host history/)
  for (const name of ['CPU busy', 'Memory used', 'Swap used', 'Memory pressure', 'Load average'])
    await expect(page.getByRole('img', { name: new RegExp(`^${name}.*, last \\d+ h$`) })).toBeVisible()
  const processes = table(page, 'Notable processes')
  await expect(processes.locator('tbody tr')).toHaveCount(Math.min(5, model.host.topProcesses.length))
})

test('the queue over time is drawn only once opened, with its own series and 30 days', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto('/capacity')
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
  await page.screenshot({ path: join(OUT, 'capacity-1800-queue-over-time.png'), animations: 'disabled' })
})

test('the queue detail lists each reason with its hours', async ({ page, apiUrl }) => {
  const model = await read(apiUrl, 24)
  await page.goto('/capacity')
  await open(page, /^Queue and lead time/)
  const rows = table(page, 'Hours in the queue by reason').locator('tbody tr')
  await expect(rows).toHaveCount(model.answers.queue.byReason.length)
  for (const reason of model.answers.queue.byReason) {
    const line = rows.filter({ hasText: limitName(reason.kind) })
    await expect(line).toContainText(hoursWords(reason.hours))
  }
  if (model.lead.closed === 0) await expect(page.getByText('No Issue with a lead closed in this window.')).toBeVisible()
  else await expect(table(page, "Where a lead's time goes")).toBeVisible()
})

test('the cost detail: the seven classes with the API figures, and a project opens its page', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 24)
  await page.goto('/capacity')
  await open(page, /^Memory by class and tenant/)
  const classes = table(page, 'Footprint by process class').locator('tbody tr')
  await expect(classes).toHaveCount(7)
  for (const row of classRows(model)) {
    const line = classes.filter({ hasText: row.label })
    await expect(line.first()).toContainText(mibWords(row.footprintMib))
  }
  await expect(table(page, 'Memory by tenant').locator('tbody tr')).toHaveCount(model.host.byTenant.length)
  await table(page, 'Memory by project').getByRole('link', { name: 'argo' }).click()
  await expect(page).toHaveURL(/\/projects\/argo$/)
})

test('the scorecard, the improvements ledger and the capacity loop list what the API computed', async ({
  page,
  apiUrl,
}) => {
  const model = await read(apiUrl, 168)
  const loop = await api<CapacityLoopModel>(apiUrl, '/v1/capacity-loop?days=7')
  await page.goto('/capacity?hours=168')
  await open(page, /^Project scorecard/)
  await expect(table(page, 'One row per project').locator('tbody tr')).toHaveCount(model.project.length)
  await open(page, /^Improvements ledger/)
  await expect(table(page, 'Improvement findings').locator('tbody tr')).toHaveCount(model.improvements.length)
  await open(page, /^Capacity loop/)
  await expect(
    table(page, 'Test-slot steps with the largest peak memory in the window').locator('tbody tr'),
  ).toHaveCount(loop.topSteps.length)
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
  await page.goto('/capacity')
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
  await expect(page.getByText(`Counting since ${since}.`, { exact: true })).toBeVisible()
  await controls(page).getByRole('button', { name: '14 days', exact: true }).click()
  await expect(page).toHaveURL(/\/capacity\?hours=14d$/)
  await expect(page.getByText(`the ${windowName(336)} window starts there`, { exact: false })).toBeVisible()
  await page.goto('/capacity?hours=5')
  await expect(page.getByText(`Counting since ${since}.`, { exact: true })).toBeVisible()
})

test('the old addresses redirect with their filters', async ({ page }) => {
  await page.goto('/throughput?hours=168')
  await expect(page).toHaveURL(/\/capacity\?hours=7d$/)
  await expect(controls(page).getByRole('button', { name: '7 days', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.goto('/accounts?lane=interactive')
  await expect(page).toHaveURL(/\/capacity\?lane=interactive$/)
  await page.goto('/improve?days=30')
  await expect(page).toHaveURL(/\/targets\?days=30d$/)
})
