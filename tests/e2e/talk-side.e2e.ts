import type { Page } from '@playwright/test'
import { SQL } from 'bun'
import { expect, test } from './fixtures.ts'
import { makeChat } from './seed-thread.ts'

/** The side of a chat made to fit: the cells, the short groups, the strip while nothing moves. All names are made up. */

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

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const WORDS = ['Garden', 'Ledger', 'Harbor', 'Recipe', 'Atlas', 'Signal', 'Kettle', 'Meadow']
const THINGS = ['export', 'filter', 'sync', 'card', 'search', 'week view', 'import']

let number = 0
function change(group: 'done' | 'atWork' | 'asks' | 'waits', over: Record<string, unknown> = {}) {
  number += 1
  const short = `${WORDS[number % WORDS.length]} ${THINGS[number % THINGS.length]}`
  return {
    ref: { issue: `issue_${7000 + number}`, key: null, plan: null, short, title: short },
    group,
    station: group === 'done' ? 'shipped' : group === 'waits' ? 'queued' : 'building',
    since: ago(20),
    orderedAt: ago(200),
    begunAt: group === 'waits' ? null : ago(100),
    liveAt: group === 'done' ? ago(10) : null,
    say: null,
    usualMinutes: null,
    cause: null,
    ...(group === 'waits' ? { waitCause: { kind: 'room', on: [], until: null, by: 'machine' } } : {}),
    seat: null,
    question: null,
    outcome: null,
    result: null,
    picture: false,
    ...over,
  }
}

const many = <T>(count: number, make: () => T): T[] => Array.from({ length: count }, make)
// a long name in a folded group once took the whole width of every row
const LONG = 'Harbor sync keeps every card of the week view in the order it was moved to'
const later = (kind: 'agents_at_once' | 'change') => ({
  cause: null,
  waitCause: {
    kind,
    on: kind === 'change' ? [{ kind: 'change', id: 'issue_1', short: LONG, title: LONG, product: 'argo' }] : [],
    until: null,
    by: 'machine',
  },
})

/** 173 changes: 52 done, 2 stuck, 1 that asks, 12 more at work, 37 that can start, 63 planned and 6 that wait. */
function hundredAndSeventyThree() {
  number = 0
  return [
    ...many(52, () => change('done')),
    ...many(2, () => change('atWork', { stalled: true })),
    ...many(1, () => change('asks')),
    ...many(12, () => change('atWork', { station: 'proving' })),
    ...many(37, () => change('waits')),
    ...many(63, () => {
      const one = change('waits', later('agents_at_once'))
      return { ...one, ref: { ...one.ref, issue: null, key: `step-${number}`, plan: 'argo/made-up' } }
    }),
    ...many(6, () => change('waits', later('change'))),
  ]
}

const chatOf = (title: string) => withSql((sql) => makeChat(sql, title, new Date()))
const side = (page: Page) => page.getByTestId('talk-side')

test('a chat of 173 changes fits its side without a scroll and in few words', async ({ page }) => {
  const thread = await chatOf('A long chat')
  await page.route(new RegExp(`/v1/threads/${thread}(\\?.*)?$`), async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({
      response,
      json: {
        ...body,
        head: '52 of 173 changes are done',
        work: hundredAndSeventyThree(),
        workCounts: { asks: 1, atWork: 14, waits: 106, done: 52 },
      },
    })
  })
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/chats/${thread}`)
  await expect(
    page.getByTestId('work-cells').getByRole('button').or(page.getByTestId('work-cells').getByRole('link')),
  ).toHaveCount(173)
  await expect(side(page)).toContainText('Later: 63 planned, 6 wait for a change')
  await expect(side(page)).toContainText('More can start')
  const overflow = await side(page).evaluate((host) =>
    [...host.querySelectorAll('*')].reduce(
      (most, one) =>
        Math.max(most, /auto|scroll/.test(getComputedStyle(one).overflowY) ? one.scrollHeight - one.clientHeight : 0),
      0,
    ),
  )
  expect(overflow).toBe(0)
  // every row still draws its name
  const narrowest = await side(page)
    .getByRole('list', { name: 'At work', exact: true })
    .locator('[data-slot="row-list-label"]')
    .evaluateAll((labels) => Math.min(...labels.map((label) => label.getBoundingClientRect().width)))
  expect(narrowest).toBeGreaterThan(40)
  const text = await side(page).innerText()
  expect(text.split(/\s+/).filter(Boolean).length).toBeLessThan(150)
  await page.screenshot({ path: 'tests/e2e/out/look/side-173.png' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: 'tests/e2e/out/look/side-173-dark.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('tab', { name: 'Work' }).click()
  await expect(page.getByTestId('work-cells')).toBeVisible()
  await page.screenshot({ path: 'tests/e2e/out/look/side-173-phone.png' })
})

test('the head counts what the cells count, and a side with nothing moving is a strip', async ({ page }) => {
  const thread = await chatOf('A quiet chat')
  await withSql(async (sql) => {
    for (let at = 1; at <= 9; at += 1) {
      const id = `issue_${8900 + at}`
      await sql`INSERT INTO factory.issues (id, repo, state, version, title, outcome)
        VALUES (${id}, 'argo', 'closed', 1, ${`Quiet change ${at}`}, 'done')`
      await sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (${thread}, 'issue.new', ${id}, now())`
    }
  })
  await page.setViewportSize({ width: 1800, height: 1200 })
  await page.goto(`/chats/${thread}`)
  const strip = page.getByTestId('talk-strip')
  await expect(strip).toBeVisible()
  await page.screenshot({ path: 'tests/e2e/out/look/side-strip.png' })
  await strip.getByRole('button', { name: 'Work, 9' }).click()
  await expect(page.getByTestId('talk-head')).toContainText('9 of 9 changes are done')
  await expect(page.getByTestId('work-cells').locator('[data-slot="change-mark"]')).toHaveCount(9)
  await page.screenshot({ path: 'tests/e2e/out/look/side-nine.png' })
  await page.getByRole('button', { name: 'Fold the side away' }).click()
  await expect(strip).toBeVisible()
  // his own closing wins over what the address asks for, and it is kept
  await page.reload()
  await expect(strip).toBeVisible()
})
