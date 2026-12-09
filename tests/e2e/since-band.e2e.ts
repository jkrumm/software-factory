import { join } from 'node:path'
import { SQL } from 'bun'
import type { Locator, Page } from '@playwright/test'
import { SinceModel, SinceVisit } from '@software-factory/contract'
import { bearer } from '../scenarios/harness.ts'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { expectHint } from './hints.ts'
import { PROXIED } from '../tailnet-proxy.ts'
import { api } from './seed.ts'
import { seedSince, type SeededSince } from './seed-since.ts'

/**
 * "Since you were here" on Needs you, on a seeded history (seed-since.ts: events before and after a visit moment, planted
 * when this file starts so no earlier spec sees them). Every figure on the band is compared with a count this file takes
 * from the event log and the tables by SQL, never from `GET /v1/since`. The file runs after the others (`shell*`), which
 * leave a Decision, a review, an Errand and quarantined signals on the list for the deep links and the screenshots.
 */
const OUT = join(import.meta.dir, 'out', 'screenshots', 'console-needs-you')
const HALF_HOUR_MS = 30 * 60_000

let sql: SQL
let seed: SeededSince
let visit: Date

test.beforeAll(async () => {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is not set: the global setup starts the database')
  sql = new SQL(url, { max: 2 })
  seed = await seedSince(sql)
  visit = new Date(seed.visit)
})

test.afterAll(async () => {
  await sql.close()
})

const keys = ['shipped', 'failed', 'dropped', 'screen', 'filed', 'incidents'] as const
type Key = (typeof keys)[number]

/** What the event log and the tables hold after `since`, counted the way the band names each figure. */
async function expectedCounts(since: Date): Promise<Record<Key, number>> {
  const one = async (rows: Promise<{ n: number }[]>): Promise<number> => (await rows)[0]?.n ?? 0
  const events = (where: SQL.Query<unknown>) =>
    one(
      sql`SELECT count(DISTINCT issue_id)::int AS n FROM factory.issue_events WHERE result = 'applied' AND at > ${since} AND ${where}`,
    )
  const signals = await one(
    sql`SELECT count(*)::int AS n FROM factory.intake_signals WHERE dismissed_by = 'judge' AND dismissed_at > ${since}`,
  )
  const errands = await one(sql`SELECT count(*)::int AS n FROM factory.errands WHERE turned_away_at > ${since}`)
  return {
    shipped: await events(sql`kind = 'watch_passed'`),
    failed: await events(sql`kind = 'regressed'`),
    dropped: await events(sql`kind = 'closed' AND outcome = 'dropped'`),
    screen: signals + errands,
    filed: await events(sql`kind = 'filed'`),
    incidents: await one(sql`SELECT count(*)::int AS n FROM factory.intake_incidents WHERE opened_at > ${since}`),
  }
}

/** Issues filed after `since`, by the origin their filed event carries. */
async function expectedOrigins(since: Date): Promise<Record<string, number>> {
  const rows = await sql`SELECT payload->>'origin' AS origin, count(DISTINCT issue_id)::int AS n
    FROM factory.issue_events WHERE kind = 'filed' AND result = 'applied' AND at > ${since} GROUP BY 1`
  return Object.fromEntries(rows.map((row: { origin: string; n: number }) => [row.origin, row.n]))
}

const ORIGIN_WORD: Record<string, string> = {
  you: 'you',
  application: 'application',
  infrastructure: 'infrastructure',
  github: 'GitHub',
  feedback: 'feedback',
  factory: 'factory',
}

/**
 * The marker set by SQL to a visit that began at `seed.visit` and was seen a moment ago: the next read is inside that
 * visit, so its band begins at the seeded moment. (The rule that a mark after 30 quiet minutes starts a new visit has its
 * own test.)
 */
async function arm(): Promise<void> {
  await sql`INSERT INTO factory.console_visit (id, seen_at, since_at) VALUES (true, now(), ${visit})
    ON CONFLICT (id) DO UPDATE SET seen_at = EXCLUDED.seen_at, since_at = EXCLUDED.since_at`
}

async function marker(): Promise<{ seen: Date; since: Date }> {
  const rows = await sql`SELECT seen_at, since_at FROM factory.console_visit`
  return { seen: rows[0].seen_at, since: rows[0].since_at }
}

const band = (page: Page) => page.getByRole('region', { name: 'Since you were here' })
// the band holds both of its forms and CSS shows one: the phone's fold under 480 px of page, else the grid
const category = (page: Page, key: Key) => band(page).locator(`[data-category="${key}"]`).filter({ visible: true })

/** Opens the "N more" fold of a category, when the newest three do not hold everything it listed. */
async function reveal(box: Locator): Promise<void> {
  for (const fold of await box.getByRole('button', { name: /^\d+ more/ }).all()) {
    if ((await fold.getAttribute('aria-expanded')) === 'false') await fold.click()
  }
}

const issueHref = (issue: string) => `/issues/${issue.replace('issue_', '')}`
/** The row's `#N`, matched whole so `#12` never finds `#123`. */
const numberOf = (issue: string): RegExp => new RegExp(`#${issue.replace('issue_', '')}(?!\\d)`)

async function openBand(page: Page): Promise<void> {
  await arm()
  await page.goto('/needs-you')
  await expect(band(page)).toBeVisible()
  await expect(band(page).locator('time').first()).toHaveAttribute('datetime', visit.toISOString())
}

test('every figure on the band equals the count in the event log since the visit, and nothing from before it', async ({
  page,
}) => {
  await openBand(page)
  const expected = await expectedCounts(visit)
  // the band shows the seeded history alone
  expect(expected).toMatchObject({ shipped: 2, failed: 1, dropped: 1, screen: 2, filed: 5, incidents: 1 })

  for (const key of keys) {
    await expect(category(page, key).locator('span').first(), key).toHaveText(String(expected[key]))
  }
  // the same events counted over the whole log are more: the ones before the visit are left out
  const overall = await expectedCounts(new Date(0))
  for (const key of keys) {
    expect(overall[key], key).toBeGreaterThan(expected[key])
  }

  // New Issues: the by-origin words equal the filed events by origin
  const origins = await expectedOrigins(visit)
  expect(Object.values(origins).reduce((sum, n) => sum + n, 0)).toBe(expected.filed)
  expect(Object.keys(origins).length).toBeGreaterThanOrEqual(4)
  const breakdown = category(page, 'filed').locator('[data-part="breakdown"]')
  for (const [origin, n] of Object.entries(origins)) {
    await expect(breakdown).toContainText(`${n} ${ORIGIN_WORD[origin] ?? origin}`)
  }

  // each item is a row carrying its Issue number; the Issues from before the visit appear nowhere
  const rowOf = (key: Key, issue: string) => category(page, key).getByRole('button', { name: numberOf(issue) })
  for (const key of keys) await reveal(category(page, key))
  for (const issue of seed.after.shipped) await expect(rowOf('shipped', issue)).toHaveCount(1)
  await expect(rowOf('failed', seed.after.failed)).toHaveCount(1)
  await expect(rowOf('dropped', seed.after.dropped)).toHaveCount(1)
  await expect(rowOf('screen', seed.after.screen)).toHaveCount(1)
  await expect(rowOf('incidents', seed.after.incident)).toHaveCount(1)
  await expect(category(page, 'screen').getByText('The status page flickers')).toBeVisible()
  // a stored answer of the Judge is history: no category lists it
  await expect(band(page).getByText('Keep the banner for one week?')).toHaveCount(0)
  await expect(category(page, 'shipped').getByText('Show the retention banner')).toBeVisible()
  for (const issue of seed.before)
    await expect(band(page).getByRole('button', { name: numberOf(issue) }), issue).toHaveCount(0)
  await expect(band(page).getByText(/^Early:/)).toHaveCount(0)
  await expect(band(page).getByText('A duplicate complaint')).toHaveCount(0)
  await expect(band(page).getByText('Name the cache after the repo?')).toHaveCount(0)

  // an item opens its Issue in the peek, through the link in its popover; the page is "Open full page"
  await category(page, 'dropped')
    .getByRole('button', { name: /Drop the legacy importer/ })
    .click()
  await page.getByRole('dialog').getByRole('link', { name: 'Open the Issue' }).click()
  const panel = page.getByRole('dialog').and(page.locator('[data-peek-panel]'))
  await expect(panel.getByRole('heading', { level: 1 })).toContainText('Drop the legacy importer')
  await panel.getByRole('link', { name: 'Open full page' }).click()
  await expect(page).toHaveURL(new RegExp(`${issueHref(seed.after.dropped)}$`))
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Drop the legacy importer')
})

test('a row opens a popover on hover and on keyboard focus: the full title, what happened, the outcome and its links', async ({
  page,
}) => {
  await openBand(page)
  const shipped = seed.after.shipped[0] ?? ''
  const row = category(page, 'shipped').getByRole('button', { name: numberOf(shipped) })
  const popup = page.getByRole('dialog')
  const href = issueHref(shipped)

  // an entry is a row, not a card: one line, no article, no link of its own
  await expect(row).toBeVisible()
  expect(await row.evaluate((el) => el.tagName)).toBe('BUTTON')
  expect((await row.boundingBox())?.height ?? 99).toBeLessThan(40)
  await expect(category(page, 'shipped').locator('article')).toHaveCount(0)

  // hover opens it to the row's side, and leaving it closes it
  await row.hover()
  await expect(popup).toBeVisible()
  await expect(popup.getByRole('heading', { name: 'Show the retention banner' })).toBeVisible()
  await expect(popup).toContainText('What happened')
  await expect(popup).toContainText('It was deployed and the watch after the deploy passed.')
  await expect(popup).toContainText('Shipped and verified')
  await expect(popup.getByRole('link', { name: 'Open the Issue' })).toHaveAttribute('href', href)
  await expect(popup.getByRole('link', { name: 'Verification evidence' })).toHaveAttribute(
    'href',
    `${href}?tab=evidence`,
  )
  const rowBox = await row.boundingBox()
  const popupBox = await popup.boundingBox()
  // beside the row, never over it: to its right, or to its left where the column is the last one on the screen
  expect(
    rowBox && popupBox && (popupBox.x >= rowBox.x + rowBox.width - 1 || popupBox.x + popupBox.width <= rowBox.x + 1),
  ).toBe(true)
  await page.mouse.move(2, 2)
  await expect(popup).toBeHidden()

  // the keyboard arrives at it and the popover opens; Escape closes it
  await row.focus()
  await expect(popup).toBeVisible()
  // the row keeps its focus ring; Tab goes into the popover's links
  await expect(row).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(popup.getByRole('link', { name: 'Open the Issue' })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(row).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popup).toBeHidden()
  // and Enter opens it from the row
  await row.focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Enter')
  await expect(popup).toBeVisible()
  await expect(popup.getByRole('link', { name: 'Open the Issue' })).toBeVisible()

  // a category without evidence has the Issue link alone
  await page.keyboard.press('Escape')
  await category(page, 'dropped')
    .getByRole('button', { name: numberOf(seed.after.dropped) })
    .click()
  await expect(popup.getByRole('link', { name: 'Open the Issue' })).toBeVisible()
  await expect(popup.getByRole('link', { name: 'Verification evidence' })).toHaveCount(0)
})

test('a second page load inside the visit shows the same band', async ({ page }) => {
  await openBand(page)
  const first = await Promise.all(keys.map((key) => category(page, key).innerText()))
  const started = await marker()
  expect(started.since.toISOString()).toBe(visit.toISOString())

  await page.reload()
  await expect(band(page).locator('time').first()).toHaveAttribute('datetime', visit.toISOString())
  await page.goto('/')
  await page.goto('/needs-you')
  await expect(band(page)).toBeVisible()
  expect(await Promise.all(keys.map((key) => category(page, key).innerText()))).toEqual(first)
  const after = await marker()
  expect(after.since.toISOString()).toBe(visit.toISOString())
  expect(after.seen.getTime()).toBeGreaterThanOrEqual(started.seen.getTime())
})

test('every shown category carries a subtitle and an InfoHint with the generated text, and the head names the window', async ({
  page,
}) => {
  await openBand(page)
  await expectHint(category(page, 'failed'), 'regressed')
  await expectHint(category(page, 'dropped'), 'dropped')
  await expectHint(category(page, 'incidents'), 'incident')
  await expectHint(category(page, 'screen'), 'screen')
  await expectHint(category(page, 'shipped'), 'verified')
  await expectHint(category(page, 'filed'), 'filed')
  for (const key of keys) await expect(category(page, key).locator('[data-part="subtitle"]'), key).not.toBeEmpty()
  await expect(category(page, 'shipped').locator('[data-part="subtitle"]')).toHaveText(
    'Live, and its check passed. Nothing to do.',
  )
  // the head says since when, in words, beside the visit hint
  await expect(band(page).locator('time').first()).toContainText(/^Since \w+ \d{2}:\d{2} \u00b7 /)
  await expectHint(band(page), 'visit')
  // what he may act on comes first: Regressed, then Incidents, then Dropped
  const order = await band(page)
    .locator('[data-category]')
    .filter({ visible: true })
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-category')))
  expect(order.slice(0, 3)).toEqual(['failed', 'incidents', 'dropped'])
})

test('the visit rule: no read moves the marker; his mark inside the half hour only moves seen_at, 31 minutes later it starts a new visit', async ({
  apiUrl,
}) => {
  await arm()
  const get = async (caller: 'owner' | 'read' | 'agent', headers: Record<string, string> = {}) => {
    const response = await fetch(`${apiUrl}/v1/since`, { headers: { ...bearer(caller), ...headers } })
    expect(response.status, caller).toBe(200)
    return SinceModel.parse(await response.json())
  }
  const mark = async (caller: 'owner' | 'read' | 'agent') =>
    fetch(`${apiUrl}/v1/since/visit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(caller) },
      body: '{}',
    })
  const armed = await marker()

  // a read moves nothing, whoever reads and however it arrives
  for (const caller of ['owner', 'read', 'agent'] as const) {
    expect((await get(caller)).since, caller).toBe(visit.toISOString())
  }
  expect((await get('owner', PROXIED)).since).toBe(visit.toISOString())
  const kept = await marker()
  expect(kept.seen.toISOString()).toBe(armed.seen.toISOString())
  expect(kept.since.toISOString()).toBe(visit.toISOString())

  // nobody but the owner marks
  for (const caller of ['read', 'agent'] as const) expect((await mark(caller)).status, caller).toBe(403)
  expect((await marker()).seen.toISOString()).toBe(armed.seen.toISOString())

  // his mark within the half hour only moves seen_at
  expect((await mark('owner')).status).toBe(200)
  const inside = await marker()
  expect(inside.since.toISOString()).toBe(visit.toISOString())
  expect(inside.seen.getTime()).toBeGreaterThan(armed.seen.getTime())

  // 31 minutes of quiet: the next mark is a new visit that begins where the last one was seen
  const lastSeen = new Date(Date.now() - HALF_HOUR_MS - 60_000)
  await sql`UPDATE factory.console_visit SET seen_at = ${lastSeen}`
  const moved = SinceVisit.parse(await (await mark('owner')).json())
  expect(moved.since).toBe(lastSeen.toISOString())
  expect(moved.returned).toBe(false)
  expect((await marker()).since.toISOString()).toBe(lastSeen.toISOString())
  await arm()
})

test('the band marks the visit only by his input: a focus alone posts nothing, a click then a focus posts once', async ({
  page,
}) => {
  await arm()
  const marks: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/since/visit') marks.push(request.url())
  })
  await page.goto('/needs-you')
  await expect(band(page)).toBeVisible()
  await networkQuiet(page)
  const before = await marker()

  // the window gets focus and nobody touched the page
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await networkQuiet(page)
  expect(marks).toHaveLength(0)
  expect((await marker()).seen.toISOString()).toBe(before.seen.toISOString())

  // a click, then a focus: one mark in all
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  await expect.poll(() => marks.length).toBe(1)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await networkQuiet(page)
  expect(marks).toHaveLength(1)
  const after = await marker()
  expect(after.seen.getTime()).toBeGreaterThan(before.seen.getTime())
  expect(after.since.toISOString()).toBe(visit.toISOString())
})

test.describe('the deep link, with the band above it', () => {
  const needsOf = async (apiUrl: string) =>
    (await api<{ items: { id: string; kind: string; title: string }[] }>(apiUrl, '/v1/needs')).items

  async function expectOpenUnderBand(page: Page, title: string): Promise<void> {
    const selected = page.getByTestId('needs-list').getByRole('link', { name: title })
    await expect(selected).toHaveAttribute('aria-current', 'page')
    const detail = page.getByTestId('need-detail')
    await expect(detail).toBeVisible()
    await expect(band(page)).toBeVisible()
    const above = await band(page).boundingBox()
    const pane = await detail.boundingBox()
    expect(above && pane && above.y < pane.y).toBe(true)
  }

  test('/needs-you?item= and /checkpoints/ open the item, also under a filter that would hide it', async ({
    page,
    apiUrl,
  }) => {
    await arm()
    const decision = (await needsOf(apiUrl)).find((item) => item.title.includes('Which logging library'))
    if (!decision) throw new Error('the logging Decision no longer waits')

    await page.goto(`/needs-you?item=${decision.id}`)
    await expectOpenUnderBand(page, 'Which logging library')

    await page.goto(`/checkpoints/${decision.id}`)
    await expect(page).toHaveURL(new RegExp(`/needs-you\\?item=${decision.id}$`))
    await expectOpenUnderBand(page, 'Which logging library')

    // a kind and a project that both leave the Decision out: the deep link still opens it
    await page.goto(`/needs-you?item=${decision.id}&kind=errand&project=chat`)
    await expectOpenUnderBand(page, 'Which logging library')
    await page.goto(`/needs-you?item=${decision.id}&project=chat`)
    await expectOpenUnderBand(page, 'Which logging library')
    await page.goto(`/needs-you?item=${decision.id}&kind=errand`)
    await expectOpenUnderBand(page, 'Which logging library')
    // and without the item the filter hides it
    await page.goto('/needs-you?kind=errand&project=chat')
    await expect(band(page)).toBeVisible()
    await expect(page.locator('article').filter({ hasText: 'Which logging library' })).toHaveCount(0)
  })

  test('an answered id says it is answered, with the band still above', async ({ page, apiUrl }) => {
    await arm()
    expect((await needsOf(apiUrl)).map((item) => item.id)).not.toContain(seed.answeredDecision)
    for (const path of [`/needs-you?item=${seed.answeredDecision}`, `/checkpoints/${seed.answeredDecision}`]) {
      await page.goto(path)
      const notice = page.getByRole('status').filter({ hasText: 'That one is already answered.' })
      await expect(notice).toBeVisible()
      await expect(band(page)).toBeVisible()
      const above = await band(page).boundingBox()
      const note = await notice.boundingBox()
      expect(above && note && above.y < note.y).toBe(true)
    }
  })
})

/**
 * Screenshots of Needs you with the band populated, written under tests/e2e/out/screenshots/console-needs-you.
 * Keep an inbox and selected Decision at each ship size and theme; the primary viewport shows the other states.
 */
const SHOTS = [
  {
    variant: 'desktop-xl-dark',
    viewport: { width: 1800, height: 1200 },
    colorScheme: 'dark',
    shots: ['band', 'row-open', 'row-focus', 'decision-open', 'errand-open', 'held-open', 'filtered'],
  },
  {
    variant: 'desktop-xl-light',
    viewport: { width: 1800, height: 1200 },
    colorScheme: 'light',
    shots: ['band', 'row-open', 'row-focus', 'filtered', 'decision-open'],
  },
  {
    variant: 'desktop-dark',
    viewport: { width: 1280, height: 800 },
    colorScheme: 'dark',
    shots: ['band', 'row-open', 'row-focus', 'filtered', 'decision-open'],
  },
  {
    variant: 'desktop-light',
    viewport: { width: 1280, height: 800 },
    colorScheme: 'light',
    shots: ['band', 'decision-open'],
  },
  {
    variant: 'tablet-dark',
    viewport: { width: 900, height: 1200 },
    colorScheme: 'dark',
    shots: ['band', 'decision-open'],
  },
  {
    variant: 'tablet-light',
    viewport: { width: 900, height: 1200 },
    colorScheme: 'light',
    shots: ['band', 'decision-open'],
  },
  {
    variant: 'phone-dark',
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    shots: ['band', 'band-open', 'row-open', 'filtered', 'decision-open'],
  },
  {
    variant: 'phone-light',
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    shots: ['band', 'decision-open'],
  },
] as const

for (const { variant, viewport, colorScheme, shots } of SHOTS) {
  test.describe(`screenshots ${variant}`, () => {
    test.use({ viewport, colorScheme, hasTouch: viewport.width < 768 })

    test('the band, an open Decision, Errand and quarantined signal, and a project filter', async ({
      page,
      apiUrl,
    }) => {
      await arm()
      const { items } = await api<{ items: { id: string; kind: string; title: string; repo: string | null }[] }>(
        apiUrl,
        '/v1/needs',
      )
      const pick = (kind: string, title?: string) => {
        const found = items.find((item) => item.kind === kind && (!title || item.title.includes(title)))
        if (!found) throw new Error(`no ${kind} waits`)
        return found
      }
      const targets = {
        band: '/needs-you',
        'band-open': '/needs-you',
        'row-open': '/needs-you',
        'row-focus': '/needs-you',
        'decision-open': `/needs-you?item=${pick('decision', 'Which logging library').id}`,
        'errand-open': `/needs-you?item=${pick('errand', 'Rotate the argo deploy key').id}`,
        'held-open': `/needs-you?item=${pick('held_signal').id}`,
        filtered: '/needs-you?project=argo',
      }
      // the owner has been away: the page's clock reads three hours after the seeded visit (Date only; timers and the stream stay real)
      await page.clock.setFixedTime(new Date(Date.now() + 3 * 60 * 60_000))
      // The sheet makes the background inert, but the band and status still appear in the screenshot.
      const visualBand = page.getByRole('region', { name: 'Since you were here', includeHidden: true })
      for (const name of shots) {
        await page.goto(targets[name])
        await expect(visualBand).toBeVisible()
        await expect(visualBand.locator('time').first()).toHaveAttribute('datetime', visit.toISOString())
        await expect(visualBand.locator('time').first()).toContainText('3 hours ago')
        // the phone keeps the items in a Fold
        if (name === 'band-open') await band(page).getByRole('button', { name: 'Show what changed' }).click()
        if (name === 'row-focus') {
          // the keyboard arrives: the ring on the row and the popover beside it
          await band(page)
            .getByRole('button', { name: numberOf(seed.after.shipped[0] ?? '') })
            .first()
            .focus()
          await expect(page.getByRole('dialog')).toBeVisible()
          await expect(page.locator('button:focus-visible')).toHaveCount(1)
        }
        if (name === 'row-open') {
          // the phone keeps the items in a Fold, and a tap opens the popover; a wide screen hovers
          const phone = viewport.width < 768
          if (phone) await band(page).getByRole('button', { name: 'Show what changed' }).click()
          const row = band(page).getByRole('button', {
            name: new RegExp(`Shipped and verified #${(seed.after.shipped[0] ?? '').replace('issue_', '')}(?!\\d)`),
          })
          await (phone ? row.tap() : row.hover())
          await expect(page.getByRole('dialog')).toBeVisible()
          await expect(page.getByRole('dialog').getByRole('heading')).toBeVisible()
        }
        if (name.endsWith('-open') && name !== 'band-open' && name !== 'row-open' && name !== 'row-focus')
          await expect(page.getByTestId('need-detail')).toBeVisible()
        // an open sheet hides the rail from the accessibility tree
        await expect(page.getByRole('navigation', { name: 'Primary', includeHidden: true }).first()).toBeAttached()
        await networkQuiet(page)
        await page.screenshot({ path: join(OUT, `${variant}-${name}.png`), fullPage: true, animations: 'disabled' })
      }
    })
  })
}
