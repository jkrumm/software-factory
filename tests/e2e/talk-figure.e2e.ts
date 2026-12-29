import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { makeChat } from './seed-thread.ts'

/** A chat that measures something draws its one figure in the talk, against the real server; any other draws none. */

test.use({ serviceWorkers: 'block' })

const DAY_MS = 86_400_000

async function chats(): Promise<{ measures: number; none: number }> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    const now = Date.now()
    const measures = await makeChat(sql, 'Throughput', new Date(now - 3 * DAY_MS))
    const none = await makeChat(sql, 'Nothing measured', new Date(now))
    await sql`
      INSERT INTO factory.thread_rhythms (thread, every_min, until, what, made_at)
      VALUES (${measures}, 1440, (now() + interval '5 days')::date, 'the step wait on the mini', now())`
    for (let day = 1; day <= 10; day++) {
      const minutes = day > 3 ? 300 + day * 20 : 90 + day * 10
      await sql`
        INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split)
        VALUES (${new Date(now - day * DAY_MS)}, 'unit', 'granted', ${minutes * 60_000}, ${{ slots: minutes * 60_000 }}::jsonb)`
    }
    return { measures, none }
  } finally {
    await sql.end()
  }
}

test('the chat draws the figure it measures, and one that measures nothing draws none', async ({ page }) => {
  const { measures, none } = await chats()
  await page.goto(`/chats/${measures}`)
  const figure = page.getByTestId('talk-figure')
  await expect(figure).toContainText('Step wait on the mini')
  await expect(figure).toContainText('a day before this chat')
  await expect(figure.locator('svg').first()).toBeVisible()
  const shots = process.env.FIGURE_SHOTS
  if (shots) {
    for (const [name, width, height] of [
      ['desk', 1280, 800],
      ['phone', 390, 844],
    ] as const) {
      await page.setViewportSize({ width, height })
      await expect(figure.locator('svg').first()).toBeVisible()
      console.log(name, await figure.locator('[data-slot="stat-chart"]').boundingBox())
      await page.screenshot({ path: `${shots}/${name}.png` })
    }
  }
  await page.goto(`/chats/${none}`)
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  await expect(figure).toHaveCount(0)
})
