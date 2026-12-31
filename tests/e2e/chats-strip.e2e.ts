import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, builtIssue, dropPlans, holdPlan, makeChat, type SeededPlan } from './seed-thread.ts'

/** All chats with a long plan and a long question: the plan is one bar, the question gets the width of its column. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const LONG = 'strip-long'
const SHORT = 'strip-short'
const QUESTION =
  'May the export go ahead on Sunday at ten, with the new columns in place of the old ones, even while the weekly totals still count refunds as negative lines?'

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

/** `count` steps: the built ones first, then ones that can start, the rest waiting on the first of those. */
const steps = (count: number, built: readonly string[] = []): SeededPlan[] =>
  Array.from({ length: count }, (_, at) => ({
    key: `s${at}`,
    title: `Step ${at}`,
    ...(at < built.length ? { issue: built[at] } : {}),
    ...(at > built.length + 8 ? { needs: [`s${built.length}`] } : {}),
  }))

const chats = { long: 0, short: 0, asks: 0 }

test.beforeAll(async () => {
  await withSql(async (sql) => {
    // closed a month ago: no window of another suite counts them
    const then = new Date(Date.now() - 30 * 86_400_000)
    const built: string[] = []
    for (let i = 0; i < 11; i++) built.push(await builtIssue(sql, 8100 + i, `Built step ${i}`, then))
    chats.long = await makeChat(sql, 'Every screen of the phone', new Date())
    await holdPlan(sql, chats.long, {
      folder: LONG,
      name: 'Every screen',
      outcome: 'Every screen fits',
      steps: steps(131, built),
    })
    chats.short = await makeChat(sql, 'The export in columns', new Date())
    await holdPlan(sql, chats.short, { folder: SHORT, name: 'Columns', outcome: 'Columns stay', steps: steps(40) })
    chats.asks = await makeChat(sql, 'When the export switches', new Date())
    await addMessage(sql, chats.asks, {
      id: 'strip-question',
      kind: 'question',
      author: 'thread',
      text: QUESTION,
      at: new Date(),
      options: [{ answer: 'Sunday', means: 'Nobody exports then' }],
    })
  })
})
test.afterAll(async () => {
  await withSql(async (sql) => {
    await dropPlans(sql, [LONG, SHORT])
    await sql`UPDATE factory.threads SET ended_at = now(), end_why = 'done' WHERE thread IN ${sql(Object.values(chats))}`
  })
})

test('a plan of more than 40 changes is one bar, a shorter one keeps its squares', async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto('/chats')
  const row = (chat: number) => page.getByTestId('chat-list').locator(`[data-chat="${chat}"]`)
  const bar = row(chats.long).getByTestId('marks-bar')
  await expect(row(chats.long)).toContainText('11 of 131 shipped')
  await expect(row(chats.short).getByTestId('marks-bar')).toHaveCount(0)
  await expect(row(chats.short).locator('[data-slot="change-mark"]')).toHaveCount(40)
  const box = await bar.boundingBox()
  expect(box?.width).toBeLessThanOrEqual(640)
  const parts = bar.locator('[data-slot="change-mark"]')
  for (const part of await parts.all()) expect((await part.boundingBox())?.width).toBeGreaterThanOrEqual(3)
  await parts.first().hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText('11 changes, shipped')
  await parts.first().click({ button: 'right' })
  await expect(page.getByRole('menu')).toContainText('11 shipped')
  await page.keyboard.press('Escape')
  // the question stands whole on its one line
  const question = row(chats.asks).locator('[data-slot="row-list-detail"] > span').first()
  await expect(question).toHaveText(QUESTION)
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `tests/e2e/out/look/chats-1800-${scheme}.png`, animations: 'disabled' })
  }
})

test('on a phone no row is higher than 120 px and the question is read under its title', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/chats')
  const question = page.getByTestId('chat-list').locator(`[data-chat="${chats.asks}"]`).getByTestId('chat-question')
  await expect(question).toHaveText(QUESTION)
  expect((await question.boundingBox())?.height).toBeLessThanOrEqual(34)
  for (const row of await page.getByTestId('chat-list').locator('[data-slot="row-list-row"]').all())
    expect((await row.boundingBox())?.height).toBeLessThanOrEqual(120)
  await question.scrollIntoViewIfNeeded()
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.screenshot({ path: `tests/e2e/out/look/chats-390-${scheme}.png`, animations: 'disabled' })
  }
})
