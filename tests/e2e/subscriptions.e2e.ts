import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { AccountLines, AccountRow, AccountsView, ShortOrderBody, WeekSpendModel } from '@software-factory/contract'
import { expect, suiteNow, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'
import { nav } from './shell-support.ts'
import { TABLETS } from './touch.ts'

const OUT = join(import.meta.dir, 'out', 'screenshots')
const HOUR = 3_600_000
const DAY = 24 * HOUR

type Shape = 'fine' | 'unused' | 'full' | 'dead'

interface Seed {
  id: string
  plan: string
  units: number
  used: number
  resetIn: number
  unused: number
  shape: Shape
}

const SEEDS: Seed[] = [
  { id: 'me2', plan: 'max', units: 1, used: 82, resetIn: 30, unused: 3, shape: 'fine' },
  { id: 'iu', plan: 'ultra', units: 2, used: 18, resetIn: 54, unused: 43, shape: 'unused' },
  { id: 'me', plan: 'max', units: 1, used: 100, resetIn: 78, unused: 0, shape: 'full' },
  { id: 'old', plan: 'max', units: 1, used: 40, resetIn: 100, unused: 0, shape: 'dead' },
]

/** What is left at the end of each of 28 days: a steady use, the soonest reset drawn from first, each reset filling its account. */
function poolAhead(seeds: Seed[]): number[] {
  const held = seeds.map((s) => ({ units: s.units, left: (s.units * (100 - s.used)) / 100, reset: s.resetIn }))
  return Array.from({ length: 28 }, (_, day) => {
    let want = 0.3
    for (const a of held.toSorted((x, y) => x.reset - y.reset)) {
      const take = Math.min(a.left, want)
      a.left -= take
      want -= take
    }
    for (const a of held) {
      if (a.reset > (day + 1) * 24) continue
      a.left = a.units
      a.reset += 168
    }
    return held.reduce((sum, a) => sum + a.left, 0)
  })
}

const offer = (id: string, words: string, to: string): NonNullable<AccountsView['offers']>[number] => ({
  id,
  kind: 'price',
  from: new Date(0).toISOString(),
  to,
  accounts: 'all',
  model: null,
  note: 'the ledger note, which no page shows',
  words,
  source: 'a help page',
  used: [],
  maybe_used: [],
})

/** A view with one account of each word over a month's pool; `full` closes every account, `forecast` false gives none. */
function seeded(base: AccountsView, over: { full?: boolean; forecast?: boolean } = {}, now = suiteNow()): AccountsView {
  const iso = (ms: number) => new Date(now + ms).toISOString()
  const template = base.accounts.find((a) => a.enabled)
  if (!template) throw new Error('the world has no account in service')
  const seeds = over.full ? SEEDS.map((s) => ({ ...s, used: 100, unused: 0, shape: 'full' as const })) : SEEDS
  const accounts: AccountRow[] = seeds.map((s) => ({
    ...template,
    id: s.id,
    account: s.id,
    plan: s.plan,
    units: { session: s.units, weekly: s.units },
    fresh: s.shape !== 'dead',
    auth_ok: true,
    leads: s.id === 'iu' ? ['issue_1', 'issue_2'] : [],
    mode: { ...template.mode, kind: 'normal', until: null, until_at: null, source: 'registry' },
    closed:
      s.used >= 100 ? { closed: 'weekly-ceiling', why: 'the week is full', opens_at: iso(s.resetIn * HOUR) } : null,
    limits: [
      { kind: 'weekly_all', percent: s.used, resets_at: iso(s.resetIn * HOUR), age_s: s.shape === 'dead' ? 7200 : 30 },
    ],
  }))
  const counted = seeds.filter((s) => s.shape !== 'dead')
  const units = counted.reduce((sum, s) => sum + s.units, 0)
  const left = counted.reduce((sum, s) => sum + (s.units * (100 - s.used)) / 100, 0)
  const ahead = poolAhead(counted)
  const pool: NonNullable<AccountsView['pool']> = {
    method: 'pool-days-v1',
    units,
    accounts: counted.length,
    basis_days: 14,
    per_day: { quiet: 0.2, usual: 0.4, busy: 0.6 },
    week_percent: 70,
    left_now: Math.round(left * 100) / 100,
    past: [
      ...Array.from({ length: 56 }, (_, i) => ({
        at: iso(-14 * DAY + i * 6 * HOUR),
        left: Math.round(units * (0.95 - (i % 28) / 40) * 100) / 100,
      })),
      { at: iso(0), left: Math.round(left * 100) / 100 },
    ],
    changes: [{ at: iso(8 * DAY), factor: 1 }],
    each: counted.map((s) => ({
      id: s.id,
      units: s.units,
      used: s.used,
      unused: s.unused,
      reset: iso(s.resetIn * HOUR),
      full_at: s.used >= 100 ? iso(0) : null,
    })),
    days: ahead.map((left, i) => ({
      at: iso((i + 1) * DAY),
      factor: i < 8 ? 0.5 : 1,
      left: { low: left * 0.8, usual: left, high: Math.min(units, left * 1.15) },
    })),
    expiring: counted.flatMap((s) =>
      [0, 7].map((days) => ({ at: iso(s.resetIn * HOUR + days * DAY), low: 0, usual: 0.2, high: 0.4 })),
    ),
    runs_out: over.full ? { usual: iso(0), busy: iso(0) } : { usual: null, busy: null },
    warning: null,
    speaks: over.full === true,
  }
  const forecast = over.forecast !== false
  return {
    ...base,
    at: iso(0),
    accounts,
    health: {
      at: iso(0),
      rows: [
        {
          machine: 'macbook',
          id: '-',
          check: 'reach',
          state: 'fail',
          detail: 'unreachable; ssh failed 22 runs',
          fix: null,
          since: iso(-2 * HOUR),
        },
      ],
    },
    machine: 'mini',
    pool: forecast ? pool : null,
    pool_reason: forecast ? null : '3 whole days of samples, 7 are needed',
    offers: [
      offer('usage', 'Usage counts half until 4 January, 01:00', iso(9 * DAY)),
      offer('resets', 'Free Fable resets, one to three an account, until 9 March', iso(70 * DAY)),
    ],
    short_order: {
      on: true,
      order: ['research', 'building', 'you'],
      ceilings: [80, 90, 100],
      active: false,
      used_percent: Math.round((1 - left / units) * 100),
      runs_out: null,
      ends_at: null,
      held: [],
      first_stop: null,
    },
  }
}

const shares = (of: Record<string, number>) => Object.entries(of).map(([key, percent]) => ({ key, percent }))

/** A full week with 30 percent nobody can name and one seat too small for shares, and the three full weeks before it. */
function spent(now = suiteNow()): WeekSpendModel {
  const week = (back: number): WeekSpendModel['weeks'][number] => ({
    back,
    running: false,
    accounts: [
      {
        account: 'me2',
        from: new Date(now - (back + 1) * 7 * DAY).toISOString(),
        to: new Date(now - back * 7 * DAY).toISOString(),
        units: 1,
        usedPercent: 94,
        unusedPercent: 6,
        scaled: null,
      },
    ],
    unusedPercent: 6,
    leftPercent: 0,
    byProduct: [
      { key: 'Factory', percent: 40, ships: 80 },
      { key: 'Argo', percent: 24, ships: 30 },
      { key: 'not known', percent: 30, ships: 0 },
      { key: 'an-import-dashboard-with-a-very-long-name', percent: 4, ships: 0 },
      { key: 'Lab', percent: 0.4, ships: 3 },
      { key: 'Draw', percent: 0.2, ships: 2 },
    ],
    byKind: shares({ built: 34, upkeep: 8, reviews: 8, 'his own sittings': 9, helpers: 5, 'not known': 30 }),
    byModel: [],
    seats: [
      {
        seat: 'sonnet medium',
        changes: 240,
        medianPercent: 0.02,
        firstWatched: 200,
        firstPassed: 190,
        fixedDue: 100,
        fixedAgain: 9,
      },
      ...(back === 1
        ? [
            {
              seat: 'opus high',
              changes: 12,
              medianPercent: 0.08,
              firstWatched: 10,
              firstPassed: 9,
              fixedDue: 8,
              fixedAgain: 1,
            },
          ]
        : []),
    ],
    offers: back === 1 ? ['Usage counts half until 4 January, 01:00'] : [],
  })
  return {
    generatedAt: new Date(now).toISOString(),
    unavailable: null,
    unavailableSince: null,
    weeks: [1, 2, 3, 4].map(week),
  }
}

/** The hourly lines of a seeded view: each account rising to what it has used now, on at its usual pace, one reset each. */
function linesOf(view: AccountsView): AccountLines {
  const at = Date.parse(view.at)
  const span = 14 * 24
  const start = at - span * HOUR
  const each = view.pool?.each ?? []
  const line = (used: number, reset: number) => ({
    used: Array.from({ length: 2 * span + 1 }, (_, i) =>
      Math.max(0, Math.min(100, Math.round(used + ((i - span) * 100) / 168 / 2 + (i - span >= reset ? -used : 0)))),
    ),
    resets: [{ at: new Date(at + reset * HOUR).toISOString(), before: Math.min(100, used + 10) }],
  })
  const accounts = each.map((e) => {
    const hours = SEEDS.find((s) => s.id === e.id)?.resetIn ?? 48
    return { id: e.id, ...line(e.used, hours) }
  })
  const all = view.pool ? Math.round(100 - (view.pool.left_now * 100) / view.pool.units) : null
  return {
    at: view.at,
    start: new Date(start).toISOString(),
    step_h: 1,
    now: span,
    accounts,
    all: all === null ? null : { used: line(all, 54).used, resets: [] },
    reason: view.pool_reason,
  }
}

async function serve(page: Page, apiUrl: string, over: { full?: boolean; forecast?: boolean } = {}) {
  const view = seeded(await api<AccountsView>(apiUrl, '/v1/accounts'), over)
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: view }))
  await page.route('**/v1/accounts/lines', (route) => route.fulfill({ json: linesOf(view) }))
  await page.route('**/v1/accounts/short-order', async (route) => {
    const short = view.short_order
    if (!short) throw new Error('the seeded view has no order')
    Object.assign(short, route.request().postDataJSON() as ShortOrderBody)
    await route.fulfill({ json: short })
  })
  await page.route('**/v1/week-spend?*', (route) => route.fulfill({ json: spent() }))
  return view
}

const places = (page: Page) => page.getByRole('list', { name: 'Who stops first' }).getByRole('listitem')

test('the order is turned off and on again, and a moved word is taken back', async ({ page, apiUrl }) => {
  await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  const sentence = page.getByTestId('subscriptions-unused')
  await expect(sentence).toContainText('Research stops first, then building, you last.')
  const order = page.getByTestId('short-order')
  await expect(order).toContainText('0.8 % of the time with this order, and 7.4 % without it')
  const toggle = page.getByRole('switch', { name: 'Use this order' })
  await expect(toggle).toBeInViewport()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(sentence).not.toContainText('stops first')
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(sentence).toContainText('Research stops first')
  await page.getByRole('button', { name: 'Move Building up' }).click()
  await expect(places(page)).toHaveText([/^1Building/, /^2Research/, /^3You/])
  await expect(sentence).toContainText('Building stops first, then research, you last.')
  await expect(order).not.toContainText('0.8 %')
  // The move's toast is added after the list has the new order, and earlier toasts keep their Undo: click this one.
  const moved = page.getByText('Building moved up.')
  await expect(moved).toBeVisible()
  await moved.locator('xpath=..').getByRole('button', { name: 'Undo' }).click()
  await expect(places(page)).toHaveText([/^1Research/, /^2Building/, /^3You/])
})

test('the first time the order stopped something is one line with Undo', async ({ page, apiUrl }) => {
  const view = await serve(page, apiUrl)
  const short = view.short_order
  if (!short) throw new Error('the seeded view has no order')
  Object.assign(short, {
    active: true,
    held: ['research'],
    first_stop: { at: new Date(suiteNow() - HOUR).toISOString(), held: ['research'] },
  })
  await page.goto('/limits/subscriptions')
  await expect(page.getByTestId('short-order')).toContainText('Stopped now: research.')
  const news = page.getByTestId('subscriptions-news')
  await expect(news).toContainText(/so research stopped for the first time on \w+ \d+ \w+\./)
  await news.getByRole('button', { name: 'Undo' }).click()
  await expect(news).toHaveCount(0)
  await expect(page.getByRole('switch', { name: 'Use this order' })).not.toBeChecked()
})

test('a full week is one bar with what nobody can name, and a small seat shows its count alone', async ({
  page,
  apiUrl,
}) => {
  await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  const spend = page.getByTestId('week-spend')
  await expect(spend).toContainText(/30 %\s*Not known/)
  await expect(spend).toContainText(/6 %\s*Expired unused/)
  await expect(spend).toContainText('A price offer ran during this time: Usage counts half until 4 January, 01:00.')
  await expect(spend.getByRole('table')).toHaveCount(0)
  await spend.getByRole('button', { name: 'By product, and what 1 % buys' }).click()
  const seats = page.getByRole('table', { name: 'What one percent buys' })
  await expect(seats.getByRole('row', { name: /^Sonnet medium/ })).toContainText(/240 changes.*50.*95 %.*9 %/)
  await expect(seats.getByRole('row', { name: /^Opus high/ })).toHaveText(/^Opus high\s*12 changes\s*–\s*–\s*–$/)
  await expect(page.getByRole('table', { name: 'By product' }).getByRole('row', { name: /^Factory/ })).toContainText(
    /40 %.*80.*0.5 %/,
  )
  await expect(page.getByRole('table', { name: 'By product' }).getByRole('row', { name: /^2 smaller/ })).toContainText(
    /1 %.*5.*0.12 %/,
  )
  await page.getByRole('button', { name: 'Last 4 weeks' }).click()
  await expect(seats.getByRole('row', { name: /^Sonnet medium/ })).toContainText('960 changes')
})

test('on a phone a long product name wraps and no column is cut', async ({ page, apiUrl }) => {
  await serve(page, apiUrl)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/limits/subscriptions')
  await page.getByRole('button', { name: 'By product, and what 1 % buys' }).click()
  const products = page.getByRole('table', { name: 'By product' })
  await expect(products.getByRole('row', { name: /^an-import-dashboard/ })).toBeVisible()
  expect(await products.evaluate((table) => table.getBoundingClientRect().right)).toBeLessThanOrEqual(390)
})

test('the usage records away say since when, and the rest of the page stands', async ({ page, apiUrl }) => {
  await serve(page, apiUrl)
  await page.route('**/v1/week-spend?*', (route) =>
    route.fulfill({
      json: {
        ...spent(),
        unavailable: 'the usage database cannot be read',
        unavailableSince: new Date().toISOString(),
        weeks: [],
      },
    }),
  )
  await page.goto('/limits/subscriptions')
  await expect(page.getByTestId('week-spend')).toContainText(/Not known since \d{1,2}:\d\d\./)
  await expect(page.getByTestId('week-spend')).not.toContainText('database')
  await expect(row(page, 'iu')).toContainText('43 % goes unused')
})

const row = (page: Page, id: string) => page.locator(`[data-account="${id}"]`)
const answer = (page: Page) => page.getByTestId('subscriptions-answer')

test('each account says its word, and the rows add up to the pool', async ({ page, apiUrl }) => {
  const view = await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  await expect(row(page, 'me2')).toContainText('Enough')
  await expect(row(page, 'iu')).toContainText('43 % goes unused')
  await expect(row(page, 'me')).toContainText('Full and others have room')
  await expect(row(page, 'old')).toContainText('No reading')
  await expect(row(page, 'old')).toContainText('read ')
  await expect(row(page, 'iu')).toContainText('double')
  await expect(answer(page)).toHaveText(/^Enough until \d+ \w+$/)
  await expect(page.getByTestId('subscriptions-unused')).toHaveText(
    /^About \d+\s% of this week goes unused at your usual pace\. Research stops first, then building, you last\.$/,
  )
  // no words of a machine: the peer that is away is a sentence, an offer is its line for a person
  await expect(page.getByRole('list', { name: 'Machines' })).toHaveText(
    /^The MacBook is away since .*\d{1,2}:\d\d, its last reading counts until then\.$/,
  )
  await expect(page.getByRole('list', { name: 'Offers' })).toContainText('Usage counts half until 4 January, 01:00')
  await expect(page.locator('main')).not.toContainText(/ssh|ledger note/)
  // a room of Factory: its place in the rail stays lit
  await expect(nav(page).getByRole('link', { name: /^Limits\b/ })).toHaveAttribute('aria-current', 'page')
  // soonest reset first
  await expect(page.locator('[data-account]')).toHaveCount(4)
  expect(
    await page.locator('[data-account]').evaluateAll((all) => all.map((el) => el.getAttribute('data-account'))),
  ).toEqual(['me2', 'iu', 'me', 'old'])
  const counted = view.accounts.filter((a) => a.fresh)
  const left = counted.reduce((sum, a) => sum + (a.units.weekly * (100 - Number(a.limits[0]?.percent))) / 100, 0)
  expect(left).toBeCloseTo(view.pool?.left_now ?? -1, 6)
})

test('all closed at once says until when', async ({ page, apiUrl }) => {
  await serve(page, apiUrl, { full: true })
  await page.goto('/limits/subscriptions')
  await expect(answer(page)).toContainText(/^All 4 are full until /)
  await expect(row(page, 'iu')).toContainText('Short')
  await expect(page.getByRole('list', { name: 'Done without you' })).toContainText('its week is full')
})

test('with no forecast the page says why and the rows keep their figures', async ({ page, apiUrl }) => {
  await serve(page, apiUrl, { forecast: false })
  await page.goto('/limits/subscriptions')
  await expect(answer(page)).toHaveText('No forecast yet: 3 whole days of samples, 7 are needed.')
  await expect(row(page, 'iu')).toContainText('18 %')
  await expect(row(page, 'iu')).toContainText('No forecast')
})

test('an old reading is grey with its time, draws no forecast and offers no Fill first', async ({ page, apiUrl }) => {
  const base = await api<AccountsView>(apiUrl, '/v1/accounts')
  await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  const pool = page.locator('[data-part="pool"]')
  const accounts = page.locator('[data-part="accounts"]')
  await expect(pool).toContainText('dashed is the usual pace')
  await expect(accounts.locator('[data-act]')).toHaveCount(4)
  await accounts.getByRole('button', { name: /^iu\b/ }).click()
  await expect(page.getByRole('dialog').locator('[data-act]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.unroute('**/v1/accounts')
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: seeded(base, {}, suiteNow() - 2 * HOUR) }))
  await page.reload()
  await expect(accounts).toHaveAttribute('data-reading', 'old')
  await expect(accounts).toContainText(/read .*\d{1,2}:\d\d$/)
  await expect(accounts.locator('[data-act]')).toHaveCount(0)
  await expect(pool).toContainText(/Not known after .*\d{1,2}:\d\d/)
  await expect(pool).not.toContainText('usual pace')
  await expect(answer(page)).toHaveText('No forecast yet: the accounts were not read again.')
  await expect(accounts).toContainText('18 %')
  await expect(accounts).not.toContainText('goes unused')
  await expect(accounts).not.toContainText('have room')
  // the sheet opens outside the page and holds to the same
  await accounts.getByRole('button', { name: /^iu\b/ }).click()
  const detail = page.getByRole('dialog')
  await expect(detail.getByRole('article', { name: 'Account iu' })).toBeVisible()
  await expect(detail).toContainText(/Old, read .*\d{1,2}:\d\d/)
  await expect(detail.locator('[data-part="account"]')).toHaveAttribute('data-reading', 'old')
  await expect(detail.locator('[data-act]')).toHaveCount(0)
  await expect(detail.getByTestId('forecast')).toHaveCount(0)
})

const drawn = (page: Page, name: string) => page.getByRole('checkbox', { name: `Draw ${name}`, exact: true })

test('two picked accounts stand after a reload, and the chart says the figure of their rows', async ({
  page,
  apiUrl,
}) => {
  await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  const chart = page.locator('[data-part="pool"]')
  const all = page.locator('[data-line="*"]')
  // at rest all together alone, with the band
  await expect(drawn(page, 'All together')).toBeChecked()
  await expect(drawn(page, 'iu')).not.toBeChecked()
  const figure = (await all.innerText()).match(/(\d+) %/)?.[1] ?? 'none'
  await expect(chart).toContainText(`All together ${figure} %`)
  await drawn(page, 'iu').click()
  await drawn(page, 'me2').click()
  await drawn(page, 'All together').click()
  await expect(chart).toContainText('iu 18 %')
  await expect(chart).toContainText('me2 82 %')
  await expect(chart).not.toContainText('All together')
  await expect(row(page, 'iu')).toContainText('18 %')
  await page.reload()
  await expect(drawn(page, 'iu')).toBeChecked()
  await expect(drawn(page, 'me2')).toBeChecked()
  await expect(drawn(page, 'All together')).not.toBeChecked()
  // without the address the device remembers
  await page.goto('/limits/subscriptions')
  await expect(drawn(page, 'me2')).toBeChecked()
  await expect(drawn(page, 'All together')).not.toBeChecked()
  await page.getByRole('button', { name: 'me', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Only this one' }).click()
  await expect(drawn(page, 'me')).toBeChecked()
  await expect(drawn(page, 'iu')).not.toBeChecked()
  await expect(chart).toContainText('me 100 %')
})

test('at 1280 by 800 the last account row is inside the first screen', async ({ page, apiUrl }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await serve(page, apiUrl)
  await page.goto('/limits/subscriptions')
  await expect(row(page, 'old')).toBeVisible()
  await networkQuiet(page)
  await expect(row(page, 'old')).toBeInViewport({ ratio: 1 })
  await expect(answer(page)).toBeInViewport({ ratio: 1 })
})

for (const view of [
  { name: '1800', width: 1800, height: 1200, hasTouch: false },
  ...TABLETS.map((tablet) => ({ name: `${tablet.width}-touch`, ...tablet, hasTouch: true })),
  { name: '390', width: 390, height: 844, hasTouch: false },
]) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height }, hasTouch: view.hasTouch })
    test(`the page at ${view.name}`, async ({ page, apiUrl }) => {
      // one theme: nothing here reads a colour
      await page.emulateMedia({ colorScheme: 'dark' })
      await serve(page, apiUrl)
      await page.goto('/limits/subscriptions')
      await expect(row(page, 'iu')).toBeVisible()
      await expect(page.getByRole('img', { name: 'Used of each week' }).first()).toBeVisible()
      await expect(page.getByTestId('week-spend')).toContainText('Not known')
      // the shade says all of its words wherever they fit, which is everywhere but on the phone
      const chart = page.locator('[data-part="pool"]')
      await expect(chart).toContainText(view.width < 600 ? 'In full' : 'Counts in full again')
      // and keeps them with every line picked, the forecast ones running across the shade
      for (const name of ['iu', 'me2', 'me']) await drawn(page, name).click()
      await expect(chart).toContainText('me 100 %')
      await expect(chart).toContainText(view.width < 600 ? 'In full' : 'Counts in full again')
      for (const name of ['iu', 'me2', 'me']) await drawn(page, name).click()
      await networkQuiet(page)
      await page.screenshot({
        path: join(OUT, `subscriptions-${view.name}.png`),
        fullPage: true,
        animations: 'disabled',
      })
      // the parts below the fold, each whole: the page scrolls inside the shell, so a full page stops at the screen
      await page.getByRole('button', { name: 'By product, and what 1 % buys' }).click()
      await expect(page.getByRole('table', { name: 'What one percent buys' })).toBeVisible()
      for (const part of ['short-order', 'week-spend'])
        await page
          .getByTestId(part)
          .screenshot({ path: join(OUT, `subscriptions-${part}-${view.name}.png`), animations: 'disabled' })
    })
  })
}
