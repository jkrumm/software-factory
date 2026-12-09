import {
  targetStatus,
  formatKpi,
  frictionRanking,
  groupKpis,
  kpiChange,
  KPI_HINT,
  kpiFooter,
  MEANING,
  SEAT_LABEL,
  subWords,
  targetTally,
  tripwireWords,
  REVIEWER_LABEL,
  reviewerTripwireWords,
  deliveryRows,
  windowWords,
} from '../../apps/console/src/lib/improve.ts'
import type { Kpi, KpiModel, SeatsModel } from '@software-factory/contract'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures.ts'
import { expectAbout, expectHint } from './hints.ts'
import { LANGUAGE } from '../../apps/console/src/lib/language.gen.ts'
import { api } from './seed.ts'

interface FrictionModel {
  days: number
  counts: { key: string; label: string; count: number; perIssue: number | null; previous: number | null }[]
}

/** The KPIs of the catalogue. */
const CARD_ORDER = [
  'owner_acts',
  'errands_reached',
  'first_verification_passes',
  'fix_follow_72h',
  'cycle_p50',
  'queue_wait_p90',
]

/** The innermost titled part of the folded detail: the section that holds this level-3 heading. */
const partOf = (page: Page, name: string): Locator =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name, level: 3, exact: true }) })
    .last()

const cardOf = (page: Page, title: string): Locator =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

/** Every KPI card in the order the page shows them: off target, the trends, on target, then those with no figure. */
const cardKpis = (model: KpiModel): Kpi[] => {
  const groups = groupKpis(model.kpis)
  const found = [...groups.off, ...groups.trend, ...groups.met, ...groups.unmeasured]
  expect(found.map((k) => k.key).toSorted()).toEqual([...CARD_ORDER].toSorted())
  return found
}

/** The Targets and Friction sections of the page, the two that hold the figures of this file. */
const sections = (page: Page): Locator =>
  page.locator('[data-slot="section"]').filter({
    has: page.getByRole('heading', { name: /^(Targets|Friction)$/, level: 2 }),
  })

/** The folds under the KPIs and in Friction hide their rows until opened: open every one. */
const openFolds = async (page: Page) => {
  await expect(page.getByRole('heading', { name: 'Targets', level: 2 })).toBeVisible()
  // the fold arrives with the key figures
  await expect(sections(page).getByRole('button', { name: /^Seats, reviewers, finders and judges/ })).toBeVisible()
  const closed = sections(page)
    // a Fold (basalt-ui's collapsible) names its panel only while open
    .locator('button[aria-controls][aria-expanded="false"], [data-slot="collapsible-trigger"][aria-expanded="false"]')
  while ((await closed.count()) > 0) await closed.first().click()
}

/** Each KPI card shows what the lib makes of the API's figure, history and target: figure, change, distance, footer. */
async function expectCards(page: Page, model: KpiModel) {
  expect(model.kpis).toHaveLength(CARD_ORDER.length)
  // the history starts at the counting epoch: the seed's epoch is ten days back
  expect(model.windows.length).toBeGreaterThanOrEqual(1)
  for (const kpi of cardKpis(model)) {
    const card = cardOf(page, kpi.label)
    await expect(card, kpi.key).toHaveCount(1)
    await expect(card.getByText(formatKpi(kpi), { exact: true }).first()).toBeVisible()
    // the footer keeps the target; what was counted is in the card's ⓘ
    const [target, counted] = kpiFooter(kpi)
    await expect(card.locator('dd')).toHaveCount(1)
    await expect(card.locator('dd').nth(0)).toHaveText(target.value)
    await expectAbout(page, kpi.label, `${counted.label}: ${counted.value}`)

    const delta = card.locator('[data-slot="delta-badge"]')
    if (!kpi.measured) {
      expect(formatKpi(kpi)).toBe('Not measured')
      expect(kpi.value, `${kpi.key} has no figure, never a zero`).toBeNull()
      expect(kpi.reason).toBeTruthy()
      // the reason is in the ⓘ, not under the figure
      await expectAbout(page, kpi.label, kpi.reason ?? '')
      await expect(delta).toHaveCount(0)
      continue
    }
    const sub = subWords(kpi)
    // a miss says how far under the figure; a target that is met or not set yet says so in the ⓘ only
    if (sub !== null && targetStatus(kpi) !== 'met')
      await expect(card.getByText(sub, { exact: true }).first()).toBeVisible()
    else await expect(card.getByText(target.value, { exact: true })).toHaveCount(1)
    const change = kpiChange(kpi)
    await expect(delta).toContainText(change.text)
    // basalt-ui tints by the arrow's sign: a change in words ("no earlier data") has no arrow and stays neutral
    await expect(delta).toHaveAttribute('data-tone', change.tone === 'warn' ? 'neutral' : change.tone)
  }
}

test('the KPIs are one band, what is off target first, with the tally of the targets met', async ({ page, apiUrl }) => {
  const [kpis] = await read(apiUrl, 7)
  const { met, judged } = targetTally(kpis.kpis)
  await page.goto('/factory')
  const band = page.locator('[data-shot="factory-kpis"]')
  await expect(page.getByRole('heading', { name: 'Targets', level: 2 })).toBeVisible()
  await expect(
    page.getByText(judged > 0 ? `${met} of ${judged} targets met` : 'No target could be judged'),
  ).toBeVisible()
  await expect(band.getByRole('article')).toHaveCount(CARD_ORDER.length)
  await expect(band.locator('article h3')).toHaveText(cardKpis(kpis).map((k) => k.label))
})

const read = (apiUrl: string, days: number) =>
  Promise.all([api<KpiModel>(apiUrl, `/v1/kpis?days=${days}`), api<FrictionModel>(apiUrl, `/v1/friction?days=${days}`)])

const readSeats = (apiUrl: string) => api<SeatsModel>(apiUrl, '/v1/seats?days=7')

test('one card per KPI in the order the Console shows, each the figures the API says', async ({ page, apiUrl }) => {
  const [kpis, friction] = await read(apiUrl, 7)
  await page.goto('/factory')
  await expect(page.getByRole('heading', { name: 'Factory', level: 1 })).toBeVisible()
  await expectAbout(page, 'Targets', `Last 7 days, ${windowWords(kpis.window)}`)

  const grid = page.getByRole('group', { name: 'Key figures' })
  await openFolds(page)
  await expect(grid.locator('article h3')).toHaveText(cardKpis(kpis).map((k) => k.label))
  await expect(sections(page).getByRole('heading', { level: 2 })).toHaveText(['Targets', 'Friction'])
  await expect(sections(page).getByRole('heading', { level: 3 })).toHaveText([
    ...cardKpis(kpis).map((k) => k.label),
    'By seat',
    'What the light seat delivers',
    'Reviewers',
    'Finders',
    'Judges checked against what happened',
    'Muted finders',
  ])
  await expectCards(page, kpis)

  // the friction view: kinds that counted, most first, the top two in words with their change, the tail folded
  const ranking = frictionRanking(friction.counts)
  const top = page.getByRole('list', { name: 'Friction, most first' })
  await expect(top.getByRole('listitem')).toHaveCount(ranking.top.length)
  for (const [i, row] of ranking.top.entries()) {
    const item = top.getByRole('listitem').nth(i)
    await expect(item).toContainText(row.label)
    await expect(item.getByLabel('Count')).toHaveText(String(row.count))
    if (ranking.compared) await expect(item.getByLabel('Change')).toHaveText(row.change)
    else await expect(item.getByLabel('Change')).toHaveCount(0)
  }
  const counts = await top.getByLabel('Count').allTextContents()
  expect(counts.map(Number)).toEqual(counts.map(Number).toSorted((x, y) => y - x))
  if (ranking.tail.length > 0) {
    // this fold arrives with the friction answer, which can be after the folds were opened above
    await openFolds(page)
    await expect(page.getByRole('list', { name: 'Friction, the rest' }).getByRole('listitem')).toHaveCount(
      ranking.tail.length,
    )
  }
})

test('the meaning and the definition of what is counted are one keyboard press away on every card', async ({
  page,
  apiUrl,
}) => {
  const [kpis] = await read(apiUrl, 7)
  await page.goto('/factory')
  await openFolds(page)
  for (const kpi of [kpis.kpis[0], kpis.kpis.find((k) => k.key === 'queue_wait_p90')]) {
    if (!kpi) throw new Error('a KPI is missing')
    const name = `What ${kpi.label} means`
    await cardOf(page, kpi.label).getByRole('button', { name }).focus()
    await page.keyboard.press('Enter')
    const panel = page.getByRole('group', { name, exact: true })
    await expect(panel).toContainText(MEANING[kpi.key])
    await expect(panel).toContainText(kpi.definition)
    // an open interval grows between the API read and the page's, so a part is matched by its name
    for (const part of kpi.parts) await expect(panel).toContainText(part.label)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  }
})

test('every KPI card title and the watches carry an InfoHint with the generated text', async ({ page, apiUrl }) => {
  const [kpis] = await read(apiUrl, 7)
  await page.goto('/factory')
  await openFolds(page)
  for (const kpi of cardKpis(kpis)) await expectHint(cardOf(page, kpi.label), KPI_HINT[kpi.key], kpi.label)
  const first = kpis.kpis.find((k) => k.key === 'first_verification_passes')
  if (!first) throw new Error('the first verification passes are not in the API answer')
  // a footer word is defined in the card's own ⓘ
  await cardOf(page, first.label)
    .getByRole('button', { name: `What ${first.label} means` })
    .click()
  await expect(page.getByRole('group', { name: `What ${first.label} means`, exact: true })).toContainText(
    LANGUAGE.watch,
  )
})

test('the window switch sets the URL, the summary and the numbers', async ({ page, apiUrl }) => {
  const [kpis] = await read(apiUrl, 30)
  await page.goto('/factory')
  const controls = sections(page).first().locator('[data-slot="section-controls"]')
  await expect(controls.getByRole('button', { name: '7 days', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await controls.getByRole('button', { name: '30 days', exact: true }).click()
  await expect(page).toHaveURL(/\/factory\?days=30d$/)
  await expect(controls.getByRole('button', { name: '30 days', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expectAbout(page, 'Targets', `Last 30 days, ${windowWords(kpis.window)}`)
  await openFolds(page)
  await expectCards(page, kpis)
  await page.goto('/factory?days=12')
  await expectAbout(page, 'Targets', 'Last 7 days, ')
})

test('a KPI the API does not measure says Not measured and why, and no id leaks onto the page', async ({
  page,
  apiUrl,
}) => {
  const [kpis] = await read(apiUrl, 7)
  await page.goto('/factory')
  await openFolds(page)
  for (const kpi of kpis.kpis.filter((k) => !k.measured)) {
    const card = cardOf(page, kpi.label)
    await expect(card.getByText(formatKpi(kpi), { exact: true }).first()).toBeVisible()
    if (kpi.measured) continue
    await expectAbout(page, kpi.label, kpi.reason ?? '')
  }
  // no card reads a zero for a figure that is not there
  for (const kpi of kpis.kpis.filter((k) => !k.measured))
    await expect(cardOf(page, kpi.label).locator('span.tabular-nums').first()).not.toHaveText(/^[$0.]+$/)
  expect(await page.locator('body').innerText()).not.toMatch(/issue_\d+|lead-\d+|#\d+/)
})

test('the finders table reads the API: a row per finder with its figure, what became of it and what it cost', async ({
  page,
  apiUrl,
}) => {
  const model = await api<{
    finders: {
      loop: string
      finder: string
      figure: string
      readAfterDays: number
      issues: number
      measured: number
      moved: number
      flat: number
      worse: number
      unmeasured: number
      dollars: number | null
    }[]
  }>(apiUrl, '/v1/finders')
  await page.goto('/factory')
  await openFolds(page)
  const table = page.getByRole('table', { name: 'Finders' })
  await expect(table.locator('tr[data-finder]')).toHaveCount(model.finders.length)
  for (const f of model.finders) {
    const row = table
      .locator('tr[data-finder]')
      .filter({ hasText: `${f.loop} · ${f.finder}` })
      .first()
    const cells = row.getByRole('cell')
    await expect(cells.nth(1)).toHaveText(f.figure)
    await expect(cells.nth(2)).toHaveText(`${f.readAfterDays} d`)
    await expect(cells.nth(3)).toHaveText(String(f.issues))
    await expect(cells.nth(4)).toHaveText(f.measured === 0 ? '–' : `${f.moved} of ${f.measured}`)
    await expect(cells.nth(5)).toHaveText(String(f.flat))
    await expect(cells.nth(6)).toHaveText(String(f.worse))
    await expect(cells.nth(7)).toHaveText(String(f.unmeasured))
    await expect(cells.nth(8)).toHaveText(f.dollars === null ? '–' : `$${f.dollars.toFixed(2)}`)
  }
})

test('the judge ledger reads the API: a row per judge with its answers, how many were decided, what stood and the share that did not', async ({
  page,
  apiUrl,
}) => {
  const model = await api<{
    judges: {
      judge: string
      label: string
      answers: number
      decided: number
      stood: number
      didNotStand: number
      share: number | null
    }[]
  }>(apiUrl, '/v1/judgments?days=30')
  await page.goto('/factory')
  await openFolds(page)
  const table = page.getByRole('table', { name: "What became of each judge's answers" })
  const rows = table.locator('tr[data-judge]')
  await expect(rows).toHaveCount(model.judges.length)
  for (const [i, judge] of model.judges.entries()) {
    const row = rows.nth(i)
    await expect(row.getByRole('rowheader')).toHaveText(judge.label)
    const cells = row.getByRole('cell')
    await expect(cells.nth(0)).toHaveText(String(judge.answers))
    await expect(cells.nth(1)).toHaveText(String(judge.decided))
    await expect(cells.nth(2)).toHaveText(String(judge.stood))
    await expect(cells.nth(4)).toHaveText(String(judge.didNotStand))
    await expect(cells.nth(5)).toHaveText(judge.share === null ? '–' : `${Math.round(judge.share * 100)}%`)
  }
})

test('muted finders read what the API says: a line when none is muted, else each finder with its counts', async ({
  page,
  apiUrl,
}) => {
  const model = await api<{
    finders: {
      loop: string
      finder: string
      status: string
      decided: number
      noise: number
    }[]
  }>(apiUrl, '/v1/finders')
  await page.goto('/factory')
  await openFolds(page)
  const quiet = model.finders.filter((c) => c.status !== 'open')
  if (quiet.length === 0) {
    await expect(page.getByText('No finder is muted.', { exact: true })).toBeVisible()
    return
  }
  const list = page.getByRole('list', { name: 'Muted finders' })
  for (const c of quiet) {
    const row = list.getByRole('listitem').filter({ hasText: `${c.loop} · ${c.finder}` })
    // a finder on probation with nothing closed yet has no counts to show
    await expect(row).toContainText(
      c.status === 'probation' && c.decided === 0
        ? 'no Issue closed yet'
        : `${c.noise} of ${c.decided} dropped, cancelled or flat`,
    )
  }
})

test('the By seat section tables the three seats and says where the tripwire stands', async ({ page, apiUrl }) => {
  const kpis = await readSeats(apiUrl)
  await page.goto('/factory')
  await openFolds(page)
  const section = partOf(page, 'By seat')
  await expect(section.getByRole('heading', { name: 'By seat' })).toBeVisible()
  const table = section.getByRole('table')
  for (const seat of kpis.seats.rows.map((row) => SEAT_LABEL[row.seat]))
    await expect(table.getByRole('rowheader', { name: seat, exact: true })).toBeVisible()
  await expect(table.getByRole('columnheader', { name: 'Moved up' })).toBeVisible()
  await expect(section.getByText(tripwireWords(kpis.seats.tripwire))).toBeVisible()
})

test('the light seat delivery table shows the four figures, each with its definition', async ({ page, apiUrl }) => {
  const kpis = await readSeats(apiUrl)
  await page.goto('/factory')
  await openFolds(page)
  const section = partOf(page, 'What the light seat delivers')
  await expect(section.getByRole('heading', { name: 'What the light seat delivers' })).toBeVisible()
  for (const row of deliveryRows(kpis.seats.delivery)) {
    await expect(section.getByRole('rowheader', { name: new RegExp(row.label) })).toBeVisible()
    await expect(section.getByText(row.definition)).toBeVisible()
  }
})

test('the reviewers table shows both seats with the five measures, and the tripwire with its inputs', async ({
  page,
  apiUrl,
}) => {
  const kpis = await readSeats(apiUrl)
  await page.goto('/factory')
  await openFolds(page)
  const section = partOf(page, 'Reviewers')
  await expect(section.getByRole('heading', { name: 'Reviewers' })).toBeVisible()
  for (const row of kpis.reviewers.rows)
    await expect(section.getByRole('rowheader', { name: REVIEWER_LABEL[row.seat], exact: true })).toBeVisible()
  for (const name of [
    'Findings per review',
    'Applied',
    'Rounds until clean',
    'First verification pass',
    'Regressed Issues',
    'Cost per review',
    'Wall time p50',
  ])
    await expect(section.getByRole('columnheader', { name })).toBeVisible()
  for (const line of reviewerTripwireWords(kpis.reviewers)) await expect(section.getByText(line)).toBeVisible()
})
