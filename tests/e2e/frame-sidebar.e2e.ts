import { workOf } from '@software-factory/contract'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { expectHint } from './hints.ts'
import { api, needsCount } from './seed.ts'

/** The sidebar: logo and wordmark, the global nav with counts and keys, collapse, and the page's own section. */
const NAV = [
  { label: 'Overview', path: '/', key: 'O' },
  { label: 'Needs you', path: '/needs-you', key: 'N' },
  { label: 'Chain', path: '/chain', key: 'C' },
  { label: 'Artifacts', path: '/artifacts', key: 'A' },
  { label: 'Improve', path: '/improve', key: 'I' },
  { label: 'Throughput', path: '/throughput', key: 'T' },
] as const

const STATES = ['settling', 'queued', 'working', 'waiting', 'watching'] as const
interface Flow {
  states: Record<
    (typeof STATES)[number],
    {
      count: number
      issues: { repo: string; origin: string; waitReason?: string | null; queue?: { kind: string } | null }[]
    }
  >
  closedRecently: { repo: string; origin: string }[]
}
const KIND_WORD = {
  decision: 'Decisions',
  review: 'Reviews',
  errand: 'Errands',
  held_signal: 'Quarantined signals',
  long_wait: 'Long waits',
} as const

const aside = (page: Page) => page.locator('aside')
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const section = (page: Page, name: string) => aside(page).getByRole('group', { name })
const toggle = (page: Page, name: string, label: RegExp | string) =>
  section(page, name).getByRole('link', { name: label })

test('the logo and the wordmark are at the top', async ({ page }) => {
  await page.goto('/needs-you')
  await expect(page.getByTestId('sidebar-logo')).toBeVisible()
  const box = await page.getByTestId('sidebar-logo').boundingBox()
  expect(box?.width).toBe(28)
  expect(box?.height).toBe(28)
  await expect(page.getByTestId('sidebar-logo')).toHaveAttribute('src', /\/icons\/mark\.svg$/)
  await expect(aside(page).getByText('Factory', { exact: true })).toBeVisible()
})

test('each entry navigates and shows its key on hover', async ({ page }) => {
  await page.goto('/needs-you')
  for (const { label, path, key } of NAV) {
    const link = nav(page).getByRole('link', { name: new RegExp(`^${label}`) })
    await link.hover()
    await expect(link.locator('kbd')).toBeVisible()
    await expect(link.locator('kbd')).toContainText(key)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expect(link).toHaveAttribute('data-status', 'active')
  }
})

test('the counts are the API: waiting on Needs you, open on the Overview', async ({ page, apiUrl }) => {
  const needs = await needsCount(apiUrl)
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  await page.goto('/chain')
  await expect(nav(page).getByLabel(`${needs} to answer`)).toHaveText(String(needs))
  const open = Object.values(flow.states).reduce((sum, state) => sum + state.count, 0)
  if (open > 0) await expect(nav(page).getByLabel(`${open} open`)).toHaveText(String(open))
  else await expect(nav(page).getByLabel(/\d+ open/)).toHaveCount(0)
})

test('it collapses to icons, keeps the choice across a reload and expands again', async ({ page }) => {
  await page.goto('/')
  const width = async () => (await aside(page).boundingBox())?.width ?? 0
  await expect.poll(width).toBeCloseTo(224, 0)
  await expect(section(page, 'Projects')).toBeVisible()

  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(aside(page)).toHaveAttribute('data-collapsed', 'true')
  await expect.poll(width).toBeCloseTo(56, 0)
  await expect(section(page, 'Projects')).toBeHidden()
  await expect(aside(page).getByText('Factory', { exact: true })).toBeHidden()
  await expect(nav(page).getByRole('link', { name: 'Overview' })).toBeVisible()
  await nav(page).getByRole('link', { name: 'Chain' }).hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('Chain')

  await page.reload()
  await expect(aside(page)).toHaveAttribute('data-collapsed', 'true')
  await expect(section(page, 'Projects')).toBeHidden()

  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  await expect(aside(page)).toHaveAttribute('data-collapsed', 'false')
  await page.reload()
  await expect(aside(page)).toHaveAttribute('data-collapsed', 'false')
  await expect(section(page, 'Projects')).toBeVisible()
})

test('collapsed, the active filters show as removable chips and the window switch stays', async ({ page }) => {
  await page.goto('/?project=argo')
  const chips = page.getByRole('group', { name: 'Active filters' })
  await expect(chips).toBeHidden()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  await expect(chips.getByRole('link', { name: 'Remove filter Project: argo' })).toBeVisible()
  await chips.getByRole('link', { name: 'Remove filter Project: argo' }).click()
  await expect(page).not.toHaveURL(/project=/)
  await expect(chips).toBeHidden()

  await page.goto('/chain?project=pearl')
  await expect(chips.getByRole('link', { name: 'Remove filter Project: pearl' })).toBeVisible()
  await page.goto('/needs-you?kind=errand')
  await expect(chips.getByRole('link', { name: 'Remove filter Kind: Errands' })).toBeVisible()
  await page.goto('/improve')
  await expect(page.getByRole('navigation', { name: 'Window' })).toBeVisible()
  await expect(nav(page).getByRole('link', { name: /^Needs you/ })).toHaveAttribute('aria-label', /to answer/)
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
})

test('a kind with nothing waiting says so and links back', async ({ page, apiUrl }) => {
  const { counts } = await api<{ counts: Record<keyof typeof KIND_WORD, number> }>(apiUrl, '/v1/needs')
  const empty = (Object.keys(KIND_WORD) as (keyof typeof KIND_WORD)[]).find((k) => counts[k] === 0)
  if (!empty) return
  await page.goto(`/needs-you?kind=${empty}`)
  await expect(page.getByText('Nothing of this kind waits.')).toBeVisible()
  await page.getByRole('link', { name: 'Show everything that waits' }).click()
  await expect(page).not.toHaveURL(/kind=/)
})

test('Overview: projects and origins toggle the URL and the list, All clears', async ({ page, apiUrl }) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const all = [...STATES.flatMap((s) => flow.states[s].issues), ...flow.closedRecently]
  const repo = all[0]?.repo
  if (!repo) throw new Error('the seeded flow is empty')
  const inRepo = (word: 'running' | 'paused' | 'ready' | 'held' | 'checking') =>
    STATES.flatMap((state) =>
      flow.states[state].issues.filter(
        (i) =>
          i.repo === repo &&
          workOf({ state, waitReason: i.waitReason ?? null, queueKind: i.queue?.kind ?? null })?.word === word,
      ),
    ).length

  await page.goto('/')
  const link = toggle(page, 'Projects', new RegExp(`^${repo}( \\d+ (not started|in work|checking).*)?$`))
  await expect(link).toHaveAttribute('aria-pressed', 'false')
  // the row counts what is open, by the three counts (In work with how many run), and never a closed Issue
  const count = (...words: Parameters<typeof inRepo>[0][]) => words.reduce((sum, word) => sum + inRepo(word), 0)
  const words = [
    [count('ready', 'held'), 'not started'],
    [count('running', 'paused'), `in work (${inRepo('running')} running)`],
    [count('checking'), 'checking'],
  ].flatMap(([n, word]) => (n ? [`${n} ${word}`] : []))
  if (words.length > 0) await expect(link.getByLabel(words.join(', '))).toBeVisible()
  else await expect(link.getByLabel(/\d+ (not started|in work|checking)/)).toHaveCount(0)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`project=${repo}`))
  await expect(link).toHaveAttribute('aria-pressed', 'true')
  // the list under the charts opens on that project's Issues: the open ones and what closed lately
  await expect(page.getByTestId('flow-list').getByTestId('flow-row')).toHaveCount(
    all.filter((i) => i.repo === repo).length,
  )

  const origin = all.find((i) => i.repo === repo)?.origin
  expect(origin).toBeTruthy()
  await section(page, 'Origin')
    .getByRole('link', { name: /^(?!All)/ })
    .first()
    .click()
  await expect(page).toHaveURL(/origin=/)

  await toggle(page, 'Origin', /^All$/).click()
  await toggle(page, 'Projects', /^All$/).click()
  await expect(page).not.toHaveURL(/project=|origin=/)
  await expect(toggle(page, 'Projects', /^All$/)).toHaveAttribute('aria-pressed', 'true')

  // the in-page selects are for the phone only
  await expect(page.locator('main select').first()).toBeHidden()
})

test('Overview: ?state lists the Issues of that count with a link back to all', async ({ page, apiUrl }) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const inWork = flow.states.working.count + flow.states.waiting.count
  const list = page.getByTestId('flow-list')
  await page.goto('/?state=inWork')
  await expect(list.getByRole('heading', { level: 2 })).toHaveText(`In work ${inWork}`)
  await expect(list.getByTestId('flow-row')).toHaveCount(inWork)
  await expect(page.getByTestId('flow-list')).toHaveCount(1)

  // an unknown state is dropped: the list stays collapsed
  await page.goto('/?state=nope')
  await expect(list).toHaveAttribute('data-collapsed', 'true')

  await page.goto('/?state=inWork&project=argo')
  await page.getByRole('link', { name: 'Show all states' }).click()
  await expect(page).toHaveURL(/\/\?project=argo$/)
  await expect(list.getByRole('heading', { level: 2 })).toHaveText(/^Issues \d+$/)
})

test('Needs you: a kind in the sidebar shows only that kind, a second click shows all', async ({ page, apiUrl }) => {
  const { counts } = await api<{ counts: Record<keyof typeof KIND_WORD, number> }>(apiUrl, '/v1/needs')
  const kinds = (Object.keys(KIND_WORD) as (keyof typeof KIND_WORD)[]).filter((k) => counts[k] > 0)
  expect(kinds.length).toBeGreaterThan(1)
  const kind = kinds[0]
  if (!kind) throw new Error('no kind waits')
  await page.goto('/needs-you')
  await expect(section(page, 'Kinds').getByRole('link')).toHaveCount(6)
  const link = toggle(page, 'Kinds', new RegExp(`^${KIND_WORD[kind]}\\s*${counts[kind]}$`))
  await link.click()
  await expect(page).toHaveURL(new RegExp(`kind=${kind}`))
  await expect(link).toHaveAttribute('aria-pressed', 'true')
  const headings = page.locator('main section[aria-labelledby^="needs-"] h2')
  await expect(headings).toHaveCount(1)
  await expect(headings).toContainText(KIND_WORD[kind])

  await link.click()
  await expect(page).not.toHaveURL(/kind=/)
  await expect(headings).toHaveCount(kinds.length)
})

test('Needs you: the sidebar kinds have an InfoHint beside the row, not inside the toggle', async ({ page }) => {
  await page.goto('/needs-you')
  const kinds = section(page, 'Kinds')
  for (const word of ['review', 'decision', 'errand', 'quarantined signal', 'long wait'] as const) {
    await expectHint(kinds, word)
  }
  // a hint is a separate control: the toggles still hold only their label and count
  await expect(kinds.getByRole('link').first().getByRole('button')).toHaveCount(0)
  await expect(kinds.getByRole('link')).toHaveCount(6)
})

test('Chain: the sidebar lists the projects and toggles the filter', async ({ page }) => {
  await page.goto('/chain')
  const links = section(page, 'Projects').getByRole('link')
  await expect(links.first()).toHaveText('All')
  expect(await links.count()).toBeGreaterThan(2)
  const first = links.nth(1)
  await first.click()
  await expect(page).toHaveURL(/\/chain\?project=/)
  await expect(first).toHaveAttribute('aria-pressed', 'true')
  await first.click()
  await expect(page).toHaveURL(/\/chain$/)
})

test('Improve: the window is in the sidebar and the page has no switch of its own', async ({ page }) => {
  await page.goto('/improve')
  await expect(toggle(page, 'Window', '7 days')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('navigation', { name: 'Window' })).toBeHidden()
  await toggle(page, 'Window', '30 days').click()
  await expect(page).toHaveURL(/\/improve\?days=30$/)
  await expect(toggle(page, 'Window', '30 days')).toHaveAttribute('aria-current', 'page')
})

test('the section leaves with the page', async ({ page }) => {
  await page.goto('/')
  await expect(section(page, 'Projects')).toBeVisible()
  await nav(page).getByRole('link', { name: 'Improve' }).click()
  await expect(section(page, 'Projects')).toHaveCount(0)
  await expect(section(page, 'Window')).toBeVisible()
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('there is no sidebar; the page keeps its own selects and the state opens the list', async ({ page }) => {
    await page.goto('/')
    await expect(aside(page)).toBeHidden()
    await expect(page.locator('main select').first()).toBeVisible()
    await page.goto('/?state=inWork')
    await expect(page.getByTestId('flow-list').getByRole('heading', { level: 2 })).toHaveText(/^In work \d+$/)
  })
})
