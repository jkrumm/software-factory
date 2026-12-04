import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'

/** The command palette of the Console: what it finds, what it shows on an empty query and that it holds its height. */

interface World {
  issue: { number: number; title: string }
  word: string
  project: string
  artifact: { id: string; title: string }
}

/** Facts to search for, read from the API. */
async function world(apiUrl: string): Promise<World> {
  const { issues } = await api<{ issues: { id: number; title: string }[] }>(apiUrl, '/v1/issues?state=all&limit=500')
  const { artifacts } = await api<{ artifacts: { id: string; title: string }[] }>(apiUrl, '/v1/artifacts?limit=200')
  const flow = await api<{ perProject: { repo: string }[] }>(apiUrl, '/v1/flow')
  const issue = issues.find((candidate) => /[A-Za-z]{5,}/.test(candidate.title))
  const artifact = artifacts[0]
  const project = flow.perProject[0]?.repo
  if (!issue || !artifact || !project) throw new Error('the world has no Issue, artifact or project to search for')
  const word = [...issue.title.matchAll(/[A-Za-z]{5,}/g)].map((m) => m[0]).sort((a, b) => b.length - a.length)[0] ?? ''
  return {
    issue: { number: issue.id, title: issue.title },
    word,
    project,
    artifact,
  }
}

test.describe('the palette', () => {
  const dialog = (page: Page) => page.getByRole('dialog')
  const open = async (page: Page, query?: string) => {
    await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+K')
    await expect(dialog(page)).toBeVisible()
    if (query !== undefined) await dialog(page).getByRole('combobox').fill(query)
  }

  test('finds an Issue by number, first, and opens its page', async ({ page, apiUrl }) => {
    const { issue } = await world(apiUrl)
    await page.goto('/needs-you')
    for (const query of [String(issue.number), `#${issue.number}`]) {
      await open(page, query)
      const first = dialog(page).getByRole('option').first()
      await expect(first).toContainText(`#${issue.number}`)
      await expect(first).toContainText('Issue')
      await expect(first).toHaveAttribute('aria-selected', 'true')
      // the title may carry the digits too, so more than one run is marked: the first is the match under test
      await expect(first.locator('mark').first()).toHaveText(String(issue.number))
      await page.keyboard.press('Escape')
      await expect(dialog(page)).toBeHidden()
    }
    await open(page, `#${issue.number}`)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/issues/${issue.number}$`))
  })

  test('finds an Issue by a word of its title, highlights it and opens its page', async ({ page, apiUrl }) => {
    const { issue, word } = await world(apiUrl)
    await page.goto('/needs-you')
    await open(page, word.toUpperCase())
    const row = dialog(page)
      .getByRole('option')
      .filter({ hasText: `#${issue.number}` })
    await expect(row).toBeVisible()
    await expect(row.locator('mark').first()).toHaveText(new RegExp(`^${word}$`, 'i'))
    await row.click()
    await expect(page).toHaveURL(new RegExp(`/issues/${issue.number}$`))
  })

  test('finds a project and opens its page', async ({ page, apiUrl }) => {
    const { project } = await world(apiUrl)
    await page.goto('/needs-you')
    await open(page, project)
    const row = dialog(page).getByRole('option').filter({ hasText: 'Project' }).filter({ hasText: project })
    await row.first().click()
    await expect(page).toHaveURL(new RegExp(`/projects/${project}$`))
  })

  test('finds an artifact and opens it', async ({ page, apiUrl }) => {
    const { artifact } = await world(apiUrl)
    await page.goto('/needs-you')
    await open(page, artifact.title)
    const row = dialog(page).getByRole('option').filter({ hasText: 'Artifact' }).filter({ hasText: artifact.id })
    await row.first().click()
    await expect(page).toHaveURL(new RegExp(`/artifacts/${artifact.id}$`))
  })

  test('shows the keys of the commands, the footer and the recent Issues on an empty query', async ({ page }) => {
    await page.goto('/needs-you')
    await open(page)
    const flow = dialog(page).getByRole('option', { name: /Go to Pulse/ })
    await expect(flow.locator('kbd')).toHaveText(['G', 'O'])
    await expect(flow).toContainText('Command')
    await expect(dialog(page).getByText('Recently active')).toBeVisible()
    await expect(dialog(page).getByRole('option').filter({ hasText: 'Issue' }).first()).toBeVisible()
    for (const hint of ['move', 'open', 'close']) await expect(dialog(page).getByText(hint)).toBeVisible()
  })

  test('does not jump while typing a short query: it keeps its minimum height', async ({ page }) => {
    await page.goto('/needs-you')
    await open(page, 'zzzzqqq')
    await expect(dialog(page).getByText('Nothing matches.')).toBeVisible()
    const height = () => dialog(page).evaluate((el) => (el as { offsetHeight: number }).offsetHeight)
    const empty = await height()
    expect(empty).toBeGreaterThan(250)
    for (const query of ['go to ov', 'go to over', 'overview', 'zzzzqqq']) {
      await dialog(page).getByRole('combobox').fill(query)
      expect(await height(), query).toBe(empty)
    }
  })
})
