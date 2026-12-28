import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

/** What the factory tells a chat's agent is a line across the talk, never a bubble of his. */

test.use({ serviceWorkers: 'block' })

const TOLD = [
  'Everything you filed on message #436 has ended:',
  '- done: The overview names what waits (issue_12544)',
  '- done: A chat keeps its place on a reload (issue_12545)',
].join('\n')

test('what the factory told the agent is one line that opens to the whole text', async ({ page }) => {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  const thread = await makeChat(sql, 'Told by the factory', new Date())
  const asked = new Date(Date.now() - 60_000)
  await addMessage(sql, thread, {
    id: `told-asked:${thread}`,
    kind: 'message',
    author: 'owner',
    text: 'Build both, please.',
    at: asked,
    answeredAt: asked,
  })
  const at = new Date()
  const n = await addMessage(sql, thread, {
    id: `order:436:over:${thread}`,
    kind: 'message',
    author: 'factory',
    text: TOLD,
    at,
    answeredAt: at,
  })
  await addMessage(sql, thread, {
    id: `thread:answer:${n}`,
    kind: 'answer',
    author: 'thread',
    text: 'Both are live now: the overview names what waits, and a chat keeps its place.',
    at,
    to: n,
  })
  await sql.end()
  await page.goto(`/chats/${thread}`)
  const line = page.getByTestId('talk-factory')
  await expect(line).toContainText('2 of the 2 things ordered here are live')
  await expect(line).not.toContainText('#436')
  await expect(page.getByTestId('talk-told')).toHaveCount(0)
  await line.getByRole('button', { name: 'What it was told' }).click()
  const told = page.getByTestId('talk-told')
  await expect(told).toContainText('Everything you filed on message #436 has ended:')
  await expect(told).not.toContainText('issue_')
  await expect(told.getByRole('link', { name: 'The overview names what waits', exact: true })).toHaveAttribute(
    'href',
    '/issues/12544',
  )
})
