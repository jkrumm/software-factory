import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { pulseReasonOf, pulseStateOf } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

/**
 * Work against the seeded server: one table over the open Issues, filtered by the address, drawn as list, board or chain.
 * `GET /v1/flow` is the truth; state and reason are the Pulse's rule over it.
 */
const STATES = ['settling', 'queued', 'working', 'waiting', 'watching'] as const

interface Item {
  id: string
  title: string
  repo: string
  waitReason: string | null
  queue: { kind: string } | null
}
interface Flow {
  states: Record<(typeof STATES)[number], { issues: Item[] }>
  closedRecently: Item[]
}

const openOf = async (apiUrl: string) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  return STATES.flatMap((stored) =>
    flow.states[stored].issues.map((item) => {
      const input = { state: stored, waitReason: item.waitReason, queueKind: item.queue?.kind ?? null }
      return { ...item, state: pulseStateOf(input), reason: pulseReasonOf(input) }
    }),
  )
}

const OUT = join(import.meta.dir, 'out', 'screenshots')
const rows = (page: Page) => page.locator('main [data-activatable][tabindex]')
const summary = (page: Page) => page.getByTestId('work-summary')
const peek = (page: Page) => page.locator('[data-peek-panel]')
const chainNodes = (page: Page) => page.locator('[data-slot="chain-view"] [data-slot="chain-node"]')

test('Work lists every open Issue, and the summary counts them by state', async ({ page, apiUrl }) => {
  const open = await openOf(apiUrl)
  await page.goto('/work')
  await expect(rows(page)).toHaveCount(open.length)
  for (const [state, word] of [
    ['running', 'Running'],
    ['waiting', 'Waiting'],
    ['ready', 'Ready'],
    ['held', 'Held'],
  ] as const) {
    const count = open.filter((item) => item.state === state).length
    await expect(summary(page).getByRole('link', { name: word, exact: true })).toBeVisible()
    await expect(summary(page).locator('[data-slot="stat-cell"]').filter({ hasText: word })).toContainText(
      String(count),
    )
  }
  await expect(summary(page)).toContainText(/can start/)
})

test('the address filters the list by state and reason, as the Pulse links it', async ({ page, apiUrl }) => {
  const open = await openOf(apiUrl)
  const waiting = open.find((item) => item.state === 'waiting')
  if (!waiting) throw new Error('the seed has no waiting Issue')
  const same = open.filter((item) => item.state === 'waiting' && item.reason === waiting.reason)
  await page.goto(`/work?state=waiting&reason=${waiting.reason}`)
  await expect(rows(page)).toHaveCount(same.length)
  await expect(rows(page).filter({ hasText: waiting.title })).toHaveCount(1)
  // each filter is a chip of the table, and removing them lists everything again
  await expect(page).toHaveURL(new RegExp(`state=waiting&reason=${waiting.reason}`))

  await page.goto(`/work?project=${waiting.repo}`)
  await expect(rows(page)).toHaveCount(open.filter((item) => item.repo === waiting.repo).length)

  await summary(page)
    .getByRole('link', { name: /Running/ })
    .click()
  await expect(page).toHaveURL(/state=running/)
  await expect(rows(page)).toHaveCount(
    open.filter((item) => item.repo === waiting.repo && item.state === 'running').length,
  )
})

test('the limit names the reason that holds ready work, with its figures, and opens those rows', async ({
  page,
  apiUrl,
}) => {
  const ready = (await openOf(apiUrl)).filter((item) => item.state === 'ready')
  // the pulse names an Issue by its ref
  const reason = ready[0]?.reason
  if (!reason) throw new Error('the seed has no ready Issue')
  await page.route('**/v1/pulse', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as Record<string, unknown>
    body.limit = {
      reasons: [reason],
      issues: 1,
      ready: ready.length,
      evidence: [{ reason, words: '4 of 4 test slots busy, 7 steps waiting', figures: {} }],
    }
    body.runway = { ...(body.runway as object), ready: ready.length, hours: 7.6 }
    body.stale = false
    body.exceptions = [{ kind: 'stalled', issue: ready[0]?.id, project: null, words: 'the lead has stalled for 3 h' }]
    await route.fulfill({ response, json: body })
  })
  await page.goto('/work')
  await expect(summary(page)).toContainText(/can start, .* of work/)
  await expect(summary(page)).toContainText('4 of 4 test slots busy, 7 steps waiting')
  await expect(page.getByTestId('work-stuck')).toContainText('Stuck: #')
  await expect(page.getByTestId('work-stuck')).toContainText('the lead has stalled for 3 h')
  await page.screenshot({ path: join(OUT, 'work-e2e-1800-limit.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: join(OUT, 'work-e2e-390-limit.png'), animations: 'disabled' })
  await summary(page).locator('a[href*="reason="]').click()
  await expect(page).toHaveURL(new RegExp(`state=ready&reason=${reason}`))
})

test('a new Issue appears in the list without a reload', async ({ page, apiUrl }) => {
  await page.goto('/work')
  await expect(rows(page)).toHaveCount((await openOf(apiUrl)).length)
  await page.evaluate('window.__kept = true')
  const title = `Live work row ${Date.now()}`
  await api(apiUrl, '/signals', { from: 'owner:hermes', repo: 'argo', title })
  await expect(rows(page).filter({ hasText: title })).toBeVisible()
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test('loading, failed, empty and filtered-to-nothing each keep the page and say why', async ({ page }) => {
  const shots = async (name: string) => {
    for (const [width, height] of [
      [1800, 1200],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.screenshot({ path: join(OUT, `work-state-${width}-${name}.png`), animations: 'disabled' })
    }
  }
  // no snapshot of an earlier visit may stand in for the answer
  const fresh = () => page.addInitScript(() => localStorage.removeItem('console-snapshot'))
  await fresh()
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/v1/flow', async (route) => {
    await held
    await route.continue()
  })
  await page.goto('/work')
  await expect(page.getByTestId('work-summary')).toBeVisible()
  await shots('loading')
  const answered = page.waitForResponse('**/v1/flow')
  release()
  await answered
  await page.unrouteAll({ behavior: 'wait' })

  await page.route('**/v1/flow', (route) => route.fulfill({ status: 500, body: 'down' }))
  await page.goto('/work')
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
  await shots('error')
  await page.unroute('**/v1/flow')

  await page.route('**/v1/flow', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { states: Record<string, { count: number; issues: unknown[] }> }
    for (const column of Object.values(body.states)) {
      column.count = 0
      column.issues = []
    }
    await route.fulfill({ response, json: body })
  })
  await page.goto('/work')
  await expect(page.getByText('No Issue is open. One shows here when it is filed.')).toBeVisible()
  await expect(page.getByTestId('work-summary')).not.toContainText('can start')
  await shots('empty')
  await page.unroute('**/v1/flow')

  await page.goto('/work?project=nowhere')
  await expect(rows(page)).toHaveCount(0)
  await shots('filtered-empty')
})

test('the chain says when it cannot be read', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('console-snapshot'))
  await page.route('**/v1/chain', (route) => route.fulfill({ status: 500, body: 'down' }))
  await page.goto('/work?as=chain')
  await expect(page.getByText('Could not load the chain.')).toBeVisible()
  await expect(page.getByText('The server answered 500.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
})

test('what closed lately is listed once the state filter asks for it', async ({ page, apiUrl }) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  await page.goto('/work?state=closed')
  await expect(rows(page)).toHaveCount(flow.closedRecently.length)
})

test('a row opens its Issue in the peek and Escape leaves the list as it was', async ({ page, apiUrl }) => {
  const item = (await openOf(apiUrl)).find((issue) => issue.state === 'running')
  if (!item) throw new Error('the seed has no running Issue')
  await page.goto('/work?state=running')
  await rows(page).filter({ hasText: item.title }).getByText(item.title).click()
  await expect(peek(page).getByRole('heading', { level: 1, name: item.title })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('peek')).toBe(`issues/${item.id.replace('issue_', '')}`)
  expect(new URL(page.url()).searchParams.get('state')).toBe('running')
  await page.keyboard.press('Escape')
  await expect(peek(page)).toBeHidden()
  await expect(page).toHaveURL(/\/work\?state=running$/)
})

test('the board draws a column per state with the cards of the filter', async ({ page, apiUrl }) => {
  const open = await openOf(apiUrl)
  await page.goto('/work')
  await page.getByRole('tab', { name: 'Board' }).click()
  await expect(page).toHaveURL(/as=board/)
  const board = page.locator('[data-slot="board"]')
  await expect(board.locator('[data-slot="kanban-card"]')).toHaveCount(open.length)
  await expect(board.locator('[data-slot="board-column"]')).toHaveCount(4)
  await board.locator('[data-slot="kanban-target"]').first().click()
  await expect(peek(page)).toBeVisible()
})

test('the chain is a view of Work, and the filter narrows it', async ({ page }) => {
  await page.goto('/work?as=chain')
  await expect(chainNodes(page).first()).toBeVisible()
  const all = await chainNodes(page).count()
  await page.goto('/work?as=chain&project=quartz')
  await expect(chainNodes(page).first()).toBeVisible()
  expect(await chainNodes(page).count()).toBeLessThan(all)
})

test('/chain and the old Overview list links land on Work with their filters', async ({ page }) => {
  await page.goto('/chain?project=quartz')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('as')).toBe('chain')
  expect(new URL(page.url()).searchParams.get('project')).toBe('quartz')

  await page.goto('/?state=queued&project=argo')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('state')).toBe('ready,held')
  expect(new URL(page.url()).searchParams.get('project')).toBe('argo')

  await page.goto('/?show=held&origin=factory')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('state')).toBe('held')
  expect(new URL(page.url()).searchParams.get('origin')).toBe('factory')
  await expect(page.getByTestId('pulse-answers')).toHaveCount(0)

  await page.goto('/flow?state=checking')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('reason')).toBe('watching')
})

const VIEWS = [
  { name: 'work', path: '/work' },
  { name: 'work-waiting', path: '/work?state=waiting' },
  { name: 'work-board', path: '/work?as=board' },
  { name: 'work-chain', path: '/work?as=chain' },
] as const

for (const [width, height] of [
  [1800, 1200],
  [1280, 800],
  [900, 1200],
  [390, 844],
] as const) {
  test.describe(`at ${width}`, () => {
    test.use({ viewport: { width, height } })

    test('every view draws in both themes and nothing scrolls the page sideways', async ({ page }) => {
      for (const scheme of ['dark', 'light'] as const) {
        await page.emulateMedia({ colorScheme: scheme })
        for (const { name, path } of VIEWS) {
          await page.goto(path)
          await networkQuiet(page)
          await expect(summary(page)).toBeVisible()
          await page.screenshot({ path: join(OUT, `work-e2e-${width}-${scheme}-${name}.png`), animations: 'disabled' })
          expect(await page.evaluate('document.documentElement.scrollWidth - window.innerWidth')).toBeLessThanOrEqual(0)
        }
      }
    })
  })
}
