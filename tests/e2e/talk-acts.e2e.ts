import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat, THREAD_PRODUCT } from './seed-thread.ts'

/** Acts the agent of a chat takes on its own one after the other are one line, which opens to all of them. */

test.use({ serviceWorkers: 'block' })

const TITLES = [
  'Keep the sign-in form on reload',
  'Name the empty search',
  'Sort plans by their end',
  'Say why a run waits',
]

/** A chat with one answered message and four acts of the agent's own, a second apart. */
async function ownActs(title: string, act: string, first: number): Promise<number> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const asked = new Date(Date.now() - 30 * 60_000)
  const thread = await makeChat(sql, title, asked)
  await addMessage(sql, thread, {
    id: `own-acts:${thread}`,
    kind: 'message',
    author: 'owner',
    text: 'What else needs doing?',
    at: asked,
    answeredAt: asked,
  })
  for (const [index, name] of TITLES.entries()) {
    const issue = `issue_${first + index}`
    const at = new Date(Date.now() - 20 * 60_000 + index * 1000)
    await sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES (${issue}, ${THREAD_PRODUCT}, 'working', 1, ${name})`
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_own_${first + index}`}, ${issue}, ${`k_own_${first + index}`}, 'filed',
        ${JSON.stringify({ repo: THREAD_PRODUCT, title: name, kind: 'feature', origin: 'you' })}::text::jsonb, 'owner', ${at},
        'applied', 1, 'working')`
    await sql`
      INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
      VALUES (${thread}, ${act}, ${issue}, NULL, '{}'::jsonb, ${at})`
  }
  await sql.end()
  return thread
}

test('four acts in a row are one line that opens to all of them', async ({ page }) => {
  const thread = await ownActs('Acts of its own', 'issue.note', 9761)
  for (const [width, height] of [
    [1800, 1200],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height })
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto(`/chats/${thread}`)
      const line = page.getByTestId('talk-turn').filter({ hasText: 'Its own idea' })
      await expect(line).toHaveCount(1)
      await expect(line).toContainText('4 acts')
      await page.screenshot({ path: `tests/e2e/out/look/own-acts-${width}-${scheme}.png`, animations: 'disabled' })
      await line.getByRole('button', { name: /Its own idea/ }).click()
      await expect(line.getByTestId('talk-act')).toHaveCount(4)
      await expect(line.getByTestId('talk-act').last()).toBeInViewport({ ratio: 1 })
      await page.screenshot({ path: `tests/e2e/out/look/own-acts-open-${width}-${scheme}.png`, animations: 'disabled' })
    }
  }
})

test('one of the acts is stopped from the opened line', async ({ page }) => {
  const asked: string[] = []
  await page.route(/\/issues\/(issue_)?\d+\/pause$/, async (route) => {
    const id = /(\d+)\/pause$/.exec(route.request().url())?.[1]
    asked.push(`${id} ${route.request().postData() ?? ''}`)
    await route.abort('connectionrefused')
  })
  const thread = await ownActs('Changes of its own', 'issue.new', 9771)
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/chats/${thread}`)
  const line = page.getByTestId('talk-turn').filter({ hasText: 'Its own idea' })
  await line.getByRole('button', { name: /4 changes ordered/ }).click()
  const second = line.locator('[data-testid="talk-issue"][data-issue="9772"]')
  await second.getByRole('button', { name: 'Stop' }).click()
  // the rows seeded here have no lead to pause: what the press sends is what is proven
  await expect.poll(() => asked).toEqual(['9772 {"reason":"stopped in the chat"}'])
})
