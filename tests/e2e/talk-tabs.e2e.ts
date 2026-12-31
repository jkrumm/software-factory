import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { addMessage, makeChat } from './seed-thread.ts'

/** The Notes of a chat and the marks its talk carries, against the real server. */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block', viewport: { width: 1800, height: 1200 } })

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(process.env.E2E_DATABASE_URL ?? '')
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const chatOf = (title: string) => withSql((sql) => makeChat(sql, title, new Date()))

const writeNotes = (thread: number, version: number, next: string) =>
  withSql(
    async (sql) => sql`
      INSERT INTO factory.thread_notes (thread, version, text, author, at)
      VALUES (${thread}, ${version}, ${`## Where it stands\nTwo steps are live.\n\n## Next\n1. ${next}`}, 'thread', now())`,
  )

const newest = (thread: number) =>
  withSql(async (sql) => {
    const [row] = await sql`
      SELECT version, text, author FROM factory.thread_notes WHERE thread = ${thread} ORDER BY version DESC LIMIT 1`
    return row as { version: number; text: string; author: string }
  })

test('a changed line is in the next version', async ({ page }) => {
  const thread = await chatOf('Notes to change')
  await writeNotes(thread, 1, 'File the screens.')
  await page.goto(`/chats/${thread}?tab=notes`)
  await page.getByTestId('note-line').filter({ hasText: 'File the screens.' }).click()
  const field = page.getByRole('textbox', { name: 'Next' })
  await field.fill('File the two screens.')
  await field.press('Enter')
  await expect(page.getByTestId('note-line').filter({ hasText: 'File the two screens.' })).toBeVisible()
  await expect(page.getByTestId('notes-changed')).toContainText('Changed by you')
  const saved = await newest(thread)
  expect([saved.version, saved.author]).toEqual([2, 'owner'])
  expect(saved.text).toContain('1. File the two screens.')
})

test('a change over a stale base shows both lines, and his is taken with one click', async ({ page }) => {
  const thread = await chatOf('Notes written meanwhile')
  await writeNotes(thread, 1, 'File the screens.')
  await page.goto(`/chats/${thread}?tab=notes`)
  await page.getByTestId('note-line').filter({ hasText: 'File the screens.' }).click()
  const field = page.getByRole('textbox', { name: 'Next' })
  await field.fill('File the screens today.')
  await writeNotes(thread, 2, 'Wait for the mini.')
  await field.press('Enter')
  const clash = page.getByTestId('note-clash')
  await expect(clash).toContainText('File the screens today.')
  await expect(clash).toContainText('Wait for the mini.')
  await clash.getByRole('button', { name: 'Keep yours' }).click()
  await expect(clash).toHaveCount(0)
  await expect.poll(async () => (await newest(thread)).text).toContain('1. File the screens today.')
})

test('the line of a fresh agent opens what it was told, and the agents before stand as its lines', async ({ page }) => {
  const thread = await chatOf('A full account')
  await withSql(async (sql) => {
    const ended = new Date(Date.now() - 60_000)
    await addMessage(sql, thread, { id: `news:${thread}`, kind: 'news', author: 'thread', text: 'On it.', at: ended })
    await sql`
      INSERT INTO factory.thread_sessions (thread, key, address, started_at, ended_at, end_why)
      VALUES (${thread}, ${`thread-${thread}`}, 'tab', ${ended}, ${ended}, 'account')`
    await sql`
      INSERT INTO factory.thread_sessions (thread, key, address, started_at, ended_at, end_why, told)
      VALUES (${thread}, ${`thread-${thread}`}, 'tab', now(), now(), 'asked', 'Two steps are live, one waits.')`
  })
  await page.goto(`/chats/${thread}`)
  const line = page.getByTestId('talk-fresh')
  await expect(line).toContainText('A fresh agent goes on · Its account was full')
  await line.getByRole('button', { name: 'What it was told' }).click()
  await expect(page.getByTestId('talk-told')).toContainText('Two steps are live, one waits.')
})

test('Stop ends the rhythm', async ({ page }) => {
  const thread = await chatOf('Every hour')
  await withSql(
    async (sql) => sql`
      INSERT INTO factory.thread_rhythms (thread, every_min, until, what, made_at)
      VALUES (${thread}, 60, current_date + 5, 'the queue', now())`,
  )
  await page.goto(`/chats/${thread}`)
  const line = page.getByTestId('talk-rhythm')
  await expect(line).toContainText('Looks every hour until')
  await line.getByRole('button', { name: 'Stop looking' }).click()
  await expect(line).toHaveCount(0)
  const left = await withSql(async (sql) => sql`SELECT 1 FROM factory.thread_rhythms WHERE thread = ${thread}`)
  expect(left).toHaveLength(0)
})

test.describe('the line over the box on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('has one stop with its words while an answer runs, and Stop looking in words after it', async ({ page }) => {
    const thread = await chatOf('Every hour on a phone')
    await withSql(
      async (sql) => sql`
        INSERT INTO factory.thread_rhythms (thread, every_min, until, what, made_at)
        VALUES (${thread}, 60, current_date + 5, 'the queue', now())`,
    )
    await page.goto(`/chats/${thread}`)
    const line = page.locator('[data-shot="agent-line"]')
    const looking = line.getByRole('button', { name: 'Stop looking' })
    const wordsWidth = async () => (await looking.boundingBox())?.width ?? 0
    await expect(looking).toBeVisible()
    expect(await wordsWidth()).toBeGreaterThan(80)

    const box = page.getByRole('textbox').last()
    await box.fill('Count the open Issues.')
    await box.press('Enter')
    await expect(line.getByRole('button')).toHaveCount(1)
    await expect(line.getByRole('button')).toHaveText('Stop answering')

    await withSql(async (sql) => sql`UPDATE factory.thread_messages SET answered_at = now() WHERE thread = ${thread}`)
    await expect(looking).toBeVisible()
    expect(await wordsWidth()).toBeGreaterThan(80)
  })
})

test('twelve empty looks are one line', async ({ page }) => {
  const thread = await chatOf('Quiet looks')
  await withSql(async (sql) => {
    for (let look = 0; look < 12; look++) {
      const at = new Date(Date.now() - (12 - look) * 3_600_000)
      const n = await addMessage(sql, thread, {
        id: `rhythm:${thread}:${look}`,
        kind: 'message',
        author: 'factory',
        text: 'Rhythm: look now.',
        at,
        answeredAt: at,
      })
      await addMessage(sql, thread, {
        id: `thread:answer:${n}`,
        kind: 'answer',
        author: 'thread',
        text: 'Nothing new.',
        at,
        to: n,
      })
      // a look of an hour or longer is answered by a fresh agent: its line belongs to the run
      await sql`
        INSERT INTO factory.thread_sessions (thread, key, address, started_at, ended_at, end_why)
        VALUES (${thread}, ${`thread-${thread}`}, 'tab', ${at}, ${new Date(at.getTime() + 1000)}, 'fresh')`
    }
    // the agent the last look started is still there: it is named by no line either
    await sql`
      INSERT INTO factory.thread_sessions (thread, key, address, started_at, ended_at, end_why)
      VALUES (${thread}, ${`thread-${thread}`}, 'tab', now(), now(), 'asked')`
  })
  await page.goto(`/chats/${thread}`)
  await expect(page.getByTestId('talk-looks')).toHaveText(/^12 regular looks, last \d{2}:\d{2}$/)
  await expect(page.getByTestId('talk-message')).toHaveCount(0)
  await expect(page.getByTestId('talk-fresh')).toHaveCount(0)
})

test('empty looks that fill a whole page leave what was said before them in reach', async ({ page }) => {
  const thread = await chatOf('Looked for a day')
  await withSql(async (sql) => {
    const start = Date.now() - 40 * 3_600_000
    await addMessage(sql, thread, {
      id: `news:${thread}`,
      kind: 'news',
      author: 'thread',
      text: 'Said before the looks.',
      at: new Date(start),
    })
    for (let look = 0; look < 30; look++) {
      const at = new Date(start + (look + 1) * 3_600_000)
      const n = await addMessage(sql, thread, {
        id: `rhythm:${thread}:${look}`,
        kind: 'message',
        author: 'factory',
        text: 'Rhythm: look now.',
        at,
        answeredAt: at,
      })
      await addMessage(sql, thread, {
        id: `thread:answer:${n}`,
        kind: 'answer',
        author: 'thread',
        text: 'Nothing new.',
        at,
        to: n,
      })
    }
  })
  await page.goto(`/chats/${thread}`)
  await expect(page.getByTestId('talk-message').filter({ hasText: 'Said before the looks.' })).toBeVisible()
  await expect(page.getByTestId('talk-looks')).toHaveText(/^30 regular looks, last \d{2}:\d{2}$/)
})
