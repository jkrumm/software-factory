import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { NowModel, ProductsLiveModel } from '@software-factory/contract'
import { wayFixture } from './delivery-fixture.ts'
import { faultFixture } from './now-fixture.ts'
import { libraryFixture, liveFixture, shippedNowFixture } from './a-product-fixture.ts'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { PROJECT } from './seed-projects.ts'
import { pictureFixture, shippedFixture } from './shipped-fixture.ts'
import { shellReady } from './shell-support.ts'

/**
 * A product's page against the seeded server. A product of three repos is written into the world's private products
 * overlay and taken away after: no other file of the suite sees it.
 */
const TRIO = 'Trio'
// the page's one address is the key: the name in any case redirects to it
const TRIO_KEY = 'trio'
const TRIO_REPOS = ['orion', 'pearl', 'delta']
const OUT = join(import.meta.dir, 'out', 'products')

const overlay = () => {
  const bin = process.env.E2E_WORLD_BIN
  if (!bin) throw new Error('E2E_WORLD_BIN is not set: the global setup starts the world')
  return join(bin, 'home', '.config', 'factory')
}

/**
 * The server keeps an answer of `/v1/now` for the Console for 15 s and does not watch the file, so the page of a test before
 * this one would answer without the product. The Console's own word for "something changed" outdates what is kept.
 */
async function overlayChanged() {
  const consoleUrl = process.env.E2E_CONSOLE_URL
  if (!consoleUrl) throw new Error('E2E_CONSOLE_URL is not set: the global setup starts the server')
  const answer = await fetch(`${consoleUrl}/v1/now`, { headers: { 'x-factory-since': String(Date.now()) } })
  if (!answer.ok) throw new Error(`/v1/now answered ${answer.status}`)
}

test.beforeAll(async () => {
  await mkdir(overlay(), { recursive: true })
  await writeFile(join(overlay(), 'products.json'), JSON.stringify({ products: [{ name: TRIO, repos: TRIO_REPOS }] }))
  await overlayChanged()
})
test.afterAll(async () => {
  await rm(join(overlay(), 'products.json'), { force: true })
  await overlayChanged()
})
// The Console's now and at-work reads are kept ones until a change is named, and writing the overlay names none: a test that ran
// before in this world would hand the page a run without the product. The API reads anew for any other caller.
test.beforeEach(async ({ page, apiUrl }) => {
  await page.route(/\/v1\/(now|at-work)(\?|$)/, async (route) => {
    const { pathname, search } = new URL(route.request().url())
    const path = pathname.slice(pathname.indexOf('/v1/'))
    await route.fulfill({ json: await api<Now>(apiUrl, `${path}${search}`) })
  })
})

interface Now {
  products: { product: string; atWork: number | null; queued: number | null; shipped: number | null }[]
}

const settle = async (page: Page) => {
  await shellReady(page)
  await networkQuiet(page)
}
const sentence = (page: Page) => page.getByTestId('product-sentence')
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const repos = (page: Page) => page.getByRole('navigation', { name: 'Repos of this product' })

/** The page's queue of one repo, stopped by his switch. */
async function stop(page: Page, repo: string) {
  await page.route(/\/v1\/projects$/, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { projects: { name: string; queue: object }[] }
    for (const project of body.projects)
      if (project.name === repo)
        project.queue = {
          state: 'drain',
          prio: 0,
          whole: false,
          setAt: '2026-11-15T08:00:00.000Z',
          setBy: 'owner',
          reason: 'a test',
          until: null,
        }
    await route.fulfill({ response, json: body })
  })
}

test("a product of three repos: its repos' live changes, its counts and each repo's Checks and Setup", async ({
  page,
  apiUrl,
}) => {
  const now = await api<Now>(apiUrl, '/v1/now')
  const row = now.products.find((one) => one.product === TRIO)
  if (!row) throw new Error('the overlay made no product')
  await page.goto(`/products/${TRIO}`)
  await settle(page)
  await expect(page.getByRole('heading', { level: 1, name: TRIO })).toBeVisible()
  if (row.atWork) await expect(sentence(page)).toContainText(`${row.atWork} agent`)
  // nothing is known of any of the three, said once
  const live = section(page, 'What its users have').getByTestId('live-repo')
  await expect(live).toHaveCount(1)
  for (const repo of TRIO_REPOS) await expect(live).toContainText(repo)
  for (const repo of TRIO_REPOS) await expect(repos(page)).toContainText(repo)
  await expect(repos(page).getByRole('link', { name: 'Checks' })).toHaveCount(TRIO_REPOS.length)
  await repos(page).getByRole('link', { name: 'Setup' }).first().click()
  await expect(page).toHaveURL(/\/projects\/orion\/setup$/)
  // the repo's own page leads back to its product
  await page.getByRole('link', { name: TRIO, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}$`))
})

test('the busy product: the clock, what moves, its chats and documents', async ({ page }) => {
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  await expect(page.getByTestId('product-clock').locator('[data-clock]')).toHaveCount(3)
  await expect(section(page, 'Moves')).toBeVisible()
  const chats = page.getByTestId('product-chats')
  await expect(chats.getByRole('link', { name: 'New chat' })).toHaveAttribute('href', `/chats?for=${PROJECT}&new=true`)
  const ended = chats.getByRole('button', { name: /ended/ })
  const before = await chats.locator('[data-chat]').count()
  await ended.click()
  expect(await chats.locator('[data-chat]').count()).toBeGreaterThan(before)
})

test('a quiet product of one repo is one screen of facts, with no empty box', async ({ page, apiUrl }) => {
  const now = await api<Now>(apiUrl, '/v1/now')
  const quiet = now.products.find((one) => one.product !== TRIO && one.atWork === 0 && one.queued === 0)
  if (!quiet) throw new Error('the seed has no quiet product')
  await page.goto(`/products/${quiet.product}`)
  await settle(page)
  await expect(sentence(page)).toContainText('Quiet')
  await expect(section(page, 'Moves')).toHaveCount(0)
  await expect(section(page, 'Documents')).toHaveCount(0)
  expect(await page.locator('main').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
})

test('a stopped repo says so and offers Go on as a sentence into its chat', async ({ page }) => {
  await stop(page, PROJECT)
  const said: { to: unknown; text: string }[] = []
  await page.route(/\/v1\/threads\/say$/, async (route) => {
    said.push(route.request().postDataJSON() as { to: unknown; text: string })
    await route.fulfill({ json: { thread: 1, title: 'Argo', n: 1, id: 'x' } })
  })
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  await expect(sentence(page)).toContainText('Work is stopped here.')
  const acts = page.getByTestId('page-head')
  await expect(acts.getByRole('button', { name: 'Stop all work here' })).toHaveCount(0)
  await acts.getByRole('button', { name: 'Go on' }).click()
  await expect.poll(() => said.length).toBe(1)
  expect(said[0]).toMatchObject({ to: { product: PROJECT }, text: expect.stringContaining('Go on with argo') })
})

test('a fault that hits a repo under another name is in the sentence', async ({ page }) => {
  await page.route(/\/v1\/faults$/, (route) =>
    route.fulfill({
      json: {
        at: new Date().toISOString(),
        faults: [faultFixture({ name: 'the build host', what: 'A host does not answer', projects: [PROJECT] })],
      },
    }),
  )
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  await expect(sentence(page)).toContainText('Something is broken here now.')
})

test('a product with no chats copies the command instead', async ({ page }) => {
  await page.goto(`/products/${TRIO}`)
  await settle(page)
  await expect(page.getByTestId('page-head').getByRole('button', { name: /command: Stop all work here/ })).toBeVisible()
})

test('the old address of a repo leads to its product; a work repo shows Checks and Setup alone', async ({ page }) => {
  await page.goto('/projects/pearl')
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}$`))
  await page.goto(`/projects/${PROJECT}`)
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}$`))
  await page.goto('/projects/chat')
  await expect(page).toHaveURL(/\/projects\/chat\/health$/)
  const tabs = page.getByRole('navigation', { name: 'Project sections' }).getByRole('link')
  await expect(tabs).toHaveText([/^Checks/, 'Setup'])
  await page.goto('/products/chat')
  await expect(page.getByText('No product of that name')).toBeVisible()
})

test('a name nobody knows says so', async ({ page }) => {
  await page.goto('/products/nowhere')
  await expect(page.getByText('No product of that name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'All projects' })).toBeVisible()
})

/**
 * What the seeded world has none of (a live change, pictures of ships, figures of delivery, documents), answered for the
 * pictures alone, so they show the page as it is on a day with work.
 */
async function serveDay(page: Page, product: string) {
  await page.route(/\/v1\/products\/live$/, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: liveFixture((await response.json()) as ProductsLiveModel, product) })
  })
  await page.route(/\/v1\/now\?/, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: shippedNowFixture((await response.json()) as NowModel, product) })
  })
  await page.route(/\/v1\/shipped\?/, (route) =>
    route.fulfill({ json: shippedFixture(new URL(route.request().url()).searchParams) }),
  )
  await page.route(/\/v1\/issues\/9\d{3}\/picture$/, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: pictureFixture(Number(/9\d{3}/.exec(route.request().url())?.[0])),
    }),
  )
  await page.route(/\/v1\/way\?/, (route) => {
    const way = wayFixture(new URLSearchParams({ window: '7d' }))
    const [first] = way.products
    const [lost] = way.lost.lines
    if (first && lost) Object.assign(first, { product, topLost: { ...lost, product } })
    return route.fulfill({ json: way })
  })
  await page.route(/\/v1\/library\?/, (route) => route.fulfill({ json: libraryFixture(product) }))
}

const SHOTS = [
  { name: '1800', viewport: { width: 1800, height: 1200 }, touch: false },
  { name: '1280', viewport: { width: 1280, height: 800 }, touch: true },
  { name: '800', viewport: { width: 800, height: 1280 }, touch: true },
  { name: '390', viewport: { width: 390, height: 844 }, touch: true },
]
for (const shot of SHOTS)
  for (const colorScheme of ['dark', 'light'] as const) {
    test.describe(`${shot.name} ${colorScheme}`, () => {
      test.use({ viewport: shot.viewport, colorScheme, hasTouch: shot.touch })
      test(`the page at ${shot.name}, ${colorScheme}, stays inside its width`, async ({ page }) => {
        await mkdir(OUT, { recursive: true })
        for (const [name, product] of [
          ['busy', PROJECT],
          ['trio', TRIO],
        ] as const) {
          await page.unrouteAll({ behavior: 'ignoreErrors' })
          // the trio stays as the seed has it: a product with little to say
          if (name === 'busy') await serveDay(page, product)
          await page.goto(`/products/${product}`)
          await settle(page)
          const main = page.locator('main')
          expect(await main.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
          // the page scrolls inside `main`: a taller window draws the whole of it
          const height = await main.evaluate((el) => el.scrollHeight - el.clientHeight)
          await page.screenshot({ path: join(OUT, `${name}-${shot.name}-${colorScheme}.png`) })
          if (height > 0) {
            await page.setViewportSize({ width: shot.viewport.width, height: shot.viewport.height + height })
            await networkQuiet(page)
            await page.screenshot({ path: join(OUT, `${name}-${shot.name}-${colorScheme}-full.png`) })
            await page.setViewportSize(shot.viewport)
          }
        }
      })
    })
  }
