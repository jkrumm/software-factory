import { join } from 'node:path'
import { SQL } from 'bun'
import type { Page } from '@playwright/test'
import { readState, statePathOf } from '../scenarios/fakes/hc-state.ts'
import { expect, test } from './fixtures.ts'
import { type MarksPage, PAGE_REPO, startMarksPage } from './marks-page.ts'
import { api } from './seed.ts'

/**
 * The whole path of a mark in a real browser: the toolbar on a page of its own server, Send, the planning session that
 * holds the repo or else one Issue, and the answers coming back to the page (plan marks D15). The tests run in order.
 */
test.describe.configure({ mode: 'serial' })

const OFFLINE = 'Not connected to the factory: marks stay on this page'
const HELD = { heading: 'Make this headline shorter', intro: 'This sentence says nothing, cut it' }
const FILED = {
  heading: 'The headline reads like an advert, say what the page is for in plain words',
  note: 'Put this line above the plans',
}

let fixture: MarksPage
let stranger: MarksPage
const filed: string[] = []

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: the global setup starts the world`)
  return value
}

test.beforeAll(() => {
  const marksUrl = env('E2E_MARKS_URL')
  fixture = startMarksPage({ marksUrl, repo: PAGE_REPO })
  stranger = startMarksPage({ marksUrl, repo: 'nowhere' })
})

test.afterAll(async () => {
  const apiUrl = await (await fetch(`${env('E2E_CONTROL_URL')}/api-url`)).text()
  await api(apiUrl, '/v1/marks/holds/release', { repo: PAGE_REPO })
  for (const issue of filed) await cancel(apiUrl, issue).catch(() => undefined)
  // Needs you counts the kept marks of every repo, and other files read that line: none of these stays
  const sql = new SQL(env('E2E_DATABASE_URL'))
  await sql`DELETE FROM factory.marks WHERE repo = ${PAGE_REPO}`
  await sql.end()
  await fixture?.stop()
  await stranger?.stop()
})

const terminals = () => Object.entries(readState(statePathOf(join(env('E2E_WORLD_BIN'), 'calls.jsonl'))).terminals)

/** Every note about marks typed into any terminal of the world. */
const markNotes = () => terminals().flatMap(([, t]) => t.sent.filter((text) => text.startsWith('The owner sent')))

const issuesOfRepo = async (apiUrl: string) =>
  (await api<{ issues: { id: number }[] }>(apiUrl, `/v1/issues?repo=${PAGE_REPO}`)).issues.map(
    (one) => `issue_${one.id}`,
  )

const cancel = (apiUrl: string, issue: string) =>
  api(apiUrl, `/issues/${issue}/cancel`, { reason: 'the page marks test is over' })

/** A seeded lead's terminal as the holder of the repo: what `factory mark hold` records. */
async function hold(apiUrl: string): Promise<string> {
  const lead = terminals().find(([, t]) => t.state === 'live' && t.labels['factory.key']?.startsWith('lead-'))
  if (!lead) throw new Error('no lead terminal to hold the repo with')
  await api(apiUrl, '/v1/marks/holds', { repo: PAGE_REPO, terminal: lead[0] })
  return lead[0]
}

const markers = (page: Page) => page.locator('[data-annotation-marker]')

async function openToolbar(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Start feedback mode' }).click()
}

/** One mark on an element, stored on the server when this returns. */
async function mark(page: Page, testId: string, comment: string): Promise<void> {
  await page.getByTestId(testId).click()
  await page.getByPlaceholder('What should change?').fill(comment)
  const stored = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/annotations'))
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  expect((await stored).status()).toBe(201)
}

interface Sent {
  marks: number
  routed: string
  issue: number | null
}

/** Presses Send and returns the listener's answer. The toolbar reads no body, so it is read on the way to the page. */
async function send(page: Page): Promise<Sent> {
  const answered = Promise.withResolvers<Sent>()
  await page.route(
    '**/submit',
    async (route) => {
      const response = await route.fetch()
      const sent = (await response.json()) as Sent
      // resolved last: a `times` handler leaves the list at once, so nothing else waits for it before the test ends
      // and it swallows a failed fulfill, which from that handler could surface in the next test
      await route.fulfill({ response }).catch(() => undefined)
      answered.resolve(sent)
    },
    { times: 1 },
  )
  await page.getByRole('button', { name: 'Send Annotations' }).click()
  return answered.promise
}

interface Mark {
  id: string
  comment: string
  batch: string | null
  disposition: string | null
  issue: number | null
}

const marksOfRepo = async (apiUrl: string) =>
  (await api<{ marks: Mark[] }>(apiUrl, `/v1/marks?repo=${PAGE_REPO}&state=all`)).marks

const marksSaying = async (apiUrl: string, comments: string[]): Promise<Mark[]> => {
  const all = await marksOfRepo(apiUrl)
  return comments.map((comment) => {
    const found = all.find((one) => one.comment === comment)
    if (!found) throw new Error(`no mark says "${comment}"`)
    return found
  })
}

const reply = (apiUrl: string, id: string, disposition: string, note: string, attempt?: number) =>
  api(apiUrl, `/v1/marks/${id}/reply`, { disposition, note, attempt })

const answers = async (path: string) =>
  (
    (await (await fetch(`${fixture.url}/marks/r/${PAGE_REPO}/answers?path=${encodeURIComponent(path)}`)).json()) as {
      answers: { id: string; comment: string; disposition: string }[]
    }
  ).answers

test("the toolbar mounts, and says so when its repo is not the factory's", async ({ page }) => {
  await page.goto(stranger.url)
  await expect(page.getByRole('button', { name: 'Start feedback mode' })).toBeVisible()
  await expect(page.getByText(OFFLINE)).toBeVisible()

  const health = page.waitForResponse((r) => r.url().endsWith(`/marks/r/${PAGE_REPO}/health`))
  await page.goto(fixture.url)
  expect((await health).status()).toBe(200)
  await expect(page.getByRole('button', { name: 'Start feedback mode' })).toBeVisible()
  await expect(page.getByText(OFFLINE)).toBeHidden()
})

const panelPart = (page: Page, css: string) => page.locator(`#factory-marks-panel ${css}`)

test('one control bottom right: the label opens the toolbar and is gone while it is open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${fixture.url}/control`)
  const label = page.getByRole('button', { name: 'Mark this page' })
  const start = page.getByRole('button', { name: 'Start feedback mode' })
  await expect(start).toBeVisible()
  await expect(label).toBeVisible()
  await expect(panelPart(page, '.label button:visible')).toHaveCount(1)
  const [beside, button] = [await panelPart(page, '.label').boundingBox(), await start.boundingBox()]
  if (!beside || !button) throw new Error('the control is not on screen')
  expect(beside.x).toBeGreaterThan(720)
  expect(beside.x + beside.width).toBeLessThanOrEqual(button.x)
  expect(Math.abs(beside.y + beside.height / 2 - (button.y + button.height / 2))).toBeLessThanOrEqual(2)

  await label.click()
  const exit = page.getByRole('button', { name: 'Exit' })
  await expect(exit).toBeVisible()
  await expect(label).toBeHidden()
  await exit.click()
  await expect(label).toBeVisible()
})

test('a held repo: one note to the holder, and each answered marker leaves the page', async ({ page, apiUrl }) => {
  const holder = await hold(apiUrl)
  const heard = () => terminals().find(([id]) => id === holder)?.[1].sent ?? []
  const before = heard().length
  const issues = await issuesOfRepo(apiUrl)

  await page.goto(fixture.url)
  await openToolbar(page)
  await mark(page, 'hero-title', HELD.heading)
  await mark(page, 'intro', HELD.intro)
  await expect(markers(page)).toHaveCount(2)
  expect(await send(page)).toMatchObject({ marks: 2, routed: 'holder', issue: null })

  const [heading, intro] = (await marksSaying(apiUrl, [HELD.heading, HELD.intro])) as [Mark, Mark]
  expect(heard().slice(before)).toEqual([
    `The owner sent 2 marks on / (batch ${heading.batch}). Read them: factory mark list --batch ${heading.batch}`,
  ])
  expect(await issuesOfRepo(apiUrl)).toEqual(issues)

  await reply(apiUrl, heading.id, 'applied', 'The headline is four words.')
  await reply(apiUrl, intro.id, 'deferred', 'for the next sitting')
  await expect(markers(page)).toHaveCount(0)

  // the label reads the answers on its beat and when the window is focused again
  await page.evaluate(() => dispatchEvent(new Event('focus')))
  const answered = page.getByRole('button', { name: '2 answered' })
  // the toolbar may still be open, and the label hidden with it
  const exit = page.getByRole('button', { name: 'Exit' })
  if (await exit.isVisible()) await exit.click()
  await answered.click()
  const list = page.locator('#factory-marks-panel').getByRole('listitem')
  await expect(list.filter({ hasText: HELD.heading })).toContainText('applied')
  await expect(list.filter({ hasText: HELD.intro })).toContainText('kept for the next sitting')

  await page.reload()
  const start = page.getByRole('button', { name: 'Start feedback mode' })
  await expect(start.or(exit)).toBeVisible()
  if (await exit.isVisible()) await exit.click()
  await expect(answered).toBeVisible()
  await openToolbar(page)
  await expect(markers(page)).toHaveCount(0)
  await api(apiUrl, '/v1/marks/holds/release', { repo: PAGE_REPO })
})

/** The title as filed, and the first note: the named facts, as the lead reads them. */
async function asFiled(issue: string): Promise<{ title: string; note: string }> {
  const sql = new SQL(env('E2E_DATABASE_URL'))
  const [row] = await sql`
    SELECT i.title, e.payload->>'text' AS note FROM factory.issues i
    JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'noted'
    WHERE i.id = ${issue}
    ORDER BY e.at LIMIT 1`
  await sql.end()
  return { title: String(row?.title), note: String(row?.note) }
}

/** Settles the Issue and admits until its lead has started: an Issue's mark is answered by its current attempt. */
async function startLead(apiUrl: string, issue: string): Promise<void> {
  // the server's own passes may have settled it first
  await api(apiUrl, '/planning/settle', { issue, after: [] }).catch(() => undefined)
  await expect
    .poll(async () => {
      await api(apiUrl, '/capacity/refresh', {})
      await api(apiUrl, '/capacity/admit', {})
      return (await api<{ state: string }>(apiUrl, `/v1/issues/${issue}`)).state
    })
    .toBe('working')
  await api(apiUrl, '/v1/loops/leads/run', {})
}

test('a repo nobody holds: one Issue with his words, and the marks stay until it ships', async ({ page, apiUrl }) => {
  await api(apiUrl, '/v1/marks/holds/release', { repo: PAGE_REPO })
  const before = await issuesOfRepo(apiUrl)
  const notes = markNotes().length

  await page.goto(fixture.url)
  await openToolbar(page)
  await mark(page, 'hero-title', FILED.heading)
  await mark(page, 'note', FILED.note)
  const sent = await send(page)
  expect(sent).toMatchObject({ marks: 2, routed: 'issue' })

  const added = (await issuesOfRepo(apiUrl)).filter((id) => !before.includes(id))
  expect(added).toEqual([`issue_${sent.issue}`])
  const [issue = ''] = added
  filed.push(issue)
  expect((await api<{ kind: string }>(apiUrl, `/v1/issues/${issue}`)).kind).toBe('chore')
  // the read surface cuts a long title; the Issue keeps it whole
  const { title, note: facts } = await asFiled(issue)
  expect(title).toBe(`Marks on /: "${FILED.heading.slice(0, 60).trimEnd()}" and 1 more`)
  for (const comment of [FILED.heading, FILED.note]) {
    expect(facts).toMatch(new RegExp(`mark_\\d+, /, \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z:\\n${comment}`))
  }
  expect(markNotes()).toHaveLength(notes)

  await startLead(apiUrl, issue)
  const [heading, note] = (await marksSaying(apiUrl, [FILED.heading, FILED.note])) as [Mark, Mark]
  await reply(apiUrl, heading.id, 'deferred', 'for the next sitting', 1)
  await reply(apiUrl, note.id, 'declined', 'The line belongs under the plans.', 1)
  // the page is told when the Issue ships: until then the markers stay and no answer is listed for the page
  expect((await marksSaying(apiUrl, [FILED.heading, FILED.note])).map((one) => one.disposition)).toEqual([
    'deferred',
    'declined',
  ])
  await expect(markers(page)).toHaveCount(2)
  const mine = new Set([heading.id, note.id])
  expect((await answers('/')).filter((one) => mine.has(one.id))).toEqual([])

  // closed without a ship, the deferred and declined marks are told at the next checkpoints pass
  await cancel(apiUrl, issue)
  await api(apiUrl, '/v1/loops/checkpoints/run', {})
  await expect(markers(page)).toHaveCount(0)
  const told = (await answers('/')).filter((one) => mine.has(one.id))
  expect(told.map((one) => one.disposition).sort()).toEqual(['declined', 'deferred'])
})

test('a probe mark is sent to nobody: no Issue, no note', async ({ page, apiUrl }) => {
  await hold(apiUrl)
  const issues = await issuesOfRepo(apiUrl)
  const notes = markNotes().length

  await page.goto(`${fixture.url}/probe`)
  await openToolbar(page)
  await mark(page, 'hero-title', '[probe] the path answers')
  expect(await send(page)).toMatchObject({ marks: 1, routed: 'none', issue: null })

  expect(await issuesOfRepo(apiUrl)).toEqual(issues)
  expect(markNotes()).toHaveLength(notes)
  await api(apiUrl, '/v1/marks/holds/release', { repo: PAGE_REPO })
})

test('after a reload a second Send keeps one session for the page and one copy of the mark', async ({
  page,
  apiUrl,
}) => {
  // a probe: it reaches the store like any mark and files nothing
  const comment = '[probe] still here after a reload'
  await page.goto(`${fixture.url}/reload`)
  await openToolbar(page)
  await mark(page, 'hero-title', comment)
  await send(page)

  await page.reload()
  // the toolbar may come back open or closed
  const start = page.getByRole('button', { name: 'Start feedback mode' })
  await expect(start.or(page.getByRole('button', { name: 'Exit' }))).toBeVisible()
  if (await start.isVisible()) await start.click()
  await expect(markers(page)).toHaveCount(1)
  expect(await send(page)).toMatchObject({ marks: 0 })

  expect((await marksOfRepo(apiUrl)).filter((one) => one.comment === comment)).toHaveLength(1)
  const sql = new SQL(env('E2E_DATABASE_URL'))
  const [row] = await sql`
    SELECT count(*)::int AS n FROM factory.mark_sessions WHERE repo = ${PAGE_REPO} AND pathname = '/reload'`
  await sql.end()
  expect(row).toMatchObject({ n: 1 })
})
