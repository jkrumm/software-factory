import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'
import { api } from './seed.ts'
import { openFilter, pickFilter } from './shell-support.ts'

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

const documents = (page: Page) =>
  page.getByRole('region', { name: 'Artifacts and collections' }).or(page.locator('[data-reading-list]'))
const list = (page: Page) => page.locator('[data-reading-list]')
const card = (page: Page, title: string) => list(page).locator('[data-slot="row-list"]').filter({ hasText: title })

test('/artifacts leads to Reading with its filters, and the first item renders beside the list', async ({ page }) => {
  await page.goto('/artifacts?kind=report')
  await expect(page).toHaveURL(/\/reading\?kind=report/)
  await expect(page.getByTestId('page-purpose')).toBeVisible()
  await expect(documents(page).first()).toBeVisible()
  // beside the list, a document is on screen before the reader picks one
  await expect(page.locator('main article, main iframe, main h1').first()).toBeVisible()
})

test('a row opens beside the list, j and k step through it, and Mark read takes an item out of Changed', async ({
  page,
}) => {
  await page.goto('/reading')
  const changed = card(page, 'Changed since you looked')
  const rows = changed.getByRole('link')
  await expect(rows.first()).toBeVisible()
  const first = rows.first()
  await first.click()
  await expect(page).toHaveURL(/\/artifacts\//)
  await expect(page).not.toHaveURL(/peek=/)
  await expect(first).toHaveAttribute('aria-current', 'page')
  const opened = page.url()
  // a row turns read once its page is on screen: each is waited for, so no row changes under the Mark read below
  const read = changed.getByRole('button', { name: 'Mark read', disabled: true })
  await expect(read).toHaveCount(1)

  await page.locator('body').press('j')
  await expect(page).not.toHaveURL(opened)
  await expect(read).toHaveCount(2)
  await page.locator('body').press('k')
  await expect(page).toHaveURL(opened)
  // a dialog over the page has the keys
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('j')
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page).toHaveURL(opened)
  // the list stays beside the document
  await expect(card(page, 'Shelves')).toBeVisible()

  // a read row's button is off: the first live one takes its row out (the next one may move up into the cap)
  const unread = changed
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: 'Mark read', disabled: false }) })
    .first()
  const href = await unread.getByRole('link').getAttribute('href')
  const picked = changed.getByRole('listitem').filter({ has: page.locator(`a[href="${href}"]`) })
  await picked.getByRole('button', { name: 'Mark read' }).click()
  await expect(picked).toHaveCount(0)
})

test("kind, project and Show all are the page bar's, and the address keeps them while the reader steps", async ({
  page,
}) => {
  const { closedSpec, copy } = seeded().collections
  await page.goto('/reading')
  const all = list(page)
  await expect(all.getByRole('link', { name: new RegExp(copy.title) }).first()).toBeVisible()
  await expect(all.getByRole('link', { name: new RegExp(closedSpec.title) })).toHaveCount(0)

  await openFilter(page, 'Show all')
  await page.getByRole('switch', { name: 'Show all' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/all=true/)
  await expect(all.getByRole('link', { name: new RegExp(closedSpec.title) }).first()).toContainText('Issue closed')

  await pickFilter(page, 'Kind', /^Spec/)
  await expect(page).toHaveURL(/kind=spec/)
  await all
    .getByRole('link', { name: new RegExp(closedSpec.title) })
    .first()
    .click()
  await expect(page).toHaveURL(/\/artifacts\/.*kind=spec/)
})

test('the pinned collection is a shelf: it opens beside the list with its pages, and unpins', async ({ page }) => {
  const { pinned } = seeded().collections
  await page.goto('/reading')
  const shelf = card(page, 'Shelves')
  await shelf.getByRole('link', { name: new RegExp(pinned.title) }).click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/collections/${pinned.id}`))
  await expect(page.getByRole('heading', { name: pinned.title })).toBeVisible()
  const pages = page.locator('main [data-slot="row-list"]').filter({ hasText: 'Pages' }).last()
  await expect(pages.getByRole('link')).toHaveCount(2)
  await expect(pages.getByRole('link').first()).toContainText('Overview')

  await page.getByRole('button', { name: `Unpin ${pinned.title}` }).click()
  await expect(shelf.getByRole('link', { name: new RegExp(pinned.title) })).toHaveCount(0)
  await page.getByRole('button', { name: `Pin ${pinned.title}` }).click()
  await expect(shelf.getByRole('link', { name: new RegExp(pinned.title) })).toBeVisible()
})

test('quiet endeavours leave Shelves on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.route('**/v1/endeavours', async (route) => {
    const response = await route.fetch()
    const model = await response.json()
    const figures = { shipped: 0, open: 0, waiting: 0, waitingWhy: null, nextRelease: null, lastChange: null }
    const entry = (id: string, counts = figures) => ({
      id: `collection:${id}`,
      kind: 'collection',
      title: id,
      repo: 'ember',
      figures: counts,
      summary: `Summary of ${id}: the work has a long living description that wraps across several lines in the list.`,
      summaryAt: null,
    })
    await route.fulfill({
      response,
      json: {
        ...model,
        endeavours: [
          ...Array.from({ length: 5 }, (_, i) => entry(`Quiet ${i + 1}`)),
          entry('Shipped and held', { ...figures, shipped: 1, waiting: 1 }),
          entry('Open work', { ...figures, open: 2 }),
        ],
      },
    })
  })
  await page.goto('/reading')
  const endeavours = page.getByRole('region', { name: 'Endeavours' })
  for (let i = 1; i <= 5; i++) {
    const row = endeavours.getByRole('link', { name: `Quiet ${i} Collection` })
    await expect(row).toBeVisible()
    await expect(row).not.toContainText('Summary')
    await expect(row).not.toContainText('open')
  }
  await expect(endeavours.getByRole('link', { name: /Shipped and held/ })).toContainText('1 shipped since you looked')
  await expect(endeavours.getByRole('link', { name: /Shipped and held/ })).toContainText('1 on hold')
  await expect(endeavours.getByRole('link', { name: /Open work/ })).toContainText('2 open')
  await expect(endeavours.getByRole('link', { name: /Open work/ })).toContainText('Summary of Open work')
  const heading = card(page, 'Shelves').getByText('Shelves', { exact: true })
  const bounds = await heading.boundingBox()
  if (!bounds) throw new Error('Shelves heading has no bounds')
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(1200)
  await expect(heading).toBeInViewport({ ratio: 1 })
})

test('a revision after the reader looked is listed with its note', async ({ page, apiUrl }) => {
  // its own Report: the seeded ones are marked read by other tests, and the same words twice are the same artifact
  const title = `Retention notes ${Date.now()}`
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title,
    content: '# Retention\n\nKeep a week.\n',
  })
  await api(apiUrl, `/v1/artifacts/${artifact.id}/read`, { revision: 1 })
  await api(apiUrl, `/v1/artifacts/${artifact.id}/revisions`, {
    content: '# Retention\n\nKeep a month.\n',
    note: 'A month now',
  })
  await page.goto('/reading')
  const row = card(page, 'Changed since you looked').getByRole('link', { name: new RegExp(title) })
  await expect(row).toContainText('Revision 2: A month now')
})

test('the item shown before one is chosen follows a new filter', async ({ page }) => {
  await page.goto('/reading')
  const head = page.locator('main header').filter({ hasText: 'Revision' })
  for (const project of ['orion', 'atlas']) {
    await pickFilter(page, 'Project', new RegExp(`^${project}`))
    await expect(head).toContainText(project)
  }
})

const SIZES = [
  { width: 1800, height: 1200, beside: true },
  { width: 1280, height: 800, beside: true },
  { width: 900, height: 1200, beside: true },
  { width: 390, height: 844, beside: false },
] as const

for (const size of SIZES) {
  test.describe(`at ${size.width}x${size.height}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test(
      size.beside ? 'the list and the document sit side by side' : 'the list, then the page full screen',
      async ({ page }) => {
        const { shotReport } = seeded()
        await page.goto(`/artifacts/${shotReport}`)
        const title = page.getByRole('heading', { level: 1 }).filter({ hasNotText: /^Reading$/ })
        await expect(title.last()).toBeVisible()
        await (size.beside ? expect(list(page)).toBeVisible() : expect(list(page)).toBeHidden())
        if (!size.beside) {
          await page
            .getByRole('link', { name: 'Reading' })
            .or(page.getByRole('button', { name: 'Reading' }))
            .first()
            .click()
          await expect(list(page)).toBeVisible()
        }
        // nothing of the page ends past the window
        expect(
          await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth'),
        ).toBeLessThanOrEqual(0)
      },
    )
  })
}
