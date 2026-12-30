import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { ROOMS } from '../../apps/console/src/lib/rooms.ts'
import { expect, test } from './fixtures.ts'
import { atWorkFixture, nowFixture, serveNow } from './now-fixture.ts'
import { dropPlans, holdPlan, makeChat } from './seed-thread.ts'

/** One change is one mark (`docs/design/clear.md`): its square on the belt, its cell in a bar and its row light together. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block', viewport: { width: 1800, height: 1200 } })

const ISSUE = 99903
const FOLDER = 'marks'
const TITLE = 'One change, one mark'

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

/** A chat with a landed plan and a filed Issue, the belt and the roadmap holding the same change. */
async function open(page: Page): Promise<void> {
  const thread = await withSql(async (sql) => {
    const chat = await makeChat(sql, TITLE, new Date())
    await sql`
      INSERT INTO factory.issues (id, repo, state, version, title)
      VALUES (${`issue_${ISSUE}`}, 'argo', 'queued', 1, 'Show the sender')
      ON CONFLICT (id) DO NOTHING`
    const plan = await holdPlan(sql, chat, {
      folder: FOLDER,
      name: 'Marks',
      outcome: 'A change is one mark',
      steps: [
        { key: 'a', title: 'Show the sender', issue: `issue_${ISSUE}` },
        { key: 'b', title: 'Keep the order' },
      ],
    })
    const detail = { plan, commit: 'd'.repeat(40), added: 2, changed: 0, dropped: 0, dollars: 1 }
    await sql`
      INSERT INTO factory.thread_acts (thread, act, target, detail, at)
      VALUES (${chat}, 'plan.landed', ${`${plan}@${detail.commit}`}, ${detail}::jsonb, now()),
        (${chat}, 'issue.new', ${`issue_${ISSUE}`}, '{}'::jsonb, now())`
    return chat
  })
  const work = atWorkFixture({ stations: { building: 2 }, proving: 0, aside: 0 })
  const [first, ...rest] = work.agents
  await serveNow(
    page,
    () => nowFixture(),
    () => ({
      ...work,
      agents: first ? [{ ...first, issue: `issue_${ISSUE}` }, ...rest] : rest,
    }),
  )
  await page.goto(`/chats/${thread}`)
  await page.getByRole('button', { name: 'Put a room beside' }).click()
  await page.getByRole('menuitem', { name: ROOMS[0].name, exact: true }).click()
  // the filed change stands inside the line of the chat's order, its row with it
  await page.getByRole('button', { name: /1 change ordered/ }).click()
}

// the chat ends with the test (an open one more in the rail moves another suite's chat into its quiet ones), and the
// hand-made Issue row goes: no event filed it, and a later suite's read of the leads fails on it
test.afterEach(() =>
  withSql(async (sql) => {
    await dropPlans(sql, [FOLDER])
    await sql`DELETE FROM factory.issues WHERE id = ${`issue_${ISSUE}`}`
    await sql`UPDATE factory.threads SET ended_at = now(), end_why = 'done' WHERE title = ${TITLE}`
  }),
)

test('a change pointed at in the belt, the bar or its row lights all three, and keys open its panel', async ({
  page,
}) => {
  await open(page)
  const belt = page.getByTestId('overview-belt').locator(`[data-change="${ISSUE}"]`)
  const bar = page.getByTestId('plan-bar').locator(`[data-change="${ISSUE}"]`)
  const row = page.locator(`[data-change-row="${ISSUE}"]`)
  await expect(page.getByTestId('talk-plan-built')).toHaveText('0 of 2 shipped')
  for (const from of [belt, bar, row]) {
    await from.hover()
    for (const mark of [belt, bar, row]) await expect(mark).toHaveAttribute('data-lit', '')
    await page.mouse.move(0, 0)
    await expect(belt).not.toHaveAttribute('data-lit', '')
  }
  await bar.focus()
  await expect(belt).toHaveAttribute('data-lit', '')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`peek=issues(%2F|/)${ISSUE}`))
})

test('Home and End go to the first and the last mark of a bar, and one Escape closes the menu a key opened', async ({
  page,
}) => {
  await open(page)
  const marks = page.getByTestId('plan-bar').locator('[data-square]')
  await marks.first().focus()
  await page.keyboard.press('End')
  await expect(marks.last()).toBeFocused()
  await page.keyboard.press('Home')
  await expect(marks.first()).toBeFocused()
  // the change with an Issue is the one with a menu
  await page.getByTestId('plan-bar').locator(`[data-change="${ISSUE}"]`).focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
})
