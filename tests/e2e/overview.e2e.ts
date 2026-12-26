import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import type { NowModel } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { limitFixture, nowFixture, serveNow, unknownLimitFixture } from './now-fixture.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { badge, chip, expectLive } from './shell-support.ts'

/** The Overview (`docs/design/overview.md`): its words in each state, its address, and that it follows the factory by itself. */

// page.route does not see requests a service worker answers
test.use({ serviceWorkers: 'block' })

const part = (page: Page, name: string) => page.locator(`[data-part="${name}"]`)
const sentence = (page: Page) => page.getByTestId('overview-sentence')
const hour = (page: Page) => page.getByTestId('overview-hour')

test('a busy day: what shipped, what is at work, the three counts and the clock, all live', async ({ page }) => {
  await serveNow(page)
  await page.goto('/')
  await expect(sentence(page)).toHaveText(/^216 shipped since yesterday\s\d\d:\d\d, 32 at work$/)
  await expect(part(page, 'queued')).toHaveText('212')
  await expect(part(page, 'split')).toHaveText(/38 can start\s*174 cannot yet/)
  await expect(part(page, 'at work')).toHaveText('32')
  await expect(part(page, 'proving')).toHaveText('and 11 proving')
  await expect(part(page, 'usual')).toHaveText('usually 32')
  await expect(page.getByTestId('overview-clock').getByRole('heading', { name: 'Clock' })).toBeVisible()
  await expect(hour(page)).toHaveText(/ so far: \d+ shipped, on average .* at work and .* queued$/)
  await expect(page.locator('[data-reading="old"], [data-reading="failed"]')).toHaveCount(0)
  // an empty slot is not drawn
  await expect(page.locator('[data-slot-id]')).toHaveCount(1)
  // the page is named on the rooms' edge with its sentence
  const rooms = page.getByRole('navigation', { name: 'Rooms' })
  await expect(rooms.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page')
})

test('a quiet day says zero', async ({ page }) => {
  await serveNow(page, { quiet: true })
  await page.goto('/')
  await expect(sentence(page)).toHaveText(/^0 shipped since yesterday\s\d\d:\d\d, 0 at work$/)
  for (const name of ['queued', 'at work', 'shipped']) await expect(part(page, name)).toHaveText('0')
})

test('a limit is the largest words with one line of proof; an unknown one says it is not known', async ({ page }) => {
  let limit = limitFixture()
  await serveNow(page, () => nowFixture({ limit }))
  await page.goto('/')
  await expect(sentence(page).getByRole('heading', { level: 1 })).toHaveText('Held back by the merge line')
  await expect(sentence(page)).toContainText(/Since .*\d\d:\d\d\. 7 lands wait, the oldest for 41 min/)
  limit = unknownLimitFixture()
  await page.reload()
  await expect(sentence(page)).toHaveText('What holds it back is not known')
})

test('a part that is old is grey with its time and takes no other part along', async ({ page }) => {
  const two = 2 * 3_600_000
  await serveNow(page, (): NowModel => {
    const [now, then] = [nowFixture(), nowFixture({ ageMs: two })]
    return { ...now, buckets: then.buckets, parts: { ...now.parts, clock: { state: 'old', readAt: then.at } } }
  })
  await page.goto('/')
  await expect(part(page, 'shipped')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'shipped')).toContainText(/read .*\d\d:\d\d/)
  await expect(part(page, 'clock')).toHaveAttribute('data-reading', 'old')
  await expect(part(page, 'clock').getByText('not known').first()).toBeAttached()
  await expect(part(page, 'queued')).toHaveAttribute('data-reading', 'live')
})

test('a cold link opens its window and its hour; the window is a filter of the address', async ({ page }) => {
  await serveNow(page)
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)
  await page.goto(`/?window=7d&at=${day}T09:00Z`)
  await expect(part(page, 'shipped-in')).toHaveText('in 7 days')
  await expect(hour(page)).toHaveText(/ \d\d:\d\d to \d\d:\d\d: \d+ shipped, /)
  await page.getByRole('group', { name: 'Window' }).getByRole('button', { name: '30 days' }).click()
  await expect(page).toHaveURL(/window=30d/)
  await expect(part(page, 'shipped-in')).toHaveText('in 30 days')
  // an hour the window does not hold is said, never drawn as another
  await page.goto('/?at=2026-01-01T09:00Z')
  await expect(hour(page)).toHaveText('The linked hour is not in the last 24 hours')
})

test('a bucket opened on the clock stands in the address, and Back takes it and the scroll back', async ({ page }) => {
  // low enough that the page scrolls, high enough that a click on the meters does not scroll it itself
  await page.setViewportSize({ width: 1280, height: 640 })
  await serveNow(page)
  await page.goto('/')
  await expect(hour(page)).toContainText('so far')
  const chart = page.getByTestId('overview-clock').getByRole('group', { name: /^Shipped/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/[?&]at=/)
  await expect(hour(page)).not.toContainText('so far')

  const scroller = page.locator('main')
  await scroller.evaluate((el) => el.scrollTo({ top: 200 }))
  const top = await scroller.evaluate((el) => el.scrollTop)
  expect(top).toBeGreaterThan(0)
  await page.getByRole('link', { name: 'Load of the machines and GitHub' }).click()
  await expect(page).toHaveURL(/\/factory#machines$/)
  await page.goBack()
  await expect(page).toHaveURL(/[?&]at=/)
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(top)
  await page.goBack()
  await expect(page).not.toHaveURL(/[?&]at=/)
  await expect(hour(page)).toContainText('so far')
})

test('the meters say the load against its limit, and since when a machine is away', async ({ page }) => {
  const { machinesFixture } = await import('./machines-fixture.ts')
  await page.route('**/v1/machines*', (route) => route.fulfill({ json: machinesFixture() }))
  await page.goto('/')
  const line = page.getByTestId('overview-loads')
  await expect(line).toContainText(/mini.*25 %/)
  await expect(line).toContainText(/away since .*\d\d:\d\d/)
  await expect(line).toContainText('GitHub')
})

test('the clock is whole, axis and all: on the first screen of a small desk, and on a phone', async ({ page }) => {
  await serveNow(page, nowFixture({ limit: limitFixture() }))
  const axis = page.getByTestId('overview-clock').getByText('06:00', { exact: true }).last()
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size)
    await page.goto('/')
    if (size.width === 390) await hour(page).scrollIntoViewIfNeeded()
    await expect(hour(page)).toBeInViewport({ ratio: 1 })
    // a glyph box may end a fraction of a pixel outside the card
    await expect(axis).toBeInViewport({ ratio: 0.95 })
  }
})

test('the phone reads the sentence, what is his, the counts and then the clock', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await serveNow(page)
  await page.goto('/')
  await networkQuiet(page)
  const tops: number[] = []
  for (const at of [
    sentence(page),
    page.locator('[data-slot-id="yours"]'),
    page.getByTestId('overview-counts'),
    page.getByTestId('overview-clock'),
  ])
    tops.push((await at.boundingBox())?.y ?? -1)
  expect(tops).toEqual(tops.toSorted((a, b) => a - b))
  expect(new Set(tops).size).toBe(4)
})

test('Yours shows the first of his matters, counts as the header does, and opens the matter on its own page', async ({
  page,
  apiUrl,
}) => {
  const { matters, head } = await api<{ matters: { id: string; act: string }[]; head: { count: number } }>(
    apiUrl,
    '/v1/yours',
  )
  const [first] = matters
  if (!first) throw new Error('nothing is his in the seeded world')
  await page.goto('/')
  const list = part(page, 'yours')
  const rest = head.count - Math.min(matters.length, 5)
  if (rest > 0) await expect(list.getByRole('link').last()).toHaveText(`${rest} more on Yours`)
  await expect(badge(page)).toHaveText(String(head.count))
  await list.getByRole('link').first().click()
  await expect(page).toHaveURL((url) => url.pathname === '/yours' && url.searchParams.get('item') === first.id)
})

/** An Issue filed an hour ago and closed done now: the rows a ship leaves, with the change they send on the stream. */
async function ship(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is not set: the global setup starts the database')
  const sql = new SQL(url, { max: 1 })
  const id = `issue_${70_000 + Math.floor(Math.random() * 9_000)}`
  try {
    await sql.begin(async (tx) => {
      await tx`INSERT INTO factory.issues (id, repo, state, outcome, version, closed_at) VALUES (${id}, 'argo', 'closed', 'done', 2, now())`
      await tx`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome) VALUES
        (${`event_${randomUUID()}`}, ${id}, ${`filed:${id}`}, 'filed', '{"repo":"argo","title":"Shipped while the page is open","kind":"chore","origin":"you"}'::jsonb,
          'owner', now() - interval '1 hour', 'applied', 1, NULL, 'settling', NULL),
        (${`event_${randomUUID()}`}, ${id}, ${`closed:${id}`}, 'closed', '{}'::jsonb, 'factory', now(), 'applied', 2, 'working', 'closed', 'done')`
    })
  } finally {
    await sql.close()
  }
}
const shippedNow = async (apiUrl: string) => (await api<NowModel>(apiUrl, '/v1/now')).counts.shipped ?? -1

test('a change ships while the page is open: counts and clock show it within 5 seconds, without a reload', async ({
  page,
  apiUrl,
}) => {
  await page.goto('/')
  await expectLive(page)
  await networkQuiet(page)
  const before = await shippedNow(apiUrl)
  await expect(part(page, 'shipped')).toHaveText(String(before))
  await page.evaluate('window.__kept = true')
  const inHour = async () => Number(/: (\d+) shipped/.exec(await hour(page).innerText())?.[1])
  const hourBefore = await inHour()

  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 1), { timeout: 5_000 })
  expect(await inHour()).toBe(hourBefore + 1)
  await expect(sentence(page)).toContainText(`${before + 1} shipped since`)

  // a second one right after it waits for the pace, and no longer
  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 2), { timeout: 5_000 })
  expect(await page.evaluate('window.__kept')).toBe(true)
})

test('with the stream cut the page polls and says when it was read', async ({ page, apiUrl }) => {
  test.setTimeout(90_000)
  await page.route('**/v1/stream*', (route) => route.abort())
  await page.goto('/')
  await expect(chip(page)).toHaveText(/Polling/)
  await expect(page.getByTestId('overview-stamp')).toHaveText(/^Polling, read \d\d:\d\d$/)
  const before = await shippedNow(apiUrl)
  await expect(part(page, 'shipped')).toHaveText(String(before))
  await ship()
  await expect(part(page, 'shipped')).toHaveText(String(before + 1), { timeout: 25_000 })
})
