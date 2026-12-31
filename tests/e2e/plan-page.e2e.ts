import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { dropPlans, holdPlan, LONG_PLAN, MAIL_PLAN, makeChat } from './seed-thread.ts'

/** A plan's own page against the real server: the steps, the order, the menu of its link and the way back. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const PLAN = { ...MAIL_PLAN, folder: 'own-page', name: 'Mail with one thumb' }

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

test.describe('the page of a plan', () => {
  let thread = 0
  test.beforeAll(async () => {
    thread = await withSql(async (sql) => {
      const made = await makeChat(sql, 'Mail with one thumb', new Date())
      await holdPlan(sql, made, PLAN)
      return made
    })
  })
  test.afterAll(async () => {
    await withSql((sql) => dropPlans(sql, [PLAN.folder]))
  })

  test('the chat leads to it, it draws the steps and the order, and Back returns', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`/chats/${thread}?tab=plan&plan=${encodeURIComponent(`argo/${PLAN.folder}`)}`)
    await page.getByRole('link', { name: 'Open the plan' }).click()
    await expect(page).toHaveURL(/\/products\/argo\/plans\/own-page$/)
    await expect(page.getByRole('heading', { name: PLAN.outcome })).toBeVisible()
    await expect(page.getByText('0 of 5 shipped').first()).toBeVisible()
    await expect(page.getByTestId('plan-cells')).toBeVisible()
    await expect(page.getByText('Speak an answer').first()).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}`))
  })

  test('on a phone one line says what the end hangs on, and a link to the plan has its menu', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/products/argo/plans/${PLAN.folder}`)
    await expect(page.getByTestId('plan-cells')).toBeVisible()
    await expect(page.getByText(/^The end waits for /)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Order' })).toBeVisible()
    await page.getByRole('button', { name: 'Plan actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Ask about it' })).toBeVisible()
  })

  test('a plan of a repo on no product leads to its plan table', async ({ page }) => {
    await page.goto('/products/no-such-repo/plans/no-such-plan')
    await expect(page).toHaveURL(/\/projects\/no-such-repo\/plan$/)
  })

  test('a name the product has no plan of says so', async ({ page }) => {
    await page.goto('/products/argo/plans/no-such-plan')
    await expect(page.getByText('No page for this plan')).toBeVisible()
  })
})

test('a plan of 130 steps with long names fits a phone and the desk', async ({ page }) => {
  const long = { ...LONG_PLAN, folder: 'long-page' }
  await withSql(async (sql) => holdPlan(sql, await makeChat(sql, 'A long plan', new Date()), long))
  try {
    for (const width of [390, 1800]) {
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`/products/argo/plans/${long.folder}`)
      await expect(page.getByText('0 of 130 shipped').first()).toBeVisible()
      await expect(page.getByTestId('plan-cells')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  } finally {
    await withSql((sql) => dropPlans(sql, [long.folder]))
  }
})
