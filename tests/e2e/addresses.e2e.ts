import type { Page } from '@playwright/test'
import { MOVED_SAID_UNTIL } from '../../apps/console/src/lib/moved.ts'
import { PLACES } from '../../apps/console/src/lib/views.ts'
import { expect, test } from './fixtures.ts'
import { nav } from './shell-support.ts'

/**
 * Every address the Console had, and every one that is sent from outside it (a page on his phone, a letter, a stored message,
 * the terminal's glance, Argo, Iris), opens the page that holds its thing, with its filters. An address stays here for good: the
 * database and his bookmarks hold it.
 */
const seeded = (key: string) => JSON.parse(process.env[key] ?? '{}') as Record<string, string>

const issue = () => seeded('E2E_HISTORY').rich?.replace('issue_', '') ?? ''
const report = () => seeded('E2E_ARTIFACTS').shotReport ?? ''

/** What he opens, where he lands (path, search, hash) and the view that is marked; null: a page with no views. */
const MOVED: readonly (readonly [from: string, to: string, view: string | null])[] = [
  ['/queue?product=Argo&reason=date', '/work?station=can_start%2Ccannot&product=Argo&cause=date', 'List'],
  ['/at-work?station=building', '/work?station=building', 'List'],
  ['/flow', '/work/flow', 'Flow'],
  ['/flow?list=plans', '/work/flow?list=plans', 'Flow'],
  ['/flow?project=argo', '/work?product=argo', 'List'],
  ['/flow?state=checking', '/work?station=proving', 'List'],
  ['/work?state=waiting', '/work?station=aside', 'List'],
  ['/work?as=held', '/work?station=cannot', 'List'],
  ['/chain', '/work', 'List'],
  ['/chain?project=argo', '/work?product=argo', 'List'],
  ['/work/chain?product=argo', '/work?product=argo', 'List'],
  ['/work?as=chain', '/work', 'List'],
  ['/?project=argo', '/work?product=argo', 'List'],
  ['/shipped?window=7d&seenBy=him', '/results?window=7d&seenBy=him', 'What came out'],
  ['/look', '/results', 'What came out'],
  ['/results/look', '/results', 'What came out'],
  ['/delivery?window=7d', '/results/fast?window=7d', 'How fast'],
  ['/results/delivery?window=7d', '/results/fast?window=7d', 'How fast'],
  ['/impact', '/results', 'What came out'],
  ['/results/impact', '/results', 'What came out'],
  ['/changes?verdict=worse', '/results/fast?open=changes&verdict=worse', 'How fast'],
  ['/results/changes?verdict=worse', '/results/fast?open=changes&verdict=worse', 'How fast'],
  ['/changes/act-1', '/results/changes/act-1', null],
  ['/pulse', '/results/fast', 'How fast'],
  ['/factory', '/limits', 'Machines'],
  ['/factory?hours=14d', '/limits', 'Machines'],
  ['/factory#projects', '/products', null],
  ['/capacity?hours=7d', '/limits', 'Machines'],
  ['/throughput?hours=336', '/limits', 'Machines'],
  ['/targets?days=30', '/results/fast?days=30d&open=targets', 'How fast'],
  ['/improve?days=30', '/results/fast?days=30d&open=targets', 'How fast'],
  ['/projects', '/products', null],
  ['/bottleneck?at=2026-12-20T03', '/limits?at=2026-12-20T03', 'Machines'],
  ['/machines', '/limits', 'Machines'],
  ['/limits/machines?at=2026-12-20T03', '/limits?at=2026-12-20T03', 'Machines'],
  ['/machines/mini', '/limits/machines/mini', 'Machines'],
  ['/subscriptions?weeks=month', '/limits/subscriptions?weeks=month', 'Subscriptions'],
  ['/accounts?account=me', '/limits/subscriptions?account=me', 'Subscriptions'],
  ['/library?product=Argo', '/documents?product=Argo', null],
  ['/library?q=week', '/documents?q=week', null],
  ['/reading?who=agent&kind=report', '/documents?kind=agents', null],
  ['/artifacts?kind=report', '/documents', null],
  ['/kit', '/', null],
  ['/', '/', null],
  ['/find', '/find', null],
  ['/yours', '/yours', null],
  ['/yours/sitting', '/yours/sitting', null],
  ['/needs-you?item=errand_gone', '/yours?item=errand_gone', null],
  ['/needs-you?letter=2026-12-28', '/yours?letter=2026-12-28', null],
  ['/checkpoints/unknown', '/yours?item=unknown', null],
  ['/chats', '/chats', null],
  ['/chats/talk', '/chats/talk', null],
  ['/agents/unknown', '/agents/unknown', null],
  ['/products/argo', '/products/argo', null],
  ['/projects/argo/plan', '/products/argo/plans', null],
  ['/products/argo/plans', '/products/argo/plans', null],
  ['/products/argo/work', '/products/argo/work', null],
  ['/products/argo/documents', '/products/argo/documents', null],
  ['/products/argo/setup', '/products/argo/setup', null],
  ['/projects/argo/health', '/products/argo/setup?repo=argo', null],
  ['/projects/argo/hygiene', '/products/argo/setup?repo=argo', null],
  ['/projects/argo/setup', '/products/argo/setup?repo=argo', null],
  ['/projects/argo/marks', '/projects/argo/marks', null],
  ['/projects/argo/work', '/work?product=argo', 'List'],
  ['/projects/argo/shipped', '/work/ended', 'Ended'],
  ['/work?station=closed', '/work/ended', 'Ended'],
]

/**
 * The parts of an address, its filters in no order. A remembered field that holds nothing is still written by
 * basalt-ui (`lines=[]` on Subscriptions), and says no more than its absence.
 */
const partsOf = (address: string) => {
  const url = new URL(address, 'http://console')
  const search = [...url.searchParams].filter(([, value]) => value !== '[]')
  return { path: url.pathname, search: Object.fromEntries(search), hash: url.hash }
}

/** The tabs of a place's views; a project's and a product's sections are link tabs of the same band. */
const views = (page: Page) =>
  page.locator('[data-slot="page-bar-tabs"] nav:not([aria-label="Project sections"], [aria-label="Product sections"])')
/** The marked view of the place, by its name. */
const marked = (page: Page) => views(page).locator('[aria-current="page"]')

async function lands(page: Page, from: string, to: string, view: string | null): Promise<void> {
  await page.goto(from)
  await expect.poll(() => partsOf(page.url()), { message: from }).toEqual(partsOf(to))
  await expect(nav(page), from).toBeVisible()
  await expect(page.getByText('No screen has this address'), from).toHaveCount(0)
  if (view === null) await expect(views(page), from).toHaveCount(0)
  else await expect(marked(page), from).toHaveText([view])
}

test('every address of before opens the page that holds its thing, with its filters', async ({ page }, info) => {
  info.setTimeout(info.timeout * 4)
  for (const [from, to, view] of MOVED) await lands(page, from, to, view)
})

test('a change and a document keep their address, as page and as panel', async ({ page }) => {
  for (const address of [`/issues/${issue()}`, `/artifacts/${report()}`]) {
    await page.goto(address)
    await expect(page).toHaveURL(new RegExp(`${address}$`))
    await expect(page.locator('main').getByRole('heading').first()).toBeVisible()
  }
  // an open panel comes along to the new address
  await page.goto(`/chain?peek=issues/${issue()}`)
  await expect(page).toHaveURL(/\/work\?/)
  await expect(page.locator('[data-slot="peek"]')).toBeVisible()
})

test('the address of a tab that went says what moved, for one week', async ({ page }) => {
  const line = page.getByText(/^Figures is gone: /)
  await page.clock.setFixedTime(MOVED_SAID_UNTIL - 1)
  await page.goto('/factory')
  await expect(line).toBeVisible()
  await page.clock.setFixedTime(MOVED_SAID_UNTIL)
  await page.goto('/factory')
  await expect(page).toHaveURL(/\/limits$/)
  await expect(nav(page)).toBeVisible()
  await expect(line).toHaveCount(0)
})

test('the tabs of a place walk its views, and Back walks them too', async ({ page }) => {
  // a place of one view has no tabs
  for (const { name, views } of PLACES.filter((place) => place.views.length > 1)) {
    await page.goto('/yours')
    await nav(page)
      .getByRole('link', { name: new RegExp(`^${name}\\b`) })
      .click()
    const tabs = page.getByRole('navigation', { name, exact: true })
    for (const view of views) {
      await tabs.getByRole('link', { name: view.name, exact: true }).click()
      await expect(page).toHaveURL((url) => url.pathname === view.to)
      await expect(marked(page)).toHaveText([view.name])
      await expect(nav(page).getByRole('link', { name: new RegExp(`^${name}\\b`) })).toHaveAttribute(
        'aria-current',
        'page',
      )
    }
    await page.goBack()
    await expect(marked(page)).toHaveText([views.at(-2)?.name ?? ''])
  }
})
