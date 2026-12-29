import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { pulseReasonOf, pulseStateOf } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

/**
 * Work against the seeded server: five counts, then a tab per list (Moving, Held, Done) and the chain, one line per Issue.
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
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const MOVING = ['running', 'proving', 'waiting', 'ready']
const peek = (page: Page) => page.locator('[data-peek-panel]')
const chainNodes = (page: Page) => page.locator('[data-slot="chain-view"] [data-slot="chain-node"]')

test('Moving lists the at work, proving, waiting and ready Issues, and the five counts cover every open one', async ({
  page,
  apiUrl,
}) => {
  const open = await openOf(apiUrl)
  await page.goto('/work')
  await expect(tab(page, 'Moving')).toHaveAttribute('aria-selected', 'true')
  // and it shows: the selected tab is filled, the others are not
  await expect(tab(page, 'Moving')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(tab(page, 'Held')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(rows(page)).toHaveCount(open.filter((item) => MOVING.includes(item.state)).length)
  for (const [state, word] of [
    ['running', 'At work'],
    ['proving', 'Proving'],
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
  // a count and its word, nothing of the longest wait or the limit
  await expect(summary(page)).not.toContainText('longest')
  await expect(summary(page)).not.toContainText('Limit')
  await expect(page.getByTestId('work-stuck')).toHaveCount(0)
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
  await expect(rows(page)).toHaveCount(
    open.filter((item) => item.repo === waiting.repo && MOVING.includes(item.state)).length,
  )

  await summary(page)
    .getByRole('link', { name: /At work/ })
    .click()
  await expect(page).toHaveURL(/state=running/)
  await expect(rows(page)).toHaveCount(
    open.filter((item) => item.repo === waiting.repo && item.state === 'running').length,
  )
})

test('search and the filters narrow a tab, and a line is one line at 1800', async ({ page, apiUrl }) => {
  const moving = (await openOf(apiUrl)).filter((item) => MOVING.includes(item.state))
  const first = moving[0]
  if (!first) throw new Error('the seed has no moving Issue')
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto('/work')
  await expect(rows(page)).toHaveCount(moving.length)

  // every line is as tall as the first, whatever its title or why: one line, no second sentence under it
  const heights = await rows(page).evaluateAll((all) =>
    all.map((row) => Math.round(row.getBoundingClientRect().height)),
  )
  expect(new Set(heights).size).toBe(1)
  expect(heights[0]).toBeLessThanOrEqual(48)
  // origin, seat and the age bar stay off until the column menu turns them on
  const heads = page.locator('main [role="columnheader"]')
  for (const word of ['Issue', 'State', 'Why', 'Project', 'Age'])
    await expect(heads.filter({ hasText: new RegExp(`^${word}`) })).toHaveCount(1)
  for (const word of ['Origin', 'Seat', 'Age bar']) await expect(heads.filter({ hasText: word })).toHaveCount(0)

  // search finds an Issue by its title
  const search = page.getByRole('searchbox').first()
  await search.fill(first.title)
  await expect(rows(page).filter({ hasText: first.title }).first()).toBeVisible()
  await expect(rows(page)).toHaveCount(moving.filter((item) => item.title.includes(first.title)).length)
  await page.screenshot({ path: join(OUT, 'work-e2e-1800-search.png'), animations: 'disabled' })

  // a state filter in the address narrows the tab the same way
  await page.goto(`/work?state=${first.state}`)
  await expect(rows(page)).toHaveCount(moving.filter((item) => item.state === first.state).length)
})

test('a new Issue appears in the list without a reload', async ({ page, apiUrl }) => {
  await page.goto('/work')
  await expect(rows(page)).toHaveCount((await openOf(apiUrl)).filter((item) => MOVING.includes(item.state)).length)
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
  await expect(page.getByText('Nothing is moving.')).toBeVisible()
  await expect(page.getByTestId('work-summary')).not.toContainText('Limit')
  await shots('empty')
  // not `unroute`: it forgets a handler still in flight, which the fixture can then no longer silence
  await page.unrouteAll({ behavior: 'ignoreErrors' })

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

test('Held lists the held Issues and Done what closed in the last day, each with how it ended', async ({
  page,
  apiUrl,
}) => {
  const open = await openOf(apiUrl)
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  await page.goto('/work')
  await tab(page, 'Held').click()
  await expect(page).toHaveURL(/as=held/)
  await expect(rows(page)).toHaveCount(open.filter((item) => item.state === 'held').length)
  await tab(page, 'Done').click()
  await expect(page).toHaveURL(/as=done/)
  await expect(rows(page)).toHaveCount(flow.closedRecently.length)
  // a closed Issue says in its why column how it ended
  if (flow.closedRecently.length > 0) await expect(rows(page).first()).toContainText(/Done|Dropped|Healed|Cancelled/)
  await tab(page, 'Moving').click()
  await expect(rows(page)).toHaveCount(open.filter((item) => MOVING.includes(item.state)).length)
})

test('a count opens its list: Held its tab, the others a filter of Moving', async ({ page }) => {
  await page.goto('/work?as=done')
  await summary(page).getByRole('link', { name: 'Held', exact: true }).click()
  await expect(page).toHaveURL(/as=held/)
  await summary(page).getByRole('link', { name: 'Ready', exact: true }).click()
  await expect(page).toHaveURL(/state=ready/)
  expect(new URL(page.url()).searchParams.get('as')).toBeNull()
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
  // Held is a tab of its own: what Ready and Held made of an old "not started" link is the Ready Issues
  expect(new URL(page.url()).searchParams.get('state')).toBe('ready')
  expect(new URL(page.url()).searchParams.get('project')).toBe('argo')

  await page.goto('/?show=held&origin=factory')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('as')).toBe('held')
  expect(new URL(page.url()).searchParams.get('origin')).toBe('factory')
  await expect(page.getByTestId('pulse-answers')).toHaveCount(0)

  await page.goto('/flow?state=checking')
  await expect(page).toHaveURL(/\/work\?/)
  expect(new URL(page.url()).searchParams.get('state')).toBe('proving')
})

test('the retired board, list and state addresses lead to the tab that holds them', async ({ page, apiUrl }) => {
  const open = await openOf(apiUrl)
  const moving = open.filter((item) => MOVING.includes(item.state)).length
  const flow = await api<Flow>(apiUrl, '/v1/flow')

  // the board's columns are the tabs: as=board and as=list are Moving
  for (const old of ['board', 'list']) {
    await page.goto(`/work?as=${old}`)
    await expect(page).toHaveURL(/\/work$/)
    await expect(tab(page, 'Moving')).toHaveAttribute('aria-selected', 'true')
    await expect(rows(page)).toHaveCount(moving)
  }

  // a state filter that names only Held or only Closed is that tab
  await page.goto('/work?state=held')
  await expect(page).toHaveURL(/\/work\?as=held$/)
  await expect(rows(page)).toHaveCount(open.filter((item) => item.state === 'held').length)
  await page.goto('/work?as=board&state=closed&project=argo')
  await expect(page).toHaveURL(/as=done/)
  expect(new URL(page.url()).searchParams.get('project')).toBe('argo')
  expect(new URL(page.url()).searchParams.get('state')).toBeNull()
  await page.goto('/work?state=closed')
  await expect(rows(page)).toHaveCount(flow.closedRecently.length)

  // Held beside the moving states narrows Moving to those
  await page.goto('/?state=queued')
  await expect(page).toHaveURL(/state=ready$/)
})

const VIEWS = [
  { name: 'work', path: '/work' },
  { name: 'work-waiting', path: '/work?state=waiting' },
  { name: 'work-held', path: '/work?as=held' },
  { name: 'work-done', path: '/work?as=done' },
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
