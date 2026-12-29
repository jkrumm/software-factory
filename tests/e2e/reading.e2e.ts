import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'
import { api } from './seed.ts'
import { openFilter, pickFilter } from './shell-support.ts'

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

const list = (page: Page) => page.locator('[data-reading-list]')
/** The table's row of a title: its cell holds the link. */
const row = (page: Page, title: string) =>
  list(page)
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: new RegExp(title) }) })

/** A Report of its own: the seeded ones are marked read by other tests, and the same words twice are one artifact. */
async function fileReport(apiUrl: string, title: string): Promise<string> {
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title,
    content: `# ${title}\n\nKeep a week.\n`,
  })
  // his comment is what puts it under For you
  await api(apiUrl, `/v1/artifacts/${artifact.id}/annotations`, { revision: 1, quote: 'Keep a week.', comment: 'Why?' })
  return artifact.id
}

test('/artifacts leads to Reading with its filters, and Reading is a table', async ({ page }) => {
  await page.goto('/artifacts?kind=report')
  await expect(page).toHaveURL(/\/documents\/reading\?kind=report/)
  await expect(list(page).getByRole('table')).toBeVisible()
  await expect(list(page).getByRole('columnheader', { name: 'Title' })).toBeVisible()
})

test('For you and Agent output list the right artifacts, each with its count', async ({ page }) => {
  const { collections } = seeded()
  await page.goto('/documents/reading')
  // For you: a Report no Issue owns that asks or has a comment of his, and the collections holding one
  await expect(row(page, collections.copy.title)).toHaveCount(1)
  await expect(row(page, collections.pinned.title)).toHaveCount(1)
  await expect(row(page, 'The launch report')).toHaveCount(0)

  const readers = (await openFilter(page, 'Written for')).getByRole('group', { name: 'Written for' })
  // the counts are those of the lists
  for (const name of [/^For you.*\d/, /^Agent output.*\d/])
    await expect(readers.getByRole('button', { name })).toBeVisible()
  await readers.getByRole('button', { name: /^Agent output/ }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/who=agent/)
  await expect(row(page, 'The launch report')).toHaveCount(1)
  await expect(row(page, collections.copy.title)).toHaveCount(0)
})

test('an unread row is bold with its dot, Enter opens it and clears the dot', async ({ page, apiUrl }) => {
  const title = `Unread notes ${Date.now()}`
  const id = await fileReport(apiUrl, title)
  await page.goto('/documents/reading')
  const mine = row(page, title)
  await expect(mine).toHaveCount(1)
  await expect(mine.locator('[data-unread]')).toHaveCount(1)
  const link = mine.getByRole('link', { name: new RegExp(title) })
  expect(Number(await link.evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600)
  await expect(mine).toContainText('Never')

  await mine.focus()
  const marked = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith(`/v1/artifacts/${id}/read`),
  )
  await page.keyboard.press('Enter')
  // the opened page says it was opened, not only read
  expect((await marked).postDataJSON()).toEqual({ revision: 1, opened: true })
  await expect(page).toHaveURL(new RegExp(`/artifacts/${id}`))
  // the document marks itself read and the table keeps its row, now without the dot
  const open = row(page, title)
  await expect(open).toHaveCount(1)
  await expect(open.locator('[data-unread]')).toHaveCount(0)
  expect(
    Number(await open.getByRole('link', { name: new RegExp(title) }).evaluate((el) => getComputedStyle(el).fontWeight)),
  ).toBeLessThan(600)
})

test('a revision after the reader looked shows its chip and is unread again', async ({ page, apiUrl }) => {
  const title = `Retention notes ${Date.now()}`
  const id = await fileReport(apiUrl, title)
  await api(apiUrl, `/v1/artifacts/${id}/read`, { revision: 1 })
  await page.goto('/documents/reading')
  await expect(row(page, title).locator('[data-unread]')).toHaveCount(0)
  await expect(row(page, title)).toContainText('Rev 1')

  await api(apiUrl, `/v1/artifacts/${id}/revisions`, { content: '# Retention\n\nKeep a month.\n', note: 'A month now' })
  await page.reload()
  const revised = row(page, title)
  await expect(revised.locator('[data-unread]')).toHaveCount(1)
  await expect(revised).toContainText('Rev 2')
  await expect(revised).toContainText('Rev 1')
})

test('Mark read takes the dot off, and the search narrows the table by title', async ({ page, apiUrl }) => {
  const title = `Findable notes ${Date.now()}`
  await fileReport(apiUrl, title)
  await page.goto('/documents/reading')
  await page.getByRole('searchbox', { name: 'Search titles' }).fill('findable')
  await expect(page).toHaveURL(/q=findable/)
  const rows = list(page)
    .getByRole('row')
    .filter({ has: page.getByRole('link') })
  await expect(rows).toHaveCount(1)
  const mine = row(page, title)
  await mine.getByRole('button', { name: /^Actions for / }).click()
  const marked = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/read'))
  await page.getByRole('menuitem', { name: 'Mark read' }).click()
  expect((await marked).postDataJSON()).toEqual({})
  await expect(mine.locator('[data-unread]')).toHaveCount(0)
})

test('a row opens beside the table, j and k step through it', async ({ page }) => {
  await page.goto('/documents/reading')
  const links = list(page).getByRole('link')
  await expect(links.first()).toBeVisible()
  await links.first().click()
  await expect(page).toHaveURL(/\/artifacts\//)
  await expect(page).not.toHaveURL(/peek=/)
  const opened = page.url()
  await expect(list(page).getByRole('row').and(page.locator('[aria-current]'))).toHaveCount(1)

  await page.locator('body').press('j')
  await expect(page).not.toHaveURL(opened)
  await page.locator('body').press('k')
  await expect(page).toHaveURL(opened)
  // a dialog over the page has the keys
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('j')
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page).toHaveURL(opened)
})

test("kind, project and Show all are the page bar's, and the address keeps them while the reader steps", async ({
  page,
}) => {
  const { closedSpec, copy } = seeded().collections
  await page.goto('/documents/reading?who=agent')
  await expect(row(page, 'The launch report')).toHaveCount(1)
  await expect(row(page, closedSpec.title)).toHaveCount(0)

  await openFilter(page, 'Show all')
  await page.getByRole('switch', { name: 'Show all' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/all=true/)
  await expect(row(page, closedSpec.title)).toContainText('Issue closed')

  await pickFilter(page, 'Kind', /^Spec/)
  await expect(page).toHaveURL(/kind=spec/)
  await row(page, closedSpec.title).getByRole('link').click()
  await expect(page).toHaveURL(/\/artifacts\/.*kind=spec/)
  await expect(page).toHaveURL(/who=agent/)
  // the older copy of a title was replaced: Show all lists it, For you holds the newer one
  await page.goto('/documents/reading?all=true')
  await expect(list(page).getByRole('row').filter({ hasText: copy.title })).toHaveCount(2)
})

test('the pinned collection is a row: it opens beside the table with its pages, and unpins', async ({ page }) => {
  const { pinned } = seeded().collections
  await page.goto('/documents/reading')
  await expect(row(page, pinned.title)).toContainText('Pinned')
  await row(page, pinned.title).getByRole('link').click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/collections/${pinned.id}`))
  await expect(page.getByRole('heading', { name: pinned.title })).toBeVisible()
  const pages = page.locator('main [data-slot="row-list"]').filter({ hasText: 'Pages' }).last()
  await expect(pages.getByRole('link')).toHaveCount(2)
  await expect(pages.getByRole('listitem').first()).toContainText('Overview')

  await page.getByRole('button', { name: `Unpin ${pinned.title}` }).click()
  await expect(row(page, pinned.title)).not.toContainText('Pinned')
  await page.getByRole('button', { name: `Pin ${pinned.title}` }).click()
  await expect(row(page, pinned.title)).toContainText('Pinned')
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
      size.beside ? 'the table and the document sit side by side' : 'the table, then the page full screen',
      async ({ page }) => {
        const { shotReport } = seeded()
        await page.goto(`/artifacts/${shotReport}`)
        await expect(page.locator('main header').getByRole('heading', { level: 2 }).first()).toBeVisible()
        await (size.beside ? expect(list(page)).toBeVisible() : expect(list(page)).toBeHidden())
        if (!size.beside) {
          // an address opened by itself: Back leads to the Library, where documents are
          await page
            .getByRole('link', { name: 'Documents' })
            .or(page.getByRole('button', { name: 'Documents' }))
            .first()
            .click()
          await expect(page).toHaveURL(/\/documents$/)
        }
        // nothing of the page ends past the window
        expect(
          await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth'),
        ).toBeLessThanOrEqual(0)
      },
    )
  })
}

test('the open item leaves the list on the left, each row with the time of its last change beside the title', async ({
  page,
}) => {
  const { review } = seeded()
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/artifacts/${review}`)
  await expect(list(page)).toBeVisible()
  const first = list(page)
    .getByRole('row')
    .filter({ has: page.getByRole('link') })
    .first()
  const link = first.getByRole('link').first()
  const time = first.locator('time')
  await expect(time).toBeVisible()
  // the absolute date on hover
  await expect(time).toHaveAttribute('title', /\d{4}/)
  const [at, title] = [await time.boundingBox(), await link.boundingBox()]
  if (!at || !title) throw new Error('no boxes')
  expect(at.x).toBeGreaterThan(title.x)
  expect(Math.abs(at.y - title.y)).toBeLessThan(24)
})

test.describe('the columns follow the width', () => {
  test('1800: project and comments are columns', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto('/documents/reading')
    for (const name of ['Title', 'Project', 'Kind', 'Revision', 'Changed', 'You read it', 'Comments'])
      await expect(list(page).getByRole('columnheader', { name })).toBeVisible()
  })

  test('1180: project, when you read it and comments drop', async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 900 })
    await page.goto('/documents/reading')
    for (const name of ['Title', 'Kind', 'Revision', 'Changed'])
      await expect(list(page).getByRole('columnheader', { name })).toBeVisible()
    for (const name of ['Project', 'You read it', 'Comments'])
      await expect(list(page).getByRole('columnheader', { name })).toHaveCount(0)
  })

  test('390: a row is two lines', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/documents/reading')
    const first = list(page)
      .getByRole('row')
      .filter({ has: page.getByRole('link') })
      .first()
    expect((await first.boundingBox())?.height ?? 0).toBeLessThan(90)
    expect(await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth')).toBeLessThanOrEqual(
      0,
    )
  })
})
