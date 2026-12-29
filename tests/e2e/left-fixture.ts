import type { Page } from '@playwright/test'
import { emptyLeft, type LeftModel } from '@software-factory/contract'

/** `GET /v1/left` and the pictures it names, answered by the test: the read itself is the server test's. */
export const routeLeft = async (
  page: Page,
  answer: (query: URLSearchParams) => Partial<LeftModel>,
  { pictureGone = false }: { pictureGone?: boolean } = {},
): Promise<void> => {
  await page.route('**/v1/left?**', (route) =>
    route.fulfill({ json: { ...emptyLeft(), ...answer(new URL(route.request().url()).searchParams) } }),
  )
  await page.route('**/v1/issues/*/picture', (route) =>
    pictureGone
      ? route.fulfill({ status: 404, json: { error: 'no picture', code: 'not_found' } })
      : route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#47648c"/></svg>',
        }),
  )
}

/** A card with something of every kind. */
export const fullLeft = (issue: string): Partial<LeftModel> => ({
  pictures: [
    {
      issue,
      title: 'Export button on the dashboard',
      short: 'Export button on the dashboard',
      at: '2026-12-09T10:00:00Z',
    },
  ],
  pages: [{ url: 'https://app.example.com/export', tried: 'live', issue }],
  documents: [
    {
      id: 'artifact_launch_2',
      title: 'Launch the export',
      kind: 'concept',
      minutes: 3,
      at: '2026-12-08T10:00:00Z',
    },
  ],
  plans: [
    {
      plan: 'alpha/launch',
      name: 'Launch the export',
      state: 'over',
      built: 5,
      total: 5,
      figures: { met: 1, missed: 1, unclear: 0 },
    },
  ],
  pulls: [{ number: 2046, url: 'https://github.com/o/app/pull/2046', issue }],
  rest: [{ kind: 'decision', issue, text: 'Approve the larger search index' }],
  counts: { pictures: 1, pages: 1, documents: 1 },
})
