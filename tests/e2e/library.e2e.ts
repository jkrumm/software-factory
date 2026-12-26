import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

/** A Report of its own, so it is a document no other test has opened. */
async function file(apiUrl: string, title: string, repo = 'ember'): Promise<string> {
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo,
    title,
    content: `# ${title}\n\nThe quokka ledger keeps ${title} for a week.\n`,
  })
  return artifact.id
}

/** Opens a document and waits until the factory has its read mark: a Back before that is no look at it. */
async function openAndMark(page: Page, id: string): Promise<void> {
  const marked = page.waitForResponse((response) => response.url().endsWith(`/v1/artifacts/${id}/read`))
  await link(page, id).first().click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${id}`))
  await marked
}

/** The document's row or card anywhere on the page. */
const link = (page: Page, id: string) => page.locator(`main a[data-document="${id}"]`)
const row = (page: Page, id: string) =>
  page.locator('main li').filter({ has: page.locator(`a[data-document="${id}"]`) })

test('the product filter stands in the address, and the search finds a document', async ({ page, apiUrl }) => {
  const title = `Flint notes ${Date.now()}`
  const mine = await file(apiUrl, title, 'flint')
  const other = await file(apiUrl, `Ember notes ${Date.now()}`)
  await page.goto('/library')
  await page.getByRole('navigation', { name: 'Products' }).getByRole('link', { name: 'flint' }).click()
  await expect(page).toHaveURL(/product=flint/)
  await expect(link(page, mine).first()).toBeVisible()
  await expect(link(page, other)).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Products' }).getByRole('link', { name: 'All products' }).click()
  await page.getByRole('searchbox', { name: 'Find in every document' }).fill(title)
  await expect(page.getByRole('list', { name: 'Found' }).locator(`a[data-document="${mine}"]`)).toBeVisible()
})

test('a document opens and Back returns to its row; new and changed leave once opened', async ({ page, apiUrl }) => {
  const id = await file(apiUrl, `Fresh notes ${Date.now()}`)
  await page.goto('/library')
  await expect(row(page, id).locator('[data-mark="new"]').filter({ visible: true })).toBeVisible()
  await openAndMark(page, id)
  await page.goBack()
  await expect(page).toHaveURL(/\/library$/)
  await expect(link(page, id).last()).toBeInViewport()
  await expect(row(page, id).locator('[data-mark]').filter({ visible: true })).toHaveCount(0)
  // he had it open: it stands among the four to open again
  await expect(page.getByRole('region', { name: 'Open again' }).locator(`a[data-document="${id}"]`)).toBeVisible()

  await api(apiUrl, `/v1/artifacts/${id}/revisions`, { content: '# Fresh\n\nA month now.\n', note: 'A month' })
  await page.reload()
  await expect(row(page, id).locator('[data-mark="changed"]').filter({ visible: true }).first()).toBeVisible()
  await openAndMark(page, id)
  await page.goBack()
  await expect(row(page, id).locator('[data-mark]').filter({ visible: true })).toHaveCount(0)
})

test('on a phone the Back of the page returns to the Library', async ({ page, apiUrl }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const id = await file(apiUrl, `Phone notes ${Date.now()}`)
  await api(apiUrl, `/v1/artifacts/${id}/revisions`, { content: '# Phone\n\nA second one.\n', note: 'Two' })
  await page.goto('/library')
  await link(page, id).first().click()
  // another revision is the same document: Back still leads to the Library
  await page.getByRole('navigation', { name: 'Revisions' }).getByRole('link', { name: '1', exact: true }).click()
  await expect(page).toHaveURL(/revision=1/)
  await page
    .getByRole('link', { name: 'Documents' })
    .or(page.getByRole('button', { name: 'Documents' }))
    .first()
    .click()
  await expect(page).toHaveURL(/\/library$/)
  await expect(link(page, id).last()).toBeVisible()
})

test('past documents unfold by month, and stay unfolded on the way back', async ({ page, apiUrl }) => {
  const id = await file(apiUrl, `Old notes ${Date.now()}`)
  // no test can age a document by two weeks: the read answers with this one as past
  await page.route('**/v1/library*', async (route) => {
    const response = await route.fetch()
    const model = (await response.json()) as {
      current: { documents: { id: string }[] }[]
      past: { count: number; months?: unknown[] }
    }
    const old = model.current.flatMap((group) => group.documents).find((one) => one.id === id)
    for (const group of model.current) group.documents = group.documents.filter((one) => one.id !== id)
    const past = new URL(route.request().url()).searchParams.get('past') === 'true'
    model.past = { count: 1, ...(past && old ? { months: [{ month: '2026-11', documents: [old] }] } : {}) }
    await route.fulfill({ response, json: model })
  })
  await page.goto('/library')
  await page.getByRole('button', { name: /^1 past document/ }).click()
  await expect(page.getByRole('region', { name: '2026-11' })).toContainText('November 2026')
  await page.getByRole('region', { name: '2026-11' }).locator(`a[data-document="${id}"]`).click()
  await page.goBack()
  await expect(page.getByRole('region', { name: '2026-11' })).toBeVisible()
})

test('the old list keeps its address and is linked once from the Library', async ({ page }) => {
  await page.goto('/artifacts?kind=report')
  await expect(page).toHaveURL(/\/reading\?kind=report/)
  await page.goto('/library')
  await page.getByRole('link', { name: 'The list of every artifact and collection' }).click()
  await expect(page).toHaveURL(/\/reading/)
  await expect(page.locator('[data-reading-list]').getByRole('table')).toBeVisible()
})

test('while the server is away the last list stays, with its age', async ({ page, apiUrl }) => {
  const id = await file(apiUrl, `Kept notes ${Date.now()}`)
  await page.goto('/library')
  await expect(link(page, id).first()).toBeVisible()
  // the snapshot the next start paints from is written a moment after the answer
  await expect.poll(() => page.evaluate(() => localStorage.getItem('console-snapshot') ?? '')).toContain(id)
  await page.route('**/v1/library*', (route) => route.abort())
  await page.reload()
  await expect(page.getByText(/The server cannot be reached\. This is the list from/)).toBeVisible()
  await expect(link(page, id).first()).toBeVisible()
})
