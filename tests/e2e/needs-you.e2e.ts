import { join } from 'node:path'
import { SQL } from 'bun'
import type { Locator, Page } from '@playwright/test'
import { readState, statePathOf } from '../scenarios/fakes/hc-state.ts'
import { sessionOf } from '../scenarios/flow.ts'
import { expect, test } from './fixtures.ts'
import { expectHint } from './hints.ts'
import { api, holdSignal } from './seed.ts'

/**
 * The Needs you screen against the real server whose leads are real sessions of the fake `hc` (seed.ts): what the owner
 * answers in the Console is read back from the API, and what the lead hears from the fake terminal it was typed into.
 * The seed holds two of each kind, one to read and one to settle, and the files run in this order (`needs-you`,
 * `screenshots`, `shell`), so what is settled here leaves enough for the others (the shell tests want more than one need).
 */
interface Need {
  kind: 'decision' | 'review' | 'errand' | 'held_signal'
  id: string
  title: string
  repo: string | null
  doThis: { steps: string[]; machine: string | null; command: string | null; ends: string | null }
}

const needs = async (apiUrl: string): Promise<Need[]> => (await api<{ items: Need[] }>(apiUrl, '/v1/needs')).items

async function needNamed(apiUrl: string, title: string): Promise<Need> {
  const found = (await needs(apiUrl)).find((need) => need.title.includes(title))
  if (!found) throw new Error(`nothing waits on the owner called "${title}"`)
  return found
}

const row = (page: Page, title: string) => page.getByTestId('needs-list').locator('article').filter({ hasText: title })
const card = (page: Page, title: string) => page.getByRole('article', { name: title, exact: false })

/** The card's title: a link to the item's deep link. */
const titleOf = (page: Page, title: string) => row(page, title).getByRole('heading').getByRole('link')

async function open(page: Page, title: string) {
  await page.goto('/needs-you')
  await titleOf(page, title).click()
  await expect(titleOf(page, title)).toHaveAttribute('aria-current', 'page')
}

test('a card header and the other pressable controls show a pointer, and the card reacts to hover', async ({
  page,
}) => {
  await page.goto('/needs-you')
  const header = titleOf(page, 'Which logging library')
  await expect(header).toHaveCSS('cursor', 'pointer')
  // the card's tint is on its one body, edge to edge
  const surface = row(page, 'Which logging library').locator(':scope > div')
  const before = await surface.evaluate(
    (node) => node.ownerDocument.defaultView?.getComputedStyle(node).backgroundColor,
  )
  await header.hover()
  await expect(surface).not.toHaveCSS('background-color', String(before))
  await expect(page.getByRole('button', { name: 'Find', exact: true })).toHaveCSS('cursor', 'pointer')
})

test('the list groups what waits and the open cards show everything the owner decides on, with no id on screen', async ({
  page,
  apiUrl,
}) => {
  const all = await needs(apiUrl)
  await page.goto('/needs-you')
  for (const heading of ['Decisions', 'Reviews', 'Errands', 'Quarantined signals']) {
    await expect(page.getByRole('heading', { level: 3, name: new RegExp(`^${heading}`) })).toBeVisible()
  }
  await expect(row(page, 'Which logging library').getByText('2 hours')).toBeVisible()
  const everything = async () => {
    // a command to copy names its id: the one place an id may show
    let text = await page.locator('body').innerText()
    for (const need of all) if (need.doThis.command) text = text.replaceAll(need.doThis.command, '')
    expect(text).not.toMatch(/issue_\d+|lead-\d+|#\d+/)
    expect(text).not.toMatch(/\b(decision|errand|artifact|signal|issue)_[a-z0-9]+/)
    for (const need of all) expect(text).not.toContain(need.id)
  }
  await everything()

  await open(page, 'Which logging library')
  const decision = card(page, 'Which logging library')
  await expect(decision.getByText('Recommended', { exact: true })).toBeVisible()
  await expect(decision.getByText('pino', { exact: true }).first()).toBeVisible()
  await expect(decision.getByText('one dependency, fast to swap later').first()).toBeVisible()
  await expect(decision.getByText('heavier, with more moving parts').first()).toBeVisible()
  await expect(decision.getByText('Cannot be undone', { exact: true })).toBeVisible()
  await expect(decision.getByText(/Taken on silence in \d+ hours?/)).toBeVisible()
  // what waits behind the answer is closed until it is clicked
  await decision.getByRole('button', { name: 'What waits behind this answer' }).click()
  await expect(
    decision.getByText(/In \d+ hours?, if nobody answers: The lead logs to the console until someone answers\./),
  ).toBeVisible()
  await everything()

  await open(page, 'The queue spec')
  const review = card(page, 'The queue spec')
  await expect(review.getByText('Spec', { exact: true })).toBeVisible()
  await expect(review.getByText('We keep the queue in Postgres.')).toBeVisible()
  await everything()

  await open(page, 'Rotate the argo deploy key')
  await expect(card(page, 'Rotate the argo deploy key').getByText(/Settings > Keys > Rotate/)).toBeVisible()
  await everything()

  const held = all.find((need) => need.kind === 'held_signal')
  if (!held) throw new Error('no quarantined signal is seeded')
  await open(page, held.title)
  await expect(
    card(page, held.title)
      .getByText(held.repo ?? 'App feedback')
      .first(),
  ).toBeVisible()
  await everything()
})

test('each open card says what to do, on which machine, and a command copies as the server wrote it', async ({
  page,
  apiUrl,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const doThis = (title: string) => card(page, title).getByTestId('do-this')

  await open(page, 'Which logging library')
  await expect(doThis('Which logging library').getByTestId('do-this-machine')).toHaveText('In the Console')
  await expect(doThis('Which logging library')).toContainText('press the option you choose')
  await expect(doThis('Which logging library').getByTestId('do-this-ends')).toContainText('The factory takes "pino"')

  await open(page, 'The queue spec')
  await expect(doThis('The queue spec').getByTestId('do-this-machine')).toHaveText('In the Console')
  await expect(doThis('The queue spec')).toContainText('give a verdict')

  await open(page, 'Rotate the argo deploy key')
  await expect(doThis('Rotate the argo deploy key').getByTestId('do-this-machine')).toHaveText(
    'In the web portal it names',
  )
  await expect(doThis('Rotate the argo deploy key')).toContainText('do what the detail says')

  // an Errand with a command: the machine its words name, the command as the server wrote it
  await api(apiUrl, '/v1/errands/requests', {
    source: 'e2e-agent',
    text: 'Reseal the secrets cache on the MacBook for the do-this check',
    command: 'make secrets-seed',
    key: 'e2e-do-this',
    expires: 'never',
  })
  await open(page, 'Reseal the secrets cache on the MacBook for the do-this check')
  const mac = doThis('Reseal the secrets cache on the MacBook for the do-this check')
  await expect(mac.getByTestId('do-this-machine')).toHaveText('On the MacBook')
  await expect(mac.locator('code')).toHaveText('make secrets-seed')
  const copyMac = mac.getByRole('button', { name: 'Copy', exact: true })
  await copyMac.click()
  await expect(copyMac).toHaveAttribute('data-copied', '')
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe('make secrets-seed')

  // a quarantined signal: the command that promotes it, from the server's read
  const held = (await needs(apiUrl)).find((need) => need.kind === 'held_signal')
  if (!held?.doThis.command) throw new Error('a quarantined signal carries no command')
  await open(page, held.title)
  const signal = doThis(held.title)
  await expect(signal.getByTestId('do-this-machine')).toHaveText('In the Console')
  await expect(signal.locator('code')).toHaveText(held.doThis.command)
  const copySignal = signal.getByRole('button', { name: 'Copy', exact: true })
  await copySignal.click()
  await expect(copySignal).toHaveAttribute('data-copied', '')
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(held.doThis.command)

  // the request this test added is closed, so the other tests see the seed's list
  await page.goto('/needs-you?mode=desk')
  const requested = page.locator('article').filter({ hasText: 'for the do-this check' })
  await requested.getByRole('button', { name: 'Not needed' }).click()
  await expect(requested).toHaveCount(0)
})

test('an answer from the Console reaches the lead as its next turn', async ({ page, apiUrl }) => {
  const need = await needNamed(apiUrl, 'How long should argo keep audit rows')
  const before = await api<{ issueId: string; status: string }>(apiUrl, `/v1/decisions/${need.id}`)
  expect(before.status).toBe('open')

  await open(page, 'How long should argo keep audit rows')
  await card(page, 'How long should argo keep audit rows')
    .getByRole('button', { name: 'Choose this: 90 days', exact: true })
    .click()
  await expect(page.getByRole('status').filter({ hasText: 'Sent to the lead' })).toBeVisible()
  await expect(row(page, 'How long should argo keep audit rows')).toHaveCount(0)

  const after = await api<{ status: string; answer: string; settledBy: string }>(apiUrl, `/v1/decisions/${need.id}`)
  expect(after).toMatchObject({ status: 'answered', answer: '90 days', settledBy: 'owner' })
  expect(await api<{ state: string }>(apiUrl, `/v1/issues/${before.issueId}`)).toMatchObject({ state: 'working' })

  // the leads' loop delivers the note: the answer is typed into the lead's own terminal, once
  await api(apiUrl, '/v1/loops/leads/run', {})
  await api(apiUrl, '/v1/loops/leads/run', {})
  const state = readState(statePathOf(join(requireBin(), 'calls.jsonl')))
  const lead = Object.values(state.terminals).find(
    (terminal) => terminal.labels['factory.key'] === sessionOf(before.issueId),
  )
  const heard = (lead?.sent ?? []).filter((text) => text.includes('90 days'))
  expect(heard).toHaveLength(1)
})

function requireBin(): string {
  const bin = process.env.E2E_WORLD_BIN
  if (!bin) throw new Error('E2E_WORLD_BIN is not set: the global setup starts the world')
  return bin
}

test('every card title is a link to its deep link, and following it opens the card in place', async ({
  page,
  apiUrl,
}) => {
  const all = await needs(apiUrl)
  await page.goto('/needs-you')
  for (const need of all) {
    await expect(page.getByRole('link', { name: need.title, exact: true }), need.id).toHaveAttribute(
      'href',
      `/needs-you?item=${need.id}`,
    )
  }
  const first = all[0]
  if (!first) throw new Error('nothing waits')
  await page.getByRole('link', { name: first.title, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/needs-you\\?item=${first.id}$`))
  await expect(titleOf(page, first.title)).toHaveAttribute('aria-current', 'page')
  // open, the same link is the page without the item: a click closes the card
  await expect(titleOf(page, first.title)).toHaveAttribute('href', '/needs-you')
  await titleOf(page, first.title).click()
  await expect(page).toHaveURL(/\/needs-you$/)
  await expect(titleOf(page, first.title)).not.toHaveAttribute('aria-current', 'page')
})

test('the kind headings carry an InfoHint with the generated text', async ({ page }) => {
  await page.goto('/needs-you')
  const kinds = {
    review: 'Reviews',
    decision: 'Decisions',
    errand: 'Errands',
    held_signal: 'Quarantined signals',
  } as const
  const words = { review: 'review', decision: 'decision', errand: 'errand', held_signal: 'quarantined signal' } as const
  for (const kind of Object.keys(kinds) as (keyof typeof kinds)[]) {
    const group = page.getByRole('main').getByRole('region', { name: kinds[kind], exact: true })
    await expectHint(group, words[kind], kinds[kind])
  }
})

test('with nothing selected the list spans the page, and a selection puts the answer beside it', async ({ page }) => {
  await page.goto('/needs-you?kind=decision')
  // the pane, not its content: the pane's scroller keeps room for a scrollbar where the platform draws one (Linux)
  const pane = page.locator('[data-slot="split-page-list"]')
  const widthOf = async (target: Locator) => Math.round((await target.boundingBox())?.width ?? -1)
  await expect(page.getByTestId('needs-list')).toBeVisible()
  // the row that holds the view switch is as wide as the page
  const modes = page.locator('[data-slot="view-tabs"]').locator('..')
  await expect.poll(async () => (await widthOf(modes)) - (await widthOf(pane))).toBe(0)
  const full = await widthOf(modes)
  await page.getByTestId('needs-list').locator('[data-keynav]').first().click()
  await expect(page.getByTestId('need-detail')).toBeVisible()
  expect(await widthOf(pane)).toBeLessThan(full / 2)
})

for (const [width, height] of [
  [1800, 1200],
  [1280, 800],
  [900, 1200],
  [390, 844],
] as const) {
  test(`the inbox opens one answer at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/needs-you?kind=decision')
    const first = page.getByTestId('needs-list').locator('[data-keynav]').first()
    await expect(first).toBeVisible()
    // the title has the card's width to itself (16 px padding a side); the project is on the meta line under it
    const card = page.getByTestId('needs-list').locator('article').first()
    const widthOf = async (target: Locator) => Math.round((await target.boundingBox())?.width ?? -1)
    await expect
      .poll(async () => (await widthOf(card)) - (await widthOf(card.getByRole('heading'))))
      .toBeLessThanOrEqual(34)
    if (width === 1800) {
      await first.focus()
      await page.keyboard.press('j')
      await expect(page.getByTestId('needs-list').locator('[data-keynav]').nth(1)).toBeFocused()
      await page.keyboard.press('k')
      await expect(first).toBeFocused()
    }
    await first.click()
    const detail = page.getByTestId('need-detail')
    await expect(detail).toBeVisible()
    await expect(detail).toHaveCount(1)
    if (width === 390) {
      const sheet = page.getByRole('dialog')
      await expect(sheet.getByTestId('need-detail')).toBeVisible()
      await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    } else {
      if (width >= 1280) await expect(first).toBeVisible()
      await page.goBack()
    }
    await expect(detail).toHaveCount(0)
    await expect(page).toHaveURL(/needs-you\?kind=decision$/)
    await expect(first).toBeVisible()
  })
}

test('a stale card carries an InfoHint beside its Stale lozenge', async ({ page, apiUrl }) => {
  const first = (await needs(apiUrl))[0]
  if (!first) throw new Error('nothing waits')
  // the seed holds nothing older than a day: the answer is read through, with this one item marked stale
  await page.route('**/v1/needs*', async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { items: (Need & { stale: boolean })[] }
    for (const item of body.items) item.stale = item.id === first.id
    await route.fulfill({ response, json: body })
  })
  await page.goto('/needs-you')
  const stale = row(page, first.title)
  await expect(stale.getByText('Stale', { exact: true })).toBeVisible()
  await expectHint(stale, 'stale')
})

test('a deep link opens the item expanded and focused; the ntfy link lands on the same; a settled one says so', async ({
  page,
  apiUrl,
}) => {
  const errand = await needNamed(apiUrl, 'Rotate the argo deploy key')
  const expanded = () => titleOf(page, 'Rotate the argo deploy key')

  await page.goto(`/needs-you?item=${errand.id}`)
  await expect(expanded()).toHaveAttribute('aria-current', 'page')
  await expect(expanded()).toBeFocused()
  await expect(card(page, 'Rotate the argo deploy key').getByText(/Settings > Keys > Rotate/)).toBeVisible()

  await page.goto(`/checkpoints/${errand.id}`)
  await expect(page).toHaveURL(new RegExp(`/needs-you\\?item=${errand.id}$`))
  await expect(expanded()).toHaveAttribute('aria-current', 'page')

  await page.goto('/needs-you?item=errand_gone')
  await expect(page.getByText('That one is already answered.')).toBeVisible()
  await page.getByRole('link', { name: 'Back to the list' }).click()
  await expect(page).toHaveURL(/\/needs-you$/)
  await expect(page.getByText('That one is already answered.')).toHaveCount(0)
})

test('a quarantined signal dismissed with a reason leaves Needs you and stays on record', async ({ page, apiUrl }) => {
  // its own signal, so the held ones the other tests settle are left alone
  await holdSignal(apiUrl, 'The footer link is dead', 'dismissal')
  const held = await needNamed(apiUrl, 'The footer link is dead')
  await open(page, held.title)
  const signal = card(page, held.title)
  await expect(signal.getByRole('button', { name: 'Dismiss' })).toBeDisabled()
  await signal.getByLabel('Reason').fill('Not a real complaint')
  await signal.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Dismissed' })).toBeVisible()
  expect((await needs(apiUrl)).map((need) => need.id)).not.toContain(held.id)
  const { signals } = await api<{
    signals: { id: string; dismissedReason: string | null; dismissedBy: string | null }[]
  }>(apiUrl, '/v1/signals?state=dismissed')
  expect(signals.find((s) => s.id === held.id)).toMatchObject({
    dismissedReason: 'Not a real complaint',
    dismissedBy: 'owner',
  })
})

test('a quarantined signal with a markdown fence shows no fence', async ({ page, apiUrl }) => {
  await api(apiUrl, '/signals', {
    from: 'feedback:fencedapp',
    title: 'The export crashes',
    text: 'It said:\n```ts\nthrow new Error("boom")\n```\nafter I clicked.',
  })
  const held = await needNamed(apiUrl, 'The export crashes')
  await open(page, held.title)
  const signal = card(page, held.title)
  await expect(signal.getByText('throw new Error("boom")')).toBeVisible()
  expect(await signal.innerText()).not.toContain('```')
  await signal.getByLabel('Reason').fill('Test signal')
  await signal.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Dismissed' })).toBeVisible()
})

test('an Errand done, a quarantined signal promoted and a verdict each move the API state', async ({
  page,
  apiUrl,
}) => {
  // Errand
  const errand = await needNamed(apiUrl, 'Plug in the test phone')
  await open(page, 'Plug in the test phone')
  await card(page, 'Plug in the test phone').getByLabel('Note').fill('Done, it passed')
  await card(page, 'Plug in the test phone').getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Sent to the lead' })).toBeVisible()
  const { errands } = await api<{ errands: { id: string; doneAt: string | null; doneNote: string | null }[] }>(
    apiUrl,
    '/v1/errands',
  )
  expect(errands.find((e) => e.id === errand.id)).toMatchObject({ doneNote: 'Done, it passed' })
  expect(errands.find((e) => e.id === errand.id)?.doneAt).not.toBeNull()

  // Quarantined signal (app feedback names no repo: the owner does)
  const held = (await needs(apiUrl)).find((need) => need.kind === 'held_signal')
  if (!held) throw new Error('no quarantined signal is left')
  await open(page, held.title)
  const signal = card(page, held.title)
  if (held.repo === null) {
    await expect(signal.getByRole('button', { name: 'Promote' })).toBeDisabled()
    await signal.getByLabel('Repo').fill('argo')
  }
  await signal.getByRole('button', { name: 'Promote' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Promoted' })).toBeVisible()
  const { signals } = await api<{ signals: { id: string; state: string }[] }>(apiUrl, '/v1/signals?state=promoted')
  expect(signals.map((s) => s.id)).toContain(held.id)

  // Verdict
  const review = await needNamed(apiUrl, 'The cache spec')
  await open(page, 'The cache spec')
  const spec = card(page, 'The cache spec')
  await expect(spec.getByText('We cache reads for ten seconds.')).toBeVisible()
  await expect(spec.getByRole('link', { name: 'Open the full page' })).toBeVisible()
  expect(await spec.innerText()).not.toContain('<!doctype')
  await expect(spec.getByRole('button', { name: 'With notes' })).toHaveCount(0)
  await expect(spec.getByRole('button', { name: 'Looks good' })).toBeEnabled()
  await expect(spec.getByRole('button', { name: 'Changes' })).toBeDisabled()
  await spec.getByLabel('Note for the verdict').fill('Fine as it is')
  await expect(spec.getByRole('button', { name: 'Changes' })).toBeEnabled()
  await spec.getByRole('button', { name: 'Looks good' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Sent to the lead' })).toBeVisible()
  const detail = await api<{ verdicts: { verdict: string; note: string | null }[] }>(
    apiUrl,
    `/v1/artifacts/${review.id}`,
  )
  expect(detail.verdicts).toMatchObject([{ verdict: 'looks_good', note: 'Fine as it is' }])
})

test('a comment on a review is kept and shown, and the review stays on the list', async ({ page, apiUrl }) => {
  const review = await needNamed(apiUrl, 'The queue spec')
  await open(page, 'The queue spec')
  const spec = card(page, 'The queue spec')
  const add = spec.getByRole('button', { name: 'Add comment' })
  await expect(add).toBeDisabled()
  await spec.getByRole('textbox', { name: 'Passage' }).fill('One advisory lock guards the pass')
  await spec.getByLabel('Comment', { exact: true }).fill('Name the lock.')
  await add.click()
  await expect(spec.getByText('Comment saved')).toBeVisible()
  await expect(spec.getByText('Name the lock.')).toBeVisible()
  const detail = await api<{ annotations: { comment: string; author: string }[] }>(apiUrl, `/v1/artifacts/${review.id}`)
  expect(detail.annotations).toMatchObject([{ comment: 'Name the lock.', author: 'owner' }])
  await expect(card(page, 'The queue spec')).toHaveCount(1)
})

test.describe('answered elsewhere first', () => {
  // The Console's worker claims the page a moment after load, and a request of a controlled page goes through the worker,
  // where `page.route` never sees it: the Console's own answer then won the race and this test failed on master (Issue 2766).
  test.use({ serviceWorkers: 'block' })

  test('an answer someone else gave first says so and the card leaves', async ({ page, apiUrl }) => {
    const decision = await needNamed(apiUrl, 'Which cache store')
    await open(page, 'Which cache store')
    // answered elsewhere just before the Console's own answer arrives (the CLI, the lead's other channel)
    await page.route(`**/v1/decisions/${decision.id}/answer`, async (route) => {
      await api(apiUrl, `/v1/decisions/${decision.id}/answer`, { answer: 'redis' })
      await route.continue()
    })
    await card(page, 'Which cache store').getByRole('button', { name: 'Choose this: memory', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Already answered elsewhere' })).toBeVisible()
    await expect(row(page, 'Which cache store')).toHaveCount(0)
    expect(await api<{ answer: string }>(apiUrl, `/v1/decisions/${decision.id}`)).toMatchObject({ answer: 'redis' })
  })
})

test('the page holds only what waits on him: no band, no load line, and a selection survives a reload', async ({
  page,
  apiUrl,
}) => {
  const scope = { project: 'chat', state: 'drain' }
  await api(apiUrl, '/queue', scope, 'PUT')
  try {
    await page.goto('/needs-you')
    await expect(page.getByTestId('needs-list')).toBeVisible()
    for (const gone of ['Since you were here', /acts per 100/, /Errands per day/]) {
      await expect(page.getByText(gone)).toHaveCount(0)
    }
    await titleOf(page, 'Which logging library').click()
    await expect(page).toHaveURL(/item=/)
    await expect(page.getByTestId('need-detail')).toBeVisible()
    await page.reload()
    await expect(titleOf(page, 'Which logging library')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('need-detail')).toBeVisible()
  } finally {
    await api(apiUrl, '/queue', { ...scope, state: 'run' }, 'PUT')
  }
})

/**
 * Fires a focus and waits until a request made after it has been seen: the requests of the page are seen in the order they
 * were made, so a mark the focus caused is in the list by then.
 */
async function focusAndFlush(page: Page): Promise<void> {
  const flushed = page.waitForRequest((request) => new URL(request.url()).pathname === '/focus-flush')
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    void fetch('/focus-flush').catch(() => undefined)
  })
  await flushed
}

test('the visit is marked only by his input: a focus alone posts nothing, a click then a focus posts once', async ({
  page,
}) => {
  const url = process.env.E2E_DATABASE_URL
  if (!url) throw new Error('E2E_DATABASE_URL is not set: the global setup starts the database')
  const sql = new SQL(url, { max: 1 })
  try {
    // a visit seen a moment ago, so a mark here is inside it and starts no return (no desk pass for the other tests)
    await sql`INSERT INTO factory.console_visit (id, seen_at, since_at) VALUES (true, now(), now() - interval '1 hour')
      ON CONFLICT (id) DO UPDATE SET seen_at = EXCLUDED.seen_at, since_at = EXCLUDED.since_at`
    const marks: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/since/visit')
        marks.push(request.url())
    })
    await page.goto('/needs-you')
    await expect(page.getByTestId('needs-list')).toBeVisible()
    await focusAndFlush(page)
    expect(marks).toHaveLength(0)
    await page.locator('body').click({ position: { x: 1, y: 1 } })
    await expect.poll(() => marks.length).toBe(1)
    await focusAndFlush(page)
    expect(marks).toHaveLength(1)
  } finally {
    await sql.close()
  }
})

test.describe('opened on the server itself, past no proxy', () => {
  test.use({ extraHTTPHeaders: {} })

  test('a click posts no visit mark: the write would get no token', async ({ page }) => {
    const marks: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/since/visit')
        marks.push(request.url())
    })
    await page.goto('/needs-you')
    await expect(page.getByTestId('needs-list')).toBeVisible()
    await page.locator('body').click({ position: { x: 1, y: 1 } })
    await focusAndFlush(page)
    expect(marks).toHaveLength(0)
  })
})

test('a deep link opens its item even where a filter hides its kind', async ({ page, apiUrl }) => {
  const need = await needNamed(apiUrl, 'Which logging library')
  await page.goto(`/needs-you?kind=review&item=${need.id}`)
  await expect(page.getByTestId('need-detail')).toBeVisible()
  await expect(card(page, 'Which logging library')).toBeVisible()
})

test('his list comes first, intake after it with its own count', async ({ page, apiUrl }) => {
  const { counts } = await api<{ counts: { yours: number; intake: number } }>(apiUrl, '/v1/needs')
  await page.goto('/needs-you')
  await expect(page.getByRole('tab', { name: `Yours (${counts.yours})` })).toBeVisible()
  await expect(page.getByText(`Intake ${counts.intake}`, { exact: true })).toBeVisible()
})

test.describe('nothing waits', () => {
  test.use({ serviceWorkers: 'block' })

  // `page.route` stands in for an empty server: the shared world holds the other tests' items, and this is the screen's
  // reading of a valid empty NeedsModel.
  test('the empty state shows', async ({ page }) => {
    await page.route('**/v1/needs', (route) =>
      route.fulfill({
        json: {
          at: new Date().toISOString(),
          items: [],
          counts: {
            decision: 0,
            review: 0,
            comment: 0,
            gate: 0,
            errand: 0,
            held_signal: 0,
            long_wait: 0,
            yours: 0,
            intake: 0,
          },
          load: {
            days: 7,
            ownerActs: { per100: null, acts: 0, shipped: 0, neededHim: null },
            errandsReached: { perDay: 0, errands: 0 },
          },
          setByYou: [],
          next: [],
        },
      }),
    )
    await page.goto('/needs-you')
    await expect(page.getByText('Nothing waits on you')).toBeVisible()
    await expect(page.locator('article')).toHaveCount(0)
  })
})

test('a comment ask opens as the full page, which is the read mark that ends it', async ({ page, apiUrl }) => {
  const title = 'Look review: comment if you disagree'
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'ember',
    title,
    content: '# Look\n\nThe defaults.',
    commentsWithin: 24,
  })
  await open(page, title)
  await page.getByRole('link', { name: 'Open the full page' }).click()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${artifact.id}`))
  await expect.poll(async () => (await needs(apiUrl)).map((need) => need.id)).not.toContain(artifact.id)
})

test('a write the allow-list refuses stays refused through the listener, and a cross-site answer too', async ({
  playwright,
  consoleUrl,
}) => {
  const owner = await playwright.request.newContext({ baseURL: consoleUrl })
  for (const path of ['/v1/issues', '/v1/issues/issue_1/cancel', '/v1/issues/issue_1/ask']) {
    expect((await owner.post(path, { data: {} })).status(), path).toBe(405)
  }
  const cross = await owner.post('/v1/decisions/decision_x/answer', {
    data: { answer: 'x' },
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  })
  expect(cross.status()).toBe(403)
  await owner.dispose()
})

test('an Errand is answered from its card: the answer is stored, the step is not done', async ({ page, apiUrl }) => {
  const title = 'Say which topic the alerts go to'
  const asked = await api<{ errand: { id: string } }>(apiUrl, '/v1/errands/requests', {
    source: 'e2e-agent',
    text: title,
    where: 'iphone',
    need: 'hands',
    expires: 'never',
  })
  await open(page, title)
  const errand = card(page, title)
  const answer = errand.getByRole('button', { name: 'Answer' })
  await expect(answer).toBeDisabled()
  await errand.getByLabel('Note').fill('The ops topic')
  await answer.click()
  await expect(page.getByRole('status').filter({ hasText: 'Answered' })).toBeVisible()
  const { errands } = await api<{
    errands: { id: string; closedKind: string | null; answered?: boolean; doneNote: string | null }[]
  }>(apiUrl, '/v1/errands')
  expect(errands.find((e) => e.id === asked.errand.id)).toMatchObject({
    closedKind: 'not_needed',
    answered: true,
    doneNote: 'The ops topic',
  })
})

test("Enter in an Errand's Note settles nothing", async ({ page, apiUrl }) => {
  const errand = (await needs(apiUrl)).find((need) => need.kind === 'errand')
  if (!errand) throw new Error('no Errand waits')
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/v1/errands/')) writes.push(request.url())
  })
  await open(page, errand.title)
  const note = page.getByRole('textbox', { name: 'Note', exact: true })
  await note.fill('This is not mine to do, because')
  await note.press('Enter')
  // a write would have left with the key press: give it the time a request takes to show
  await page.waitForTimeout(500)
  expect(writes).toEqual([])
  await expect(note).toHaveValue('This is not mine to do, because')
})

test.describe('a card left open over a new revision', () => {
  // the worker's requests are out of page.route's reach (see "answered elsewhere first")
  test.use({ serviceWorkers: 'block' })

  test('a verdict on an old revision is refused with the reason, and a comment keeps the revision read', async ({
    page,
    apiUrl,
  }) => {
    const review = await needNamed(apiUrl, 'The queue spec')
    await open(page, review.title)
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeVisible()
    // the list is not read again: a sent-back Spec leaves it until its lead's next pass, and the card would close first
    await page.route('**/v1/needs*', () => {})
    // meanwhile, elsewhere: the Spec is sent back and its lead revises it
    await api(apiUrl, `/v1/artifacts/${review.id}/verdict`, { verdict: 'changes', note: 'Say why.', revision: 1 })
    await api(apiUrl, `/v1/artifacts/${review.id}/revisions`, {
      attempt: 1,
      content: '## Build\n\nRevised while the card was open.\n\n## Decided\n\nPostgres: one store.',
    })

    // the stream has brought the new revision: the card still shows the one it opened on
    await page.waitForTimeout(2_000)
    await expect(page.getByText('Revised while the card was open.')).toHaveCount(0)

    await page.getByRole('textbox', { name: 'Passage' }).fill('We keep the queue')
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Read on the first revision.')
    await page.getByRole('button', { name: 'Add comment' }).click()
    await expect(page.getByText('Comment saved')).toBeVisible()
    await page.getByRole('button', { name: 'Looks good', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'is not the latest' })).toBeVisible()
    await expect(page.getByText('Revised while the card was open.').first()).toBeVisible()

    type Note = { comment: string; revision: number }
    const detail = await api<{ annotations: Note[]; unanchored: Note[]; verdicts: { revision: number }[] }>(
      apiUrl,
      `/v1/artifacts/${review.id}`,
    )
    expect(detail.verdicts.map((given) => given.revision)).toEqual([1])
    expect(
      [...detail.annotations, ...detail.unanchored].find((note) => note.comment === 'Read on the first revision.'),
    ).toMatchObject({ revision: 1 })
  })

  test('a card reopened in the same tab pins the revision its fresh read settles on, not the one kept from its first visit', async ({
    page,
    apiUrl,
  }) => {
    const spec = await needNamed(apiUrl, 'The retry spec')
    await open(page, spec.title)
    await expect(card(page, spec.title).getByText('We retry a failed pass three times.')).toBeVisible()
    // close the card: the list read before holds the row, and no list is read again
    await titleOf(page, spec.title).click()
    await expect(titleOf(page, spec.title)).not.toHaveAttribute('aria-current', 'page')
    await page.route('**/v1/needs*', () => {})
    await api(apiUrl, `/v1/artifacts/${spec.id}/verdict`, { verdict: 'changes', note: 'Say why.', revision: 1 })
    await api(apiUrl, `/v1/artifacts/${spec.id}/revisions`, {
      attempt: 1,
      content: '# Retry\n\n## Build\n\nWe retry a failed pass five times.\n\n## Decided\n\nBackoff is fixed.',
    })

    // the read of the latest revision is slow: the card reopens on the copy kept from its first visit, and must not pin it
    const latestPath = `/v1/artifacts/${spec.id}`
    await page.route(
      (url) => url.pathname === latestPath && url.search === '',
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 3_000))
        await route.continue()
      },
    )
    await titleOf(page, spec.title).click()
    await expect(titleOf(page, spec.title)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('button', { name: 'Looks good', exact: true })).toBeDisabled()

    await expect(card(page, spec.title).getByText('We retry a failed pass five times.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Looks good', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Looks good', exact: true }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'is not the latest' })).toHaveCount(0)

    await expect
      .poll(async () =>
        (await api<{ verdicts: { revision: number }[] }>(apiUrl, `/v1/artifacts/${spec.id}`)).verdicts.map(
          (given) => given.revision,
        ),
      )
      .toEqual([1, 2])
  })
})

test('the view switch writes ?mode=desk and Back returns to the other view', async ({ page }) => {
  await page.goto('/needs-you')
  await page.getByRole('tab', { name: /^Back at desk/ }).click()
  await expect(page).toHaveURL(/\/needs-you\?mode=desk$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/needs-you$/)
  await expect(page.getByRole('tab', { name: /^Yours/ })).toHaveAttribute('aria-selected', 'true')
})

test('Back at desk groups the Errands by where the hands must be, copies a command and closes each way', async ({
  page,
  apiUrl,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  type Requested = { errand: { id: string } }
  const mac = await api<Requested>(apiUrl, '/v1/errands/requests', {
    source: 'e2e-agent',
    text: 'Reseal the secrets cache on the MacBook',
    command: 'make secrets-seed',
    key: 'e2e-reseal',
    expires: 'never',
  })
  const phone = await api<Requested>(apiUrl, '/v1/errands/requests', {
    source: 'e2e-agent',
    text: 'Add the ntfy topics to the iPhone',
    where: 'iphone',
    expires: 'never',
  })

  const { counts: deskCounts } = await api<{ counts: { yours: number } }>(apiUrl, '/v1/needs')
  await page.goto('/needs-you?mode=desk')
  await expect(page).toHaveTitle(
    deskCounts.yours > 0 ? `(${deskCounts.yours}) Back at desk · Factory` : 'Back at desk · Factory',
  )
  const macGroup = page.getByRole('heading', { name: /^On the MacBook/ })
  const phoneGroup = page.getByRole('heading', { name: /^On the iPhone/ })
  await expect(macGroup).toBeVisible()
  await expect(phoneGroup).toBeVisible()
  // the MacBook comes before the iPhone
  const macBox = await macGroup.boundingBox()
  const phoneBox = await phoneGroup.boundingBox()
  expect(macBox && phoneBox && macBox.y < phoneBox.y).toBe(true)

  const macCard = page.locator('article').filter({ hasText: 'Reseal the secrets cache' })
  await expect(macCard.locator('code')).toHaveText('make secrets-seed')
  const copy = macCard.getByRole('button', { name: 'Copy', exact: true })
  await copy.click()
  await expect(copy).toHaveAttribute('data-copied', '')
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe('make secrets-seed')

  // not needed closes the request as the owner's word, done as his hands
  const phoneCard = page.locator('article').filter({ hasText: 'Add the ntfy topics' })
  await phoneCard.getByRole('button', { name: 'Not needed' }).click()
  await expect(phoneCard).toHaveCount(0)
  await macCard.getByRole('button', { name: 'Done' }).click()
  await expect(macCard).toHaveCount(0)

  const { errands } = await api<{ errands: { id: string; closedKind: string | null; closedBy: string | null }[] }>(
    apiUrl,
    '/v1/errands',
  )
  expect(errands.find((e) => e.id === phone.errand.id)).toMatchObject({ closedKind: 'not_needed', closedBy: 'owner' })
  expect(errands.find((e) => e.id === mac.errand.id)).toMatchObject({ closedKind: 'done', closedBy: 'owner' })

  // the list view's tab title is the page's name with the shell's brand, and the open count ahead of it when there is one
  const { counts } = await api<{ counts: { yours: number } }>(apiUrl, '/v1/needs')
  await page.goto('/needs-you')
  await expect(page).toHaveTitle(counts.yours > 0 ? `(${counts.yours}) Needs you · Factory` : 'Needs you · Factory')
})
