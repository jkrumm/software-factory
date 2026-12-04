import type { Page } from '@playwright/test'
import { REASONS, type ReasonCount, type ReasonKind, reasonOf } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { expectHint } from './hints.ts'
import { pickFilter } from './shell-support.ts'
import { api } from './seed.ts'

/**
 * The Flow page against the seeded server: the numbers, the trend chart and the list of Issues a filter opens. The files
 * run in order (`artifact`, `flow`, `needs-you`, ...): the live test adds Issues, and the others read the counts from the
 * API at the moment they run.
 */
const STATES = ['settling', 'queued', 'working', 'waiting', 'watching'] as const
type State = (typeof STATES)[number]
/** A count, or Running, the share of In work a lead works on now. */
type Word = ReasonCount | 'running'
const ORIGIN_WORD: Record<string, string> = {
  you: 'You',
  application: 'Application',
  infrastructure: 'Infrastructure',
  github: 'GitHub',
  feedback: 'Feedback',
  factory: 'Factory',
}

interface Item {
  id: string
  title: string
  repo: string
  origin: string
  kind: string
  waitReason?: string | null
  queue?: { kind: string } | null
}
interface Flow {
  states: Record<State, { count: number; issues: Item[] }>
  work: Record<Word | 'notStarted' | 'inWork', number>
  closedRecently: Item[]
  trend: { states: Record<State, number[]>; shipped: number[]; shippedBefore: number }
}

const flowOf = (apiUrl: string) => api<Flow>(apiUrl, '/v1/flow')
const open = (flow: Flow, keep: (item: Item) => boolean = () => true): Item[] =>
  STATES.flatMap((state) => flow.states[state].issues).filter(keep)

/** The Issues under one count (or Running), as the strip and the stat cards count them (`reasonOf`), in the order the server sent them. */
const issuesOf = (flow: Flow, word: Word): Item[] =>
  STATES.flatMap((state) =>
    flow.states[state].issues.filter((item) => {
      const row = reasonOf({ state, waitReason: item.waitReason ?? null, queueKind: item.queue?.kind ?? null })
      return word === 'running' ? row?.kind === 'working' : row?.count === word
    }),
  )

/** The Flow page's list of Issues: collapsed until a filter is set, then one row per Issue. */
const list = (page: Page) => page.getByTestId('flow-list')
const rows = (page: Page) => list(page).getByTestId('flow-row')
const row = (page: Page, title: string) => rows(page).filter({ hasText: title })

/** Picks `label` in the page bar's Project or Origin list (`All` clears); an option carries its count. */
const pick = (page: Page, group: 'Project' | 'Origin', label: string) =>
  pickFilter(page, group, new RegExp(`^${label}( \\(\\d+\\))?$`))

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
  await expect(list(page)).toHaveCount(0)
  // side by side: the work card and the oldest waits share a row, as do the limit, the runway and shipped
  const y = async (id: string) => Math.round((await page.getByTestId(`pulse-${id}`).boundingBox())?.y ?? -1)
  expect(await y('work')).toBe(await y('oldest'))
  expect(await y('limit')).toBe(await y('runway'))
  expect(await y('limit')).toBe(await y('shipped'))
})

test('each state of the work bar lists its Issues, and the list closes again', async ({ page, apiUrl }) => {
  const pulse = await pulseOf(apiUrl)
  await page.goto('/')
  const work = page.getByTestId('pulse-work')
  for (const state of ['running', 'waiting', 'ready', 'held'] as const) {
    // the bar's legend holds the count, the line under it opens the list
    const word = state.charAt(0).toUpperCase() + state.slice(1)
    await expect(work.locator('[data-meter-legend]')).toContainText(`${pulse.states[state].count} ${word}`)
    await expect(work.locator(`[data-segment="${state}"]`)).toBeVisible()
  }
  await page.getByTestId('pulse-work').locator('[data-segment="waiting"]').click()
  await expect(page).toHaveURL(/\/\?show=waiting$/)
  await expect(rows(page)).toHaveCount(pulse.states.waiting.count)
  await list(page).getByRole('link', { name: 'Close the list' }).click()
  await expect(page).not.toHaveURL(/show=/)
  await expect(list(page)).toHaveCount(0)
})

test('shipped and the runway carry their hints', async ({ page }) => {
  await page.goto('/')
  await expectHint(page.getByTestId('pulse-shipped'), 'shipped in 24 h', 'Shipped')
  await expectHint(page.getByTestId('pulse-runway'), 'runway', 'Runway')
})

test('a row shows the number, kind, title, project, origin, state, a reason and an age', async ({ page, apiUrl }) => {
  const flow = await flowOf(apiUrl)
  const waiting = issuesOf(flow, 'inWork').find((i) => i.waitReason)
  if (!waiting) throw new Error('the seed has no Issue waiting on a wait')
  await page.goto('/?state=inWork')
  const card = row(page, waiting.title)
  await expect(card).toBeVisible()
  await expect(card).toContainText(waiting.repo)
  await expect(card).toContainText(ORIGIN_WORD[waiting.origin] ?? waiting.origin)
  await expect(card).toContainText('In work')
  await expect(card).toContainText(REASONS[waiting.waitReason as ReasonKind].word, { ignoreCase: true })
  await expect(card).toContainText(/just now|\d+ (min|h|d) ago/)
  await expect(card).toContainText(`#${waiting.id.replace('issue_', '')}`)
  await expect(
    card.getByRole('img', { name: waiting.kind.charAt(0).toUpperCase() + waiting.kind.slice(1) }),
  ).toBeVisible()
  expect(await page.locator('body').innerText()).not.toMatch(/issue_\d+|lead-\d+/)
})

test('a row is a link to its Issue page (a plain click opens the peek, peek.e2e.ts)', async ({ page, apiUrl }) => {
  const flow = await flowOf(apiUrl)
  const working = issuesOf(flow, 'running')[0]
  if (!working) throw new Error('the seed has no running Issue')
  await page.goto('/?state=inWork')
  await expect(row(page, working.title).getByRole('link', { name: working.title })).toHaveAttribute(
    'href',
    /\/issues\/\d+$/,
  )
  await page.goto(`/issues/${working.id.replace('issue_', '')}`)
  await expect(page.getByRole('heading', { level: 1, name: working.title })).toBeVisible()
})

test('the list sorts by a pressed column, and pressing it again reverses it', async ({ page }) => {
  await page.goto('/?state=inWork')
  const number = page.getByRole('columnheader', { name: 'Issue' })
  const numbers = async () =>
    (await rows(page).evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ''))).map((text) =>
      Number(/#(\d+)/.exec(text)?.[1]),
    )
  // opens on what has been in its state longest, so no column says it sorts the rows
  await expect(number).toHaveAttribute('aria-sort', 'none')
  await number.getByRole('button').click()
  await expect(number).toHaveAttribute('aria-sort', 'descending')
  const down = await numbers()
  expect(down.length).toBeGreaterThan(1)
  expect(down).toEqual([...down].sort((a, b) => b - a))
  await number.getByRole('button').click()
  await expect(number).toHaveAttribute('aria-sort', 'ascending')
  expect(await numbers()).toEqual([...down].reverse())
})

test("the list links to the Chain, for the project when the rows are one project's", async ({ page, apiUrl }) => {
  await page.goto('/?state=inWork')
  await expect(list(page).getByRole('link', { name: 'See how these depend' })).toHaveAttribute('href', '/chain')
  const flow = await flowOf(apiUrl)
  const repo = open(flow)[0]?.repo
  if (!repo) throw new Error('the seed has no open Issue')
  await page.goto(`/?project=${repo}`)
  await expect(list(page).getByRole('link', { name: 'See how these depend' })).toHaveAttribute(
    'href',
    `/chain?project=${repo}`,
  )
  await list(page).getByRole('link', { name: 'See how these depend' }).click()
  await expect(page).toHaveURL(new RegExp(`/chain\\?project=${repo}$`))
})

test('picking a project in the page bar of a list narrows it', async ({ page, apiUrl }) => {
  const flow = await flowOf(apiUrl)
  await page.goto('/?state=notStarted')
  await pick(page, 'Project', 'argo')
  await expect(page).toHaveURL(/[?&]project=argo/)
  await expect(rows(page)).toHaveCount(issuesOf(flow, 'notStarted').filter((i) => i.repo === 'argo').length)
})

test("a row's project is a link that opens the project's page", async ({ page, apiUrl }) => {
  const flow = await flowOf(apiUrl)
  const item = issuesOf(flow, 'running')[0] ?? open(flow)[0]
  if (!item) throw new Error('the seed is empty')
  await page.goto(`/?project=${item.repo}`)
  const chip = row(page, item.title).getByRole('link', { name: item.repo, exact: true })
  await expect(chip).toHaveAttribute('href', new RegExp(`/projects/${item.repo}$`))
  await chip.click()
  await expect(page).toHaveURL(new RegExp(`/projects/${item.repo}$`))
  await expect(page.getByRole('heading', { level: 1, name: item.repo })).toBeVisible()
})

test('the filters narrow the list, write the URL, and clearing them closes it', async ({ page, apiUrl }) => {
  // an Issue of another origin: a held feedback signal the owner promotes
  const title = `Flow feedback ${Date.now()}`
  await api(apiUrl, '/signals', { from: 'feedback:argo', title, text: 'it is broken' })
  const { items } = await api<{ items: { kind: string; id: string; title: string }[] }>(apiUrl, '/v1/needs')
  const held = items.find((i) => i.kind === 'held_signal' && i.title.includes(title))
  if (!held) throw new Error('the feedback signal is not held')
  await api(apiUrl, `/signals/${held.id}/promote`, { repo: 'argo' })
  const flow = await flowOf(apiUrl)
  expect(open(flow)).toEqual(expect.arrayContaining([expect.objectContaining({ origin: 'feedback' })]))
  const closed = (keep: (item: Item) => boolean) => flow.closedRecently.filter(keep).length

  await page.goto('/?project=chat')
  await expect(rows(page)).toHaveCount(open(flow, (i) => i.repo === 'chat').length + closed((i) => i.repo === 'chat'))
  await pick(page, 'Project', 'All')
  await expect(page).not.toHaveURL(/project=/)
  await expect(list(page)).toHaveCount(0)

  await page.goto('/?origin=feedback')
  await expect(rows(page)).toHaveCount(
    open(flow, (i) => i.origin === 'feedback').length + closed((i) => i.origin === 'feedback'),
  )
  await expect(row(page, title)).toContainText('Feedback')

  await pick(page, 'Project', 'argo')
  await expect(page).toHaveURL(/project=argo/)
  const both = (i: Item) => i.origin === 'feedback' && i.repo === 'argo'
  await expect(rows(page)).toHaveCount(open(flow, both).length + closed(both))
  await pick(page, 'Origin', 'All')
  await pick(page, 'Project', 'All')
  await expect(page).not.toHaveURL(/origin=|project=/)
  await expect(list(page)).toHaveCount(0)

  // a linked view applies, and a value the data does not have gives an empty list that says so
  await page.goto('/?project=nowhere')
  await expect(rows(page)).toHaveCount(0)
  await expect(list(page)).toContainText('No Issue matches this filter.')
})

test('a state in the URL names the list, an unknown one is dropped, and "Close the list" clears it', async ({
  page,
}) => {
  const heading = () => list(page).getByRole('heading', { level: 2 })
  await page.goto('/?state=inWork&project=argo')
  await expect(heading()).toHaveText('In work Issues')
  // the names of an old link read as the count that replaced them
  await page.goto('/?state=waiting')
  await expect(heading()).toHaveText('In work Issues')
  await page.goto('/?state=queued')
  await expect(heading()).toHaveText('Not started Issues')
  await page.goto('/?state=nonsense')
  await expect(list(page)).toHaveCount(0)
  await page.goto('/?state=inWork')
  await list(page).getByRole('link', { name: 'Close the list' }).click()
  await expect(page).not.toHaveURL(/state=/)
  await expect(list(page)).toHaveCount(0)
})

test('a new Issue appears in its list without a reload', async ({ page, apiUrl }) => {
  await page.goto('/?state=notStarted')
  const before = (await flowOf(apiUrl)).work.notStarted
  await expect(rows(page)).toHaveCount(before)
  await page.evaluate('window.__kept = true')

  const title = `Live list row ${Date.now()}`
  await api(apiUrl, '/signals', { from: 'owner:hermes', repo: 'argo', title })
  await expect(row(page, title)).toBeVisible()
  await expect(rows(page)).toHaveCount(before + 1)
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the list is a table that scrolls inside itself and the page does not scroll sideways', async ({
    page,
    apiUrl,
  }) => {
    const flow = await flowOf(apiUrl)
    await page.goto('/?state=inWork')
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(rows(page)).toHaveCount(flow.work.inWork)
    const overflow = await page.evaluate<number>(
      'document.documentElement.scrollWidth - document.documentElement.clientWidth',
    )
    expect(overflow).toBeLessThanOrEqual(0)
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
 * The page never scrolls sideways: not the document, not the Shell's `main` (the real scroller, so `document.scrollWidth`
 * alone says nothing); a table too wide for the screen scrolls inside its own container.
 */
for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport })

    test('document.scrollWidth equals the viewport width on Flow, and main does not scroll sideways', async ({
      page,
    }) => {
      await page.goto('/?state=inWork')
      await expect(rows(page).first()).toBeVisible()
      await page.waitForLoadState('networkidle')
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
    test(`Flow does not scroll sideways at ${viewport.width}x${viewport.height} with long titles`, async ({ page }) => {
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
      await page.goto('/?state=notStarted')
      await expect(rows(page).first()).toBeVisible()
      await page.waitForLoadState('networkidle')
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
      await page.waitForLoadState('networkidle')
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

test.describe('at 900', () => {
  test.use({ viewport: { width: 900, height: 1200 } })

  test('the answers sit in two columns', async ({ page }) => {
    await page.goto('/')
    const box = async (id: string) => (await page.getByTestId(`pulse-${id}`).boundingBox()) ?? { x: -1, y: -1 }
    await expect(page.getByTestId('pulse-answers')).toBeVisible()
    const [oldest, limit, runway, shipped] = await Promise.all([
      box('oldest'),
      box('limit'),
      box('runway'),
      box('shipped'),
    ])
    expect(Math.round(oldest.y)).toBe(Math.round(limit.y))
    expect(Math.round(runway.y)).toBe(Math.round(shipped.y))
    expect(limit.x).toBeGreaterThan(oldest.x)
  })
})

test.describe('on the phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('the answers are sentences on one screen, and a tap opens the detail in a sheet', async ({ page }) => {
    await page.goto('/')
    const phone = page.getByTestId('pulse-phone')
    await expect(phone).toBeVisible()
    await expect(page.getByTestId('pulse-answers')).toHaveCount(0)
    for (const id of ['work', 'limit', 'runway', 'shipped', 'capacity']) {
      const tile = await page.getByTestId(`answer-${id}`).boundingBox()
      expect(tile && tile.y + tile.height, id).toBeLessThanOrEqual(844)
    }
    // a state's line in the work sheet lists its Issues with the sheet gone
    await page.getByTestId('answer-work').click()
    await page.getByRole('dialog').locator('[data-segment="waiting"]').click()
    await expect(page).toHaveURL(/show=waiting/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByTestId('flow-list')).toBeVisible()
    await page.goto('/')
    await page.getByTestId('answer-capacity').click()
    const sheet = page.getByRole('dialog', { name: 'Capacity' })
    await expect(sheet.getByTestId('pulse-subscriptions')).toBeVisible()
    await expect(sheet.getByTestId('pulse-machines')).toBeVisible()
  })
})
