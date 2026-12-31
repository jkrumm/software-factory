import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, dropPlans, holdPlan, MAIL_PLAN, makeChat } from './seed-thread.ts'

/** The plan beside a chat's talk, against the real server: two panes, the tabs below them, and what the address keeps. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const chatOf = (title: string) => withSql((sql) => makeChat(sql, title, new Date()))
const box = (page: Page) => page.getByRole('textbox', { name: 'Message' })

test.describe('the plan beside the talk', () => {
  let thread = 0
  const second = {
    ...MAIL_PLAN,
    folder: 'phone-search',
    name: 'Search on the phone',
    outcome: 'I find any mail by a word',
  }

  test.beforeAll(async () => {
    await withSql(async (sql) => {
      thread = await makeChat(sql, 'Mail on the phone', new Date())
      const chain = JSON.parse(process.env.E2E_CHAIN ?? '{}') as { gate?: string }
      await holdPlan(sql, thread, {
        ...MAIL_PLAN,
        steps: MAIL_PLAN.steps.map((step) => (step.key === 'undo' ? { ...step, issue: chain.gate } : step)),
      })
      await holdPlan(sql, thread, second)
    })
  })
  test.afterAll(async () => {
    await withSql((sql) => dropPlans(sql, [MAIL_PLAN.folder, second.folder]))
  })

  const plan = (folder: string) => encodeURIComponent(`argo/${folder}`)
  const title = (page: Page, outcome: string) => page.getByRole('heading', { name: outcome })

  test('a link with tab and plan opens both, on two panes and on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto(`/chats/${thread}?tab=plan&plan=${plan(MAIL_PLAN.folder)}`)
    await expect(title(page, MAIL_PLAN.outcome)).toBeVisible()
    await expect(box(page)).toBeVisible()
    await expect(page.getByTestId('plan-steps')).toContainText('Speak an answer')
    await expect(page.getByTestId('plan-steps')).toContainText('waits for')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(title(page, MAIL_PLAN.outcome)).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Work' })).toHaveAttribute('aria-selected', 'true')
    await expect(box(page)).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })

  test('a half-typed message survives a change of tab and a fold', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/chats/${thread}`)
    await box(page).pressSequentially('Half a thought')
    await page.getByRole('tab', { name: 'Work' }).click()
    await expect(page).toHaveURL(/tab=work/)
    await page.getByRole('tab', { name: 'Talk' }).click()
    await expect(box(page)).toHaveValue('Half a thought')
    await page.goBack()
    await expect(page.getByTestId('talk-side')).toBeVisible()

    await page.setViewportSize({ width: 1800, height: 1200 })
    await expect(box(page)).toHaveValue('Half a thought')
    // beside the side alone the button folds the side; the talk folds by its key
    await page.keyboard.press('ControlOrMeta+.')
    await expect(box(page)).toHaveCount(0)
    await expect(page).toHaveURL(/fold=/)
    await page.keyboard.press('ControlOrMeta+.')
    await expect(box(page)).toHaveValue('Half a thought')
  })

  test('the picker opens the other plan and Back returns', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/chats/${thread}?plan=${plan(MAIL_PLAN.folder)}`)
    await page.getByRole('combobox', { name: 'Plan' }).click()
    await page.getByRole('option', { name: second.name }).click()
    await expect(title(page, second.outcome)).toBeVisible()
    await page.goBack()
    await expect(title(page, MAIL_PLAN.outcome)).toBeVisible()
  })

  test('the box keeps its focus and words when the chat orders its first change and a side arrives', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const thread = await chatOf('Ordered while he types')
    await page.goto(`/chats/${thread}`)
    await box(page).fill('Half a sentence')
    await withSql(async (sql) => {
      await sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES ('issue_8871', 'argo', 'working', 1, 'First')`
      await sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (${thread}, 'issue.new', 'issue_8871', now())`
    })
    await expect(page.getByTestId('work-tab')).toBeVisible({ timeout: 30_000 })
    await expect(box(page)).toBeFocused()
    await expect(box(page)).toHaveValue('Half a sentence')
  })

  test('a chat that ordered nothing is the talk alone, with no tab at either width', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/chats/${await chatOf('No plan here')}`)
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(page.getByTestId('talk-side')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(box(page)).toBeVisible()
    await expect(page.getByRole('tab')).toHaveCount(0)
  })
})

test('a read of the chat that answers after Stop does not bring the old card back', async ({ page }) => {
  const late = { ...MAIL_PLAN, folder: `late-read-${Date.now()}`, name: 'Read late' }
  const thread = await withSql(async (sql) => {
    const made = await makeChat(sql, 'A late read', new Date())
    await holdPlan(sql, made, late)
    // the landing by the chat's agent, which puts the plan's card into the talk
    const n = await addMessage(sql, made, {
      id: `late-ask:${made}`,
      kind: 'message',
      author: 'owner',
      text: 'Plan it.',
      at: new Date(),
      answeredAt: new Date(),
    })
    const detail = { plan: `argo/${late.folder}`, commit: 'e'.repeat(40), added: 5, changed: 0, dropped: 0, dollars: 3 }
    await sql`
      INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
      VALUES (${made}, 'plan.landed', ${`${detail.plan}@${detail.commit}`}, ${n}, ${detail}::jsonb, now())`
    return made
  })
  // the next read of the chat once `hold` is set is answered as the server saw it then, and only when released
  let hold = false
  let release: (() => Promise<void>) | undefined
  await page.route(`**/v1/threads/${thread}`, async (route) => {
    if (!hold) return route.fallback()
    hold = false
    const response = await route.fetch()
    // the page may have given the read up by then, which is the point
    release = () => route.fulfill({ response }).catch(() => undefined)
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}`)
  const card = page.getByTestId('talk-plan')
  await expect(card.getByRole('button', { name: 'Stop the plan' })).toBeVisible()
  hold = true
  await withSql((sql) =>
    addMessage(sql, thread, {
      id: `late:${thread}`,
      kind: 'news',
      author: 'thread',
      text: 'Still on it.',
      at: new Date(),
    }),
  )
  await expect.poll(() => release !== undefined).toBe(true)
  await card.getByRole('button', { name: 'Stop the plan' }).click()
  await expect(card).toContainText('if it starts now')
  await release?.()
  // a read of the page's own that starts now ends after the released one was taken in
  await page.evaluate("fetch('/v1/threads').then((r) => r.text())")
  await expect(card).toContainText('if it starts now', { timeout: 1_000 })
  await withSql((sql) => dropPlans(sql, [late.folder]))
})
