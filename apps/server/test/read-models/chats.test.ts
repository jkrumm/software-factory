import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ThreadMarkView, ThreadsView } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { createApp } from '../../src/api/app.ts'
import { threads } from '../../src/app/threads.ts'
import { composeUow } from '../../src/compose-store.ts'
import { chatsOf, readChatFacts } from '../../src/read/chats.ts'
import { openingOf } from '../../src/read/plain.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { CHAT_MODEL } from '../support/chat-model.ts'

const NOW = new Date('2026-12-25T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const TOKENS = { owner: 'owner-token-0000000001', read: 'read-token-0000000000001' }
const PRODUCTS = {
  products: [
    { name: 'Poker', repos: ['poker'] },
    { name: 'Iris', repos: ['iris'] },
    { name: 'Mixed', repos: ['open-repo', 'day-job'] },
  ],
}

function defined<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing')
  return value
}
const nth = <T>(list: readonly T[], i: number): T => defined(list[i])

let db: TestCluster
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

async function project(name: string, work = false) {
  await postgresPlanningStore(db.sql).saveProject({
    name,
    repo: `/src/${name}`,
    source: 'file',
    project: { ...defaultProject(name), work },
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: NOW,
  })
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  await project('poker')
  await project('iris')
  await project('open-repo')
  await project('day-job', true)
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => NOW },
      listed: ['poker', 'iris', 'mixed'],
      productsFile: async () => PRODUCTS,
      log: () => {},
    }),
    readModels: { sql: db.sql, now: () => NOW },
    log: () => {},
  })
})

/** A chat made `made` minutes ago; `product` null: over several. */
async function chat(id: string, product: string | null = 'poker', made = 100, products?: string[]): Promise<number> {
  const rows = (await db.sql`
    INSERT INTO factory.threads (made_id, product, products, made_at)
    VALUES (${id}, ${product}, ${db.sql.array(products ?? (product ? [product] : []), 'TEXT')}, ${ago(made)})
    RETURNING thread`) as { thread: number }[]
  return nth(rows, 0).thread
}

let said = 0
async function say(
  thread: number,
  kind: 'message' | 'answer' | 'question' | 'news',
  text: string,
  over: { minutes?: number; author?: string; taken?: number; answered?: boolean; held?: string } = {},
): Promise<number> {
  const at = ago(over.minutes ?? 10)
  const author = over.author ?? (kind === 'message' ? 'owner' : 'thread')
  const rows = (await db.sql`
    INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at, taken_at, answered_at, held_why)
    VALUES (${`m${++said}`}, ${thread}, ${author}, ${kind}, ${text}, ${at},
      ${over.taken === undefined ? null : ago(over.taken)}, ${over.answered ? at : null}, ${over.held ?? null})
    RETURNING n`) as { n: string }[]
  return Number(nth(rows, 0).n)
}
const session = (thread: number, background = false) => db.sql`
  INSERT INTO factory.thread_sessions (thread, key, started_at, background)
  VALUES (${thread}, ${`thread-${thread}`}, ${ago(30)}, ${background})`

const call = (who: keyof typeof TOKENS, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/threads${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
const list = async (query = '') => ThreadsView.parse(await (await call('owner', query)).json())
const one = async (thread: number) => defined((await list('?ended=30')).threads.find((item) => item.thread === thread))
const read = (thread: number, n: number) => call('owner', `/${thread}/read`, { n })

describe('where a chat stands and its sentence', () => {
  test('a question to him: asks, the question, until he writes again', async () => {
    const thread = await chat('a')
    await say(thread, 'message', 'do it', { minutes: 20, answered: true })
    await say(thread, 'question', '## Which one?\n\nI would take the first.', { minutes: 15 })
    await say(thread, 'news', 'Meanwhile the tests run.', { minutes: 12 })
    expect(await one(thread)).toMatchObject({
      state: 'asks',
      sentence: 'Which one?',
      since: ago(15).toISOString(),
      new: true,
    })
    await say(thread, 'message', 'sent on the host', { minutes: 6, author: 'host', answered: true })
    expect((await one(thread)).state).toBe('asks')
    await say(thread, 'message', 'the first', { minutes: 5 })
    expect((await one(thread)).state).toBe('quiet')
  })

  test('a held message: stuck, and why', async () => {
    const thread = await chat('a')
    await say(thread, 'message', 'go', { held: 'draft' })
    expect(await one(thread)).toMatchObject({ state: 'stuck', sentence: 'Waits: an unsent text is in its terminal' })
  })

  test('a live session with an open message or background work: works', async () => {
    const open = await chat('a')
    await say(open, 'message', 'go', { minutes: 9, taken: 8 })
    await session(open)
    const background = await chat('b')
    await say(background, 'message', 'go', { minutes: 40, answered: true })
    await session(background, true)
    const idle = await chat('c')
    await session(idle)
    const dead = await chat('d')
    await say(dead, 'message', 'go')
    expect(await one(open)).toMatchObject({ state: 'works', sentence: 'Working for 8 min' })
    expect(await one(background)).toMatchObject({ state: 'works', sentence: 'Working for 30 min' })
    expect((await one(idle)).state).toBe('quiet')
    expect(await one(dead)).toMatchObject({ state: 'quiet', sentence: 'No answer yet' })
  })

  test('stopped while its helpers run: it says so, and is not at work', async () => {
    const thread = await chat('a')
    const message = await say(thread, 'message', 'go', { minutes: 9, taken: 8 })
    await session(thread, true)
    await db.sql`UPDATE factory.thread_messages SET stopped_at = ${ago(1)} WHERE n = ${message}`
    expect(await one(thread)).toMatchObject({ state: 'quiet', sentence: 'Stopped. Its helpers finish.' })
    await say(thread, 'message', 'and this', { minutes: 1, taken: 1 })
    expect(await one(thread)).toMatchObject({ state: 'works', sentence: 'Working for 1 min' })
  })

  test('what he has not read comes before the last answer, which stays once he has', async () => {
    const thread = await chat('a')
    await say(thread, 'message', 'go', { minutes: 30, answered: true })
    await say(thread, 'answer', 'Done. It is live.', { minutes: 25 })
    const news = await say(thread, 'news', '- The deploy [passed](https://example.com) at noon. More.', { minutes: 20 })
    expect(await one(thread)).toMatchObject({ state: 'quiet', sentence: 'The deploy passed at noon.', new: true })
    await read(thread, news)
    expect(await one(thread)).toMatchObject({ sentence: 'Done.', new: false })
  })

  test('an ended chat: shown while it holds something new, then only with --ended', async () => {
    const thread = await chat('a')
    const answer = await say(thread, 'answer', 'All built.')
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)}, end_why = 'nothing open' WHERE thread = ${thread}`
    expect((await list()).threads[0]).toMatchObject({ state: 'ended', endWhy: 'nothing open', shown: true })
    await read(thread, answer)
    expect((await list()).threads).toEqual([])
    // its product is still one he used last
    expect((await list()).used).toEqual(['poker'])
    expect((await list('?ended=30')).threads[0]).toMatchObject({ state: 'ended', shown: false })
  })

  test('a chat that ended by itself keeps its dot until he has opened it', async () => {
    const thread = await chat('unopened')
    const answer = await say(thread, 'answer', 'All built.')
    await read(thread, answer)
    const lines = await say(thread, 'news', 'Out: built\nWaits: nothing\nYours: nothing', { minutes: 4 })
    const end = (why: string) =>
      db.sql`UPDATE factory.threads SET ended_at = ${ago(10)}, end_why = ${why} WHERE thread = ${thread}`
    await db.sql`UPDATE factory.thread_messages SET id = ${`end:${thread}:lines:x`} WHERE n = ${lines}`
    await end('Nothing was open')
    expect((await list()).threads[0]).toMatchObject({ state: 'ended', new: true, shown: true })
    await read(thread, lines)
    expect((await list()).threads).toEqual([])
  })

  test('an ended chat says what came out, read or not', async () => {
    const thread = await chat('came-out')
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)}, end_why = 'Closed by you',
      end_words = ${'Out: [the filter](/issues/4) is live'} WHERE thread = ${thread}`
    expect((await one(thread)).sentence).toBe('the filter is live')
  })

  test('a plan it holds: waits, its sentence and its rows', async () => {
    const thread = await chat('a')
    await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'poker', 'rooms', ${ago(60)})`
    const facts = await readChatFacts(
      db.sql,
      [
        {
          thread,
          title: 't',
          product: 'poker',
          products: ['poker'],
          newProduct: null,
          standing: false,
          madeAt: ago(100),
          endedAt: null,
        },
      ],
      async (refs) => {
        expect(refs).toEqual(['poker/rooms'])
        const now = {
          state: 'waiting',
          sentence: '1 of 3 built. The rest waits for you.',
          since: ago(50).toISOString(),
        }
        return new Map([['poker/rooms', { built: 1, total: 3, now }]])
      },
    )
    expect(chatsOf({ now: NOW, chats: facts }).threads[0]).toMatchObject({
      state: 'waits',
      sentence: '1 of 3 built. The rest waits for you.',
      since: ago(50).toISOString(),
      built: 1,
      total: 3,
    })
    // and over the whole read, a plan nobody has rows for counts nothing
    expect(await one(thread)).toMatchObject({ state: 'quiet', built: 0, total: 0 })
  })

  test('a long sentence is cut at a word', async () => {
    const thread = await chat('a')
    await say(thread, 'news', `${'word '.repeat(30)}end.`)
    const { sentence } = await one(thread)
    expect(sentence.length).toBeLessThanOrEqual(90)
    expect(sentence).toEndWith('word…')
    const link = await chat('b')
    await say(link, 'news', `Ran the check at https://example.com/${'a'.repeat(120)} and it passed.`)
    expect((await one(link)).sentence).toBe('Ran the check at…')
    expect(openingOf('\n\n**Note:** version 1.5 is out! Next.')).toBe('Note: version 1.5 is out!')
    expect(openingOf('```bash\nmake check\n```')).toBe('make check')
  })
})

describe('the list', () => {
  /** 80 chats over two products and several: 3 ask, 2 work, 1 pinned, the rest quiet. */
  async function eighty(): Promise<number[]> {
    const all: number[] = []
    for (let i = 0; i < 80; i++)
      all.push(await chat(`c${i}`, i % 10 === 9 ? null : i % 2 === 0 ? 'poker' : 'iris', 1000 - i))
    for (const i of [0, 1, 2]) await say(nth(all, i), 'question', 'Which?', { minutes: 30 })
    for (const i of [3, 4]) {
      await say(nth(all, i), 'message', 'go', { minutes: 40 })
      await session(nth(all, i))
    }
    await db.sql`UPDATE factory.threads SET pinned_at = ${NOW} WHERE thread = ${nth(all, 5)}`
    for (let i = 6; i < 40; i++) await say(nth(all, i), 'news', 'Done.', { minutes: 200 + i })
    return all
  }

  test('80 chats: fifteen shown, what needs him first, the rest counted by product', async () => {
    const all = await eighty()
    const { threads: items, rest } = await list()
    expect(items).toHaveLength(80)
    const shown = items.filter((item) => item.shown)
    expect(shown).toHaveLength(15)
    for (const i of [0, 1, 2]) expect(shown.map((item) => item.thread)).toContain(nth(all, i))
    expect(rest.reduce((sum, one) => sum + one.chats, 0)).toBe(65)
    expect(rest.map((one) => one.product)).toEqual(['iris', 'poker', null])
    // products in a row, several last, the newest made first inside one
    const order = items.map((item) => item.product)
    expect(order).toEqual(
      order.toSorted((a, b) => Number(a === null) - Number(b === null) || (a ?? '').localeCompare(b ?? '')),
    )
    const iris = items.filter((item) => item.product === 'iris').map((item) => item.thread)
    expect(iris).toEqual(iris.toSorted((a, b) => b - a))
  })

  test('at work, pinned and the last three he wrote in are shown without anything new', async () => {
    const working = await chat('w')
    await say(working, 'message', 'go', { minutes: 500 })
    await session(working)
    const pinned = await chat('p')
    await db.sql`UPDATE factory.threads SET pinned_at = ${NOW} WHERE thread = ${pinned}`
    const written: number[] = []
    for (const minutes of [10, 20, 30, 40]) {
      const thread = await chat(`h${minutes}`)
      await say(thread, 'message', 'x', { minutes, answered: true })
      written.push(thread)
    }
    const shown = (await list()).threads.filter((item) => item.shown).map((item) => item.thread)
    expect(shown.toSorted((a, b) => a - b)).toEqual([working, pinned, ...written.slice(0, 3)])
  })

  test('an answer to a quiet chat moves nothing', async () => {
    const all = await eighty()
    const before = (await list()).threads.map((item) => item.thread)
    await say(nth(all, 60), 'answer', 'There.', { minutes: 1 })
    const after = await list()
    expect(after.threads.map((item) => item.thread)).toEqual(before)
    expect(after.threads.find((item) => item.thread === all[60])).toMatchObject({ new: true, shown: true })
  })

  test('80 chats take as many queries as one', async () => {
    const all = await eighty()
    const count = async (threadsAsked: number) => {
      let queries = 0
      const counting = new Proxy(db.sql, {
        apply(target, self, args) {
          if (Array.isArray(args[0]) && 'raw' in args[0]) queries++
          return Reflect.apply(target, self, args)
        },
      })
      const chats = all.slice(0, threadsAsked).map((thread) => ({
        thread,
        title: 't',
        product: 'poker',
        products: ['poker'],
        newProduct: null,
        madeAt: NOW,
        endedAt: null,
        standing: false,
      }))
      expect(await readChatFacts(counting, chats, async () => new Map())).toHaveLength(threadsAsked)
      return queries
    }
    expect(await count(80)).toBe(await count(1))
  })

  test("a work repo's product is nowhere", async () => {
    const home = await chat('a', 'mixed')
    const touching = await chat('b', null, 100, ['poker', 'mixed'])
    const open = await chat('c', null, 100, ['poker', 'iris'])
    const body = await list()
    expect(body.threads.map((item) => item.thread)).toEqual([open])
    expect(JSON.stringify(body)).not.toContain('mixed')
    // the home of the chat over several is none of them, and the work repo's is never named
    expect(body.used).toEqual([])
    for (const thread of [home, touching]) expect((await read(thread, 1)).status).toBe(404)
  })

  test('the read token is refused the list and the marks', async () => {
    const thread = await chat('a')
    expect((await call('read', '')).status).toBe(403)
    for (const verb of ['read', 'pin', 'unpin'])
      expect((await call('read', `/${thread}/${verb}`, verb === 'read' ? { n: 1 } : {})).status).toBe(403)
  })
})

describe('what he keeps', () => {
  test('the read mark never moves back and never passes the newest message', async () => {
    const thread = await chat('a')
    const first = await say(thread, 'answer', 'One.')
    const second = await say(thread, 'news', 'Two.')
    const mark = async (n: number) => ThreadMarkView.parse(await (await read(thread, n)).json()).readN
    expect(await mark(second)).toBe(second)
    expect(await mark(first)).toBe(second)
    expect(await mark(second + 100)).toBe(second)
    await say(thread, 'news', 'Three.')
    expect((await one(thread)).new).toBe(true)
  })

  test('pin and unpin', async () => {
    const thread = await chat('a')
    const pinned = async (verb: string) =>
      ThreadMarkView.parse(await (await call('owner', `/${thread}/${verb}`, {})).json()).pinned
    expect(await pinned('pin')).toBe(true)
    expect((await one(thread)).pinned).toBe(true)
    expect(await pinned('unpin')).toBe(false)
    expect((await one(thread)).pinned).toBe(false)
  })
})
