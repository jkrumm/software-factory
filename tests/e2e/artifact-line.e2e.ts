import type { Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { api } from './seed.ts'
import type { SeededArtifacts } from './seed-artifacts.ts'

/**
 * The line above a document: how its plan stands today. The seeded world has no plan folder (the chain fixtures count every
 * plan row), so the plans are put into the real answer here; the server's read of them has its own test
 * (`apps/server/test/checkpoints/artifact-plans.test.ts`).
 */

const seeded = (): SeededArtifacts => JSON.parse(process.env.E2E_ARTIFACTS ?? '{}') as SeededArtifacts

const plan = (over: Record<string, unknown> = {}) => ({
  plan: 'argo/mail',
  how: 'stated',
  name: 'Mail',
  state: 'building',
  holder: null,
  sentence: '52 of 72 built. Work is under way.',
  built: 52,
  total: 72,
  writtenFor: null,
  ...over,
})

/** The answer the page gets for the artifact: the server's, with these fields over it. */
async function answerWith(page: Page, id: string, fields: () => Record<string, unknown>): Promise<void> {
  await page.route(`**/v1/artifacts/${id}/plans*`, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as Record<string, unknown>
    await route.fulfill({ response, json: { ...body, ...fields() } })
  })
}

/** The document's own list of plans, which the line reads first: a document with none says its product and reads nothing. */
async function declarePlans(page: Page, id: string, refs: string[]): Promise<void> {
  await page.route(new RegExp(`/v1/artifacts/${id}(\\?.*)?$`), async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { artifact: Record<string, unknown> }
    const plans = refs.map((plan) => ({ plan, how: 'stated' }))
    await route.fulfill({ response, json: { ...body, artifact: { ...body.artifact, plans } } })
  })
}

const today = (page: Page) => page.getByRole('region', { name: 'Today' })

// page.route does not see a service worker's requests
test.use({ serviceWorkers: 'block' })

test('the line says where the plan stands, and counts on while the page is open', async ({ page, apiUrl }) => {
  // a Report of its own: the comment below changes it
  const made = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title: 'The plan page of Mail',
    content: '# Mail\n\nSorting comes first.\n',
  })
  const { id } = made.artifact
  await declarePlans(page, id, ['argo/mail'])
  let shown = plan()
  await answerWith(page, id, () => ({ plans: [shown] }))
  await page.goto(`/artifacts/${id}`)
  await expect(today(page)).toContainText(/Mail\.\s*52 of 72 built\. Work is under way\./)
  await expect(today(page).getByRole('link', { name: 'Open plan Mail' })).toHaveAttribute(
    'href',
    '/products/argo/plans/mail',
  )
  await expect(today(page)).not.toContainText('written for')

  shown = plan({ sentence: '53 of 72 built. Work is under way.', built: 53 })
  // a change of this artifact on the stream reads it again, as a change of any Issue does
  await api(apiUrl, `/v1/artifacts/${id}/annotations`, { quote: 'Sorting comes first.', comment: 'Good.' })
  await expect(today(page)).toContainText('53 of 72 built')
})

test('a plan that is over, one written for another number, two plans, a newer document and no plan', async ({
  page,
}) => {
  const { spec, report } = seeded()
  await declarePlans(page, spec, ['argo/mail', 'argo/search'])
  await answerWith(page, spec, () => ({
    plans: [
      plan({ state: 'over', sentence: 'Over since 21 December: all shipped, both figures met.', built: 72 }),
      plan({ plan: 'argo/search', name: 'Search', writtenFor: 67, state: 'waiting', holder: 'you' }),
    ],
    newer: { id: report, title: 'The newer plan page' },
  }))
  await page.goto(`/artifacts/${spec}`)
  await expect(today(page)).toContainText(/Mail\.\s*Over since 21 December: all shipped, both figures met\./)
  await expect(today(page)).toContainText('This page was written for 67 steps.')
  await expect(today(page)).toContainText('A newer spec of this plan exists:')
  await expect(today(page).getByRole('link', { name: /^Open plan/ })).toHaveCount(2)
  await expect(today(page).getByRole('link', { name: 'The newer plan page' })).toHaveAttribute(
    'href',
    `/artifacts/${report}`,
  )

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await answerWith(page, spec, () => ({ plans: [], newer: null }))
  await page.reload()
  await expect(page.getByRole('heading', { level: 2, name: 'The storage spec' })).toBeVisible()
  await expect(today(page).getByRole('link')).toHaveCount(0)
  await expect(today(page)).not.toContainText('built')
})

test('what files and corrects a document is behind "About this page" in its menu', async ({ page }) => {
  const { spec } = seeded()
  await page.goto(`/artifacts/${spec}`)
  await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible()
  await expect(page.getByText(spec, { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'About this page' }).click()
  await expect(page.getByText(spec, { exact: true })).toBeVisible()
  await expect(page.getByText(`factory artifact link ${spec} --plan <project>/<plan>`)).toBeVisible()
})
