import type { Page, Route } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { seedResults } from './seed-results.ts'
import { addMessage, dropPlans, holdPlan, MAIL_PLAN, makeChat, type SeededChat } from './seed-thread.ts'
import { api } from './seed.ts'
import { atWork, hearChat, helper, reads, says } from './talk-work.ts'
import { TABLETS, TOUCH } from './touch.ts'

/**
 * The chat pages against the real server: what is written here is read back from the table, and the agent is played by
 * writing its times and answer into the same table.
 * A test of a new part of a chat goes in a file of its own, as talk-plan.e2e.ts does: this file keeps its tests.
 */

// a service worker's fetches pass `page.route` by
test.use({ serviceWorkers: 'block' })

const database = () => new SQL(process.env.E2E_DATABASE_URL ?? '')
const seeded = () => JSON.parse(process.env.E2E_CHATS ?? '{}') as SeededChat

interface Row {
  n: number
  thread: number
  author: string
}

async function withSql<T>(work: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = database()
  try {
    return await work(sql)
  } finally {
    await sql.end()
  }
}

const rowsOf = (text: string): Promise<Row[]> =>
  withSql(async (sql) => sql`SELECT n::int, thread::int, author FROM factory.thread_messages WHERE text = ${text}`)

const chatOf = (title: string) => withSql((sql) => makeChat(sql, title, new Date()))

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' })
const newBox = (page: Page) => page.getByRole('textbox', { name: 'New chat' })
const said = (page: Page, text: string) => page.getByTestId('talk-message').filter({ hasText: text }).last()

async function write(page: Page, text: string): Promise<void> {
  await box(page).fill(text)
  await box(page).press('Enter')
}

/** The agent takes and answers, as its take and its closing text would store it. */
const answer = (row: Row, text: string) =>
  withSql(async (sql) => {
    await addMessage(sql, row.thread, {
      id: `thread:answer:${row.n}`,
      kind: 'answer',
      author: 'thread',
      text,
      at: new Date(),
      to: row.n,
    })
    await sql`UPDATE factory.thread_messages SET answered_at = now() WHERE n = ${row.n}`
  })

test('a new chat is received, read and answered under the message', async ({ page }) => {
  await page.goto('/chats?for=argo')
  await newBox(page).fill('Is the filter bar live?')
  await newBox(page).press('Enter')
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  await expect(said(page, 'Is the filter bar live?')).toContainText('Received')
  // of this chat: a repeat of the test in one world leaves another with the same words
  const thread = Number(new URL(page.url()).pathname.split('/').at(-1))
  const row = (await rowsOf('Is the filter bar live?')).find((one) => one.thread === thread)
  if (!row) throw new Error('not stored')
  expect(row.author).toBe('owner')
  // the server's own runner may have tried to start one before the page looked: the message then says so, and no line does
  const starting = page.getByTestId('talk-line').filter({ hasText: /^Starting an agent$/ })
  const failed = said(page, 'Is the filter bar live?').filter({ hasText: 'did not start' })
  await expect(starting.or(failed).first()).toBeVisible()

  // the server's own runner finds no terminal behind this session: it may end it and give the message back before the page
  // has read either, so the agent is played again until the page shows it at work
  await expect(async () => {
    await withSql((sql) =>
      sql.begin(async (tx) => {
        await tx`UPDATE factory.thread_messages SET taken_at = now() WHERE n = ${row.n} AND taken_at IS NULL`
        await tx`
          INSERT INTO factory.thread_sessions (thread, key, started_at, last_hook, last_hook_at)
          VALUES (${row.thread}, ${`thread-${row.thread}`}, now(), 'turn_started', now())
          ON CONFLICT (thread) WHERE ended_at IS NULL
            DO UPDATE SET last_hook = EXCLUDED.last_hook, last_hook_at = EXCLUDED.last_hook_at`
      }),
    )
    await expect(page.getByTestId('talk-line')).toContainText('Working for', { timeout: 3_000 })
    await expect(said(page, 'Is the filter bar live?')).not.toContainText('Received', { timeout: 1_000 })
  }).toPass({ timeout: 30_000 })
  await expect(said(page, 'Is the filter bar live?')).not.toContainText('Reading since')

  await answer(row, 'Yes, since this morning.')
  await expect(said(page, 'Is the filter bar live?')).toContainText('Yes, since this morning.')
  await expect(said(page, 'Is the filter bar live?')).not.toContainText('Answered')
  await expect(said(page, 'Is the filter bar live?')).not.toContainText('Received')
  await expect(page.getByTestId('talk-line')).not.toContainText('Working for')
})

const ANSWERS = [
  { answer: 'Sunday', means: 'Few people play then. The way back takes two minutes' },
  { answer: 'Next week', means: 'Still quiet, and you had a look before' },
  { answer: 'Not now', means: 'I do not bring it up again' },
]

/** A chat whose agent asks a question with three answers. */
async function asking(title: string): Promise<{ thread: number; question: number }> {
  return await withSql(async (sql) => {
    const thread = await makeChat(sql, title, new Date())
    const question = await addMessage(sql, thread, {
      id: `thread:say:${title}`,
      kind: 'question',
      author: 'thread',
      text: 'Shall I switch?',
      at: new Date(),
      options: ANSWERS,
    })
    return { thread, question }
  })
}

const card = (page: Page) => page.getByTestId('question-card')
const choice = (page: Page, name: string) => card(page).getByRole('radio', { name })
const answerButton = (page: Page) => card(page).getByRole('button', { name: 'Answer' })
/** What he said in the chat, with the question each answers. */
const his = (thread: number) =>
  withSql(async (sql) => {
    const rows = await sql`
      SELECT text, answers_n::int AS answers FROM factory.thread_messages WHERE thread = ${thread} AND author = 'owner'
      ORDER BY n`
    return [...rows] as { text: string; answers: number | null }[]
  })

test('a picked answer is sent once, and the talk keeps the answers with his marked', async ({ page }) => {
  const { thread, question } = await asking('Tap')
  await page.goto(`/chats/${thread}`)
  await choice(page, 'Next week').click()
  await answerButton(page).dblclick()
  await expect(card(page)).toHaveCount(0)
  await expect(page.getByTestId('question-closed').locator('[aria-current="true"]')).toContainText('Next week')
  await expect(said(page, 'Next week')).toContainText('Received')
  expect(await his(thread)).toEqual([{ text: 'Next week', answers: question }])
})

test('a number picks and Enter sends when no field is focused', async ({ page }) => {
  const { thread, question } = await asking('Key')
  await page.goto(`/chats/${thread}`)
  await box(page).fill('')
  await box(page).press('3')
  await expect(choice(page, 'Not now')).not.toBeChecked()
  await box(page).fill('')
  await box(page).blur()
  await page.keyboard.press('3')
  await expect(choice(page, 'Not now')).toBeChecked()
  await page.keyboard.press('Enter')
  await expect.poll(() => his(thread)).toEqual([{ text: 'Not now', answers: question }])
})

test('under the Yours panel the number keys send nothing in the chat', async ({ page }) => {
  const { thread } = await asking('Drawer')
  await page.goto(`/chats/${thread}?yours=errand_gone`)
  await expect(page.locator('[data-yours-panel]')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  await page.locator('body').press('1')
  await page.locator('body').press('Enter')
  await page.keyboard.press('Escape')
  await expect(page).not.toHaveURL(/yours=/)
  await expect(card(page)).toBeVisible()
  expect(await his(thread)).toEqual([])
})

test('several questions are stepped through, one card at a time', async ({ page }) => {
  const { thread } = await asking('Twice')
  const newer = await withSql((sql) =>
    addMessage(sql, thread, {
      id: 'twice-newer',
      kind: 'question',
      author: 'thread',
      text: 'Also **this** one?',
      at: new Date(),
      options: ANSWERS,
    }),
  )
  await page.goto(`/chats/${thread}`)
  await expect(card(page)).toHaveCount(1)
  await expect(card(page)).toContainText('1 of 2')
  await card(page).getByRole('button', { name: 'Next question' }).click()
  await expect(card(page)).toContainText('Also this one?')
  await choice(page, 'Sunday').click()
  await answerButton(page).click()
  await expect(card(page)).toContainText('Shall I switch?')
  await expect.poll(() => his(thread)).toEqual([{ text: 'Sunday', answers: newer }])
})

test('a written answer closes the question', async ({ page }) => {
  const { thread } = await asking('Written')
  await page.goto(`/chats/${thread}`)
  await write(page, 'Wait until the tour is over.')
  await expect(card(page)).toHaveCount(0)
  await expect(said(page, 'Wait until the tour is over.')).toContainText('Received')
  expect(await his(thread)).toEqual([{ text: 'Wait until the tour is over.', answers: null }])
  // the answers stay readable after his later message, none marked
  const closed = page.getByTestId('question-closed')
  await expect(closed.getByRole('listitem')).toHaveCount(3)
  await expect(closed.getByRole('listitem').last()).toContainText('Not now')
  await expect(closed.locator('[aria-current]')).toHaveCount(0)
  await expect(page.getByText('Closed: you wrote instead')).toBeVisible()
})

/** A question with sixty lines of the agent after it: the page that holds it is not loaded. */
async function askedLongAgo(title: string): Promise<{ thread: number; question: number }> {
  const asked = await asking(title)
  await withSql(
    async (sql) => sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      SELECT ${`${title}-`} || i, ${asked.thread}, 'thread', 'news', 'Line number ' || i, now() + i * interval '1 second'
      FROM generate_series(1, 60) AS i`,
  )
  return asked
}

test('a question sixty messages old is answered from the chat without scrolling', async ({ page }) => {
  const { thread, question } = await askedLongAgo('LongChat')
  await page.goto(`/chats/${thread}`)
  await expect(card(page)).toContainText('LongChat asks')
  await expect(card(page)).toBeInViewport()
  await choice(page, 'Sunday').click()
  await answerButton(page).click()
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => his(thread)).toEqual([{ text: 'Sunday', answers: question }])
})

/** Yours is read once before the question below is asked: the read is kept for a while, as it is for the Console's polls. */
test('the same question is answered from Yours: Yours is read before it', async ({ page }) => {
  const read = page.waitForResponse((response) => response.url().includes('/v1/yours'))
  await page.goto('/yours')
  await read
})

test('the same question is answered from Yours, by its card or in words of his own', async ({ page }) => {
  const { thread, question } = await askedLongAgo('LongYours')
  await page.goto(`/yours?item=chat_${thread}_${question}`)
  await expect(card(page)).toContainText('LongYours asks')
  await expect(card(page)).toBeInViewport()
  await expect(page.getByRole('link', { name: 'Show it in the chat' })).toHaveAttribute(
    'href',
    new RegExp(`at=(%22)?${question}`),
  )
  await card(page).getByRole('textbox').fill('Only on Friday.')
  await answerButton(page).click()
  await expect.poll(() => his(thread)).toEqual([{ text: 'Only on Friday.', answers: null }])
})

test('answered in one tab, the other says so', async ({ page, context }) => {
  const { thread, question } = await askedLongAgo('TwoTabs')
  await page.goto(`/chats/${thread}`)
  await expect(card(page)).toBeVisible()
  const other = await context.newPage()
  await other.goto(`/yours?item=chat_${thread}_${question}`)
  await expect(card(other)).toBeVisible()
  await choice(page, 'Next week').click()
  await answerButton(page).click()
  await expect(other.getByText('That one is already answered.')).toBeVisible({ timeout: 40_000 })

  const next = await asking('TwoChats')
  await page.goto(`/chats/${next.thread}`)
  await expect(card(page)).toBeVisible()
  await other.goto(`/chats/${next.thread}`)
  await choice(other, 'Sunday').click()
  await answerButton(other).click()
  await expect(card(page)).toContainText('Answered elsewhere: Sunday', { timeout: 40_000 })
})

test('words of his own in the card are a message that closes the question', async ({ page }) => {
  const { thread } = await asking('Own')
  await page.goto(`/chats/${thread}`)
  await card(page).getByRole('textbox').fill('Only on Friday.')
  await answerButton(page).click()
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => his(thread)).toEqual([{ text: 'Only on Friday.', answers: null }])
})

test('an open question stays over the box however far the talk scrolled', async ({ page }) => {
  const { thread } = await asking('Away')
  await withSql(
    async (sql) => sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      SELECT 'away-' || i, ${thread}, 'thread', 'news', 'Line number ' || i, now() + i * interval '1 second'
      FROM generate_series(1, 40) AS i`,
  )
  await page.goto(`/chats/${thread}`)
  await expect(page.getByText('Line number 40', { exact: true })).toBeInViewport()
  await expect(card(page)).toBeInViewport()
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('each answer is at least 44 px high', async ({ page }) => {
    const { thread } = await asking('Phone')
    await page.goto(`/chats/${thread}`)
    for (const { answer } of ANSWERS) {
      const row = card(page).locator('label').filter({ hasText: answer })
      await expect(row).toBeVisible()
      expect((await row.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    await choice(page, 'Sunday').tap()
    await answerButton(page).tap()
    await expect(card(page)).toHaveCount(0)
  })
})

/** A long question with four answers: the sentence that asks stands alone, and the answers are in sight. */
const LONG_TEXT =
  'Which plan shall I pause? I recommend Dense Console. Nothing is paused yet. It has 14 steps open, all about how the Console looks and reads. Waiting costs convenience, and nothing breaks. The other two plans with work under way improve how the factory runs, and that work would get its places. The price: the last two steps of Clear Console wait for it and would stand still too. A pause holds the steps that have not started. Those already in work finish, and you can resume at any time.'

const LONG_ANSWERS = [
  { answer: 'Dense Console', means: '14 open Console steps wait, and the last two of Clear Console with them' },
  { answer: 'Under the hood', means: '29 open steps wait: chat news, CI reads and faster pages' },
  { answer: 'Lead hosts', means: '18 open steps wait: agents on the VPS and other machines come later' },
  { answer: 'None', means: 'Everything goes on as it is' },
]

async function askingAtLength(title: string): Promise<number> {
  return await withSql(async (sql) => {
    const thread = await makeChat(sql, title, new Date())
    await addMessage(sql, thread, {
      id: `thread:say:${title}`,
      kind: 'question',
      author: 'thread',
      text: LONG_TEXT,
      at: new Date(),
      options: LONG_ANSWERS,
    })
    return thread
  })
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1800, height: 1200 },
]) {
  test.describe(`at ${viewport.width}`, () => {
    test.use({ viewport, hasTouch: viewport.width < 600 })

    test('the answers and the button of a long question are in sight', async ({ page }) => {
      await page.goto(`/chats/${await askingAtLength(`Long ${viewport.width}`)}`)
      await expect(card(page).getByText('Which plan shall I pause?', { exact: true })).toBeVisible()
      for (const { answer } of LONG_ANSWERS) {
        await expect(card(page).locator('label').filter({ hasText: answer }).first()).toBeInViewport({ ratio: 1 })
      }
      await expect(card(page).getByRole('button', { name: 'Answer' })).toBeInViewport({ ratio: 1 })

      // the reason is clamped by layout: its end is in the text, below what the box draws
      const reason = card(page).getByText('you can resume at any time')
      const hidden = () => reason.evaluate((node) => node.scrollHeight - node.clientHeight)
      expect(await hidden()).toBeGreaterThan(0)
      await card(page).getByRole('radio', { name: 'Lead hosts' }).click()
      await card(page).getByRole('button', { name: 'More', exact: true }).click()
      await expect(card(page).getByRole('button', { name: 'Less', exact: true })).toBeVisible()
      expect(await hidden()).toBe(0)
      await expect(card(page).getByRole('radio', { name: 'Lead hosts' })).toBeChecked()
    })
  })
}

/** The number of the talk that once was the only one. */
const oldTalk = async (): Promise<number> =>
  await withSql(async (sql) => {
    const [row] = await sql`SELECT thread::int AS thread FROM factory.threads WHERE standing`
    return Number(row.thread)
  })

test('the page of Just talk has the old talk first, opens it and starts a talk from an answer', async ({ page }) => {
  const thread = await oldTalk()
  await page.goto('/chats/talk')
  const first = page.getByTestId('chat-list').getByRole('link').first()
  await expect(first).toHaveAttribute('href', `/chats/${thread}`)
  await first.click()
  await expect(page).toHaveURL(new RegExp(`/chats/${thread}$`))
  await expect(box(page)).toHaveAttribute('placeholder', 'Say anything')
  await write(page, 'An evening with a coffee, walking through what came out.')
  const asked = said(page, 'An evening with a coffee')
  await expect(asked).toContainText('Received')
  await expect(page.getByTestId('talk-day').first()).toBeVisible()
  const [row] = await rowsOf('An evening with a coffee, walking through what came out.')
  if (!row) throw new Error('not stored')
  await answer(row, 'Keep it without a list.')
  await expect(asked).toContainText('Keep it without a list.')
  // under an older answer the action shows on hover or with the keyboard alone
  const older = said(page, 'The looking, I think.').getByRole('button', { name: 'Own chat from here' })
  await expect(older.locator('..')).toHaveCSS('opacity', '0')
  await said(page, 'The looking, I think.').getByText('Then keep it without a list.').hover()
  await expect(older.locator('..')).toHaveCSS('opacity', '1')
  await asked.getByRole('button', { name: 'Own chat from here' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page).not.toHaveURL(new RegExp(`/chats/${thread}$`))
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  // the new talk holds what was said before it too
  await expect(said(page, 'The looking, I think.')).toBeVisible()
  await expect(said(page, 'An evening with a coffee')).toContainText('Keep it without a list.')
  await page.goto(`/chats/${thread}`)
  await expect(said(page, 'An evening with a coffee')).not.toContainText('Passed to')
})

test('three talks begun in a row from the plus stand in the group and on the page', async ({ page }) => {
  const words = ['First loose thought', 'Second loose thought', 'Third loose thought']
  await page.goto('/chats/talk')
  for (const [i, text] of words.entries()) {
    // the plus of the group, and once the key
    if (i === 2) await page.keyboard.press('n')
    else {
      const head = page.locator('[data-slot="shell-rail-list-head"]', { hasText: 'Just talk' })
      await head.hover()
      await head.locator('xpath=ancestor::*[@data-rail-list-item]').getByRole('button', { name: 'New chat' }).click()
    }
    await expect(page.getByTestId('new-chat').getByRole('combobox', { name: 'For: Just talk' })).toBeVisible()
    await newBox(page).fill(text)
    await newBox(page).press('Enter')
    await expect(page).toHaveURL(/\/chats\/\d+$/)
  }
  await page.goto('/chats/talk')
  for (const text of words) await expect(page.getByTestId('chat-list').getByRole('link', { name: text })).toBeVisible()
})

test('a send whose answer is lost and a server gone for 10 seconds store one message', async ({ page }) => {
  const thread = await chatOf('Outage')
  let gone: number | undefined
  const post = async (route: Route) => {
    if (gone === undefined) {
      // the server takes it, the page never hears: then nothing reaches it for 10 seconds
      gone = Date.now() + 10_000
      await route.fetch()
      await route.abort('connectionreset')
      return
    }
    if (Date.now() < gone) await route.abort('connectionrefused')
    else await route.continue()
  }
  await page.goto(`/chats/${thread}`)
  await page.route(`**/v1/threads/${thread}/messages`, post)
  await page.route(`**/v1/threads/${thread}`, async (route) => {
    if (gone !== undefined && Date.now() < gone) await route.abort('connectionrefused')
    else await route.continue()
  })
  await write(page, 'Ship the dark mode today.')
  await expect(page.getByTestId('talk-pending')).toContainText('Sending')
  await expect(page.getByTestId('talk-line')).toContainText('What you write is kept and sent')
  await expect(page.getByTestId('talk-pending')).toHaveCount(0, { timeout: 30_000 })
  await expect(said(page, 'Ship the dark mode today.')).toContainText('Received')
  expect(await rowsOf('Ship the dark mode today.')).toHaveLength(1)
})

const chatMenu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'Chat actions' }).click()
  // moving and joining stand under More
  if (item === 'Move to' || item === 'Join with') await page.getByRole('menuitem', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/** A message of his that nothing has answered yet. */
const asked = (thread: number, id: string, text: string) =>
  withSql((sql) =>
    addMessage(sql, thread, { id: `${id}-${thread}`, kind: 'message', author: 'owner', text, at: new Date() }),
  )

test('End closes a chat whose plan goes on, and writing opens it again', async ({ page }) => {
  const thread = await chatOf('Ends with a plan')
  const plan = 'argo/ends'
  await withSql(async (sql) => {
    await storePlan(sql, 'argo', 'ends', 'Keep the export in order', 4)
    await storeStepIssues(sql, 'argo', ['ends-801'], 'working')
    const at = new Date()
    const n = await addMessage(sql, thread, {
      id: 'ends-ask',
      kind: 'message',
      author: 'owner',
      text: 'Keep the order of the export.',
      at,
      answeredAt: at,
    })
    await storeLanding(sql, thread, n, { plan, commit: 'c'.repeat(40), added: 4, changed: 0, dropped: 0, dollars: 2 })
    await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', 'ends', ${at})`
  })
  await page.goto(`/chats/${thread}`)
  await chatMenu(page, 'End')
  const ending = page.getByTestId('talk-ending')
  await expect(ending).toContainText('What waits')
  await expect(ending).toContainText('goes on')
  await expect(ending.getByRole('link', { name: 'Keep the export in order' })).toBeVisible()
  // nothing came out and nothing is his: neither heading is there
  await expect(ending).not.toContainText('What came out')
  await expect(ending).not.toContainText('Left for you')
  await expect(box(page)).toHaveAttribute('placeholder', 'Write, and it opens again')
  expect(await statusEvents(plan)).toEqual([])

  await write(page, 'One more thing about the order.')
  await expect(box(page)).toHaveAttribute('placeholder', 'Write to Ends with a plan')
  const [row] = await withSql(async (sql) => sql`SELECT ended_at FROM factory.threads WHERE thread = ${thread}`)
  expect(row.ended_at).toBeNull()
})

test.describe('an ended chat on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('what came out runs as text: no comma on a line of its own', async ({ page }) => {
    const thread = await chatOf('Several results')
    await page.request.post(`/v1/threads/${thread}/end`, { data: {} })
    const results = [1, 2, 3, 4].map(
      (id) => `[A result with a title long enough to fill a phone line ${id}](/issues/${id})`,
    )
    await withSql(
      async (sql) =>
        sql`UPDATE factory.threads SET end_words = ${`Out: ${results.join(', ')}`} WHERE thread = ${thread}`,
    )
    await page.goto(`/chats/${thread}`)
    const ending = page.getByTestId('talk-ending')
    await expect(ending.getByRole('link')).toHaveCount(results.length)
    const alone = await ending.evaluate((root) => {
      const links = [...root.querySelectorAll('a')].flatMap((link) => [...link.getClientRects()])
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let count = 0
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent?.trim() !== ',') continue
        const range = document.createRange()
        range.selectNodeContents(node)
        const comma = range.getBoundingClientRect()
        const middle = comma.top + comma.height / 2
        if (!links.some((link) => link.top < middle && link.bottom > middle)) count += 1
      }
      return count
    })
    expect(alone).toBe(0)
  })

  test('a cold link opens on how it ended, and Back leads to the list', async ({ page }) => {
    const thread = await chatOf('Cold link')
    await asked(thread, 'cold-ask', 'Is the old filter gone?')
    await page.request.post(`/v1/threads/${thread}/end`, { data: {} })
    await page.goto(`/chats/${thread}`)
    await expect(page.getByTestId('talk-ending')).toBeInViewport()
    await expect(page.getByTestId('talk-ending')).toContainText('not answered')
    await page.getByRole('link', { name: 'Chats' }).first().click()
    await expect(page).toHaveURL(/\/chats$/)
    await expect(page.getByTestId('chat-list')).toContainText('Cold link')
  })
})

test('a chat joins another, says where it went, and Undo takes it back', async ({ page }) => {
  const from = await chatOf('Joins away')
  const title = `Takes it in ${from}`
  const into = await chatOf(title)
  const text = `This belongs with the other one, ${from}.`
  await asked(from, 'join-ask', text)
  await page.goto(`/chats/${from}`)
  await chatMenu(page, 'Join with')
  await page.getByRole('textbox', { name: 'Search' }).fill(title)
  await page.getByTestId('chat-choices').getByRole('button', { name: title }).click()
  await expect(page.getByTestId('talk-went-on')).toHaveText(`Went on in ${title}`)
  await expect(page.getByTestId('chat-choices')).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect(page.getByTestId('talk-went-on')).toHaveCount(0)
  await expect(said(page, text)).toBeVisible()
  const rows = await rowsOf(text)
  expect(rows.map((row) => row.thread)).toEqual([from])
  expect(into).not.toBe(from)
})

test('a message begins a chat of its own, and one passed on says where it went', async ({ page }) => {
  const thread = await chatOf('Two things')
  const text = 'And the weekly total is wrong.'
  await asked(thread, 'split-ask', text)
  await page.goto(`/chats/${thread}`)
  await said(page, text).getByRole('button', { name: 'Message actions' }).click()
  await page.getByRole('menuitem', { name: 'Continue in its own chat' }).click()
  await expect(page).not.toHaveURL(new RegExp(`/chats/${thread}$`))
  await expect(page.getByTestId('talk-message').first()).toContainText(text)

  const other = await chatOf('Passes on')
  const n = await asked(other, 'pass-ask', 'Ask this elsewhere.')
  const passed = await page.request.post(`/v1/threads/${other}/pass`, { data: { n, new: true } })
  expect(passed.ok()).toBe(true)
  await page.goto(`/chats/${other}`)
  await expect(said(page, 'Ask this elsewhere.')).toContainText('Passed to')
})

test('an ended chat keeps its pin, and Move asks for one product', async ({ page }) => {
  const thread = await chatOf('Pinned and ended')
  await page.goto(`/chats/${thread}`)
  await chatMenu(page, 'Pin')
  await chatMenu(page, 'End')
  await expect(page.getByTestId('talk-ending')).toHaveText('This chat ended. Write, and it goes on.')
  await page.reload()
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await page.getByRole('menuitem', { name: 'Unpin' }).click()
  // an ended chat is in no list: it offers no new pin
  await page.getByRole('button', { name: 'Chat actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await chatMenu(page, 'Move to')
  await page.getByRole('button', { name: 'Several products', exact: true }).click()
  await expect(page.getByText('Moved to Several products.')).toBeVisible()
  const productOf = () =>
    withSql(
      async (sql) => (await sql`SELECT product FROM factory.threads WHERE thread = ${thread}`)[0]?.product ?? null,
    )
  await expect.poll(productOf).toBe(null)
  // and the move is taken back to where it stood
  await page.locator('[data-name="toast"]', { hasText: 'Moved to' }).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(productOf).toBe('argo')
})

/** A small png the browser can draw, as a file of the given colour. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC',
  'base64',
)
const strip = (page: Page) => page.getByTestId('talk-pictures').getByRole('listitem')

/** A paste or a drop of one picture onto the box, as the browser hands it over. */
const give = (page: Page, how: 'paste' | 'drop') =>
  box(page).evaluate(
    (element, { how: type, data }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      element.dispatchEvent(
        type === 'paste'
          ? new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
          : new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
      )
    },
    { how, data: PNG.toString('base64') },
  )

const filesOf = (text: string) =>
  withSql(async (sql) => {
    const rows = await sql`SELECT files FROM factory.thread_messages WHERE text = ${text}`
    return rows.map((row: { files: string[] | null }) => row.files?.length ?? 0)
  })

test('a picture pasted, dropped and chosen goes with the words, once, though the server is gone', async ({ page }) => {
  const thread = await chatOf('Pictures')
  let gone: number | undefined
  await page.goto(`/chats/${thread}`)
  await give(page, 'paste')
  await give(page, 'drop')
  await page.getByTestId('talk-picker').setInputFiles({ name: 'chosen.png', mimeType: 'image/png', buffer: PNG })
  await expect(strip(page)).toHaveCount(3)
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(3)

  // a reload keeps the words and the pictures of the draft
  await box(page).pressSequentially('What is wrong on these?')
  // the composer reports its draft every 200 ms; wait until the device holds it
  await page.waitForFunction(() => Object.values(localStorage).some((value) => String(value).includes('on these?')))
  await page.reload()
  await expect(box(page)).toHaveValue('What is wrong on these?')
  await expect(strip(page)).toHaveCount(3)
  await page.getByRole('button', { name: 'Remove picture 3' }).click()
  await expect(strip(page)).toHaveCount(2)

  await page.route(`**/v1/threads/${thread}/messages`, async (route) => {
    if (gone === undefined) {
      gone = Date.now() + 10_000
      await route.fetch()
      await route.abort('connectionreset')
      return
    }
    if (Date.now() < gone) await route.abort('connectionrefused')
    else await route.continue()
  })
  await box(page).press('Enter')
  await expect(page.getByTestId('talk-pending').getByRole('img')).toHaveCount(2)
  await expect(strip(page)).toHaveCount(0)
  await expect(page.getByTestId('talk-pending')).toHaveCount(0, { timeout: 30_000 })
  expect(await filesOf('What is wrong on these?')).toEqual([2])

  const shown = said(page, 'What is wrong on these?').getByTestId('talk-files')
  await expect(shown.getByRole('img')).toHaveCount(2)
  await shown.getByRole('button', { name: 'Open Picture 2' }).click()
  await expect(page.getByRole('dialog', { name: 'Pictures of the message' })).toBeVisible()
})

test('a picture the factory swept from a draft says so after a reload', async ({ page }) => {
  await page.goto(`/chats/${await chatOf('Swept')}`)
  await page.getByTestId('talk-picker').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1)
  // swept: the server answers 404, whatever the browser still has of it
  await page.route('**/v1/threads/files/*', (route) => route.fulfill({ status: 404, body: '' }))
  await page.reload()
  await expect(page.getByTestId('talk-pictures')).toContainText('The factory no longer has it')
})

test('a draft picture that does not load once stays: only a 404 says it is gone', async ({ page }) => {
  await page.goto(`/chats/${await chatOf('Blip')}`)
  await page.getByTestId('talk-picker').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1)
  let asked = 0
  await page.route('**/v1/threads/files/*', (route) => {
    asked += 1
    return route.fulfill({ status: 503, body: '' })
  })
  await page.reload()
  // the image and the look past the cache have both been answered
  await expect.poll(() => asked).toBeGreaterThanOrEqual(2)
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1)
})

test('a new chat begins with a picture, and a picture still on its way holds Send', async ({ page }) => {
  let held = true
  await page.route('**/v1/threads/files', async (route) => {
    if (held) await route.abort('connectionrefused')
    else await route.continue()
  })
  await page.goto('/chats?for=argo')
  await page.getByTestId('talk-picker').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="sending"]')).toHaveCount(1)
  await newBox(page).fill('A new chat with a shot')
  await newBox(page).press('Enter')
  await expect(page.getByText('Still uploading')).toBeVisible()
  await expect(newBox(page)).toHaveValue('A new chat with a shot')
  held = false
  await expect(page.locator('[data-testid="talk-pictures"] [data-state="ready"]')).toHaveCount(1, { timeout: 15_000 })
  await newBox(page).press('Enter')
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  await expect(said(page, 'A new chat with a shot').getByTestId('talk-files').getByRole('img')).toHaveCount(1)
  expect(await filesOf('A new chat with a shot')).toEqual([1])
})

test('a half-written text stays with its chat while he opens another', async ({ page }) => {
  const one = await chatOf('Draft one')
  await chatOf('Draft two')
  await page.goto(`/chats/${one}`)
  await box(page).pressSequentially('Half a thought')
  await page
    .getByRole('link', { name: 'Chats' })
    .first()
    .click()
    .catch(() => page.goto('/chats'))
  const list = page.getByTestId('chat-list')
  await expect(page).toHaveURL(/\/chats$/)
  await list.getByRole('link', { name: /Draft two/ }).click()
  await expect(box(page)).toHaveValue('')
  await page.goto(`/chats/${one}`)
  await expect(box(page)).toHaveValue('Half a thought')
})

test('9,000 characters arrive whole', async ({ page }) => {
  const thread = await chatOf('Long')
  const long = `Long report. ${'word '.repeat(1797)}end`
  expect(long.length).toBeGreaterThan(9_000)
  await page.goto(`/chats/${thread}`)
  await write(page, long)
  await expect(page.getByTestId('talk-pending')).toHaveCount(0)
  expect(await rowsOf(long)).toHaveLength(1)
})

test('a cold link opens a chat that has ended, and a text held for a reason says so', async ({ page }) => {
  await page.goto(`/chats/${seeded().ended}`)
  await expect(said(page, 'Is the old import screen still there?')).toBeVisible()
  await expect(box(page)).toHaveAttribute('placeholder', 'Write, and it opens again')
  const thread = await chatOf('Held')
  await page.goto(`/chats/${thread}`)
  await write(page, 'Are you there?')
  await expect(said(page, 'Are you there?')).toContainText('Received')
  // the world's runner writes its own reason as it tries: the stuck one is written again until the page shows it
  const held = said(page, 'Are you there?').getByTestId('talk-held')
  await expect
    .poll(async () => {
      await withSql(
        async (sql) => sql`UPDATE factory.thread_messages SET held_why = 'stuck: no login' WHERE thread = ${thread}`,
      )
      return (await held.allInnerTexts()).join()
    })
    .toBe('Stuck: no login')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('older messages load on scrolling up and the line he reads stays', async ({ page }) => {
  // the page that loads ends a day before the one read begins, as when midnight falls between them: the day named then
  // must not move the line
  const thread = await withSql(async (sql) => {
    const made = await makeChat(sql, 'Five hundred', new Date(Date.now() - 600 * 60_000))
    await sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      SELECT 'many-' || ${made} || '-' || i, ${made}, 'thread', 'news', 'Line number ' || i,
        now() - interval '3 days' + i * interval '1 minute' - CASE WHEN i <= 450 THEN interval '1 day' ELSE interval '0' END
      FROM generate_series(1, 500) AS i`
    return made
  })
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`**/v1/threads/${thread}?before=*`, async (route) => {
    await held
    await route.continue()
  })
  await page.goto(`/chats/${thread}`)
  const scroller = page.getByRole('region', { name: 'Conversation' })
  // the rail says the newest line too: the talk is read in the conversation alone
  await expect(scroller.getByText('Line number 500', { exact: true })).toBeVisible()
  const top = scroller.getByText('Line number 451', { exact: true })
  // up to the top of what is held: the page before it is asked for, and held back here
  await expect
    .poll(async () => {
      await scroller.evaluate((node) => node.scrollBy(0, -2000))
      return (await top.count()) > 0 && (await scroller.evaluate((node) => node.scrollTop)) === 0
    })
    .toBe(true)
  await expect(top).toBeInViewport()
  const first = scroller.getByText('Line number 452', { exact: true })
  const before = (await first.boundingBox())?.y
  release()
  await expect(scroller.getByText('Line number 450', { exact: true })).toBeAttached()
  // to a pixel: a height held for the line above may round half a pixel another way, and a jump is a whole line
  await expect.poll(async () => Math.abs(((await first.boundingBox())?.y ?? 0) - (before ?? 0))).toBeLessThanOrEqual(1)
})

test('with no product on, the list and a chat say that chats are off', async ({ page }) => {
  await page.route(/\/v1\/threads(\?ended=\d+)?$/, (route) =>
    route.fulfill({ json: { threads: [], talks: 0, rest: [], used: [], newProducts: [], on: [] } }),
  )
  await page.route('**/v1/threads/999999', (route) =>
    route.fulfill({ status: 404, json: { error: 'no chat 999999', code: 'not_found' } }),
  )
  await page.goto('/chats')
  await expect(page.getByText('Chats are off')).toBeVisible()
  await expect(newBox(page)).toHaveCount(0)
  await page.goto('/chats/999999')
  await expect(page.getByText('Chats are off')).toBeVisible()
  // a chat whose last read is held: the empty list still takes its box away
  await page.goto(`/chats/${seeded().day}`)
  await expect(page.getByText('Chats are off')).toBeVisible()
  await expect(box(page)).toHaveCount(0)
})

/** A plan of `project` with its rows, as a sync stores them; `built` of them are over. */
const storePlan = (sql: SQL, project: string, plan: string, name: string, rows: number) =>
  sql.begin(async (tx) => {
    const id = `${project}/${plan}`
    await tx`
      INSERT INTO factory.plans (id, project, plan, blob, commit, synced_at, name, title, outcome)
      VALUES (${id}, ${project}, ${plan}, 'seed', 'seed', now(), ${name}, ${name}, 'I answer a mail with one thumb')`
    for (let n = 1; n <= rows; n++)
      await tx`
        INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
        VALUES (${project}, ${`${plan}-${n}`}, ${plan}, ${`docs/plan/${plan}/${n}.yaml`}, true, 'seed', 'seed',
          ${{ title: `Step ${n}` }}::jsonb, ${{ why: 'it is needed' }}::jsonb, now())`
  })

/** Issues filed from rows of a plan: in work, or closed as done. */
const storeStepIssues = (sql: SQL, project: string, keys: readonly string[], state: 'working' | 'closed') =>
  sql.begin(async (tx) => {
    for (const key of keys) {
      const id = `issue_99${key.replace(/\D/g, '').padStart(3, '0')}`
      await tx`
        INSERT INTO factory.issues (id, repo, state, version, title, outcome)
        VALUES (${id}, ${project}, ${state}, 1, ${`Step ${key}`}, ${state === 'closed' ? 'done' : null})`
      await tx`
        INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at)
        VALUES (${project}, ${key}, ${id}, now())`
      // a real Issue moves by its events, which the change stream says; rows written here say nothing by themselves
      await tx`SELECT factory.note_change('issue', ${id}, 'filed', '{}')`
    }
  })

/** The landing of a plan by the chat's agent, as its act is stored. */
const storeLanding = (
  sql: SQL,
  thread: number,
  message: number,
  detail: { plan: string; commit: string; added: number; changed: number; dropped: number; dollars: number },
) =>
  sql`
    INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
    VALUES (${thread}, 'plan.landed', ${`${detail.plan}@${detail.commit}`}, ${message}, ${detail}::jsonb, now())`

const statusEvents = (plan: string): Promise<{ kind: string; actor: string }[]> =>
  withSql(async (sql) => [
    ...(await sql`SELECT kind, actor FROM factory.plan_events WHERE plan_id = ${plan} ORDER BY id`),
  ])

test('a landed plan is a card that moves, stops and goes on, and a later landing adds a line', async ({ page }) => {
  const thread = await chatOf('Answer mail on the phone')
  const plan = 'argo/phone'
  const said = await withSql(async (sql) => {
    await storePlan(sql, 'argo', 'phone', 'Answer mail on the phone', 12)
    await storeStepIssues(sql, 'argo', ['phone-1', 'phone-2'], 'working')
    const at = new Date()
    const n = await addMessage(sql, thread, {
      id: 'card-ask',
      kind: 'message',
      author: 'owner',
      text: 'I want to answer mails from the phone.',
      at,
      answeredAt: at,
    })
    await addMessage(sql, thread, {
      id: `thread:answer:${n}`,
      kind: 'answer',
      author: 'thread',
      text: 'Out. This is the plan, it runs already.',
      at,
      to: n,
    })
    await storeLanding(sql, thread, n, { plan, commit: 'a'.repeat(40), added: 12, changed: 0, dropped: 0, dollars: 8 })
    // as a landing does: the chat holds the plan, so its head and its line count its steps
    await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', 'phone', ${at})`
    return n
  })
  // a phone draws no side: the plan is the card there
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}`)
  const card = page.getByTestId('talk-plan')
  await expect(card).toContainText('Answer mail on the phone')
  await expect(card).toContainText('12 steps, about 8 dollars')
  await expect(page.getByTestId('talk-plan-built')).toHaveText('0 of 12 shipped')
  await expect(page.getByTestId('talk-head')).toContainText('changes are done')
  await expect(page.getByTestId('plan-legend')).toContainText('2 at work')
  await expect(page.getByTestId('talk-line')).toContainText('2 agents at work')
  await withSql((sql) => storeStepIssues(sql, 'argo', ['phone-3', 'phone-4', 'phone-5'], 'closed'))
  await expect(page.getByTestId('talk-plan-built')).toHaveText('3 of 12 shipped', { timeout: 30_000 })

  await card.getByRole('button', { name: 'Stop the plan' }).click()
  await expect(page.getByTestId('talk-plan-stands')).toHaveText(
    'Stopped. Agents at work finish what they have: 2 steps',
  )
  expect(await statusEvents(plan)).toEqual([{ kind: 'paused', actor: 'owner' }])
  await card.getByRole('button', { name: 'Go on' }).click()
  await expect(card.getByRole('button', { name: 'Stop the plan' })).toBeVisible()
  // beside the side that shows its steps the plan stands inside the turn's line
  await page.setViewportSize({ width: 1280, height: 800 })
  await page
    .getByTestId('talk-turn')
    .getByRole('button', { name: /ordered/ })
    .click()
  const line = page.getByTestId('talk-plan-line')
  await expect(line).toContainText('3 of 12')
  await expect(line.getByRole('button', { name: 'Stop the plan' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await statusEvents(plan)).map((event) => event.kind)).toEqual(['paused', 'resumed'])

  await withSql((sql) =>
    storeLanding(sql, thread, said, { plan, commit: 'b'.repeat(40), added: 2, changed: 0, dropped: 1, dollars: 2 }),
  )
  await expect(page.getByTestId('talk-plan-later')).toHaveText('2 steps added, 1 dropped')
  await expect(card).toHaveCount(1)
})

test('a plan held before its first step waits for his start, and Start lets it go', async ({ page }) => {
  const thread = await chatOf('Held before it began')
  const plan = await withSql(async (sql) => {
    const ref = 'argo/held-start'
    await storePlan(sql, 'argo', 'held-start', 'Answer mail later', 3)
    await sql`
      INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', 'held-start', now())`
    const at = new Date()
    const n = await addMessage(sql, thread, {
      id: 'held-start-said',
      kind: 'message',
      author: 'owner',
      text: 'Plan it.',
      at,
      answeredAt: at,
    })
    await storeLanding(sql, thread, n, {
      plan: ref,
      commit: 'd'.repeat(40),
      added: 3,
      changed: 0,
      dropped: 0,
      dollars: 3,
    })
    return ref
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}`)
  const card = page.getByTestId('talk-plan')
  await card.getByRole('button', { name: 'Stop the plan' }).click()
  await expect(card).toContainText('if it starts now')
  await card.getByRole('button', { name: 'Change it in words' }).click()
  await expect(page.getByRole('button', { name: /Answer mail later/ }).last()).toBeVisible()
  await card.getByRole('button', { name: 'Start 3 steps' }).click()
  await expect(card.getByRole('button', { name: 'Stop the plan' })).toBeVisible()
  expect((await statusEvents(plan)).map((event) => event.kind)).toEqual(['paused', 'resumed'])
  await withSql((sql) => dropPlans(sql, ['held-start']))
})

test('a plan landed from Just talk stays a line: the talk shows no plan and no progress', async ({ page }) => {
  await withSql(async (sql) => {
    const [row] = await sql`SELECT thread::int AS thread FROM factory.threads WHERE standing`
    const thread = Number(row.thread)
    await storePlan(sql, 'argo', 'talked', 'Plan from the talk', 3)
    const at = new Date()
    const n = await addMessage(sql, thread, {
      id: 'talk-do-that',
      kind: 'message',
      author: 'owner',
      text: 'Do that, please.',
      at,
      answeredAt: at,
    })
    await storeLanding(sql, thread, n, {
      plan: 'argo/talked',
      commit: 'c'.repeat(40),
      added: 3,
      changed: 0,
      dropped: 0,
      dollars: 1,
    })
  })
  await page.goto(`/chats/${await oldTalk()}`)
  await said(page, 'Do that, please.')
    .getByRole('button', { name: /3 steps ordered/ })
    .click()
  await expect(said(page, 'Do that, please.')).toContainText('Landed the plan')
  await expect(page.getByTestId('talk-plan')).toHaveCount(0)
})

test('what was decided stands under the plan: Undo clicked twice is one message, Change sends nothing', async ({
  page,
}) => {
  const thread = await chatOf('Undo a choice')
  await withSql(async (sql) => {
    await storePlan(sql, 'argo', 'choices', 'Choices', 1)
    await sql`
      UPDATE factory.plans SET decided = ${[{ date: '2026-12-01', words: 'One thumb' }]}::jsonb
      WHERE id = 'argo/choices'`
    await sql`
      UPDATE factory.plan_rows SET facts = ${{ decided: 'The bar sits at the bottom. Speaking uses Iris.' }}::jsonb
      WHERE project = 'argo' AND plan = 'choices'`
    await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', 'choices', now())`
  })
  await page.goto(`/chats/${thread}?tab=plan`)
  await expect(page.getByTestId('plan-said')).toContainText('One thumb')
  const line = page.getByTestId('plan-decided').getByRole('listitem').filter({ hasText: 'The bar sits at the bottom.' })
  await line.getByRole('button', { name: 'Undo' }).dblclick()
  await expect(line).toContainText('Asked to undo')
  const stored = () =>
    withSql(async (sql) => [...(await sql`SELECT text, plan FROM factory.thread_messages WHERE thread = ${thread}`)])
  await expect.poll(async () => (await stored()).length).toBe(1)
  expect(await stored()).toEqual([
    { text: 'Undo this in Choices: The bar sits at the bottom (row choices-1)', plan: 'argo/choices' },
  ])

  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(box(page)).toBeFocused()
  await expect(page.getByRole('list', { name: /about/i })).toContainText('Choices')
  expect(await stored()).toHaveLength(1)

  // on a phone the box is not drawn until Change has switched to the talk
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/chats/${thread}?tab=plan`)
  await page.getByRole('button', { name: 'Change', exact: true }).click()
  await expect(box(page)).toBeFocused()
})

test('a click on words he said pages back to a message older than the page read', async ({ page }) => {
  const thread = await chatOf('Words said long ago')
  await withSql(async (sql) => {
    await storePlan(sql, 'argo', 'longago', 'Long ago', 1)
    await sql`
      UPDATE factory.plans SET decided = ${[{ date: '2026-12-01', words: 'Only one thumb' }]}::jsonb
      WHERE id = 'argo/longago'`
    await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', 'longago', now())`
    for (let i = 0; i < 80; i++)
      await addMessage(sql, thread, {
        id: `long-ago-${i}`,
        kind: 'message',
        author: 'owner',
        text: i === 0 ? 'Only one thumb, please.' : `Later line ${i}`,
        at: new Date(Date.now() - (80 - i) * 60_000),
        answeredAt: new Date(),
      })
  })
  await page.goto(`/chats/${thread}?tab=plan`)
  await page.getByTestId('plan-said').getByRole('button', { name: 'Only one thumb' }).click()
  await expect(said(page, 'Only one thumb, please.')).toBeInViewport()
})

test('a plan row opens its plan by a click anywhere on it', async ({ page }) => {
  const thread = await chatOf('Seven plans')
  await withSql(async (sql) => {
    for (let i = 1; i <= 7; i++) {
      await storePlan(sql, 'argo', `row-${i}`, `Row plan ${i}`, 1)
      await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', ${`row-${i}`}, now())`
    }
  })
  await withSql((sql) => storeStepIssues(sql, 'argo', ['row-3-1'], 'closed'))
  await page.goto(`/chats/${thread}?tab=plan`)
  const row = page.getByTestId('plan-row').filter({ hasText: 'Row plan 3' })
  // a change linked below a row's line is its own thing and never the row's: the plan's name opens no change's menu
  await row.evaluate((li) => {
    const below = document.createElement('div')
    below.dataset.slot = 'row-list-below'
    below.innerHTML = '<a href="/issues/99031">a change</a>'
    li.append(below)
  })
  await row.getByRole('link', { name: 'a change' }).click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await row.getByText('Row plan 3').click({ button: 'right' })
  await expect(page.getByRole('menu')).toHaveText('Open')
  await page.keyboard.press('Escape')
  // the line under the name, at its far end: the marks below it keep their own press
  const box = await row.boundingBox()
  await row.click({ position: { x: (box?.width ?? 40) - 40, y: 36 } })
  await expect(page.getByTestId('plan-rows')).toBeHidden()
  await expect(page).toHaveURL(/plan=argo(%2F|\/)row-3/)
})

test('a chat with no message says so in the talk', async ({ page }) => {
  const thread = await chatOf('Nothing in it yet')
  await page.goto(`/chats/${thread}`)
  await expect(page.getByTestId('talk-empty')).toHaveText('Nothing said yet')
})

test('an Issue the chat filed is a card of one line, with Stop only while a lead has it', async ({ page }) => {
  const thread = await chatOf('One step')
  await withSql(async (sql) => {
    // the ids are fixed: a repeat on the same database starts from none of them
    await sql`DELETE FROM factory.planning_filed_rows WHERE issue_id IN ('issue_99901', 'issue_99902')`
    await sql`DELETE FROM factory.issues WHERE id IN ('issue_99901', 'issue_99902')`
    await storeStepIssues(sql, 'argo', ['card-901'], 'working')
    await sql`
      INSERT INTO factory.issues (id, repo, state, version, title)
      VALUES ('issue_99902', 'argo', 'queued', 1, 'Show the sender')`
    const at = new Date()
    for (const target of ['issue_99901', 'issue_99902'])
      await sql`
        INSERT INTO factory.thread_acts (thread, act, target, detail, at)
        VALUES (${thread}, 'issue.new', ${target}, '{}'::jsonb, ${at})`
  })
  const asked: string[] = []
  await page.route('**/issues/issue_99901/pause', async (route) => {
    asked.push(route.request().postData() ?? '')
    await route.abort('connectionrefused')
  })
  await page.route('**/issues/99901/pause', async (route) => {
    asked.push(route.request().postData() ?? '')
    await route.abort('connectionrefused')
  })
  await page.goto(`/chats/${thread}`)
  const running = page.getByTestId('talk-issue').filter({ hasText: 'Step card-901' })
  const queued = page.getByTestId('talk-issue').filter({ hasText: 'Show the sender' })
  // beside the side the two orders of one moment share a line, which opens them
  const lines = page.getByRole('button', { name: /2 changes ordered/ })
  await expect(lines).toHaveCount(1)
  const openLines = async () => {
    for (const line of await lines.all()) if ((await line.getAttribute('data-open')) === null) await line.click()
  }
  await openLines()
  await expect(running).toContainText('At work')
  await expect(queued).toContainText('Queued')
  // on a phone a long title is cut to the one line of its card
  await page.setViewportSize({ width: 390, height: 844 })
  const title = queued.getByRole('link')
  await expect(title).toHaveCSS('text-overflow', 'ellipsis')
  // the narrower window draws the talk again, so the row may be replaced under a single try
  await expect(async () => {
    await title.scrollIntoViewIfNeeded()
    expect((await title.boundingBox())?.height).toBeLessThan(30)
  }).toPass()
  // a phone has cards and no lines: the lines standing again says the wider window has drawn
  await expect(lines).toHaveCount(0)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(lines).toHaveCount(1)
  // the wider window draws the talk again with its lines closed: open them until the new rows stand
  await expect(async () => {
    await openLines()
    await expect(running.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 1_000 })
  }).toPass()
  await expect(queued.getByRole('button')).toHaveCount(0)
  await running.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Not stopped').first()).toBeVisible()
  expect(asked).toEqual([JSON.stringify({ reason: 'stopped in the chat' })])
  // the listener forwards it: the API answers in its own words, never "read only"
  const answered = await page.request.post('/issues/99902/pause', {
    headers: { 'content-type': 'application/json' },
    data: { reason: 'stopped in the chat' },
  })
  expect([403, 405]).not.toContain(answered.status())
})

test.describe('on the mini itself', () => {
  test.use({ extraHTTPHeaders: {} })

  test('the page reads and a send is refused in words', async ({ page }) => {
    await page.goto(`/chats/${seeded().day}`)
    await expect(said(page, 'Where does the queue stand?')).toBeAttached()
    await write(page, 'From the mini.')
    await expect(page.getByTestId('talk-pending')).toContainText(
      'Write from another device: on the mini the factory cannot tell you from a program.',
    )
    expect(await rowsOf('From the mini.')).toHaveLength(0)
  })
})

test('the agent’s sentences stand under his message while it works, and fold away after the answer', async ({
  page,
}) => {
  const thread = await chatOf('At work')
  const start = Date.now() - 60_000
  const asked = await withSql(async (sql) => {
    for (let i = 0; i < 30; i++)
      await addMessage(sql, thread, {
        id: `work-${thread}-${i}`,
        kind: 'news',
        author: 'thread',
        text: `Earlier line ${i}`,
        at: new Date(start - (60 - i) * 60_000),
      })
    const n = await addMessage(sql, thread, {
      id: `work-${thread}`,
      kind: 'message',
      author: 'owner',
      text: 'Why is the queue slow?',
      at: new Date(start),
    })
    await atWork(sql, thread, n, new Date(start))
    return n
  })
  await page.goto(`/chats/${thread}`)
  await expect(said(page, 'Why is the queue slow?')).toBeVisible()
  await hearChat(thread, Date.now(), says('Looking at the queue.'), ...reads('src/queue.ts'), ...reads('src/slots.ts'))
  const work = page.getByTestId('talk-work')
  await expect(work.getByText('Looking at the queue.')).toBeVisible()
  await hearChat(thread, Date.now(), says('Both files are read.'))
  await expect(work.getByText('Read 2 files')).toBeVisible()
  await expect(work.getByText('src/queue.ts')).toHaveCount(0)
  await hearChat(thread, Date.now(), ...helper('h1', 'Count the slots'), ...helper('h2', 'Read the log'))
  const helpers = work.getByRole('button', { name: '2 helpers at work' })
  // opening it brings the clicked line back into view a moment later: under load that moment comes after the scroll below
  await helpers.evaluate((line) => {
    const own = line.scrollIntoView.bind(line)
    line.scrollIntoView = (to) => {
      own(to)
      line.dataset.broughtBack = ''
    }
  })
  await helpers.click()
  await expect(work.getByText('Count the slots')).toBeVisible()
  await expect(helpers).toHaveAttribute('data-brought-back')

  // scrolled up, he stays where he is while more arrives
  const scroller = page.getByRole('region', { name: 'Conversation' })
  const old = page.getByText('Earlier line 8', { exact: true })
  await old.scrollIntoViewIfNeeded()
  await scroller.evaluate((node) => node.scrollBy(0, -20))
  // the rows out of view are sized as they are first laid out: read his place once it stands still
  let before: number | undefined
  await expect
    .poll(async () => {
      const last = before
      before = (await old.boundingBox())?.y
      // a row not laid out has no place, and two readings of none are not a place that stands still
      return before !== undefined && before === last
    })
    .toBe(true)
  await expect(old).toBeInViewport()
  await hearChat(thread, Date.now(), says('The slots are full.'))
  await expect(page.getByText('The slots are full.')).toBeAttached()
  await expect.poll(async () => Math.abs(((await old.boundingBox())?.y ?? 0) - (before ?? 0))).toBeLessThan(2)

  await hearChat(thread, Date.now(), says('Two checks run at once.'))
  await answer({ n: asked, thread, author: 'owner' }, 'Two checks run at once.')
  const worked = page.getByTestId('talk-turn')
  await expect(worked.getByRole('button', { name: /^Worked / })).toBeAttached()
  // the rail shows a chat's sentence too: count in the conversation
  await expect(scroller.getByText('Two checks run at once.')).toHaveCount(1)
  await expect(scroller.getByText('Looking at the queue.')).toHaveCount(0)
  const trigger = worked.getByRole('button', { name: /^Worked / })
  await trigger.click()
  await expect(worked.getByText('Looking at the queue.')).toBeVisible()
  await expect(trigger).toBeInViewport()
  await expect(scroller.getByText('Two checks run at once.')).toHaveCount(1)
})

test('a hidden tab of a chat at work asks nothing for five seconds', async ({ page }) => {
  const thread = await chatOf('Hidden')
  await withSql(async (sql) => {
    const n = await addMessage(sql, thread, {
      id: `hidden-${thread}`,
      kind: 'message',
      author: 'owner',
      text: 'Still there?',
      at: new Date(),
    })
    await atWork(sql, thread, n, new Date())
  })
  await page.goto(`/chats/${thread}`)
  await expect(page.getByTestId('talk-line')).toContainText('Working')
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(1_500)
  const asked: string[] = []
  page.on('request', (request) => asked.push(new URL(request.url()).pathname))
  await page.waitForTimeout(5_000)
  expect(asked.filter((path) => /^\/v1\/(sessions|threads\/\d)/.test(path))).toEqual([])
})

/** 40 products in three of his groups, as the list answers them: one of them over several repos. */
const forty = [
  ...Array.from({ length: 13 }, (_, i) => ['Tooling', `tool-${i + 1}`]),
  ...Array.from({ length: 13 }, (_, i) => ['Personal', `own-${i + 1}`]),
  ...Array.from({ length: 14 }, (_, i) => ['Apps', `app-${i + 1}`]),
].map(([group = '', slug = '']) => ({
  product: slug,
  name: slug,
  group,
  repos: slug === 'app-14' ? ['app-14', 'gadget-server'] : [slug],
}))

/** The real list of chats with 40 products on. */
const withForty = (page: Page) =>
  page.route('**/v1/threads', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const answer = await route.fetch()
    await route.fulfill({ response: answer, json: { ...(await answer.json()), on: forty, newProducts: [] } })
  })

const forButton = (page: Page) => page.locator('[data-slot="combobox-trigger"][aria-label^="For: "]')
const find = (page: Page) => page.getByPlaceholder('Search', { exact: true })
const row = (page: Page, name: string) =>
  page.getByRole('option').filter({ has: page.getByText(name, { exact: true }) })

test('a work repo is a product to choose like any other', async ({ page }) => {
  await page.goto('/chats?for=argo')
  await expect(forButton(page)).toHaveAccessibleName('For: argo')
  await forButton(page).click()
  await expect(row(page, 'argo').first()).toBeVisible()
  await expect(row(page, 'chat').first()).toBeVisible()
})

test('a new name in "For" begins a chat that stands in the rail under it', async ({ page }) => {
  await page.goto('/chats?for=argo')
  await forButton(page).click()
  await find(page).fill('Garden')
  await page.keyboard.press('Enter')
  await expect(forButton(page)).toHaveAccessibleName('For: New: Garden')
  await newBox(page).fill('A plan for my garden.')
  await newBox(page).press('Enter')
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  // the rail lists it under its new name, which has no page yet
  const rail = page.locator('[data-slot="shell-rail-list"]')
  await expect(rail.locator('[data-slot="shell-rail-list-head"]', { hasText: 'Garden' })).toBeVisible()
  await page.goto('/chats')
  await expect(page.getByTestId('chat-list').locator('[data-chat]', { hasText: 'A plan for my' })).toContainText(
    'Garden',
  )

  // the name stays in the list, once, for the next chat
  await page.goto('/chats?for=argo')
  await forButton(page).click()
  await expect(row(page, 'Garden')).toHaveCount(1)
  await expect(row(page, 'Garden')).toContainText('no repo yet')
})

/** The box's words reach the store 200 ms after he types: a choice made before then reads the store as it was. */
const draftStored = (page: Page, draft: string) =>
  expect
    .poll(async () => {
      const all = await page.evaluate(() => Object.entries(localStorage))
      return all.some(([key, value]) => key.endsWith('talk:draft:new') && value.includes(draft))
    })
    .toBe(true)

/** The composer reports what is typed a little later: waits until the device holds it, and what is kept with it. */
const stored = (page: Page, draft: string, kept: boolean) =>
  expect
    .poll(async () => {
      const all = await page.evaluate(() => Object.entries(localStorage))
      const of = (name: string) => all.find(([key]) => key.endsWith(name))?.[1] ?? ''
      return [of('talk:draft:new').includes(draft), of('talk:for:draft').includes('-')]
    })
    .toEqual([true, kept])

test('keys alone find a product by a repo of it, and the draft stays', async ({ page }) => {
  await withForty(page)
  await page.goto('/chats?for=own-2')
  await newBox(page).fill('Half a wish')
  await draftStored(page, 'Half a wish')
  await expect(forButton(page)).toHaveAccessibleName('For: own-2')
  await forButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(find(page)).toBeFocused()
  await expect(page.getByRole('group', { name: 'Tooling' })).toBeVisible()
  await page.keyboard.type('gadget-server')
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(forButton(page)).toHaveAccessibleName('For: own-2, app-14')
  await expect(newBox(page)).toHaveValue('Half a wish')

  await forButton(page).press('Enter')
  await expect(find(page)).toBeFocused()
  await page.keyboard.type('tool-2')
  await expect(page.getByRole('listbox').getByRole('option').first()).toContainText('tool-2')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(find(page)).toHaveCount(0)
  await expect(forButton(page)).toHaveAccessibleName('For: own-2, app-14, tool-2')

  // the choice is the draft's: it outlasts a reload and the page he came from
  await page.goto('/chats?for=own-2')
  await expect(forButton(page)).toHaveAccessibleName('For: own-2, app-14, tool-2')
  await expect(newBox(page)).toHaveValue('Half a wish')
  await newBox(page).fill('')
  await stored(page, '', false)
  // with the box emptied the choice is gone: the page he comes from says it again, also once he writes
  await page.goto('/chats?for=own-3')
  await expect(forButton(page)).toHaveAccessibleName('For: own-3')
  await newBox(page).fill('Another wish')
  await stored(page, 'Another wish', true)
  await page.goto('/chats?for=own-4')
  await expect(forButton(page)).toHaveAccessibleName('For: own-3')
  await newBox(page).fill('')
})

test('several products are checked rows and one button', async ({ page }) => {
  await withForty(page)
  let sent: { product: string | null; products: string[] } | undefined
  await page.route('**/v1/threads', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    sent = route.request().postDataJSON()
    await route.abort('connectionrefused')
  })
  await page.goto('/chats?for=tool-1')
  await forButton(page).click()
  await row(page, 'own-1').click()
  await row(page, 'app-1').click()
  await expect(row(page, 'own-1')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(forButton(page)).toHaveAccessibleName('For: tool-1, own-1, app-1')
  await newBox(page).fill('All three of them')
  await newBox(page).press('Enter')
  await expect.poll(() => sent).toMatchObject({ product: null, products: ['tool-1', 'own-1', 'app-1'] })
})

test.describe('by touch, on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the list has rows a finger hits, scrolls, and keeps its last row in view', async ({ page }) => {
    await withForty(page)
    await page.goto('/chats?for=tool-1')
    await forButton(page).tap()
    await expect(page.getByRole('dialog', { name: 'For: tool-1' })).toBeVisible()
    const target = row(page, 'app-9')
    await target.scrollIntoViewIfNeeded()
    expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await target.tap()
    await expect(target).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Escape')
    await expect(forButton(page)).toHaveAccessibleName('For: tool-1, app-9')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test('Stop holds the message, Go on lets it go again, without a reload', async ({ page }) => {
  const thread = await chatOf('Stopped')
  await page.goto(`/chats/${thread}`)
  await write(page, 'Count the open Issues.')
  await expect(said(page, 'Count the open Issues.')).toContainText('Received')
  await page.getByRole('button', { name: 'Stop answering' }).click()
  await expect(said(page, 'Count the open Issues.')).toContainText('You stopped this')
  await expect(page.getByRole('button', { name: 'Stop answering' })).toHaveCount(0)
  await said(page, 'Count the open Issues.').getByRole('button', { name: 'Go on' }).click()
  await expect(said(page, 'Count the open Issues.')).toContainText('Received')
  await expect(page.getByRole('button', { name: 'Stop answering' })).toBeVisible()
})

test("said from a product's setup, the toast leads to the chat and the answer stands there", async ({ page }) => {
  await page.goto('/products/argo/setup?repo=argo')
  await page.getByRole('list', { name: 'Findings' }).getByRole('button', { name: 'Fix it now' }).first().dblclick()
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page).toHaveURL(/\/chats\/\d+$/)
  const sent = page.getByText(/^Fix now in/).first()
  await expect(sent).toBeVisible()
  const text = (await sent.innerText()).trim()
  await expect(said(page, text)).toContainText('Received')
  const rows = await rowsOf(text)
  expect(rows).toHaveLength(1)
  const [asked] = rows
  if (!asked) throw new Error('not stored')
  expect(asked.author).toBe('owner')
  await answer(asked, 'It waits for a free place.')
  await expect(said(page, text)).toContainText('It waits for a free place.')
})

test('a stored line about the queue or the pace is drawn in no chat', async ({ page }) => {
  const thread = await chatOf('Keep the queue short')
  await withSql(async (sql) => {
    await sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES ('trace:cure:next:e2e', ${thread}, 'factory', 'note', 'Its cure goes next: Trim the slot queue', now()),
        ('thread:pace:e2e', ${thread}, 'factory', 'news', 'Nothing is limited.', now()),
        ('trace:fault:began:e2e', ${thread}, 'factory', 'note', 'Argo is down since 14:00', now())`
  })
  await page.goto(`/chats/${thread}`)
  await expect(page.getByTestId('talk-note')).toHaveText(['Argo is down since 14:00'])
  await expect(page.getByText('Nothing is limited.')).toHaveCount(0)
})

test.describe('the results of a chat', () => {
  const seed = (first: number) => withSql((sql) => seedResults(sql, process.env.E2E_DATA_DIR ?? '', first))

  test.use({ viewport: { width: 1800, height: 1200 } })

  test('a result stands beside the talk, fills the window on one click and Escape goes back', async ({ page }) => {
    const { thread } = await seed(8101)
    await page.goto(`/chats/${thread}`)
    await page
      .getByRole('button', { name: /ordered/ })
      .first()
      .click()
    await page.getByRole('button', { name: 'Look at it' }).first().click()
    await expect(page).toHaveURL(/tab=result/)
    const result = page.getByTestId('talk-result')
    await expect(result).toContainText('Mail: the desk, newest mail open')
    await expect(page.getByTestId('result-tried')).toHaveText('Live on the mini, tried live')
    await expect(result.getByRole('link', { name: 'Open the real page' })).toHaveAttribute('target', '_blank')
    await expect(page.getByTestId('result-pin')).toHaveCount(3)

    await result.getByRole('button', { name: 'Full size' }).click()
    const full = page.getByTestId('result-full').getByTestId('result-picture')
    await expect.poll(async () => (await full.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(1780)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('result-full')).toHaveCount(0)
    await expect(page).toHaveURL(/tab=result/)

    await page.goto(`/chats/${thread}?tab=result&issue=8103`)
    await expect(page.getByTestId('result-address')).toContainText('https://app.example.test/export')
    await page.goto(`/chats/${thread}?tab=result&issue=8102`)
    await expect(page.getByTestId('result-tried')).toHaveText('Tested, not tried live')
  })

  test('the results stand as pictures and rows, and one opens with its way back', async ({ page }) => {
    const { thread } = await seed(8191)
    await page.goto(`/chats/${thread}?tab=result`)
    const results = page.getByTestId('chat-results')
    await expect(results.getByRole('img').first()).toBeVisible()
    await expect(results.getByRole('link', { name: 'Open the real page' })).toHaveAttribute('target', '_blank')
    await results.getByRole('button', { name: 'Open Mail: the desk, newest mail open' }).click()
    await expect(page.getByTestId('talk-result')).toContainText('Mail: the desk, newest mail open')
    await page.getByRole('button', { name: 'All results' }).click()
    await expect(results).toBeVisible()
  })

  test('only a result whose picture is kept asks for it', async ({ page }) => {
    const { thread } = await seed(8181)
    // issue 8182's ship names a picture this host does not hold
    await withSql(
      async (sql) => sql`
        UPDATE factory.issue_events SET payload = jsonb_set(payload, '{picture}', to_jsonb(${`${'0'.repeat(64)}.png`}::text))
        WHERE issue_id = 'issue_8182' AND kind = 'shipped'`,
    )
    const asked: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path.endsWith('/picture')) asked.push(path)
    })

    await page.goto(`/chats/${thread}?tab=result&issue=8182`)
    await expect(page.getByTestId('result-gone')).toBeVisible()
    // and one whose ship named none
    await page.goto(`/chats/${thread}?tab=result&issue=8183`)
    await expect(page.getByTestId('result-address')).toBeVisible()
    expect(asked).toEqual([])

    await page.goto(`/chats/${thread}?tab=result&issue=8181`)
    await expect(page.getByTestId('result-picture')).toBeVisible()
    expect(asked).toContain('/v1/issues/8181/picture')
  })

  test('a batch of marks reads in the talk and at its result, and an answer arrives by itself', async ({ page }) => {
    const { thread, marks } = await seed(8111)
    await page.goto(`/chats/${thread}?tab=result&issue=8111`)
    const talk = page.getByTestId('talk-message').filter({ has: page.getByTestId('talk-mark') })
    const tab = page.getByTestId('talk-result')
    await expect(talk.getByTestId('talk-mark')).toHaveCount(3)
    // open ones first
    await expect(talk.getByTestId('talk-mark').last()).toContainText('not marked as read')
    await expect(talk.getByTestId('talk-mark').last().getByTestId('mark-note')).toContainText('Two seconds')
    await expect(talk.getByTestId('talk-mark').last().getByRole('img')).toHaveCount(2)
    await expect(talk).toContainText('Crop failed: the page did not load')
    await expect(talk).toContainText('Being fixed as Issue 8113')
    await expect(tab.getByTestId('talk-mark')).toHaveCount(3)

    await withSql(
      async (sql) => sql`
        UPDATE factory.marks SET disposition = 'applied', note = 'The newest mail opens whole.', answered_at = now(),
          rev = nextval('factory.marks_rev')
        WHERE n = ${marks.open}`,
    )
    await expect(talk).toContainText('The newest mail opens whole.', { timeout: 15_000 })
    await expect(tab.locator(`[data-mark="mark_${marks.open}"]`)).toContainText('Answered', { timeout: 15_000 })
  })

  /** What was said with points in a chat. */
  const pointed = (thread: number) =>
    withSql(async (sql) => {
      const rows = await sql`
        SELECT text, points FROM factory.thread_messages WHERE thread = ${thread} AND points IS NOT NULL`
      return [...rows] as { text: string; points: { issue: number; points: { n: number; w?: number }[] } }[]
    })

  test('a tap and a drag with the mouse are points of one message, and Esc takes one back', async ({ page }) => {
    const { thread } = await seed(8131)
    await page.goto(`/chats/${thread}?tab=result&issue=8131`)
    const surface = page.getByTestId('result-surface')
    const box = await surface.boundingBox()
    if (!box) throw new Error('no picture')
    await surface.click({ position: { x: box.width * 0.3, y: box.height * 0.3 } })
    await page.keyboard.type('too small')
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.type('cut off')
    await surface.click({ position: { x: box.width * 0.8, y: box.height * 0.2 } })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('result-point')).toHaveCount(2)
    // under Full size the key closes it and takes no point
    await page.getByRole('button', { name: 'Full size' }).click()
    // a press on the picture leaves the focus on nothing
    await page.getByTestId('result-full').getByTestId('result-picture').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('result-full')).toHaveCount(0)
    await expect(page.getByTestId('result-point')).toHaveCount(2)
    // while the picture goes up nothing more can be set, as the draft is emptied once it has
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/v1/threads/files', async (route) => {
      await held
      await route.continue()
    })
    await page.getByRole('button', { name: 'Send 2 points' }).click()
    await surface.click({ position: { x: box.width * 0.1, y: box.height * 0.1 }, force: true })
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('result-point')).toHaveCount(2)
    release()
    await expect(page.getByTestId('talk-points')).toBeVisible()
    await expect.poll(async () => (await pointed(thread)).length).toBe(1)
    const [sent] = await pointed(thread)
    expect(sent?.text).toBe('1. too small\n2. cut off')
    expect(sent?.points.issue).toBe(8131)
    expect(sent?.points.points.map((one) => one.w !== undefined)).toEqual([false, true])

    const message = (await rowsOf('1. too small\n2. cut off'))[0]
    if (!message) throw new Error('not stored')
    await answer(message, '1. Larger now.\n2. Shows whole.')
    await page.getByRole('button', { name: 'Open the points' }).click()
    await expect(page.getByTestId('result-point-row')).toHaveCount(2)
    await expect(page.getByTestId('result-point-row').first()).toContainText('Larger now.', { timeout: 15_000 })
    await page.getByRole('button', { name: 'Back to the result' }).click()
    await expect(page.getByTestId('result-surface')).toBeVisible()
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('two points by touch are one message, and unsent ones outlive a reload', async ({ page }) => {
      const { thread } = await seed(8141)
      await page.goto(`/chats/${thread}?tab=result&issue=8141`)
      const surface = page.getByTestId('result-surface')
      // it has no height until the picture has loaded, and a swipe over nothing scrolls nothing
      await expect(surface).toBeVisible()
      const first = await surface.boundingBox()
      if (!first) throw new Error('no picture')
      // where the picture stands now: a reload may move it
      let box: NonNullable<typeof first> = first
      const cdp = await page.context().newCDPSession(page)
      const swipe = async (from: [number, number], to: [number, number]) => {
        const touch = (share: number) => [
          {
            x: box.x + box.width * (from[0] + (to[0] - from[0]) * share),
            y: box.y + box.height * (from[1] + (to[1] - from[1]) * share),
          },
        ]
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(0) })
        for (const share of [0.25, 0.5, 0.75, 1])
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(share) })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      }
      // up the picture is a scroll and sets nothing
      await swipe([0.5, 0.9], [0.5, 0.1])
      await expect.poll(async () => (await surface.boundingBox())?.y ?? box.y).toBeLessThan(box.y)
      await expect(page.getByTestId('result-point')).toHaveCount(0)
      await page.reload()
      // sideways it is a box
      await expect(surface).toBeVisible()
      box = (await surface.boundingBox()) ?? box
      await swipe([0.2, 0.4], [0.7, 0.6])
      await expect(page.getByRole('textbox', { name: 'What is wrong at point 1' })).toBeVisible()
      await expect(page.getByTestId('result-point')).toHaveCount(1)
      // a click: Chrome takes the first tap after hand-sent touch events for the end of that gesture
      await page.getByRole('button', { name: 'Take back point 1' }).click()
      await expect(page.getByTestId('result-point')).toHaveCount(0)
      await surface.tap({ position: { x: box.width * 0.25, y: box.height * 0.3 } })
      await page.getByRole('textbox', { name: 'What is wrong at point 1' }).fill('too small')
      await surface.tap({ position: { x: box.width * 0.7, y: box.height * 0.7 } })
      await page.getByRole('textbox', { name: 'What is wrong at point 2' }).fill('cut off')
      await page.reload()
      await expect(page.getByTestId('result-point')).toHaveCount(2)
      await expect(page.getByRole('textbox', { name: 'What is wrong at point 2' })).toHaveValue('cut off')
      // the tab left and opened again while the picture goes up: the draft is still held, and goes once
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      await page.route('**/v1/threads/files', async (route) => {
        await held
        await route.continue()
      })
      await page.getByRole('button', { name: 'Send 2 points' }).tap()
      await page.getByRole('tab', { name: 'Talk' }).tap()
      await page.getByRole('tab', { name: 'Results' }).tap()
      await expect(page.getByRole('button', { name: 'Send 2 points' })).toBeDisabled()
      await surface.tap({ position: { x: box.width * 0.4, y: box.height * 0.5 }, force: true })
      await expect(page.getByTestId('result-point')).toHaveCount(2)
      release()
      // sent, the phone shows the talk; the draft under the picture is empty
      await expect(page.getByTestId('talk-points')).toBeVisible()
      await page.getByRole('tab', { name: 'Results' }).tap()
      await expect(surface).toBeVisible()
      await expect(page.getByRole('button', { name: 'Send 2 points' })).toHaveCount(0)
      await page.getByRole('tab', { name: 'Talk' }).tap()
      await expect.poll(async () => (await pointed(thread)).length).toBe(1)
      await expect(page.getByTestId('talk-points')).toBeVisible()
    })

    test('the marks stand below the picture, never over it', async ({ page }) => {
      const { thread } = await seed(8121)
      await page.goto(`/chats/${thread}?tab=result&issue=8121`)
      const picture = page.getByTestId('result-picture')
      await expect(picture).toBeVisible()
      await expect(page.getByTestId('talk-result').getByTestId('talk-mark')).toHaveCount(3)
      await expect(page.getByTestId('result-pin')).toHaveCount(0)
    })
  })
})

test.describe('the tablet turned in the middle of a draft', () => {
  const [lying, standing] = TABLETS as [(typeof TABLETS)[number], (typeof TABLETS)[number]]
  test.use({ viewport: standing, ...TOUCH })

  test('keeps the chat, the place read in it and the words typed', async ({ page }) => {
    await page.goto(`/chats/${seeded().day}`)
    const read = page.getByTestId('talk-message').filter({ hasText: 'Where does the queue stand?' }).first()
    await read.scrollIntoViewIfNeeded()
    await box(page).fill('Half a sentence about the')
    // the box gives its words to the store a moment after they are typed; a hand turns no faster
    await expect
      .poll(() => page.evaluate(() => Object.values(localStorage).join('\n')))
      .toContain('Half a sentence about the')
    await expect(read).toBeInViewport()
    for (const viewport of [lying, standing]) {
      await page.setViewportSize(viewport)
      await expect(page).toHaveURL(new RegExp(`/chats/${seeded().day}$`))
      await expect(box(page)).toHaveValue('Half a sentence about the')
      await expect(read).toBeInViewport()
    }
  })

  test('keeps the words of a new chat', async ({ page }) => {
    await page.goto('/chats?for=argo')
    await newBox(page).fill('A wish half written')
    await expect
      .poll(() => page.evaluate(() => Object.values(localStorage).join('\n')))
      .toContain('A wish half written')
    await page.setViewportSize(lying)
    await expect(page).toHaveURL(/\/chats\?for=argo$/)
    await expect(newBox(page)).toHaveValue('A wish half written')
  })
})

const PASSAGES = [
  'the tile shows ten minutes',
  'the storm warning comes first',
  'the week reads left to right',
  'the sources stand below',
  'the phone shows one day',
]
const planText = (lead: string) =>
  `# The forecast page\n\n${lead}\n\n${PASSAGES.map((one) => `In the draft ${one}.`).join('\n\n')}\n`

test('the documents of a chat open beside the talk, his comments are one line, and a new revision waits for him', async ({
  page,
  apiUrl,
}) => {
  const thread = await chatOf('The forecast')
  const title = 'What the forecast page shows'
  const { artifact } = await api<{ artifact: { id: string } }>(apiUrl, '/v1/artifacts', {
    repo: 'argo',
    title,
    content: planText('Five things to settle.'),
  })
  await withSql(
    (sql) => sql`INSERT INTO factory.thread_acts (thread, act, target, at)
      VALUES (${thread}, 'artifact.new', ${artifact.id}, now())`,
  )
  for (const [n, quote] of PASSAGES.entries()) {
    await api(apiUrl, `/v1/artifacts/${artifact.id}/annotations`, {
      revision: 1,
      quote,
      comment: `Comment ${n + 1} on the forecast.`,
    })
  }
  const stored = await api<{ annotations: { id: string }[] }>(apiUrl, `/v1/artifacts/${artifact.id}`)
  const ids = stored.annotations.map((one) => one.id)
  expect(ids).toHaveLength(PASSAGES.length)

  await page.goto(`/chats/${thread}`)
  // nothing moves in this chat: its side is the strip, which counts the document
  await expect(page.getByTestId('talk-strip').getByRole('button', { name: 'Results, 1' })).toBeVisible()
  const line = page.getByTestId('talk-comments')
  await expect(line).toHaveText(`5 comments on ${title}`)
  await box(page).fill('One more thing about the week')

  await line.click()
  await expect(page).toHaveURL(new RegExp(`tab=result.*doc=${artifact.id}`))
  const reader = page.getByTestId('chat-document-open')
  await expect(reader.getByRole('heading', { level: 2, name: title })).toBeVisible()
  await expect(reader.getByText('Comment 5 on the forecast.')).toBeVisible()
  // each is answered while the page is open
  for (const [n, id] of ids.entries()) {
    await api(apiUrl, `/v1/artifacts/${artifact.id}/annotations/${id}/reply`, {
      disposition: 'applied',
      note: `Answer ${n + 1}.`,
    })
    await expect(reader.getByText(`Answer ${n + 1}.`)).toBeVisible()
  }
  await expect(line).toHaveText(`5 comments answered: ${title}`)

  await api(apiUrl, `/v1/artifacts/${artifact.id}/revisions`, {
    content: planText('All five are in the text now.'),
    note: 'The five comments are in the text',
  })
  // the reader's own offer: he stays at what he reads until he takes it
  const offer = reader.locator('[data-shot="newer-version"]')
  await expect(offer).toContainText('A newer version')
  await expect(reader.getByText('Five things to settle.')).toBeVisible()
  await expect(line).toHaveText(`5 comments answered, revision 2: ${title}`)
  // folding the talk gives the document the whole width, and he still reads what he read
  await page.getByRole('button', { name: 'Fold the talk away' }).click()
  await expect(box(page)).toHaveCount(0)
  await expect(offer).toBeVisible()
  await expect(reader.getByText('Five things to settle.')).toBeVisible()
  await page.getByRole('button', { name: 'Show the talk' }).click()
  await expect(offer).toBeVisible()
  await offer.getByRole('button', { name: 'Show' }).click()
  await expect(reader.getByText('All five are in the text now.')).toBeVisible()
  await expect(box(page)).toHaveValue('One more thing about the week')
  await reader.getByRole('button', { name: 'What you can do' }).click()
  await page.getByRole('menuitem', { name: 'Versions' }).click()
  await page.getByRole('menuitemradio', { name: 'Version 1' }).click()
  await expect(reader.getByText('Five things to settle.')).toBeVisible()
  await page.goBack()
  await expect(reader.getByText('All five are in the text now.')).toBeVisible()

  await reader.getByRole('button', { name: 'Results', exact: true }).click()
  await expect(page.getByTestId('chat-documents')).toContainText(title)

  // the document's own page leads back to its chat, and Back returns to the page
  await page.goto(`/artifacts/${artifact.id}`)
  await page.getByRole('link', { name: 'In the chat The forecast' }).click()
  await expect(page).toHaveURL(new RegExp(`/chats/${thread}\\?.*doc=${artifact.id}`))
  await expect(reader.getByRole('heading', { level: 2, name: title })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/artifacts/${artifact.id}`))
})

test.describe('asking about what is on the screen', () => {
  const PLAN = { ...MAIL_PLAN, folder: 'phone-ask' }
  let thread = 0

  test.beforeAll(async () => {
    thread = await chatOf('Ask about the plan')
    await withSql((sql) => holdPlan(sql, thread, PLAN))
  })
  test.afterAll(async () => {
    await withSql((sql) => dropPlans(sql, [PLAN.folder]))
  })

  test('a chip from a plan step lands in the box, the text stays, and it leads back', async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto(`/chats/${thread}?tab=plan`)
    await box(page).fill('Why does this wait?')
    const ask = async () => {
      await page.getByRole('button', { name: 'Ask about a step' }).click()
      await page.getByRole('menuitem', { name: 'Speak an answer' }).click()
    }
    await ask()
    const chip = page.getByTestId('talk-chip').filter({ hasText: 'Speak an answer' })
    await expect(chip).toContainText('waits for')
    await expect(box(page)).toHaveValue('Why does this wait?')
    // removed by keyboard
    await page.getByRole('button', { name: 'Remove Speak an answer' }).press('Enter')
    await expect(chip).toHaveCount(0)
    await ask()
    await box(page).press('Enter')
    await expect(said(page, 'Why does this wait?').getByTestId('talk-chip')).toContainText('Speak an answer')
    const [row] = await withSql(
      async (sql) => sql`SELECT about FROM factory.thread_messages WHERE text = 'Why does this wait?'`,
    )
    expect(row.about).toMatchObject([{ read: 'plan-graph', args: ['--plan', `argo/${PLAN.folder}`] }])
    await page.goto(`/chats/${thread}`)
    await said(page, 'Why does this wait?')
      .getByRole('link', { name: /Speak an answer/ })
      .click()
    await expect(page).toHaveURL(new RegExp(`/chats/${thread}\\?tab=plan`))
  })

  test("a product row's button takes a mouse, above the row's bars", async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto('/')
    const row = page
      .getByTestId('product-row')
      .filter({ has: page.getByRole('button', { name: /^Ask about / }) })
      .first()
    const name = (await row.getAttribute('data-product')) ?? ''
    await row.hover()
    await row.getByRole('button', { name: `Ask about ${name}`, exact: true }).click()
    await expect(page.getByText(/^Added to /)).toBeVisible()
  })

  test('a wish from the Overview takes a chip and a picture, and its draft stays after a visit elsewhere', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1800, height: 1200 })
    await page.goto('/')
    await newBox(page).fill('A wish from the first screen')
    await page.getByTestId('talk-picker').setInputFiles({ name: 'wish.png', mimeType: 'image/png', buffer: PNG })
    await expect(strip(page)).toHaveCount(1)
    await page
      .getByTestId('overview-sentence')
      .getByRole('button', { name: /in another chat$/ })
      .click()
    await page.getByRole('menuitem', { name: 'New chat' }).click()
    await expect(page.getByTestId('talk-chip')).toHaveCount(1)
    // the composer stores a draft at most every 200 ms, and a reload asks it nothing
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('basalt:talk:draft:new')))
      .toContain('A wish from the first screen')
    await page.goto('/yours')
    await page.goto('/')
    await expect(newBox(page)).toHaveValue('A wish from the first screen')
    await expect(strip(page)).toHaveCount(1)
    await expect(page.getByTestId('talk-chip')).toHaveCount(1)
    // Enter keeps the words in the box while the picture is still on its way
    await expect(strip(page)).toHaveAttribute('data-state', 'ready')
    await newBox(page).press('Enter')
    await expect(page).toHaveURL(/\/chats\/\d+$/)
    await expect(said(page, 'A wish from the first screen').getByTestId('talk-chip')).toHaveCount(1)
    expect(await filesOf('A wish from the first screen')).toEqual([1])
  })
})
