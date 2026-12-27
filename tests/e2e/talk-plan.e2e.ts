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
    await expect(page.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true')
    await expect(box(page)).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })

  test('a half-typed message survives a change of tab and a fold', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/chats/${thread}`)
    await box(page).pressSequentially('Half a thought')
    await page.getByRole('tab', { name: 'Plan' }).click()
    await expect(page).toHaveURL(/tab=plan/)
    await page.getByRole('tab', { name: 'Talk' }).click()
    await expect(box(page)).toHaveValue('Half a thought')
    await page.goBack()
    await expect(page.getByTestId('talk-side')).toBeVisible()

    await page.setViewportSize({ width: 1800, height: 1200 })
    await expect(box(page)).toHaveValue('Half a thought')
    await page.getByRole('button', { name: 'Fold the talk away' }).click()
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

  test('a chat with no plan says what its agent does', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/chats/${await chatOf('No plan here')}`)
    await expect(page.getByTestId('plan-none')).toContainText('No plan yet')
    await expect(page.getByTestId('plan-none')).toContainText('Say what you want built')
  })

  test('with no plan, the panel repeats the line over the box only where the talk is not drawn', async ({ page }) => {
    const chat = await chatOf('No plan, at work')
    await withSql((sql) =>
      addMessage(sql, chat, { id: `busy-${chat}`, kind: 'message', author: 'owner', text: 'Go.', at: new Date() }),
    )
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto(`/chats/${chat}`)
    await expect(page.getByTestId('talk-line')).toHaveText('Starting an agent')
    await expect(page.getByTestId('plan-none')).not.toContainText('Starting an agent')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('tab', { name: 'Plan' }).click()
    await expect(page.getByTestId('plan-none')).toContainText('Starting an agent')
  })
})
