import type { Page } from '@playwright/test'
import type { QueueListModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { queueFixture, queueRunwayFixture } from './queue-fixture.ts'

/** The Queued room (`/work/queued`): what stands in line in its order, what cannot start yet and why, and "Build it next". */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

interface Sent {
  method: string
  body: unknown
}

/** Serves the fixture; a "Build it next" is stored in it, so the next read shows it, and `refuse` answers 409. */
async function open(page: Page, model: QueueListModel, { refuse = false, path = '/work/queued' } = {}) {
  const sent: Sent[] = []
  const store = (issue: string, on: boolean) => {
    for (const entry of model.entries ?? [])
      if (entry.issue === issue) entry.next = on ? { at: new Date().toISOString(), auto: false, why: 'x' } : null
  }
  await page.route('**/v1/queue', (route) => route.fulfill({ json: model }))
  await page.route('**/v1/runway', (route) => route.fulfill({ json: queueRunwayFixture() }))
  await page.route('**/v1/queue/next**', async (route) => {
    const request = route.request()
    const body = request.method() === 'POST' ? (request.postDataJSON() as { issue: string }) : undefined
    sent.push({ method: request.method(), body })
    if (refuse)
      return route.fulfill({ status: 409, json: { error: 'Issue 1013 has started already', code: 'refused' } })
    const issue = body?.issue ?? new URL(request.url()).pathname.split('/').at(-1) ?? ''
    store(issue, request.method() === 'POST')
    // long enough for a second click to find the button busy
    await new Promise((resolve) => setTimeout(resolve, 300))
    return route.fulfill({
      json: {
        entry: body ? { issue, at: new Date().toISOString(), by: 'owner', why: 'x', auto: false } : null,
        stored: true,
        notice: null,
      },
    })
  })
  await page.goto(path)
  return sent
}

const rows = (page: Page) => page.getByRole('main').getByRole('listitem')
const groups = (page: Page) => page.getByTestId('queue-group')

test('both parts stand against the figure at the head', async ({ page }) => {
  await open(page, queueFixture())
  await expect(page.getByTestId('queue-number')).toHaveText('32 in line, 12 can start')
  await expect(page.getByText('Lasts about 15 h. argo runs dry in 3 h.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Can start 12' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Cannot yet 20' })).toBeVisible()
  await expect(rows(page)).toHaveCount(32)
  // the largest group first, each with what ends it
  await expect(groups(page)).toHaveCount(4)
  await expect(groups(page).first()).toContainText('Another Issuestarts once the other change is live')
  await expect(page.getByTestId('queue-reasons').getByRole('button').first()).toHaveText('Another Issue9')
  await expect(groups(page).first()).toContainText('once A Report opens at its first unread paragraph is live')
  await expect(page.getByText(/paused by you since/).first()).toBeVisible()
  await expect(
    groups(page).filter({ hasText: "The repo's own limit" }).getByRole('link', { name: 'Why this limit' }),
  ).toBeVisible()
})

test('300 rows: 100 first, then all of them', async ({ page }) => {
  await open(page, queueFixture({ canStart: 150, cannot: { chain: 150 } }))
  await expect(rows(page)).toHaveCount(100)
  await page.getByRole('button', { name: 'all 300' }).click()
  await expect(rows(page)).toHaveCount(300)
  await expect(page).toHaveURL(/all=true/)
})

test('an empty queue says so', async ({ page }) => {
  await open(page, queueFixture({ canStart: 0, cannot: {} }))
  await expect(page.getByText('The line is empty.')).toBeVisible()
})

test('a filter is in the address and Back takes it back', async ({ page }) => {
  await open(page, queueFixture())
  await expect(rows(page)).toHaveCount(32)
  await page.goto('/work/queued?reason=date')
  await expect(rows(page)).toHaveCount(3)
  await expect(page.getByRole('heading', { name: 'Cannot yet 3' })).toBeVisible()
  await page.goBack()
  await expect(rows(page)).toHaveCount(32)
  await page.goForward()
  await expect(rows(page)).toHaveCount(3)
})

test('"Build it next" says where the row stands at once, two quick clicks make one entry, Undo takes it back', async ({
  page,
}) => {
  const sent = await open(page, queueFixture())
  const row = rows(page).nth(3)
  await row.getByRole('button', { name: 'Build it next' }).dblclick()
  await expect(row).toContainText('next, behind 1 landing')
  await expect(page.getByText(/is built next\./)).toBeVisible()
  expect(sent.filter((call) => call.method === 'POST')).toHaveLength(1)
  await row.getByRole('button', { name: 'Undo' }).click()
  await expect(row.getByRole('button', { name: 'Build it next' })).toBeVisible()
  expect(sent.map((call) => call.method)).toEqual(['POST', 'DELETE'])
})

test('a refused call takes the row back and says why', async ({ page }) => {
  await open(page, queueFixture(), { refuse: true })
  const row = rows(page).nth(3)
  await row.getByRole('button', { name: 'Build it next' }).click()
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Issue 1013 has started already')
  await expect(row.getByRole('button', { name: 'Build it next' })).toBeVisible()
  await expect(row).not.toContainText('next,')
})
