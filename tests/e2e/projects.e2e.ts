import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { shellReady } from './shell-support.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { PROJECT, RED_PROJECT } from './seed-projects.ts'
import { CHAIN_REPOS } from './seed-chain.ts'

/**
 * The project screens against the seeded server: the list, and `argo`'s tabs (plan, marks, setup) with its setup and health, each figure read
 * back from the API the page itself reads. A product's own page is `products.e2e.ts`.
 */
interface Index {
  at: string
  groups: string[]
  projects: {
    name: string
    work: boolean
    group: string
    counts: { done7d: number; work: Work }
    shipped: { lastAt: string | null }
    production: {
      incidents: number
      incidentAt: string | null
      regressionAt: string | null
      regressionFix: string | null
    }
    plan: { done: number; total: number }
    hygiene: { findings: number; lastPassAt: string | null }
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
/** The seeded project that has a plan; `argo` has none. */
const PLANNED = CHAIN_REPOS[0] ?? 'quartz'
const OPEN = ['settling', 'queued', 'working', 'waiting', 'watching'] as const
const TABS = ['Plan', 'Marks', 'Setup'] as const
/** Where a product's repo lands for its setup and health. */
const SETUP = new RegExp(`/products/${PROJECT}/setup\\?repo=${PROJECT}$`)

const settle = async (page: Page) => {
  await shellReady(page)
  await networkQuiet(page)
}

const sections = (page: Page) => page.getByRole('navigation', { name: 'Project sections' })

type IndexRow = Index['projects'][number]
const lines = (page: Page) =>
  page.getByRole('list', { name: 'Projects with something to look at' }).getByTestId('project-line')
const order = (page: Page) => lines(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-project')))
const RANK: Record<string, number> = { clean: 0, open: 1, standing: 2, regressed: 3, incident: 4 }
const left = (row: IndexRow) => row.counts.work.notStarted + row.counts.work.inWork

test('the Figures page lists the projects that need a look, the worst first, and folds the rest', async ({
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

test("a line shows the API's Issues left and opens its project's setup", async ({ page, apiUrl }) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const argo = index.projects.find((p) => p.name === PROJECT)
  if (!argo) throw new Error('argo is not a project')
  await page.goto('/factory')
  await expect(lines(page).first()).toBeVisible()
  const line = lines(page).and(page.locator(`[data-project="${PROJECT}"]`))
  if (left(argo) > 0) await expect(line).toContainText(String(left(argo)))
  await line.getByRole('link', { name: PROJECT, exact: true }).click()
  await expect(page).toHaveURL(SETUP)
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

  test("an alarm's name wraps inside the screen, however long", async ({ page }) => {
    await page.route(new RegExp(`/v1/projects/${PROJECT}$`), async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { production: { monitors: object[] } }
      const quiet = { source: 'kuma', quiet: 17, lastQuietAt: null, lastEvent: null }
      body.production.monitors = [{ ...quiet, monitor: 'Software-Factory-Push-'.repeat(6) }]
      await route.fulfill({ response, json: body })
    })
    await page.goto(`/products/${PROJECT}/setup`)
    const table = page.getByRole('table', { name: 'Alarms that watch it' })
    await expect(table).toContainText('17')
    const box = await table.boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390)
  })
  test('a line stacks and opens its setup', async ({ page }) => {
    await page.goto('/factory')
    await expect(lines(page).first()).toBeVisible()
    await lines(page)
      .and(page.locator(`[data-project="${PROJECT}"]`))
      .getByRole('link', { name: PROJECT, exact: true })
      .click()
    await expect(page).toHaveURL(SETUP)
  })
})

test('three tabs, each an address, with the plan and the findings counted', async ({ page, apiUrl }) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const argo = index.projects.find((p) => p.name === PROJECT)
  if (!argo) throw new Error('argo is not a project')
  expect(argo.hygiene.findings).toBeGreaterThan(0)
  await page.goto(`/projects/${PROJECT}/plan`)
  await settle(page)
  const nav = sections(page)
  await expect(nav.getByRole('link')).toHaveCount(TABS.length)
  // no plan, so no figure beside the tab
  await expect(nav.getByRole('link', { name: 'Plan', exact: true })).toBeVisible()
  await expect(nav.getByRole('link', { name: /^Setup/ })).toContainText(String(argo.hygiene.findings))
  await nav.getByRole('link', { name: /^Marks/ }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT}/marks$`))
  // the other screens, filtered to the project
  const others = page.getByTestId('page-head')
  await expect(others.getByRole('link', { name: 'Pulse' })).toHaveAttribute('href', '/pulse')
  await expect(others.getByRole('link', { name: 'Work' })).toHaveAttribute('href', `/work?project=${PROJECT}`)
  await expect(others.getByRole('link', { name: 'Reading' })).toHaveAttribute(
    'href',
    `/documents/reading?project=${PROJECT}`,
  )
  await nav.getByRole('link', { name: /^Setup/ }).click()
  await expect(page).toHaveURL(SETUP)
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

test('the plan tab shows every row with its state; the keys are a closed fold on Setup', async ({ page, apiUrl }) => {
  const plan = await api<Plan>(apiUrl, `/v1/projects/${PLANNED}/plan`)
  expect(plan.rows.length).toBeGreaterThan(0)
  await page.goto(`/projects/${PLANNED}/plan`)
  await settle(page)
  const table = page.getByRole('region', { name: 'Plan rows' }).getByRole('table', { name: 'Plan rows' })
  await expect(table.getByRole('row')).toHaveCount(plan.rows.length + 1)
  await expect(table.getByRole('columnheader')).toHaveText(['Row', 'State', 'Why'])
  await sections(page)
    .getByRole('link', { name: /^Setup/ })
    .click()
  const keys = page.getByRole('table', { name: 'Plan keys' })
  await expect(keys).toHaveCount(0)
  await page.getByRole('button', { name: /^Plan keys/ }).click()
  await expect(keys.getByRole('row')).toHaveCount(plan.rows.length + 1)
})

test('the setup is one form of the settings that matter, the rest and the file folded, the health beside it', async ({
  page,
  apiUrl,
}) => {
  const setup = await api<Setup>(apiUrl, `/v1/projects/${PROJECT}/setup`)
  const argo = await api<Hygiene>(apiUrl, `/v1/projects/${PROJECT}/hygiene`)
  await page.goto(`/products/${PROJECT}/setup`)
  await settle(page)
  await expect(page.getByTestId('setup-sentence')).toContainText('is not healthy')
  const form = page.getByRole('form', { name: `Setup of ${PROJECT}` })
  await expect(form.getByRole('region', { name: 'How it ships' })).toBeVisible()
  await form.getByRole('button', { name: /more settings/ }).click()
  const leads = setup.fields.find((f) => f.path === 'leads')
  if (!leads?.description) throw new Error('the setup form has no description for leads')
  await expect(form).toContainText(leads.description)
  await form.getByRole('button', { name: /^The file itself/ }).click()
  await expect(page.getByLabel('project.yaml, defaults filled in')).toContainText('apiVersion: factory/v2')
  const findings = page.getByRole('list', { name: 'Findings' }).getByRole('listitem')
  await expect(findings).toHaveCount(argo.findings.length)
  await expect(page.getByRole('list', { name: 'Open in production' }).getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('table', { name: 'Alarms that watch it' })).toContainText('argo web')
  await page.getByRole('button', { name: /^Landing/ }).click()
  await expect(page.getByRole('region', { name: /^Merge windows/ })).toContainText('90% of waits under')
  await page.getByRole('button', { name: /^Probe settings/ }).click()
  await expect(page.getByRole('table', { name: 'Probes' }).getByRole('row')).toHaveCount(argo.probes.length + 1)
})

test('a changed setting goes to the chat as a sentence, and Undo takes it back before that', async ({ page }) => {
  const said: { to: unknown; text: string }[] = []
  await page.route(/\/v1\/threads\/say$/, async (route) => {
    said.push(route.request().postDataJSON() as { to: unknown; text: string })
    await route.fulfill({ json: { thread: 1, title: 'Argo', n: 1, id: 'x' } })
  })
  await page.goto(`/products/${PROJECT}/setup`)
  await settle(page)
  const form = page.getByRole('form', { name: `Setup of ${PROJECT}` })
  const hold = form.getByRole('textbox', { name: 'Watched for' })
  const before = await hold.inputValue()
  await hold.fill('45m')
  await expect(form).toContainText('One setting changes.')
  await form.getByRole('button', { name: 'Undo' }).click()
  await expect(hold).toHaveValue(before)
  await expect(form.getByRole('button', { name: 'Change one setting' })).toHaveCount(0)
  await hold.fill('45m')
  await hold.press('Enter')
  await expect.poll(() => said.length).toBe(1)
  expect(said[0]).toMatchObject({ to: { product: PROJECT }, text: expect.stringContaining('deploy.hold') })
  await expect(hold).toHaveValue(before)
})

test('a finding is fixed or left by a sentence to the chat', async ({ page }) => {
  const said: { text: string }[] = []
  await page.route(/\/v1\/threads\/say$/, async (route) => {
    said.push(route.request().postDataJSON() as { text: string })
    await route.fulfill({ json: { thread: 1, title: 'Argo', n: 1, id: 'x' } })
  })
  await page.goto(`/products/${PROJECT}/setup`)
  await settle(page)
  const row = page.getByRole('list', { name: 'Findings' }).getByRole('listitem').first()
  await row.getByRole('button', { name: 'Fix it now' }).click()
  await expect.poll(() => said.length).toBe(1)
  expect(said[0]?.text).toContain('Fix now in')
  await row.getByRole('button', { name: /^Acts on/ }).click()
  await page.getByRole('menuitem', { name: 'Leave it as it is' }).click()
  await expect.poll(() => said.length).toBe(2)
  expect(said[1]?.text).toContain('hygiene.waive')
})

test('the old Hygiene and Checks addresses open the setup', async ({ page }) => {
  await page.goto(`/projects/${PROJECT}/hygiene`)
  await expect(page).toHaveURL(SETUP)
  await page.goto(`/projects/${PROJECT}/health`)
  await expect(page).toHaveURL(SETUP)
})

test('the project switcher moves to another project on the tab that is open, and the sidebar has no project list', async ({
  page,
  apiUrl,
}) => {
  const index = await api<Index>(apiUrl, '/v1/projects')
  const other = index.projects.find((p) => p.name !== PROJECT && !p.work)
  if (!other) throw new Error('the seed has no second project')
  await page.goto(`/projects/${PROJECT}/plan`)
  await settle(page)
  // the sidebar's own section for the page is gone: no project of the list is a link in it
  await expect(page.getByRole('complementary').getByRole('link', { name: other.name, exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch project' }).click()
  const list = page.getByRole('dialog', { name: 'Projects' })
  await expect(list.getByRole('link')).toHaveCount(index.projects.filter((p) => !p.work || p.name === PROJECT).length)
  await list.getByRole('link', { name: other.name }).click()
  await expect(page).toHaveURL(new RegExp(`/projects/${other.name}/plan$`))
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
  await dialog
    .getByRole('option')
    .filter({ hasText: PROJECT })
    .filter({ hasText: /\d+ open/ })
    .first()
    .click()
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}$`))
})
