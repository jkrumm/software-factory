import {
  targetStatus,
  formatKpi,
  frictionRanking,
  groupKpis,
  kpiChange,
  KPI_HINT,
  kpiFooter,
  MEANING,
  subWords,
  targetTally,
} from '../../apps/console/src/lib/improve.ts'
import type { Kpi, KpiModel } from '@software-factory/contract'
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

const cardOf = (page: Page, title: string): Locator =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

/** Every KPI card in the order the page shows them: off target, the trends, on target, then those with no figure. */
const cardKpis = (model: KpiModel): Kpi[] => {
  const groups = groupKpis(model.kpis)
  const found = [...groups.off, ...groups.trend, ...groups.met, ...groups.unmeasured]
  expect(found.map((k) => k.key).toSorted()).toEqual([...CARD_ORDER].toSorted())
  return found
}

const TARGETS = '/results/fast?open=targets'
const WASTED = '/results/fast?open=wasted'

const targets = (page: Page): Locator => page.getByTestId('fast-fold-targets')

/** The Targets fold is open with its key figures in. */
const openTargets = async (page: Page, address = TARGETS) => {
  await page.goto(address)
  await expect(page.getByRole('group', { name: 'Key figures' })).toBeVisible()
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

test('the KPIs are one band, what is off target first, with the tally of the targets missed on the fold', async ({
  page,
  apiUrl,
}) => {
  const [kpis] = await read(apiUrl, 7)
  const { met, judged } = targetTally(kpis.kpis)
  await openTargets(page)
  const band = page.locator('[data-shot="factory-kpis"]')
  await expect(targets(page)).toContainText(
    judged > 0 ? `7 days: ${judged - met} of ${judged} missed` : '7 days: no target could be judged',
  )
  await expect(band.getByRole('article')).toHaveCount(CARD_ORDER.length)
  await expect(band.locator('article h3')).toHaveText(cardKpis(kpis).map((k) => k.label))
})

const read = (apiUrl: string, days: number) =>
  Promise.all([api<KpiModel>(apiUrl, `/v1/kpis?days=${days}`), api<FrictionModel>(apiUrl, `/v1/friction?days=${days}`)])

test('one card per KPI in the order the Console shows, each the figures the API says', async ({ page, apiUrl }) => {
  const [kpis] = await read(apiUrl, 7)
  await openTargets(page)
  const grid = page.getByRole('group', { name: 'Key figures' })
  await expect(grid.locator('article h3')).toHaveText(cardKpis(kpis).map((k) => k.label))
  await expectCards(page, kpis)
})

test('the friction view: the kinds that counted, most first, the tail folded', async ({ page, apiUrl }) => {
  const [, friction] = await read(apiUrl, 7)
  await page.goto(WASTED)
  await expect(page.getByRole('heading', { name: 'Friction', level: 2 })).toBeVisible()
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
    await page.getByRole('button', { name: /^Everything else that counted/ }).click()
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
  await openTargets(page)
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
  await openTargets(page)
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
  await openTargets(page)
  // the fold's one filter is a pill that names its value
  const pill = (name: string) => targets(page).getByRole('button', { name: `Window: ${name}` })
  await pill('7 days').click()
  await page.getByRole('dialog').getByRole('button', { name: '30 days', exact: true }).click()
  await expect(page).toHaveURL(/days=30d/)
  await page.keyboard.press('Escape')
  await expect(pill('30 days')).toBeVisible()
  await expect(targets(page)).toContainText('30 days:')
  await expectCards(page, kpis)
  await openTargets(page, `${TARGETS}&days=12`)
  await expect(pill('7 days')).toBeVisible()
})

test('a KPI the API does not measure says Not measured and why, and no id leaks onto the page', async ({
  page,
  apiUrl,
}) => {
  const [kpis] = await read(apiUrl, 7)
  await openTargets(page)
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
