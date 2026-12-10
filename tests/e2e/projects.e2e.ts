import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { PROJECT, RED_PROJECT } from './seed-projects.ts'
import { CHAIN_REPOS } from './seed-chain.ts'

/**
 * The project screens against the seeded server: the list, and `argo`'s page: the first screen of lamps and lists,
 * and one tab each for the plan, the health and the setup, each figure read back from the API the
 * page itself reads.
 */
interface Index {
  at: string
  groups: string[]
  projects: {
    name: string
    work: boolean
    group: string
    counts: { done7d: number; work: Work }
    shipped: { hours: number[]; lastAt: string | null }
    production: {
      incidents: number
      incidentAt: string | null
      regressionAt: string | null
      regressionFix: string | null
    }
    plan: { done: number; total: number }
    hygiene: { findings: number; lastPassAt: string | null }
    digest: { headline: string } | null
  }[]
}
type Work = Record<'running' | 'checking' | 'notStarted' | 'inWork', number>
interface Flow {
  states: Record<string, { issues: { id: string; repo: string }[] }>
}
interface Hygiene {
  probes: { name: string; status: string }[]
  findings: { key: string; status: string }[]
  passes: unknown[]
}
interface Plan {
  rows: { key: string; state: string }[]
}
interface Setup {
  fields: { path: string; description: string; value: string }[]
  yaml: string
}
interface Page_ {
  branch: string | null
  merge: { windows: number } | null
  counts: { done7d: number; work: Work }
  production: { monitors: { monitor: string }[] }
  shipped: { items: { id: string; title: string }[] }
}

/** The seeded project that has a plan; `argo` has none. */
const PLANNED = CHAIN_REPOS[0] ?? 'quartz'
const OPEN = ['settling', 'queued', 'working', 'waiting', 'watching'] as const
const TABS = ['Plan', 'Health', 'Setup'] as const

const settle = async (page: Page) => {
  await shellReady(page)
  await networkQuiet(page)
}

/** How far the page's own scroll area runs past the viewport. */
const scrollOver = (page: Page) => page.locator('main').evaluate((el) => el.scrollHeight - el.clientHeight)

const sections = (page: Page) => page.getByRole('navigation', { name: 'Project sections' })

type IndexRow = Index['projects'][number]
const lines = (page: Page) =>
  page.getByRole('list', { name: 'Projects with something to look at' }).getByTestId('project-line')
const order = (page: Page) => lines(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-project')))
const RANK: Record<string, number> = { clean: 0, open: 1, standing: 2, regressed: 3, incident: 4 }
const left = (row: IndexRow) => row.counts.work.notStarted + row.counts.work.inWork

test('the Factory page lists the projects that need a look, the worst first, and folds the rest', async ({
  page,
  apiUrl,
}) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  await page.goto('/factory')
  await expect(lines(page).first()).toBeVisible()
  // exceptions first: the severities never rise down the list, and the open incident leads
  const severities = await lines(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-severity') ?? ''))
  const ranks = severities.map((s) => RANK[s] ?? -1)
  expect(ranks).toEqual([...ranks].sort((x, y) => y - x))
  expect(ranks.every((r) => r > 0)).toBe(true)
  const red = index.projects.find((p) => p.name === RED_PROJECT)
  expect(red && red.production.incidents > 0).toBe(true)
  await expect(lines(page).first()).toHaveAttribute('data-severity', 'incident')
  // every project is a line or in the fold
  const names = await order(page)
  const fold = page.getByRole('button', { name: /nothing to look at/ })
  const clean = index.projects.length - names.length
  if (clean > 0) {
    await expect(fold).toContainText(`${clean} `)
    await fold.click()
  }
  await expect(page.getByRole('region', { name: 'Projects' }).getByRole('link')).toHaveCount(index.projects.length)
})

test("a line shows the API's Issues left and opens its project's Health tab", async ({ page, apiUrl }) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const argo = index.projects.find((p) => p.name === PROJECT)
  if (!argo) throw new Error('argo is not a project')
  await page.goto('/factory')
  await expect(lines(page).first()).toBeVisible()
  const line = lines(page).and(page.locator(`[data-project="${PROJECT}"]`))
  if (left(argo) > 0) await expect(line).toContainText(String(left(argo)))
  await line.getByRole('link', { name: PROJECT, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/health$`))
})

test('a regression whose Issue is closed is no production status', async ({ page, apiUrl }) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  await page.goto('/factory')
  await expect(lines(page).first()).toBeVisible()
  const regressed = index.projects.filter((p) => p.production.incidents === 0 && p.production.regressionAt !== null)
  await expect(page.locator('[data-severity="regressed"]')).toHaveCount(regressed.length)
})

test('/projects redirects to the Projects section of Factory and the rail has no Projects place', async ({ page }) => {
  await page.goto('/projects')
  await expect(page).toHaveURL(/\/factory#projects$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Projects' })).toBeVisible()
  await expect(page.locator('section#projects')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Projects' })).toHaveCount(0)
})

test('the page reads the projects in one request', async ({ page }) => {
  const reads: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/v1/projects')) reads.push(path)
  })
  await page.goto('/factory')
  await expect(lines(page).first()).toBeVisible()
  await networkQuiet(page)
  expect(reads).toEqual(['/v1/projects'])
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("a monitor's line wraps inside the screen, however long its last event", async ({ page }) => {
    await page.route(new RegExp(`/v1/projects/${PROJECT}$`), async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { production: { monitors: object[] } }
      const quiet = { source: 'kuma', monitor: 'Software Factory - Push', quiet: 17, lastQuietAt: null }
      body.production.monitors = [{ ...quiet, lastEvent: '2026-11-27 06:59:45.603' }]
      await route.fulfill({ response, json: body })
    })
    await page.goto(`/projects/${PROJECT}/setup`)
    const table = page.getByRole('table', { name: 'Monitors' })
    await expect(table).toContainText('2026-11-27')
    const box = await table.boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
  })
  test('a line stacks and opens its Health tab', async ({ page }) => {
    await page.goto('/factory')
    await expect(lines(page).first()).toBeVisible()
    await lines(page)
      .and(page.locator(`[data-project="${PROJECT}"]`))
      .getByRole('link', { name: PROJECT, exact: true })
      .click()
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/health$`))
  })
})

test('the first screen is three lamps, what moves, what is next and what shipped, inside 1800 by 1200', async ({
  page,
  apiUrl,
}) => {
  const model = await api<Page_>(apiUrl, `/v1/projects/${PROJECT}`)
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const count = (states: readonly string[]) =>
    states.flatMap((state) => flow.states[state]?.issues ?? []).filter((issue) => issue.repo === PROJECT).length
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/projects/${PROJECT}`)
  await expect(page.getByRole('heading', { level: 1, name: PROJECT })).toBeVisible()
  await settle(page)
  // three lamps, each a link to the tab with the detail
  const lamps = page.getByRole('list', { name: 'Health' })
  await expect(lamps.getByRole('listitem')).toHaveCount(3)
  const lamp = (name: RegExp) => lamps.getByRole('link', { name })
  await expect(lamp(/Production/)).toHaveAttribute('href', `/projects/${PROJECT}/health`)
  await expect(lamp(/findings? needs? a look/)).toHaveAttribute('href', `/projects/${PROJECT}/health`)
  await expect(lamp(/No plan/)).toHaveAttribute('href', `/projects/${PROJECT}/plan`)
  // what moves now, what is next and what shipped, with the seeded Issues
  for (const name of ['Moving now', 'Next', 'Shipped']) {
    await expect(page.getByRole('heading', { level: 2, name, exact: true })).toHaveCount(1)
  }
  const rows = (name: string) => page.getByRole('list', { name }).getByRole('listitem')
  await expect(page.getByRole('region', { name: 'Moving now' })).toContainText(
    `${count(['working', 'waiting'])} in work`,
  )
  await expect(rows('In work')).toHaveCount(Math.min(5, count(['working', 'waiting'])))
  await expect(rows('Not started')).toHaveCount(Math.min(5, count(['settling', 'queued'])))
  await expect(rows('Newest shipped')).toHaveCount(Math.min(3, model.shipped.items.length))
  await expect(rows('Newest shipped').first()).toContainText(model.shipped.items[0]?.title ?? '')
  const shipped = page.getByRole('region', { name: 'Shipped' })
  await expect(shipped).toContainText(`${model.counts.done7d} in 7 days`)
  await expect(shipped).toContainText('the week before')
  // what the tabs hold is not told again
  await expect(page.getByRole('list', { name: 'Next plan rows' })).toHaveCount(0)
  await expect(page.getByText('project.yaml')).toHaveCount(0)
  await expect(page.getByText(/^Merges/)).toHaveCount(0)
  expect(await scrollOver(page)).toBeLessThanOrEqual(0)
})

for (const viewport of [
  { width: 1180, height: 820 },
  { width: 390, height: 844 },
]) {
  test(`the first screen holds at ${viewport.width} wide`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto(`/projects/${PROJECT}`)
    await settle(page)
    const main = await page.locator('main').boundingBox()
    // every lamp and card stands inside the width
    for (const part of await page.locator('main section, main ul[aria-label="Health"] > li').all()) {
      const box = await part.boundingBox()
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual((main?.x ?? 0) + (main?.width ?? 0))
    }
  })
}

test('four tabs, each an address, with the plan and the findings counted', async ({ page, apiUrl }) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const argo = index.projects.find((p) => p.name === PROJECT)
  if (!argo) throw new Error('argo is not a project')
  const planned = index.projects.find((p) => p.name === PLANNED)
  if (!planned) throw new Error('the planned project is missing')
  expect(planned.plan.total).toBeGreaterThan(0)
  expect(argo.hygiene.findings).toBeGreaterThan(0)
  await page.goto(`/projects/${PROJECT}`)
  await settle(page)
  const nav = sections(page)
  await expect(nav.getByRole('link')).toHaveCount(TABS.length + 1)
  await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
  // no plan, so no figure beside the tab
  await expect(nav.getByRole('link', { name: 'Plan', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: /^Health/ })).toContainText(String(argo.hygiene.findings))
  for (const tab of TABS) {
    await nav.getByRole('link', { name: new RegExp(`^${tab}`) }).click()
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/${tab.toLowerCase()}$`))
    await expect(nav.getByRole('link', { name: new RegExp(`^${tab}`) })).toHaveAttribute('aria-current', 'page')
  }
  // the other screens, filtered to the project
  const others = page.getByRole('navigation', { name: 'This project in other screens' })
  await expect(others.getByRole('link', { name: 'Pulse' })).toHaveAttribute('href', '/')
  await expect(others.getByRole('link', { name: 'Work' })).toHaveAttribute('href', `/work?project=${PROJECT}`)
  await expect(others.getByRole('link', { name: 'Reading' })).toHaveAttribute('href', `/reading?project=${PROJECT}`)
  await page.goto(`/projects/${PLANNED}`)
  await expect(nav.getByRole('link', { name: /^Plan/ })).toContainText(`${planned.plan.done} of ${planned.plan.total}`)
})

test('the old Work and Shipped addresses lead to Work, filtered to the project', async ({ page, apiUrl }) => {
  const flow = await api<Flow>(apiUrl, '/v1/flow')
  const open = OPEN.flatMap((state) => flow.states[state]?.issues ?? []).filter((issue) => issue.repo === PROJECT)
  await page.goto(`/projects/${PROJECT}/work`)
  await expect(page).toHaveURL(new RegExp(`/work\\?project=${PROJECT}$`))
  await settle(page)
  expect(open.length).toBeGreaterThan(0)
  await page.goto(`/projects/${PROJECT}/shipped`)
  await expect(page).toHaveURL(new RegExp(`/work\\?as=done&project=${PROJECT}$`))
  await settle(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Work' })).toHaveCount(1)
})

test('each tab reads only its own data, loaded when the tab opens', async ({ page }) => {
  const reads: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith(`/v1/projects/${PROJECT}/`)) reads.push(path.slice(`/v1/projects/${PROJECT}/`.length))
  })
  await page.goto(`/projects/${PROJECT}/setup`)
  await expect(page.getByRole('table', { name: 'project.yaml keys' })).toBeVisible()
  expect(reads).toContain('setup')
  expect(reads).not.toContain('plan')
  expect(reads).not.toContain('hygiene')
  reads.length = 0
  await sections(page).getByRole('link', { name: 'Health' }).click()
  await expect(page.getByRole('region', { name: 'Checks' })).toBeVisible()
  expect(reads).toContain('hygiene')
  expect(reads).not.toContain('setup')
  expect(reads).not.toContain('plan')
  reads.length = 0
  await sections(page).getByRole('link', { name: 'Plan' }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/plan$`))
  await networkQuiet(page)
  expect(reads).toContain('plan')
  expect(reads).not.toContain('hygiene')
  expect(reads).not.toContain('setup')
})

test('the plan tab shows every row with its state; the keys are a closed fold on Setup', async ({ page, apiUrl }) => {
  const plan = await api<Plan>(apiUrl, `/v1/projects/${PLANNED}/plan`)
  expect(plan.rows.length).toBeGreaterThan(0)
  await page.goto(`/projects/${PLANNED}/plan`)
  await settle(page)
  const table = page.getByRole('region', { name: 'Plan rows' }).getByRole('table', { name: 'Plan rows' })
  await expect(table.getByRole('row')).toHaveCount(plan.rows.length + 1)
  await expect(table.getByRole('columnheader')).toHaveText(['Row', 'State', 'Why'])
  await sections(page).getByRole('link', { name: 'Setup' }).click()
  const keys = page.getByRole('table', { name: 'Plan keys' })
  await expect(keys).toHaveCount(0)
  await page.getByRole('button', { name: /^Plan keys/ }).click()
  await expect(keys.getByRole('row')).toHaveCount(plan.rows.length + 1)
  await expect(
    keys
      .getByRole('row')
      .filter({ hasText: plan.rows[0]?.key ?? '' })
      .first(),
  ).toBeVisible()
})

test("the setup tab is the project.yaml as a described form with the schema's meaning of each key, and the raw file behind a toggle", async ({
  page,
  apiUrl,
}) => {
  const setup = await api<Setup>(apiUrl, `/v1/projects/${PROJECT}/setup`)
  const leads = setup.fields.find((f) => f.path === 'leads')
  if (!leads?.description) throw new Error('the setup form has no description for leads')
  const model = await api<Page_>(apiUrl, `/v1/projects/${PROJECT}`)
  expect(model.production.monitors.map((m) => m.monitor)).toEqual(['argo web'])
  await page.goto(`/projects/${PROJECT}/setup`)
  // what the chrome and the first screen said of the repo now stands here, once
  const repo = page.getByRole('region', { name: 'Repo' })
  await expect(repo).toContainText('Branch')
  await expect(repo).toContainText(model.branch ?? 'Not read yet')
  await expect(repo).toContainText('project.yaml read')
  expect(model.merge?.windows).toBeGreaterThan(0)
  await expect(page.getByRole('region', { name: /^Merge windows/ })).toContainText('9 in 10 waits are under')
  await expect(page.getByText(/^Branch .*, read /)).toHaveCount(0)
  const form = page.getByRole('table', { name: 'project.yaml keys' })
  await expect(form.getByRole('row')).toHaveCount(setup.fields.length)
  await expect(form.getByRole('row').filter({ hasText: leads.description })).toContainText(leads.value)
  await expect(form.getByRole('row').filter({ hasText: 'hygiene' }).first()).toBeVisible()
  // the raw file behind the toggle
  await page.getByRole('button', { name: 'Raw file' }).click()
  await expect(page.getByLabel('project.yaml, defaults filled in')).toContainText('apiVersion: factory/v2')
  await expect(form).toHaveCount(0)
  await page.getByRole('button', { name: 'Form' }).click()
  await expect(form).toBeVisible()
  // the monitors that file alerts in the project
  const monitors = page.getByRole('region', { name: 'Monitors' })
  await expect(monitors.getByRole('table', { name: 'Monitors' }).getByRole('row').nth(1)).toContainText('argo web')
})

test('Health shows the seeded incident, regression and findings, and its folds open', async ({ page, apiUrl }) => {
  const argo = await api<Hygiene>(apiUrl, `/v1/projects/${PROJECT}/hygiene`)
  await page.goto(`/projects/${PROJECT}/health`)
  await settle(page)
  const production = page.getByRole('region', { name: 'Production' })
  await expect(production).toContainText('Not healthy: 1 incident and 1 regression open')
  const problems = production.getByRole('list', { name: 'Open in production' }).getByRole('listitem')
  await expect(problems).toHaveCount(2)
  await expect(problems.filter({ hasText: 'Incident, open' })).toHaveCount(1)
  await expect(problems.filter({ hasText: 'Regressed' })).toHaveCount(1)
  await production.getByRole('button', { name: /History/ }).click()
  await expect(production.getByRole('list', { name: 'History' })).toContainText('Healed')
  const checks = page.getByRole('region', { name: 'Checks' })
  await expect(checks).toContainText(`${argo.findings.length} findings need a look`)
  const findings = checks.getByRole('list', { name: 'Findings' }).getByRole('listitem')
  await expect(findings).toHaveCount(argo.findings.length)
  await expect(findings.filter({ hasText: 'Broken links in docs/guide.md' })).toContainText('8 d')
  await expect(findings.filter({ hasText: 'Broken links in docs/guide.md' })).toContainText('filed as #')
  await expect(findings.filter({ hasText: 'Project probe bundle' })).toContainText('No Issue until the next sweep')
  await expect(findings.filter({ hasText: 'A run rule is broken' })).toContainText('No Issue: the factory refused it')
  await page.getByRole('button', { name: /Checks that did not run/ }).click()
  await expect(page.getByRole('list', { name: 'Checks that did not run' })).toContainText('no test slot')
  await page.getByRole('button', { name: /What agents did on their own/ }).click()
  await expect(page.getByRole('table', { name: 'Scripted fixes' })).toContainText('rewrote 2 links')
  await page.getByRole('button', { name: 'Probe settings' }).click()
  const probes = page.getByRole('table', { name: 'Probes' })
  await expect(probes.getByRole('row')).toHaveCount(argo.probes.length + 1)
  const row = (name: string) => probes.getByRole('row').filter({ has: page.getByText(name, { exact: true }) })
  await expect(row('links')).toContainText('Found')
  await expect(row('browser')).toContainText('argo has no UI')
  await expect(row('bundle')).toContainText("the project's own")
  await page.getByRole('button', { name: /Earlier passes/ }).click()
  await expect(page.getByRole('table', { name: 'Passes' }).getByRole('row')).toHaveCount(argo.passes.length)
})

test('the old Hygiene address opens Health', async ({ page }) => {
  await page.goto(`/projects/${PROJECT}/hygiene`)
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/health$`))
  await expect(page.getByRole('region', { name: 'Checks' })).toBeVisible()
})

test('the project switcher moves to another project on the tab that is open, and the sidebar has no project list', async ({
  page,
  apiUrl,
}) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const other = index.projects.find((p) => p.name !== PROJECT && !p.work)
  if (!other) throw new Error('the seed has no second project')
  await page.goto(`/projects/${PROJECT}/health`)
  await settle(page)
  // the sidebar's own section for the page is gone: no project of the list is a link in it
  await expect(page.getByRole('complementary').getByRole('link', { name: other.name, exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch project' }).click()
  const list = page.getByRole('dialog', { name: 'Projects' })
  await expect(list.getByRole('link')).toHaveCount(index.projects.filter((p) => !p.work || p.name === PROJECT).length)
  await list.getByRole('link', { name: other.name }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${other.name}/health$`))
  await expect(page.getByRole('heading', { level: 1, name: other.name })).toBeVisible()
})

test('a project the factory never read says so', async ({ page }) => {
  await page.goto('/projects/nowhere')
  await expect(page.getByText('No project of that name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'All projects' })).toBeVisible()
})

test('the palette opens the project page too', async ({ page }) => {
  await page.goto('/needs-you')
  await settle(page)
  await page.keyboard.press('ControlOrMeta+K')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').fill(PROJECT)
  await dialog.getByRole('option').filter({ hasText: 'Project' }).filter({ hasText: PROJECT }).first().click()
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}$`))
})
