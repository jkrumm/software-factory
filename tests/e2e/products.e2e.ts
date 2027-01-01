import { holdStreamAtWork, holdStreamNow } from './stream-at-work.ts'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { ProductModel, ProductsModel } from '@software-factory/contract'
import { faultFixture } from './now-fixture.ts'
import { libraryFixture, productFixture } from './a-product-fixture.ts'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { KEYNAV_SELECTOR } from '../../apps/console/src/lib/shortcuts.ts'
import { PROJECT } from './seed-projects.ts'
import { pictureFixture } from './shipped-fixture.ts'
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

test.beforeAll(async ({ apiUrl }) => {
  await mkdir(overlay(), { recursive: true })
  await writeFile(join(overlay(), 'products.json'), JSON.stringify({ products: [{ name: TRIO, repos: TRIO_REPOS }] }))
  await overlayChanged()
  // the product board is a stored reading: it follows a person's write alone, so one is made and the product awaited
  await api(apiUrl, `/v1/products/${PROJECT}/unpin`, undefined, 'POST')
  await expect
    .poll(async () => (await api<ProductsModel>(apiUrl, '/v1/products')).products.map((one) => one.key), {
      timeout: 60_000,
    })
    .toContain(TRIO_KEY)
})
test.afterAll(async () => {
  await rm(join(overlay(), 'products.json'), { force: true })
  await overlayChanged()
})
// The Console's now and at-work reads are kept ones until a change is named, and writing the overlay names none: a test that ran
// before in this world would hand the page a run without the product. The API reads anew for any other caller.
test.beforeEach(async ({ page, apiUrl }) => {
  await holdStreamNow(page)
  await holdStreamAtWork(page)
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
const menu = (page: Page) => page.getByRole('button', { name: 'Product actions' }).click()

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

test("a product of three repos: its parts' live changes and each repo's setup", async ({ page }) => {
  await page.goto(`/products/${TRIO}`)
  await settle(page)
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}$`))
  const parts = section(page, 'Its parts').getByTestId('live-repo')
  await expect(parts).toHaveCount(TRIO_REPOS.length)
  for (const repo of TRIO_REPOS) await expect(section(page, 'Its parts')).toContainText(repo)
  const sections = page.getByRole('navigation', { name: 'Product sections' })
  await sections.getByRole('link', { name: 'Setup' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}/setup$`))
  const part = page.getByRole('group', { name: 'Which part' })
  for (const repo of TRIO_REPOS) await expect(part.getByRole('button', { name: repo })).toBeVisible()
  await part.getByRole('button', { name: TRIO_REPOS[1] ?? '' }).click()
  await expect(page).toHaveURL(new RegExp(`repo=${TRIO_REPOS[1]}$`))
  await sections.getByRole('link', { name: 'Overview' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}$`))
})

test("a product's plans, work and documents are tabs, each its own product alone", async ({ page }) => {
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  const sections = page.getByRole('navigation', { name: 'Product sections' })
  await sections.getByRole('link', { name: 'Plans' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}/plans$`))
  await expect(page.getByTestId('plans-sentence')).toContainText(/open/)
  await sections.getByRole('link', { name: 'Work' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}/work$`))
  await expect(page.getByTestId('work-answer')).toBeVisible()
  await sections.getByRole('link', { name: 'Documents' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}/documents$`))
  await expect(page.getByRole('button', { name: /^Product/ })).toHaveCount(0)
  await sections.getByRole('link', { name: 'Overview' }).click()
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}$`))
})

test('the busy product: its plans, its day, its chats and documents', async ({ page }) => {
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  await expect(section(page, 'Open plans')).toBeVisible()
  await expect(section(page, 'At work')).toBeVisible()
  const chats = page.getByTestId('product-chats')
  await expect(page.getByRole('link', { name: 'New chat' }).last()).toHaveAttribute(
    'href',
    `/chats?for=${PROJECT}&new=true`,
  )
  const ended = chats.getByRole('button', { name: /ended/ })
  const before = await chats.locator('[data-chat]').count()
  await ended.click()
  expect(await chats.locator('[data-chat]').count()).toBeGreaterThan(before)
})

test('a quiet product says so, with no empty box', async ({ page, apiUrl }) => {
  const now = await api<Now>(apiUrl, '/v1/now')
  const quiet = now.products.find((one) => one.product !== TRIO && one.atWork === 0 && one.queued === 0)
  if (!quiet) throw new Error('the seed has no quiet product')
  await page.goto(`/products/${quiet.product}`)
  await settle(page)
  await expect(sentence(page)).toContainText('Quiet')
  await expect(section(page, 'At work')).toContainText('Nothing is at work.')
  await expect(section(page, 'Documents')).toHaveCount(0)
})

test('his pin keeps a product in the rail, and Unpin takes it out', async ({ page, apiUrl }) => {
  // one with nothing at work, no agent in the last six hours and no open chat: only the pin brings it into the rail
  const heads = await api<{
    products: {
      key: string
      name: string
      counts: { atWork: number }
      chats: { open: number }
      lastAgentEndedAt: string | null
    }[]
  }>(apiUrl, '/v1/products')
  const recent = (at: string | null) => at !== null && Date.now() - Date.parse(at) < 6 * 3_600_000
  // the menu reads a product from the live list, so it has to stand there
  const { products: live } = await api<{ products: { product: string }[] }>(apiUrl, '/v1/products/live')
  const known = new Set(live.map((one) => one.product))
  const quiet = heads.products.find(
    (one) => one.counts.atWork === 0 && one.chats.open === 0 && !recent(one.lastAgentEndedAt) && known.has(one.name),
  )
  if (!quiet) throw new Error('the seed has no quiet product')
  await page.goto(`/products/${quiet.key}`)
  await settle(page)
  const rail = page.locator('[data-slot="shell-rail-list"]')
  await menu(page)
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect(rail.getByRole('link', { name: quiet.name, exact: true })).toBeVisible()
  await menu(page)
  await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click()
  // a row leaves only when he changes the page, and the first change may run ahead of the new read
  const places = page.locator('[data-slot="shell-rail"]')
  await expect(async () => {
    await places.getByRole('link', { name: /^Work/ }).click()
    await places.getByRole('link', { name: /^Yours/ }).click()
    await expect(rail.getByRole('link', { name: quiet.name, exact: true })).toHaveCount(0, { timeout: 1000 })
  }).toPass()
})

test('a stopped repo lets its work go on as a sentence into its chat', async ({ page }) => {
  await stop(page, PROJECT)
  const said: { to: unknown; text: string }[] = []
  await page.route(/\/v1\/threads\/say$/, async (route) => {
    said.push(route.request().postDataJSON() as { to: unknown; text: string })
    await route.fulfill({
      json: { thread: 1, title: 'Argo', n: 1, id: 'x', opened: false, sentence: 'Put into chat 1.' },
    })
  })
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  await menu(page)
  await page.getByRole('menuitem', { name: 'Let it work again' }).click()
  await expect.poll(() => said.length).toBe(1)
  expect(said[0]).toMatchObject({ to: { product: PROJECT }, text: expect.stringContaining('Go on with argo') })
})

test('a fault that hits a repo under another name is shown over the page', async ({ page }) => {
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
  await expect(page.getByRole('main')).toContainText('A host does not answer')
})

test('a product none of whose repos is a project still has its menu', async ({ page }) => {
  await page.goto('/products/agent-stack')
  await settle(page)
  await menu(page)
  await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Ask about it' })).toBeVisible()
})

test('a product with no chats copies the command instead', async ({ page }) => {
  await page.goto(`/products/${TRIO_KEY}`)
  await settle(page)
  await menu(page)
  await page.getByRole('menuitem', { name: 'More' }).click()
  await expect(page.getByRole('menuitem', { name: 'Copy the command to stop it' })).toBeVisible()
})

test('the old address of a repo leads to its product; a work repo shows its Setup alone', async ({ page }) => {
  await page.goto('/projects/pearl')
  await expect(page).toHaveURL(new RegExp(`/products/${TRIO_KEY}$`))
  await page.goto(`/projects/${PROJECT}`)
  await expect(page).toHaveURL(new RegExp(`/products/${PROJECT}$`))
  await page.goto('/projects/chat')
  await expect(page).toHaveURL(/\/projects\/chat\/setup$/)
  const tabs = page.getByRole('navigation', { name: 'Project sections' }).getByRole('link')
  await expect(tabs).toHaveText([/^Setup/])
  await page.goto('/products/chat')
  await expect(page.getByText('No product of that name')).toBeVisible()
})

test('a name nobody knows says so', async ({ page }) => {
  await page.goto('/products/nowhere')
  await expect(page.getByText('No product of that name')).toBeVisible()
  await expect(page.getByRole('button', { name: 'All products' })).toBeVisible()
})

/**
 * What the seeded world has none of (a live change, pictures of ships, figures of delivery, documents), answered for the
 * pictures alone, so they show the page as it is on a day with work.
 */
async function serveDay(page: Page, product: string) {
  await page.route(new RegExp(`/v1/products/${product}$`), async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: productFixture((await response.json()) as ProductModel) })
  })
  await page.route(/\/v1\/issues\/9\d{3}\/picture$/, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: pictureFixture(Number(/9\d{3}/.exec(route.request().url())?.[0])),
    }),
  )
  await page.route(/\/v1\/library\?/, (route) => route.fulfill({ json: libraryFixture(product) }))
}

test.describe('a long sentence on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('keeps its menu on its last line, and the box says its whole placeholder', async ({ page }) => {
    const long = 'Quiet since Sunday, and nothing at all is waiting for you here.'
    await page.route(new RegExp(`/v1/products/${PROJECT}$`), async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...((await response.json()) as ProductModel), sentence: long } })
    })
    await page.goto(`/products/${PROJECT}`)
    await settle(page)
    const said = await sentence(page).evaluate((el) => {
      const words = [...el.childNodes].find((node) => node.textContent?.startsWith('Quiet'))
      const button = el.querySelector('button')
      if (!words || !button) throw new Error('the sentence has no words or no menu')
      const range = document.createRange()
      range.selectNodeContents(words)
      const last = [...range.getClientRects()].at(-1)
      const box = button.getBoundingClientRect()
      return { textTop: last?.top ?? 0, textBottom: last?.bottom ?? 0, middle: box.top + box.height / 2 }
    })
    // in the middle of the words' line, not on their baseline like a typed ellipsis
    expect(Math.abs(said.middle - (said.textTop + said.textBottom) / 2)).toBeLessThanOrEqual(3)
    const box = page.getByRole('textbox', { name: 'New chat' })
    expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await expect(page.getByTestId('page-box').getByLabel(/^For:/)).toBeVisible()
  })
})

// one theme: nothing here reads a colour
const SHOTS = [
  { name: '1280', viewport: { width: 1280, height: 800 } },
  { name: '390', viewport: { width: 390, height: 844 } },
]
for (const shot of SHOTS) {
  test.describe(shot.name, () => {
    test.use({ viewport: shot.viewport, colorScheme: 'dark', hasTouch: true })
    test(`the page at ${shot.name} stays inside its width`, async ({ page }) => {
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
        await page.screenshot({ path: join(OUT, `${name}-${shot.name}.png`) })
        if (height > 0) {
          await page.setViewportSize({ width: shot.viewport.width, height: shot.viewport.height + height })
          await networkQuiet(page)
          await page.screenshot({ path: join(OUT, `${name}-${shot.name}-full.png`) })
          await page.setViewportSize(shot.viewport)
        }
      }
    })
  })
}

test('j and k keep the focused row clear of the writing box', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await page.route(new RegExp(`/v1/products/${PROJECT}$`), async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: productFixture((await response.json()) as ProductModel) })
  })
  await page.goto(`/products/${PROJECT}`)
  await settle(page)
  const box = page.getByTestId('page-box')
  await expect(box).toBeVisible()
  const rows = page.locator(KEYNAV_SELECTOR)
  const count = await rows.count()
  expect(count).toBeGreaterThan(4)
  // how far the focused row reaches into the box or out of the top of the window
  const covered = () =>
    page.evaluate(() => {
      const focused = document.activeElement as HTMLElement
      const row = (focused.closest('li, tr') ?? focused).getBoundingClientRect()
      const foot = document.querySelector('main [data-foot-box]')?.getBoundingClientRect().top ?? 0
      return Math.max(0, Math.ceil(row.bottom - foot - 1), Math.ceil(-row.top - 1))
    })
  for (const key of ['j', 'k']) {
    for (let i = 0; i < count; i++) {
      await page.keyboard.press(key)
      expect(await covered(), `${key} press ${i + 1}`).toBe(0)
    }
  }
})

for (const width of [390, 1280])
  test(`a product page shows every word of his act, at ${width}`, async ({ page }) => {
    const act =
      'Unlock the console of the small machine, sign in with the passkey and stay connected until every waiting test row has run through, then say here whether the second screen stayed dark or woke'
    await page.route(/\/v1\/products\/(?!live$)[^/?]+(\?|$)/, async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as ProductModel
      body.matters = [{ id: 'errand_1', act, minutes: 20 }]
      await route.fulfill({ response, json: body })
    })
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/products/${PROJECT}`)
    await settle(page)
    const words = section(page, 'Yours').getByText(act, { exact: true })
    await expect(words).toBeVisible()
    // nothing is cut: no clamp, and the words take no more room than their box gives them
    const cut = await words.evaluate((node) => ({
      clamp: getComputedStyle(node).webkitLineClamp,
      below: node.scrollHeight - node.clientHeight,
      beside: node.scrollWidth - node.clientWidth,
    }))
    expect(cut).toEqual({ clamp: 'none', below: 0, beside: 0 })
    // more than the two lines of 20 px a flat row would give them
    expect((await words.boundingBox())?.height).toBeGreaterThan(50)
  })
