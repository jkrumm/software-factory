import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { AccountRow, AccountsView } from '@software-factory/contract'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import { api } from './seed.ts'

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
function seeded(base: AccountsView, over: { full?: boolean; forecast?: boolean } = {}, now = Date.now()): AccountsView {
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
  }
}

async function serve(page: Page, apiUrl: string, over: { full?: boolean; forecast?: boolean } = {}) {
  const view = seeded(await api<AccountsView>(apiUrl, '/v1/accounts'), over)
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: view }))
  return view
}

const row = (page: Page, id: string) => page.locator(`[data-account="${id}"]`).locator('..')
const answer = (page: Page) => page.getByTestId('subscriptions-answer')

test('each account says its word, and the rows add up to the pool', async ({ page, apiUrl }) => {
  const view = await serve(page, apiUrl)
  await page.goto('/subscriptions')
  await expect(row(page, 'me2')).toContainText('Enough')
  await expect(row(page, 'iu')).toContainText('43 % goes unused')
  await expect(row(page, 'me')).toContainText('Full and others have room')
  await expect(row(page, 'old')).toContainText('No reading')
  await expect(row(page, 'old')).toContainText('read ')
  await expect(answer(page)).toHaveText(/^Enough until \d+ \w+$/)
  await expect(page.getByTestId('subscriptions-unused')).toHaveText(
    /^About \d+\s% of this week goes unused at your usual pace\.$/,
  )
  // no words of a machine: the peer that is away is a sentence, an offer is its line for a person
  await expect(page.getByRole('list', { name: 'Machines' })).toHaveText(
    /^The MacBook is away since \d\d:\d\d, its last reading counts until then\.$/,
  )
  await expect(page.getByRole('list', { name: 'Offers' })).toContainText('Usage counts half until 4 January, 01:00')
  await expect(page.locator('main')).not.toContainText(/ssh|ledger note/)
  // a room of Factory: its place in the rail stays lit
  await expect(page.getByRole('link', { name: 'Factory', exact: true })).toHaveAttribute('aria-current', 'page')
  // soonest reset first
  await expect(page.locator('[data-account]')).toHaveCount(4)
  expect(
    await page.locator('[data-account]').evaluateAll((all) => all.map((el) => el.getAttribute('data-account'))),
  ).toEqual(['me2', 'iu', 'me', 'old'])
  const counted = view.accounts.filter((a) => a.fresh)
  const left = counted.reduce((sum, a) => sum + (a.units.weekly * (100 - Number(a.limits[0]?.percent))) / 100, 0)
  expect(left).toBeCloseTo(view.pool?.left_now ?? -1, 6)
  // the Figures page says the same sentence, and it leads here
  const said = await answer(page).innerText()
  await page.goto('/factory')
  await page.getByRole('link', { name: said }).click()
  await expect(page).toHaveURL(/\/subscriptions$/)
})

test('all closed at once says until when', async ({ page, apiUrl }) => {
  await serve(page, apiUrl, { full: true })
  await page.goto('/subscriptions')
  await expect(answer(page)).toContainText(/^All 4 are full until /)
  await expect(row(page, 'iu')).toContainText('Short')
  await expect(page.getByRole('list', { name: 'Done without you' })).toContainText('its week is full')
})

test('with no forecast the page says why and the rows keep their figures', async ({ page, apiUrl }) => {
  await serve(page, apiUrl, { forecast: false })
  await page.goto('/subscriptions')
  await expect(answer(page)).toHaveText('No forecast yet: 3 whole days of samples, 7 are needed.')
  await expect(row(page, 'iu')).toContainText('18 %')
  await expect(row(page, 'iu')).toContainText('No forecast')
})

test('an old reading is grey with its time, draws no forecast and offers no Fill first', async ({ page, apiUrl }) => {
  const base = await api<AccountsView>(apiUrl, '/v1/accounts')
  await serve(page, apiUrl)
  await page.goto('/subscriptions')
  const pool = page.locator('[data-part="pool"]')
  const accounts = page.locator('[data-part="accounts"]')
  await expect(pool).toContainText('At your usual pace')
  await expect(accounts.locator('[data-act]')).toHaveCount(4)
  await accounts.getByRole('button', { name: 'iu', exact: true }).click()
  await expect(page.getByRole('dialog').locator('[data-act]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.unroute('**/v1/accounts')
  await page.route('**/v1/accounts', (route) => route.fulfill({ json: seeded(base, {}, Date.now() - 2 * HOUR) }))
  await page.reload()
  await expect(accounts).toHaveAttribute('data-reading', 'old')
  await expect(accounts).toContainText(/read \d\d:\d\d$/)
  await expect(accounts.locator('[data-act]')).toHaveCount(0)
  await expect(pool).toContainText(/Not known after \d\d:\d\d/)
  await expect(pool).not.toContainText('At your usual pace')
  await expect(answer(page)).toHaveText('No forecast yet: the accounts were not read again.')
  await expect(accounts).toContainText('18 %')
  await expect(accounts).not.toContainText('goes unused')
  await expect(accounts).not.toContainText('have room')
  // the sheet opens outside the page and holds to the same
  await accounts.getByRole('button', { name: 'iu', exact: true }).click()
  const detail = page.getByRole('dialog')
  await expect(detail.getByRole('article', { name: 'Account iu' })).toBeVisible()
  await expect(detail).toContainText(/Old, read \d\d:\d\d/)
  await expect(detail.locator('[data-part="account"]')).toHaveAttribute('data-reading', 'old')
  await expect(detail.locator('[data-act]')).toHaveCount(0)
  await expect(detail.getByTestId('forecast')).toHaveCount(0)
})

test('at 1280 by 800 the last account row is inside the first screen', async ({ page, apiUrl }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await serve(page, apiUrl)
  await page.goto('/subscriptions')
  await expect(row(page, 'old')).toBeVisible()
  await networkQuiet(page)
  await expect(row(page, 'old')).toBeInViewport({ ratio: 1 })
  await expect(answer(page)).toBeInViewport({ ratio: 1 })
})

for (const view of [
  { name: '1800', width: 1800, height: 1200, hasTouch: false },
  { name: '1280-touch', width: 1280, height: 800, hasTouch: true },
  { name: '800-touch', width: 800, height: 1280, hasTouch: true },
  { name: '390', width: 390, height: 844, hasTouch: false },
]) {
  test.describe(view.name, () => {
    test.use({ viewport: { width: view.width, height: view.height }, hasTouch: view.hasTouch })
    for (const scheme of ['dark', 'light'] as const) {
      test(`the page at ${view.name}, ${scheme}`, async ({ page, apiUrl }) => {
        await page.emulateMedia({ colorScheme: scheme })
        await serve(page, apiUrl)
        await page.goto('/subscriptions')
        await expect(row(page, 'iu')).toBeVisible()
        await expect(page.getByRole('img', { name: 'What is left in all accounts together' }).first()).toBeVisible()
        await networkQuiet(page)
        await page.screenshot({
          path: join(OUT, `subscriptions-${view.name}-${scheme}.png`),
          fullPage: true,
          animations: 'disabled',
        })
      })
    }
  })
}
