import type { Locator, Page } from '@playwright/test'
import type { ReadIssueDetail } from '@software-factory/contract'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { networkQuiet } from './network.ts'
import type { SeededChain } from './seed-chain.ts'
import type { SeededHistory } from './seed-history.ts'
import { expectHint } from './hints.ts'
import { fullLeft, routeLeft } from './left-fixture.ts'
import { routeWay } from './way-fixture.ts'
import { api } from './seed.ts'

/**
 * The Issue page against the real server: Issues seeded by seed-history.ts and seed-chain.ts. The rich one has two attempts
 * (the first lead was lost), a signal and its amendment, a note, two answered Decisions, a Spec and a Concept with different
 * verdicts, a ship with a passed watch and a second ship whose watch regressed; the working one has a live lead. The page is
 * read-only and shows nothing the API does not say, so each figure is compared with `GET /v1/issues/<n>`. This file runs before
 * needs-you (alphabetical) and settles nothing on the owner's list.
 */
const seeded = (): SeededHistory => JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory
const chained = (): SeededChain => JSON.parse(process.env.E2E_CHAIN ?? '{}') as SeededChain
const numberOf = (ref: string) => ref.replace('issue_', '')
const detailOf = (apiUrl: string, ref: string) => api<ReadIssueDetail>(apiUrl, `/v1/issues/${numberOf(ref)}`)

/** What an older link's `?tab=` named: the fold that holds it now opens. */
type Tab = 'way' | 'activity' | 'evidence' | 'checkpoints'
const SESSION_WORD: Record<string, string> = {
  starting: 'Starting',
  working: 'Active',
  idle: 'Idle between turns',
  waiting: 'Paused',
  walled: 'Stopped at its account limit',
  blocked: 'Blocked',
  stuck: 'Stuck',
  dead: 'Gone',
}

const open = async (page: Page, ref: string, tab?: Tab) => {
  await page.goto(`/issues/${numberOf(ref)}${tab ? `?tab=${tab}` : ''}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
}
const foldButton = (scope: Locator | Page, name: string): Locator =>
  scope.getByRole('button', { name: new RegExp(`^${name}`) })
const fold = (page: Page, name: string): Locator =>
  page
    .locator('[data-slot="collapsible"]')
    .filter({ has: page.getByRole('button', { name: new RegExp(`^${name}`) }) })
    .first()
const openFold = async (page: Page, name: string) => {
  const button = foldButton(page, name).first()
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
}
const section = (scope: Locator | Page, name: string | RegExp): Locator => scope.getByRole('region', { name })
const aside = (page: Page): Locator => page.getByRole('complementary', { name: 'About this change' })
const workFold = (page: Page): Locator => page.getByRole('button', { name: /^How the agent worked/ })
/** How its agent worked stands in History while it runs, under How it was built once it is over. */
const openWork = async (page: Page) => {
  await openFold(page, 'History')
  await openFold(page, 'How it was built')
  await workFold(page).click()
  await expect(workFold(page)).toHaveAttribute('aria-expanded', 'true')
}
const showAgentSteps = (page: Page) => page.getByRole('button', { name: 'Show agent steps' }).click()
const fact = (scope: Locator | Page, label: string): Locator =>
  scope
    .locator('dt', { hasText: new RegExp(`^${label}$`) })
    .first()
    .locator('xpath=following-sibling::dd[1]')
const count = (n: number) => n.toLocaleString('en-US')
const stat = (page: Page, title: string): Locator =>
  page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

const AGENT_KINDS = new Set(['admitted', 'lead_started', 'seated', 'noted', 'woken', 'lead_gone'])

const NO_IDS = /issue_\d+|lead-\d+|#\d+|\b(decision|artifact|errand|signal)_[a-z0-9]+/

async function noIds(page: Page, ids: string[] = []) {
  const text = await page.locator('body').innerText()
  expect(text.match(NO_IDS)?.[0]).toBeUndefined()
  for (const id of ids) expect(text).not.toContain(id)
}

const idsOf = (issue: ReadIssueDetail) => [
  issue.ref,
  ...issue.asks.map((a) => a.id),
  ...issue.artifacts.map((a) => a.id),
  ...issue.sessions.map((s) => s.id),
]

test('the head says the name and where it stands, the side what it is', async ({ page, apiUrl }) => {
  const { rich } = seeded()
  const issue = await detailOf(apiUrl, rich)
  expect(issue.sessions).toHaveLength(2)
  await open(page, rich)
  await expect(page.getByRole('heading', { level: 2, name: issue.title })).toBeVisible()
  const header = page.getByTestId('page-head')
  await expect(header.getByText(/^(Shipped|Done|Running|At work|Queued|Proving|Closed)/).first()).toBeVisible()
  const project = page.getByRole('main').getByRole('link', { name: issue.repoName, exact: true }).first()
  await expect(project).toHaveAttribute('href', `/projects/${issue.repoName}`)
  await project.click()
  await expect(page).toHaveURL(new RegExp(`/products/${issue.repoName}$`))
  await page.goBack()

  const regressions = Math.max(
    issue.timeline.filter((line) => line.kind === 'regressed').length,
    issue.shipping.filter((ship) => ship.watch?.answer === 'regressed').length,
  )
  expect(regressions).toBeGreaterThan(0)
  await expect(page.getByText(`Regressed ${regressions}×`)).toBeVisible()
  await expect(fact(aside(page), 'Project')).toBeVisible()
  await expect(fact(aside(page), 'Filed')).toBeVisible()
  await expect(page.getByRole('tablist')).toHaveCount(0)
  await noIds(page, idsOf(issue))
})

test('a question stands on its card under the head, anything else on the strip; a closed Issue has neither', async ({
  page,
  apiUrl,
}) => {
  const { issues } = await api<{ issues: { ref: string; title: string }[] }>(apiUrl, '/v1/issues?state=open')
  const asking = issues.find((card) => card.title === 'Pick a database')
  if (!asking) throw new Error('the seeded Issue with the open Decision is gone')
  const issue = await detailOf(apiUrl, asking.ref)
  const ask = issue.asks.find((one) => one.status === 'open')
  if (!ask) throw new Error('its Decision is not open')
  await open(page, asking.ref)
  await expect(page.getByTestId('question-card')).toContainText(ask.question)
  await expect(section(page, 'Waits on you')).toHaveCount(0)
  await expect(page.getByTestId('page-head')).toContainText(/on you for (under 1 min|\d+ (min|h|d))/)

  const waiting = await api<{ issues: { ref: string; title: string }[] }>(apiUrl, '/v1/issues?state=open')
  const spec = waiting.issues.find((card) => card.title === 'Write the cache spec')
  if (!spec) throw new Error('the seeded gate Issue is gone')
  await open(page, spec.ref)
  await expect(section(page, 'Waits on you').getByRole('link', { name: 'Open the Spec' })).toBeVisible()

  const { done } = chained()
  await open(page, done)
  expect((await detailOf(apiUrl, done)).state).toBe('closed')
  await expect(section(page, 'Waits on you')).toHaveCount(0)
})

test('an owner gate stands on the same card on its change, and its answer is the gate’s', async ({ page }) => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const words = `Publish the package ${Date.now()}?`
  try {
    const [row] = await sql`SELECT id FROM factory.issues i WHERE state = 'queued'
      AND EXISTS (SELECT 1 FROM factory.issue_events e WHERE e.issue_id = i.id) ORDER BY id DESC LIMIT 1`
    const { id } = row as { id: string }
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at, answers)
      VALUES (${id}, 'owner', ${words}, 'e2e', now() - interval '1 day',
        ${[
          { answer: 'publish', does: 'it goes out' },
          { answer: 'hold back', does: 'it stays' },
        ]})`
    // a row written straight into the database sends no change: the page reads without its poll header
    await page.route('**/v1/issues/*', async (route) => {
      const { 'x-factory-poll': _poll, ...headers } = route.request().headers()
      await route.continue({ headers })
    })
    await open(page, id)
    const card = page.getByTestId('question-card').filter({ hasText: words })
    await expect(card).toBeVisible()
    await card.getByRole('radio', { name: /hold back/ }).click()
    // with an answer chosen, Answer is the one blue button to press: the head's act beside it is not
    const fill = await card
      .getByRole('button', { name: 'Answer' })
      .evaluate((button) => getComputedStyle(button).backgroundColor)
    for (const [width, height] of [
      [390, 844],
      [1800, 1200],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect(page.getByTestId('page-head').getByRole('button', { name: 'Ask about it' })).toBeVisible()
      await expect
        .poll(() =>
          page
            .getByRole('main')
            .evaluate(
              (main, blue) =>
                [...main.querySelectorAll('button:not(:disabled, [data-disabled], [role="radio"]), a')]
                  .filter((one) => one.getClientRects().length > 0 && getComputedStyle(one).backgroundColor === blue)
                  .map((one) => one.textContent?.trim() || one.getAttribute('aria-label')),
              fill,
            ),
        )
        .toEqual(['Answer'])
      await page.screenshot({ path: `tests/e2e/out/look/asked-change-${width}.png` })
    }
    await card.getByRole('button', { name: 'Answer' }).click()
    await expect
      .poll(async () => (await sql`SELECT outcome FROM factory.planning_gates WHERE ref = ${words}`)[0])
      .toMatchObject({ outcome: 'hold back' })
  } finally {
    await sql`DELETE FROM factory.planning_gates WHERE ref = ${words}`
    await sql.end()
  }
})

test('a link into an older tab opens the fold that holds it now; a finished change keeps how it was built closed', async ({
  page,
}) => {
  const { rich } = seeded()
  for (const [tab, name] of [
    ['way', 'How it was built'],
    ['activity', 'History'],
    ['checkpoints', 'History'],
    ['evidence', 'Checked'],
  ] as const) {
    await open(page, rich, tab)
    await expect(foldButton(page, name).first()).toHaveAttribute('aria-expanded', 'true')
  }
  await open(page, chained().done)
  await expect(foldButton(page, 'How it was built')).toHaveAttribute('aria-expanded', 'false')
  await expect(foldButton(page, 'History')).toHaveAttribute('aria-expanded', 'false')
})

test('a queued change shows the wait to its start, then the whole order', async ({ page, apiUrl }) => {
  const { issues } = await api<{ issues: { ref: string; state: string }[] }>(apiUrl, '/v1/issues?state=open')
  const queued = issues.find((one) => one.state === 'queued')
  if (!queued) throw new Error('nothing queued is seeded')
  const endsAt = new Date(Date.now() + 36 * 3_600_000).toISOString()
  await page.route(`**/v1/issues/${numberOf(queued.ref)}`, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as ReadIssueDetail
    body.waitCause = {
      kind: 'change',
      on: [],
      until: endsAt,
      by: 'machine',
      time: {
        kind: 'hold',
        issue: 'issue_1',
        title: 'Cheaper results',
        short: 'Cheaper results',
        days: 2,
        live: true,
        endsAt,
      },
    }
    body.facts = [
      { name: 'change', value: 'One new row holds the count.' },
      { name: 'acceptance', value: 'The figures stay the same.' },
    ]
    await route.fulfill({ response, json: body })
  })
  await open(page, queued.ref)
  const wait = section(page, 'Waits for its start')
  await expect(wait).toContainText('Cheaper results')
  await expect(wait).toContainText('36 h to go')
  await expect(section(page, 'The whole order')).toContainText('One new row holds the count.')
  await expect(section(page, 'Done when')).toContainText('The figures stay the same.')
  await expect(foldButton(page, 'How it was built')).toHaveCount(0)
})

test('a Gone attempt carries an InfoHint with the generated text', async ({ page }) => {
  const { working } = seeded()
  // no seeded session has ended: the answer is read through with the live attempt marked dead
  await page.route(`**/v1/issues/${numberOf(working)}`, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { sessions: { state: string }[] }
    for (const session of body.sessions) session.state = 'dead'
    await route.fulfill({ response, json: body })
  })
  await open(page, working)
  await openWork(page)
  const row = section(page, 'Attempts').getByRole('row').nth(1)
  await expect(row.getByText('Gone', { exact: true })).toBeVisible()
  await expectHint(row, 'gone')
})

test('the working Issue has no regression badge and shows its live attempt', async ({ page, apiUrl }) => {
  const { working } = seeded()
  const issue = await detailOf(apiUrl, working)
  expect(issue.sessions.length).toBeGreaterThan(0)
  await open(page, working)
  await expect(page.getByRole('heading', { level: 2, name: issue.title })).toBeVisible()
  await expect(page.getByText(/^Regressed \d+×$/)).toHaveCount(0)
  await openWork(page)
  const attempts = section(page, 'Attempts')
  const live = issue.sessions.at(-1)
  if (!live) throw new Error('no attempt')
  const cells = attempts.getByRole('row').nth(issue.sessions.length).getByRole('cell')
  await expect(cells.nth(0)).toHaveText(String(issue.sessions.length))
  await expect(cells.nth(1)).toContainText(SESSION_WORD[live.state] ?? '')
  await expect(cells.nth(2)).toHaveText(String(live.turn))
  // a change at work shows its agent here: how it was built is open, the box to write to it at the foot
  await expect(foldButton(page, 'How it was built')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('textbox', { name: 'Write to its agent' })).toBeVisible()
  await noIds(page, idsOf(issue))
})

test('the agent fold in How it was built opens on a click and holds the totals of the API', async ({
  page,
  apiUrl,
}) => {
  const { rich } = seeded()
  const issue = await detailOf(apiUrl, rich)
  await open(page, rich)
  const { insights } = issue
  await openFold(page, 'History')
  await expect(workFold(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(workFold(page)).toContainText(`${issue.sessions.length} attempts`)
  if (insights.turns > 0) await expect(workFold(page)).toContainText(`${count(insights.turns)} turn`)
  else await expect(workFold(page)).toContainText('not counted')
  await expect(stat(page, 'Turns')).toBeHidden()
  await openWork(page)
  // this change is at work: its agent's figures stand in the side
  await expect(fact(aside(page), 'Seat')).toBeVisible()
  await expect(fact(aside(page), 'Account')).toBeVisible()
  await expect(stat(page, 'Turns').locator('span.tabular-nums')).toHaveText(count(insights.turns))
  // no token was counted while the figures are partial, or turns ran and none was: the card reads a dash with its reason, never a 0
  const { input, output, cacheRead, cacheWrite } = insights.tokens
  const anyToken = input + output + cacheRead + cacheWrite > 0
  const tokensCounted = anyToken || (!insights.partial && insights.turns === 0)
  if (tokensCounted) {
    await expect(stat(page, 'Tokens out').locator('span.tabular-nums')).toHaveText(count(output))
    await expect(stat(page, 'Tokens out')).toContainText(count(input))
  } else {
    await expect(stat(page, 'Tokens out').locator('span.tabular-nums').first()).toHaveText('–')
    await expect(stat(page, 'Tokens out').locator('[data-slot="stat-sub"]')).toContainText('No tokens')
    await expect(stat(page, 'Cache read share').locator('span.tabular-nums').first()).toHaveText('–')
  }
  await expect(stat(page, 'Active time').locator('span.tabular-nums').first()).toHaveText(
    insights.workingMs > 0 ? /^[\d.]+ (ms|s|min)$/ : '–',
  )
  for (const [title, pick] of [
    ['Turns', (s: ReadIssueDetail['sessions'][number]) => s.insights.turns],
    ...(tokensCounted
      ? [['Tokens out', (s: ReadIssueDetail['sessions'][number]) => s.insights.tokens.output] as const]
      : []),
  ] as const) {
    const chart = stat(page, title).getByRole('group', { name: new RegExp(`^${title}: 2 values`) })
    if (issue.sessions.every((session) => pick(session) === 0)) {
      await expect(chart).toHaveCount(0)
      continue
    }
    await expect(chart).toBeVisible()
    for (const [i, session] of issue.sessions.entries()) {
      const row = chart.getByRole('row', { name: new RegExp(`^Attempt ${i + 1}`) })
      await expect(row.getByRole('cell')).toHaveText(count(pick(session)))
    }
  }

  const attempts = section(page, 'Attempts')
  await expect(attempts.getByRole('heading', { level: 2 })).toHaveText('Attempts')
  await expect(attempts.getByRole('row')).toHaveCount(issue.sessions.length + 1)
  for (const [i, session] of issue.sessions.entries()) {
    const cells = attempts
      .getByRole('row')
      .nth(i + 1)
      .getByRole('cell')
    await expect(cells.nth(0)).toHaveText(String(i + 1))
    await expect(cells.nth(1)).toContainText(SESSION_WORD[session.state] ?? '')
    await expect(cells.nth(2)).toHaveText(String(session.turn))
  }

  await openFold(page, 'History')
  // a titled card, not a named region: its heading names it
  const triage = page
    .locator('[data-slot="event-list"]')
    .filter({ has: page.getByRole('heading', { level: 2, name: 'How it came to be' }) })
  await expect(triage.getByText('Filed by you')).toBeVisible()
  await expect(triage.getByText('Amended by you')).toBeVisible()
  await expect(triage.getByText('The job fails silently when the disk is full.')).toBeVisible()
  await expect(triage.getByText('It also needs to report the last run time.')).toBeVisible()
  // an agent's amendment is words: the time is relative, no source label, env name or command
  const steward = triage.getByRole('listitem').filter({ hasText: 'Amended by' }).last()
  await expect(steward).toContainText('Agent in orion')
  await expect(steward).toContainText(/idle since .*(ago|just now)/)
  const words = await triage.innerText()
  expect(words).not.toMatch(/\d{4}-\d\d-\d\dT|agent:|FACTORY_STEWARD|Reproduce/)
  await noIds(page, idsOf(issue))
})

test('History hides the agent steps until asked, then is one row per event under its attempt', async ({
  page,
  apiUrl,
}) => {
  const { rich } = seeded()
  const issue = await detailOf(apiUrl, rich)
  await open(page, rich, 'activity')
  const events = section(page, 'What happened')
  const milestones = issue.timeline.filter((line) => !AGENT_KINDS.has(line.kind))
  expect(milestones.length).toBeLessThan(issue.timeline.length)
  await expect(events.getByRole('listitem')).toHaveCount(milestones.length)
  await expect(events.getByRole('heading', { level: 3 })).toHaveCount(0)
  await showAgentSteps(page)
  await expect(page.getByRole('button', { name: 'Hide agent steps' })).toBeVisible()
  const rows = events.getByRole('listitem')
  await expect(rows).toHaveCount(issue.timeline.length)
  const texts = await rows.allInnerTexts()
  // a line reads in plain words: what precedes its first ISO time is shown as written, the time and env names are not
  const head = (text: string) => text.split(/\s*\d{4}-\d\d-\d\dT/)[0] ?? text
  for (const [i, line] of issue.timeline.entries()) expect(texts[i]).toContain(head(line.text))
  expect(texts.join('\n')).not.toMatch(/\d{4}-\d\d-\d\dT|lead lead-|FACTORY_STEWARD/)
  await expect(rows.first()).toContainText(head(issue.timeline[0]?.text ?? ''))
  await expect(rows.last()).toContainText(head(issue.timeline.at(-1)?.text ?? ''))

  const headings = await events.getByRole('heading', { level: 3 }).allInnerTexts()
  expect(headings.filter((h) => /^Attempt \d+$/.test(h))).toEqual(['Attempt 1', 'Attempt 2'])

  const gone = issue.timeline.find((line) => line.kind === 'lead_gone')
  if (!gone) throw new Error('the rich Issue lost no lead')
  await expect(section(page, 'Attempt 1').getByRole('listitem').filter({ hasText: gone.text })).toBeVisible()
  const attemptTwo = await section(page, 'Attempt 2').getByRole('listitem').allInnerTexts()
  expect(attemptTwo.length).toBeGreaterThan(0)
  expect(attemptTwo.join('\n')).not.toContain(gone.text)
  await noIds(page, idsOf(issue))
})

test('Checked lists both ships with their watch, acceptance and checks', async ({ page, apiUrl }) => {
  const { rich } = seeded()
  const issue = await detailOf(apiUrl, rich)
  await open(page, rich, 'evidence')
  const passed = issue.shipping.find((ship) => ship.watch?.answer === 'passed')
  const regressed = issue.shipping.find((ship) => ship.watch?.answer === 'regressed')
  if (!passed || !regressed) throw new Error('the rich Issue needs a passed and a regressed ship')
  expect(passed.attempt).toBe(1)
  expect(regressed.attempt).toBe(2)

  // the later ship is first in the list
  const second = section(page, /^Shipped/).nth(0)
  const first = section(page, /^Shipped/).nth(1)
  await expect(first.getByText('Passed, 1 not met', { exact: true })).toBeVisible()
  await expect(first.getByText('a1b2c3d b2c3d4e')).toBeHidden()
  const inner = first.getByRole('button', { name: 'Commits and checks' })
  await expect(inner).toHaveAttribute('aria-expanded', 'false')
  await inner.click()
  await expect(first.getByText('Attempt 1 · 2 commits')).toBeVisible()
  await expect(first.getByText('a1b2c3d b2c3d4e')).toBeVisible()
  await expect(first.getByText('Code review covered every commit')).toBeVisible()
  await expect(first.getByText(/^Watched for 1 minute after the ship: passed /)).toBeVisible()
  await expect(first.getByText('Met', { exact: true })).toBeVisible()
  await expect(first.getByText('the export downloads')).toBeVisible()
  await expect(first.getByText('Not met', { exact: true })).toBeVisible()
  await expect(first.getByText('no CSV header yet')).toBeVisible()
  await expect(first.getByText('All 2 checks passed.')).toBeVisible()

  await expect(second.getByText('Regressed', { exact: true })).toBeVisible()
  // an opening fold is at its full height at once: a panel that grew later moved what sits under it away from a click
  const [early, settled] = await second
    .getByRole('button', { name: 'Commits and checks' })
    .evaluate(async (trigger) => {
      const root = trigger.closest('[data-slot="collapsible"]') as HTMLElement
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      ;(trigger as HTMLElement).click()
      await frame()
      await frame()
      const first = root.getBoundingClientRect().height
      await new Promise((resolve) => setTimeout(resolve, 500))
      return [first, root.getBoundingClientRect().height]
    })
  expect(early).toBe(settled)
  await expect(second.getByText('Attempt 2 · 1 commit', { exact: true })).toBeVisible()
  await expect(second.getByText('c3d4e5f')).toBeVisible()
  await expect(second.getByText(/^Watched for 1 minute after the ship: found it broken /)).toBeVisible()
  await expect(second.getByText('the probe reports free disk space')).toBeVisible()
  await expect(second.getByText('the probe fails the job on a full disk')).toBeVisible()
  expect(regressed.checks).toHaveLength(1)
  expect(regressed.checks[0]?.result).toBe('red')
  await expect(second.getByText(regressed.checks[0]?.summary ?? 'missing')).toBeVisible()

  expect(issue.evidence.length).toBeGreaterThan(0)
  const recorded = page.getByRole('button', { name: /^Recorded evidence/ })
  await expect(recorded).toHaveAttribute('aria-expanded', 'false')
  await recorded.click()
  await expect(recorded).toHaveAttribute('aria-expanded', 'true')
  await expect(fold(page, 'Checked').locator('li', { hasText: /\d+ min ago|just now/ })).not.toHaveCount(0)
  expect(await recorded.innerText()).toContain(String(issue.evidence.length))
  await noIds(page, idsOf(issue))
})

const leftCard = (page: Page): Locator => section(page, 'What it left')

test('what it left: the pictures first and large on a click, then pages, documents, the plan over and pulls closed', async ({
  page,
}) => {
  const { rich } = seeded()
  await routeLeft(page, () => fullLeft(rich))
  await open(page, rich, 'evidence')
  const card = leftCard(page)
  const thumb = card.getByRole('img', { name: 'Picture of Export button on the dashboard' })
  await expect(thumb).toBeVisible()
  expect((await thumb.boundingBox())?.height).toBeLessThanOrEqual(128)
  await expect(card.getByRole('link', { name: /app\.example\.com\/export/ })).toBeVisible()
  await expect(card).toContainText('3 min read')
  await expect(card).toContainText('Over, 5 of 5 shipped · 1 figure met · 1 missed')
  await expect(card).toContainText('Approve the larger search index')
  const pull = card.getByRole('link', { name: '#2046' })
  await expect(pull).toBeHidden()
  await card.getByRole('button', { name: /^Pull requests/ }).click()
  await expect(pull).toBeVisible()
  await thumb.click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('what it left: documents alone, as the record holds them, and no card where there is nothing', async ({
  page,
}) => {
  const { rich, working } = seeded()
  await open(page, rich, 'evidence')
  await expect(leftCard(page).getByRole('link', { name: 'The probe spec' })).toBeVisible()
  await expect(leftCard(page).getByRole('img')).toHaveCount(0)
  await open(page, working, 'evidence')
  await expect(foldButton(page, 'Checked')).toHaveCount(0)
})

test('what it left: on a phone it is one line that unfolds, on an upright tablet the whole card', async ({ page }) => {
  const { rich } = seeded()
  await routeLeft(page, () => fullLeft(rich))
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, rich, 'evidence')
  const line = leftCard(page).getByRole('button', { name: /^What it left/ })
  await expect(line).toContainText('1 picture, 1 page, 1 document, 1 plan, 1 for you')
  await expect(leftCard(page).getByRole('link', { name: 'Launch the export' }).first()).toBeHidden()
  await line.click()
  await expect(leftCard(page).getByRole('link', { name: 'Launch the export' }).first()).toBeVisible()
  await page.setViewportSize({ width: 800, height: 1280 })
  await expect(line).toHaveCount(0)
  await expect(leftCard(page).getByRole('img')).toBeVisible()
})

test('what it left: a picture that is gone says so', async ({ page }) => {
  const { rich } = seeded()
  await routeLeft(page, () => fullLeft(rich), { pictureGone: true })
  await open(page, rich, 'evidence')
  await expect(leftCard(page).getByText('The picture could not be read.')).toBeVisible()
})

test('the checkpoints show the Decisions with their options, the artifacts and the notes', async ({ page, apiUrl }) => {
  const { rich } = seeded()
  const issue = await detailOf(apiUrl, rich)
  expect(issue.asks).toHaveLength(2)
  expect(issue.artifacts).toHaveLength(2)
  await open(page, rich, 'checkpoints')
  const decisions = section(page, 'Decisions')
  for (const ask of issue.asks) {
    expect(ask.status).toBe('answered')
    const block = decisions.getByRole('listitem').filter({ hasText: ask.question }).first()
    await expect(block).toBeVisible()
    await expect(block.getByText('Answered', { exact: true })).toBeVisible()
    await expect(block.getByText('by you')).toBeVisible()
    for (const option of ask.options) {
      const line = block.locator('ul > li').filter({ has: page.getByText(option, { exact: true }) })
      await expect(line).toBeVisible()
      await expect(line.getByText('Recommended', { exact: true })).toHaveCount(
        ask.recommendation.startsWith(option) ? 1 : 0,
      )
      await expect(line.getByText('Answer', { exact: true })).toHaveCount(option === ask.answer ? 1 : 0)
    }
  }
  await expect(decisions.getByText('Read how the other jobs report a full disk.').first()).toBeVisible()

  const artifacts = section(page, 'Specs, Concepts and Reports')
  await expect(artifacts.getByRole('link')).toHaveCount(2)
  const spec = issue.artifacts.find((a) => a.title === 'The probe spec')
  const concept = issue.artifacts.find((a) => a.title === 'The probe alerting concept')
  if (!spec || !concept) throw new Error('the rich Issue lacks its artifacts')
  expect(spec.verdict).toBe('looks_good')
  expect(concept.verdict).toBe('no_longer_applies')
  // a row's link holds its name; the facts stand beside it in the row
  const row = (title: string) => artifacts.getByRole('listitem').filter({ hasText: title })
  await expect(row('The probe spec')).toContainText('Looks good')
  await expect(row('The probe spec')).toContainText(`${spec.revisions} revision`)
  await expect(row('The probe alerting concept')).not.toContainText('Looks good')
  await expect(row('The probe alerting concept')).not.toContainText('No verdict yet')
  await artifacts.getByRole('link', { name: /The probe spec/ }).click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${spec.id}$`))
  await page.goBack()
  await expect(foldButton(page, 'History')).toHaveAttribute('aria-expanded', 'true')

  const notes = section(page, 'Notes you sent')
  await expect(notes.getByText('Use the existing /health route, do not add a second one.')).toBeVisible()
  await expect(notes.getByText(/Delivered to the lead|Sent, not confirmed yet|In the next brief/).first()).toBeVisible()
  await noIds(page, idsOf(issue))
})

test('the aside lists what the Issue waits on and what waits on it', async ({ page, apiUrl }) => {
  const { gate, done, middle, last } = chained()
  const [gateIssue, doneIssue, lastIssue] = await Promise.all([gate, done, last].map((ref) => detailOf(apiUrl, ref)))
  await open(page, middle)
  const side = aside(page)
  const waits = side.getByRole('region', { name: 'Waits on', exact: true })
  await expect(waits.getByRole('listitem')).toHaveCount(2)
  await expect(waits.getByRole('listitem').filter({ hasText: gateIssue?.title ?? '' })).toContainText('Queued')
  await expect(waits.getByRole('listitem').filter({ hasText: doneIssue?.title ?? '' })).toContainText('Cancelled')
  const blocks = side.getByRole('region', { name: 'Blocks', exact: true })
  await expect(blocks.getByRole('listitem')).toHaveCount(1)
  await expect(blocks.getByRole('listitem').filter({ hasText: lastIssue?.title ?? '' })).toContainText('Queued')
  await noIds(page)

  await waits.getByRole('link', { name: gateIssue?.title ?? '' }).click()
  await expect(page).toHaveURL(new RegExp(`/issues/${numberOf(gate)}$`))
  await expect(page.getByRole('heading', { level: 1, name: gateIssue?.title })).toBeVisible()
  await page.goBack()
  await blocks.getByRole('link', { name: lastIssue?.title ?? '' }).click()
  await expect(page.getByRole('heading', { level: 1, name: lastIssue?.title })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/issues/${numberOf(last)}$`))
})

test('an Issue with no chain has no chain in its side', async ({ page }) => {
  const { rich } = seeded()
  await open(page, rich)
  await expect(section(aside(page), 'About it')).toBeVisible()
  await expect(section(aside(page), 'Waits on')).toHaveCount(0)
})

const itsWay = (page: Page) => fold(page, 'How it was built')
const cards = (page: Page) => itsWay(page).getByRole('list', { name: 'For nothing' })

test.describe('its way', () => {
  test('a clean ship shows its minutes against the usual, no ring and no card', async ({ page }) => {
    const { done } = chained()
    await routeWay(page, 'clean')
    await open(page, done, 'way')
    await expect(foldButton(page, 'How it was built')).toContainText('44 minutes, usually 38')
    await expect(cards(page)).toHaveCount(0)
    await expect(itsWay(page).getByText(/^Not known/)).toHaveCount(0)
  })

  test('three rings: the head, the largest cause and a card each, with the repair', async ({ page }) => {
    const { rich } = seeded()
    await routeWay(page, 'three')
    await open(page, rich, 'way')
    await expect(foldButton(page, 'How it was built')).toContainText('100 minutes, 23 for nothing')
    await expect(itsWay(page).getByText(/11 min 36 s were lost/)).toBeVisible()
    await expect(cards(page).getByRole('listitem')).toHaveCount(3)
    await expect(cards(page).getByRole('link', { name: /^Repair is live since/ })).toBeVisible()
    await expect(cards(page).getByRole('link', { name: 'Repair filed' })).toBeVisible()
    await expect(itsWay(page).getByRole('status')).toHaveText('')
  })

  test('two attempts share one clock, a running one says so far, an unknown part stands in one line', async ({
    page,
  }) => {
    const { rich } = seeded()
    await routeWay(page, 'twoAttempts')
    await open(page, rich, 'way')
    await expect(foldButton(page, 'How it was built')).toContainText('54 minutes')
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await routeWay(page, 'running')
    await page.reload()
    await expect(foldButton(page, 'How it was built')).toContainText('14 minutes so far')
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await routeWay(page, 'unknown')
    await page.reload()
    await expect(itsWay(page).getByText('Not known: when it went live.')).toBeVisible()
  })

  test('the panel beside a list has its head and track, and no card', async ({ page }) => {
    const { rich } = seeded()
    await routeWay(page, 'three')
    await page.goto(`/work?peek=issues%2F${numberOf(rich)}`)
    const peek = page.getByRole('dialog')
    await peek.getByRole('button', { name: 'How it was built' }).click()
    await expect(peek.getByRole('heading', { name: '100 minutes, 23 for nothing' })).toBeVisible()
    await expect(peek.getByRole('list', { name: 'For nothing' })).toHaveCount(0)
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('the lanes are a list with their sums and nothing scrolls sideways', async ({ page }) => {
      const { rich } = seeded()
      await routeWay(page, 'three')
      await open(page, rich, 'way')
      await expect(itsWay(page).getByRole('list', { name: 'Minutes per lane' })).toBeVisible()
      await expect(itsWay(page).getByRole('listitem').filter({ hasText: 'Checks at GitHub' })).toContainText(
        'a run failed',
      )
      const widths = await scrolls(page)
      expect(widths.scroll).toBeLessThanOrEqual(widths.client)
    })
  })
})

test('an unknown Issue says so', async ({ page }) => {
  await page.goto('/issues/999999')
  await expect(page.getByText('No such Issue')).toBeVisible()
})

test('a note filed through the API appears without a reload', async ({ page, apiUrl }) => {
  const { working } = seeded()
  // the server outlives this test and its retries: a note an earlier run left on this Issue is not this run's, so the text is unique
  const text = `Keep the change small, ${Date.now()}.`
  await open(page, working, 'checkpoints')
  await expect(section(page, 'What happened')).toBeVisible()
  await page.evaluate('window.__kept = true')
  await api(apiUrl, `/issues/${working}/note`, { text })
  await expect(section(page, 'Notes you sent').getByText(text)).toBeVisible()
  expect(await page.evaluate('window.__kept')).toBe(true)
})

const scrolls = async (page: Page) =>
  page.evaluate<{ scroll: number; client: number }>(
    '({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })',
  )

test('the page uses the width of a large screen', async ({ page }) => {
  const { rich } = seeded()
  await open(page, rich)
  await expect(foldButton(page, 'How it was built')).toBeVisible()
  const main = await fold(page, 'How it was built').boundingBox()
  const side = await aside(page).boundingBox()
  if (!main || !side) throw new Error('no layout')
  expect(main.width).toBeGreaterThan(900)
  expect(side.x).toBeGreaterThan(main.x + main.width - 1)
  const widths = await scrolls(page)
  expect(widths.scroll).toBeLessThanOrEqual(widths.client)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('every fold opens without a sideways scroll, with the side below', async ({ page }) => {
    const { rich } = seeded()
    await open(page, rich)
    for (const name of ['How it was built', 'Checked', 'History']) {
      await openFold(page, name)
      // what each fold keeps behind a click must fit too
      if (name === 'History') {
        await showAgentSteps(page)
        await openFold(page, 'How the agent worked')
      }
      if (name === 'Checked') await fold(page, name).getByRole('button', { name: 'Commits and checks' }).first().click()
      await networkQuiet(page)
      const widths = await scrolls(page)
      expect(widths.scroll, `${name} scrolls sideways`).toBeLessThanOrEqual(widths.client)
    }
    const built = await fold(page, 'How it was built').boundingBox()
    const side = await aside(page).boundingBox()
    if (!built || !side) throw new Error('no layout')
    expect(side.y, 'the side starts below the main column').toBeGreaterThanOrEqual(built.y + built.height - 1)
  })
})
