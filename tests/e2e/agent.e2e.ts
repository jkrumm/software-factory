import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, suiteNow, test } from './fixtures.ts'
import type { SeededHistory } from './seed-history.ts'

/**
 * A change's agent against the real server: the lead of the history's working Issue, whose live file this test
 * appends to as its hooks would. Its address leads to its change. Waiting, silent and ended are the server's own answers, changed on the way to the page:
 * the world is shared with later files, which read that Issue as working.
 */
const working = () => (JSON.parse(process.env.E2E_HISTORY ?? '{}') as SeededHistory).working.replace('issue_', '')
const session = () => `lead-${working()}-1`

let message = 0
/** Appends what a lead's hooks would, stamped now. */
async function hear(...events: Record<string, unknown>[]): Promise<void> {
  const dir = join(process.env.E2E_WORLD_BIN ?? '', 'home', '.local', 'share', 'factory', 'live')
  await mkdir(dir, { recursive: true })
  const at = Math.floor(Date.now() / 1000)
  const lines = events.flatMap((event) => [event, { hook_event_name: 'FactoryAt', at }])
  await appendFile(join(dir, `${session()}.jsonl`), lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
}
const says = (text: string) => ({
  hook_event_name: 'MessageDisplay',
  message_id: `e2e-${Date.now()}-${++message}`,
  delta: text,
  index: 0,
  final: true,
})
const edits = (file: string) => {
  const call = `call-${++message}`
  const input = { tool_use_id: call, tool_name: 'Edit', tool_input: { file_path: file } }
  return [
    { hook_event_name: 'PreToolUse', ...input },
    { hook_event_name: 'PostToolUse', ...input },
  ]
}

const now = (page: Page) => page.getByRole('region', { name: 'Now', exact: true })
const story = (page: Page) => page.getByRole('list', { name: 'Sentences and steps' })
const view = (page: Page, name: 'Says' | 'Files' | 'Screen') =>
  page.getByRole('group', { name: 'What of its agent' }).getByRole('button', { name })

test('a sentence appears without a reload, the step names open, and the reader keeps their place', async ({ page }) => {
  await hear(says('The row is read.'), ...edits('src/first.ts'), ...edits('src/second.ts'), says('Both files changed.'))
  await page.goto(`/agents/${session()}`)
  await expect(story(page).getByText('Both files changed.')).toBeVisible()
  await expect(now(page)).toBeVisible()

  await hear(says('Running the checks next.'))
  await expect(story(page).getByText('Running the checks next.')).toBeVisible()

  await expect(story(page).getByText(/2 edits in 2 files/)).toBeVisible()
  await page.getByRole('button', { name: 'Step names' }).click()
  await expect(story(page).getByText('src/second.ts')).toBeVisible()

  await hear(...Array.from({ length: 40 }, (_, i) => says(`Step number ${i} of the long run.`)))
  await expect(story(page).getByText('Step number 39 of the long run.')).toBeAttached()
  const old = story(page).getByText('The row is read.')
  await old.scrollIntoViewIfNeeded()
  const before = (await old.boundingBox())?.y
  await hear(says('A newer line arrives above.'))
  await expect(story(page).getByText('A newer line arrives above.')).toBeAttached()
  await expect.poll(async () => Math.abs(((await old.boundingBox())?.y ?? 0) - (before ?? 0))).toBeLessThan(2)
})

test('he writes, stops it and lets it go on without a reload', async ({ page }) => {
  await page.goto(`/agents/${session()}`)
  const box = page.getByRole('textbox', { name: 'Write to its agent' })
  const message = page.getByRole('status', { name: 'Your message' })
  await box.fill('Mind the export time zone.')
  await box.press('Enter')
  await expect(message).toContainText('Mind the export time zone.')
  await expect(message).toContainText(/goes in within a minute|typed \d{1,2}:\d\d/)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(now(page)).toContainText('On hold until you let it go on')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Go on' }).click()
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await expect(message).toContainText('Go on.')
})

test('the changes of its tree are read when asked for', async ({ page }) => {
  await page.goto(`/agents/${session()}`)
  await view(page, 'Files').click()
  const changes = page.getByRole('region', { name: 'Changes so far' })
  await expect(changes.getByRole('button', { name: 'Again' })).toBeVisible()
  await expect(changes.locator('[data-skeleton]')).toHaveCount(0)
})

test('the screen is one click away, with its time and Again', async ({ page }) => {
  await page.goto(`/agents/${session()}`)
  await view(page, 'Screen').click()
  await expect(page.getByText(/^As it stood at \d{1,2}:\d\d$/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Again' })).toBeVisible()
})

test('a hidden tab asks nothing for five seconds', async ({ page }) => {
  await page.goto(`/agents/${session()}`)
  await expect(now(page)).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(1_500)
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await page.waitForTimeout(5_000)
  // the page's own reads
  expect(asked.filter((path) => /^\/v1\/(sessions|threads|issues\/\d)/.test(path))).toEqual([])
})

const change = async (page: Page, path: RegExp, edit: (body: Record<string, never>) => unknown) =>
  page.route(path, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: edit((await response.json()) as Record<string, never>) })
  })

test('asleep says until what, and that it wakes by itself', async ({ page }) => {
  // the factory ends the process of a lead that waits: its session reads dead, and it is still asleep
  await change(page, /\/v1\/issues\/\d+$/, (body) => ({
    ...body,
    state: 'waiting',
    reason: 'dependency',
    sessions: (body as unknown as { sessions: object[] }).sessions.map((one) => ({ ...one, state: 'dead' })),
  }))
  await page.goto(`/agents/${session()}`)
  await expect(now(page)).toContainText('Asleep until what it waits on is done. It wakes by itself')
})

test('the agent of a resting chat is asleep, whatever it last did', async ({ page }) => {
  const at = new Date(suiteNow() - 20 * 60_000).toISOString()
  await page.route(/\/v1\/threads\/1$/, (route) =>
    route.fulfill({
      json: {
        thread: 1,
        title: 'What did the deploy leave?',
        product: null,
        products: [],
        newProduct: null,
        madeAt: at,
        endedAt: null,
        standing: false,
        messages: [],
        plans: [],
        own: [],
        renewals: [],
        work: [],
        workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
        rhythm: null,
        agent: {
          session: 'thread-1',
          state: 'resting',
          since: at,
          background: false,
          seat: { tier: 'opus', effort: 'medium', name: 'Opus, medium' },
        },
        seat: {
          now: { tier: 'opus', effort: 'medium', name: 'Opus, medium' },
          next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true },
          switch: null,
        },
        more: false,
        pinned: false,
      },
    }),
  )
  await page.route(/\/v1\/sessions\/thread-1\/story/, (route) =>
    route.fulfill({
      json: {
        session: 'thread-1',
        entries: [],
        more: false,
        present: null,
        lastSentence: null,
        helpers: [],
        heardAt: at,
      },
    }),
  )
  await page.goto('/agents/thread-1')
  await expect(now(page)).toContainText('Asleep until it is written to. It wakes by itself')
})

test('a silent agent says when it was last heard', async ({ page }) => {
  // the pushed story would write the real one over the changed read
  await page.route(/\/story\/stream/, (route) => route.abort())
  await change(page, /\/v1\/issues\/\d+\/spans$/, (body) => ({ ...body, station: null }))
  await change(page, /\/story(\?|$)/, (body) => ({
    ...body,
    present: null,
    heardAt: new Date(suiteNow() - 20 * 60_000).toISOString(),
  }))
  await page.goto(`/agents/${session()}`)
  await expect(now(page)).toContainText(/Last heard at \d{1,2}:\d\d/)
})

test('an ended agent: its closing sentence, its files and the story in order, under How it was built', async ({
  page,
}) => {
  await hear(says('Shipped and live; that closes it.'))
  // the server reads the file at most once a second: wait for the line before the agent is shown as ended
  await page.goto(`/agents/${session()}`)
  await expect(story(page).getByText('Shipped and live')).toBeVisible()
  await change(page, /\/v1\/issues\/\d+$/, (body) => ({ ...body, state: 'closed' }))
  await page.goto(`/agents/${session()}`)
  await expect(page.locator('[data-closing]')).toHaveText('Shipped and live; that closes it.')
  await expect(view(page, 'Files')).toBeVisible()
  await expect(view(page, 'Screen')).toHaveCount(0)
  await expect(now(page)).toHaveCount(0)
  await expect(story(page).locator('[data-line="sentence"]').last()).toContainText('Shipped and live')
})

test("an agent's address is its change's page", async ({ page }) => {
  await page.goto(`/agents/${session()}`)
  await expect(page).toHaveURL(new RegExp(`/issues/${working()}\\?agent=${session()}$`))
  await expect(page.getByRole('textbox', { name: 'Write to its agent' })).toBeVisible()
})

test('a change shows its agents first: watched from its panel, and the words are on the first screen of a phone', async ({
  page,
}) => {
  await hear(says('Reading the export code.'))
  // the panel alone has the way to watch it: the change's page draws the agent itself
  await page.goto(`/?peek=issues/${working()}`)
  await page.getByRole('link', { name: 'Watch it' }).click()
  await expect(page).toHaveURL(new RegExp(`/issues/${working()}\\?agent=${session()}$`))
  await expect(story(page)).toBeInViewport()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/issues/${working()}`)
  await expect(page.getByRole('heading', { name: /^Its agent/ })).toBeInViewport()
  await expect(page.getByRole('link', { name: 'Watch it' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Write to its agent' })).toBeInViewport()
})

// the budget of docs/design/clear.md: a long story adds no control per line
test('a running change with a long story holds at most 20 controls', async ({ page }) => {
  await hear(...Array.from({ length: 8 }, (_, i) => [says(`Part ${i} is read.`), ...edits(`src/part-${i}.ts`)]).flat())
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/issues/${working()}`)
  await expect(story(page).getByText('Part 7 is read.')).toBeVisible()
  await expect(page.getByRole('button', { name: /earlier$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^How it was built/ })).toBeVisible()
  const controls = () =>
    page
      .locator(
        'main :is(a[href], button, input, textarea, select, summary, [role=button], [role=radio], [role=tab], [tabindex="0"])',
      )
      .filter({ visible: true })
      .count()
  await expect.poll(controls).toBeLessThanOrEqual(20)
})
