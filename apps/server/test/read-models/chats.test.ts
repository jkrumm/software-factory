import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_SENTENCE_MAX, ThreadMarkView, ThreadsView, ThreadView } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { createApp } from '../../src/api/app.ts'
import { threads } from '../../src/app/threads.ts'
import { composeUow } from '../../src/compose-store.ts'
import { type ChatFacts, chatsOf, headOf, readChatFacts, standingOf } from '../../src/read/chats.ts'
import { orderedByOfIssue, orderedByOfPlans } from '../../src/read/ordered-by.ts'
import { openingOf } from '../../src/read/plain.ts'
import { readLeadPlaces } from '../../src/read/plan-roadmap.ts'
import { loadProjects } from '../../src/read/project-page.ts'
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
    // the news is still unread
    expect((await one(thread)).state).toBe('back')
  })

  test('a held message: stuck, and why', async () => {
    const thread = await chat('a')
    await say(thread, 'message', 'go', { held: 'draft' })
    expect(await one(thread)).toMatchObject({ state: 'stuck', sentence: 'Waits: an unsent text is in its terminal' })
    const walled = await chat('b')
    await say(walled, 'message', 'go', { held: 'No account is open' })
    expect(await one(walled)).toMatchObject({ state: 'stuck', sentence: 'No account is open' })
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
    expect(await one(dead)).toMatchObject({ state: 'quiet', sentence: expect.stringMatching(/^You wrote \d\d:\d\d$/) })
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

  test('something he has not read: it came back, and no answer is cut into the line', async () => {
    const thread = await chat('a')
    await say(thread, 'message', 'go', { minutes: 30, answered: true })
    await say(thread, 'answer', 'Done. It is live.', { minutes: 25 })
    const news = await say(thread, 'news', '- The deploy [passed](https://example.com) at noon. More.', { minutes: 20 })
    const wrote = expect.stringMatching(/^You wrote \d\d:\d\d$/)
    expect(await one(thread)).toMatchObject({ state: 'back', sentence: wrote, since: ago(20).toISOString(), new: true })
    const page = await (await call('owner', `/${thread}`)).json()
    expect(page).toMatchObject({ state: 'back', sentence: wrote, head: 'Something new for you', headFacts: wrote })
    await read(thread, news)
    expect(await one(thread)).toMatchObject({ state: 'quiet', sentence: wrote, new: false })
  })

  test('an ended chat: listed while it holds something new, then only with --ended', async () => {
    const thread = await chat('a')
    const answer = await say(thread, 'answer', 'All built.')
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)}, end_why = 'nothing open' WHERE thread = ${thread}`
    expect((await list()).threads[0]).toMatchObject({ state: 'ended', endWhy: 'nothing open' })
    await read(thread, answer)
    // it ended by itself: read or not, it stays until he puts it away
    expect((await list()).threads[0]).toMatchObject({ state: 'ended', held: true, putAway: false })
    await call('owner', `/${thread}/put-away`, {})
    expect((await list()).threads).toEqual([])
    // its product is still one he used last
    expect((await list()).used).toEqual(['poker'])
    expect((await list('?ended=30')).threads[0]).toMatchObject({ state: 'ended' })
  })

  test('the first talk stands first until it ends', async () => {
    const talk = await chat('talk', null, 200)
    await db.sql`UPDATE factory.threads SET standing = true WHERE thread = ${talk}`
    const other = await chat('other')
    const order = async () => (await list('?ended=30')).threads.map((item) => item.thread)
    expect(await order()).toEqual([talk, other])
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)} WHERE thread = ${talk}`
    expect(await order()).toEqual([other, talk])
  })

  test('a chat he ended with an open question asks for 14 days, unless it was joined or he answered', async () => {
    const end = (thread: number, days: number, joined: number | null = null) =>
      db.sql`UPDATE factory.threads SET ended_at = ${ago(days * 24 * 60)}, end_why = 'Closed by you',
        joined_into = ${joined}, joined_at = ${joined === null ? null : ago(days * 24 * 60)} WHERE thread = ${thread}`
    const asked = async (id: string, days: number) => {
      const thread = await chat(id)
      // read, so nothing new keeps it in the list
      await read(thread, await say(thread, 'question', 'Which one?', { minutes: 40 * 24 * 60 }))
      await end(thread, days)
      return thread
    }
    const open = await asked('open', 1)
    const old = await asked('old', 15)
    const joined = await asked('joined', 1)
    await end(joined, 1, open)
    const answered = await asked('answered', 1)
    await say(answered, 'message', 'The first.', { minutes: 30, answered: true })

    const listed = (await list()).threads
    expect(listed.map((item) => item.thread)).toEqual([open])
    expect(listed[0]).toMatchObject({
      state: 'asks',
      sentence: 'Which one?',
      since: ago(40 * 24 * 60).toISOString(),
      endedAt: ago(24 * 60).toISOString(),
    })
    for (const thread of [old, joined, answered]) expect((await one(thread)).state).toBe('ended')
  })

  test('a chat that ended with only open work is ended', () => {
    // the facts alone: what it ordered and its plans do not bring it back
    const stands = standingOf(
      {
        chat: {
          thread: 1,
          title: 't',
          product: 'poker',
          products: ['poker'],
          newProduct: null,
          standing: false,
          madeAt: ago(100),
          endedAt: ago(5),
        },
        endWhy: null,
        endWords: null,
        pinned: false,
        inRail: false,
        putAway: false,
        question: null,
        held: null,
        openSince: null,
        session: null,
        unread: null,
        new: false,
        lastAt: ago(10),
        hisAt: ago(20),
        openedAt: null,
        plans: [],
        workCounts: { asks: 1, atWork: 1, waits: 1, done: 0 },
        workAsk: { text: 'Go?', at: ago(8) },
        workWait: null,
        workStuck: 0,
      },
      NOW,
    )
    expect(stands.state).toBe('ended')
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
    expect((await list()).threads[0]).toMatchObject({ state: 'ended', new: true })
    await read(thread, lines)
    expect((await list()).threads[0]).toMatchObject({ new: false, held: true })
  })

  test('a chat that ended by itself is listed until he puts it away, and again after it ends once more', async () => {
    const thread = await chat('held', 'poker', 3000)
    const end = (at: Date, why = 'Nothing was open', joined: number | null = null) =>
      db.sql`UPDATE factory.threads SET ended_at = ${at}, end_why = ${why}, joined_into = ${joined},
        joined_at = ${joined === null ? null : at}, read_at = ${at} WHERE thread = ${thread}`
    const listed = async () => (await list()).threads.find((item) => item.thread === thread)
    await end(ago(2 * 24 * 60))
    expect(await listed()).toMatchObject({ state: 'ended', held: true })
    expect((await call('owner', `/${thread}/put-away`, {})).status).toBe(200)
    expect(await listed()).toBeUndefined()
    expect(await one(thread)).toMatchObject({ held: false, putAway: true })
    await call('owner', `/${thread}/put-back`, {})
    expect(await listed()).toMatchObject({ held: true, putAway: false })

    // put away, opened again and ended again
    await call('owner', `/${thread}/put-away`, {})
    await end(new Date(NOW.getTime() + 60_000))
    expect(await listed()).toMatchObject({ held: true, putAway: false })

    // his own End and a join count as put away
    await end(ago(5), 'Closed by you')
    expect(await listed()).toBeUndefined()
    await end(ago(5), 'Went on in another', await chat('other'))
    expect(await listed()).toBeUndefined()

    // an open chat has no end to put away
    await db.sql`UPDATE factory.threads SET ended_at = NULL, end_why = NULL, joined_into = NULL, put_away_at = NULL
      WHERE thread = ${thread}`
    await call('owner', `/${thread}/put-away`, {})
    const rows = (await db.sql`SELECT put_away_at FROM factory.threads WHERE thread = ${thread}`) as unknown[]
    expect(rows).toEqual([{ put_away_at: null }])
  })

  test('an ended chat says what came out, read or not', async () => {
    const thread = await chat('came-out')
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)}, end_why = 'Closed by you',
      end_words = ${'Out: [the filter](/issues/4) is live'} WHERE thread = ${thread}`
    expect((await one(thread)).sentence).toBe('the filter is live')
  })

  test('a plan it holds that names him: its sentence and rows, and it asks only for a matter of Yours', async () => {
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
          state: 'waiting' as const,
          sentence: '1 of 3 shipped. The rest waits for you.',
          since: ago(50).toISOString(),
          holder: 'you' as const,
          until: null,
        }
        return new Map([
          ['poker/rooms', { name: 'Rooms', built: 1, total: 3, steps: [], atOnce: 0, end: null, next: null, now }],
        ])
      },
    )
    expect(chatsOf({ now: NOW, chats: facts }).threads[0]).toMatchObject({ state: 'waits', built: 1, total: 3 })
    const counted = facts.map((one) => ({ ...one, workCounts: { asks: 1, atWork: 0, waits: 0, done: 0 } }))
    expect(chatsOf({ now: NOW, chats: counted }).threads[0]).toMatchObject({
      state: 'asks',
      sentence: '1 of 3 shipped. The rest waits for you.',
      since: ago(50).toISOString(),
    })
    // and over the whole read, a plan nobody has rows for counts nothing
    expect(await one(thread)).toMatchObject({ state: 'quiet', built: 0, total: 0 })
  })

  test('a long sentence is cut at a word', async () => {
    const thread = await chat('a')
    await say(thread, 'question', `${'word '.repeat(60)}end.`)
    const { sentence } = await one(thread)
    expect(sentence.length).toBeGreaterThan(200)
    expect(sentence.length).toBeLessThanOrEqual(CHAT_SENTENCE_MAX)
    expect(sentence).toEndWith('word…')
    const link = await chat('b')
    await say(link, 'question', `Ran the check at https://example.com/${'a'.repeat(300)} and it passed.`)
    expect((await one(link)).sentence).toBe('Ran the check at…')
    expect(openingOf('\n\n**Note:** version 1.5 is out! Next.')).toBe('Note: version 1.5 is out!')
    expect(openingOf('```bash\nmake check\n```')).toBe('make check')
  })
})

describe('the line of what it ordered', () => {
  const NONE = { asks: 0, atWork: 0, waits: 0, done: 0 }
  const facts = (over: Partial<ChatFacts>): ChatFacts => ({
    chat: {
      thread: 1,
      title: 't',
      product: 'poker',
      products: ['poker'],
      newProduct: null,
      standing: false,
      madeAt: ago(100),
      endedAt: null,
    },
    endWhy: null,
    endWords: null,
    pinned: false,
    inRail: false,
    putAway: false,
    question: null,
    held: null,
    openSince: null,
    session: null,
    unread: null,
    new: false,
    lastAt: ago(10),
    hisAt: ago(20),
    openedAt: null,
    plans: [],
    workCounts: NONE,
    workAsk: null,
    workWait: null,
    workStuck: 0,
    ...over,
  })
  const stands = (over: Partial<ChatFacts>) => standingOf(facts(over), NOW, 'UTC')

  test('at work, then waiting, then done, and the line moves as the work ends', () => {
    const wait = { word: 'queued', count: 2, until: null }
    expect(stands({ workCounts: { ...NONE, atWork: 3, waits: 2, done: 4 }, workWait: wait })).toMatchObject({
      state: 'works',
      sentence: '3 at work, 2 wait',
    })
    expect(stands({ workCounts: { ...NONE, waits: 2, done: 7 }, workWait: wait })).toMatchObject({
      state: 'waits',
      sentence: '2 wait: queued',
    })
    expect(stands({ workCounts: { ...NONE, done: 9 } })).toMatchObject({ state: 'quiet', sentence: '9 done' })
    expect(stands({})).toMatchObject({ state: 'quiet', sentence: 'You wrote 11:40' })
  })

  test('what waits says for what and until when', () => {
    const until = new Date('2027-01-02T09:00:00Z')
    expect(
      stands({ workCounts: { ...NONE, waits: 7 }, workWait: { word: 'on a timer', count: 1, until } }).sentence,
    ).toBe('7 wait, 1 on a timer until 2 Jan')
  })

  test('a filed change that waits says the word of the reason table, a queued one its queue reason', async () => {
    const thread = await chat('a')
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'poker', 'queued', 1)`
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (${thread}, 'issue.new', 'issue_1', ${NOW})`
    const chats = [facts({}).chat].map((one) => ({ ...one, thread }))
    const line = async (queue?: () => Promise<Map<string, { kind: 'drain'; message: string; opensAt: null }>>) => {
      const [read] = await readChatFacts(db.sql, chats, async () => new Map(), queue)
      return standingOf(defined(read), NOW, 'UTC').sentence
    }
    expect(await line()).toBe('1 waits: reason unread')
    expect(await line(async () => new Map())).toBe('1 waits: queued')
    expect(await line(async () => new Map([['issue_1', { kind: 'drain', message: 'drained', opensAt: null }]]))).toBe(
      '1 waits: paused by you',
    )
  })

  test('the head says how far it has come and what is stuck, the line under it what it works on', () => {
    const of = (over: Partial<ChatFacts>) => headOf(facts(over), stands(over), NOW, 'UTC')
    const plans = [
      {
        ref: 'poker/rooms',
        since: ago(60),
        name: 'Rooms',
        built: 11,
        total: 17,
        steps: [],
        atOnce: 0,
        end: null,
        next: null,
        now: null,
      },
    ]
    // the changes the side counts, not the steps of the plan
    expect(of({ plans, workStuck: 1, workCounts: { ...NONE, waits: 1, done: 11 } })).toMatchObject({
      head: '11 of 12 changes are done',
      headWrong: 'one is stuck',
    })
    expect(of({ openSince: ago(5), session: { background: false, since: ago(5) } })).toEqual({
      head: 'Working',
      headFacts: 'Working on your words of 11:40.',
    })
    expect(of({ workCounts: { ...NONE, done: 2 } })).toEqual({ head: '2 of 2 changes are done', headFacts: '2 done' })
  })

  test('a held draft never takes the line of what asks him', () => {
    const now = { state: 'waiting' as const, sentence: 'The rest waits for you.', since: null, holder: 'you' as const }
    const plans = [
      {
        ref: 'poker/rooms',
        since: ago(60),
        name: 'Rooms',
        built: 1,
        total: 3,
        steps: [],
        atOnce: 0,
        end: null,
        next: null,
        now: { ...now, until: null },
      },
    ]
    expect(stands({ plans, held: { why: 'draft', at: ago(5) }, workCounts: { ...NONE, asks: 1 } })).toMatchObject({
      state: 'asks',
      sentence: 'The rest waits for you.',
    })
  })

  test('a question of its work asks him before any count', () => {
    const workAsk = { text: 'May the old list go?', at: ago(5) }
    expect(stands({ workAsk, workCounts: { ...NONE, asks: 1, atWork: 2 } })).toMatchObject({
      state: 'asks',
      sentence: 'May the old list go?',
    })
    expect(stands({ workCounts: { ...NONE, asks: 1, done: 6 } })).toMatchObject({
      state: 'asks',
      sentence: '6 done, 1 for you',
    })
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

  test('80 chats stand by product, inside one the newest made first', async () => {
    await eighty()
    const { threads: items } = await list()
    expect(items).toHaveLength(80)
    // products in a row, several last, the newest made first inside one
    const order = items.map((item) => item.product)
    expect(order).toEqual(
      order.toSorted((a, b) => Number(a === null) - Number(b === null) || (a ?? '').localeCompare(b ?? '')),
    )
    const iris = items.filter((item) => item.product === 'iris').map((item) => item.thread)
    expect(iris).toEqual(iris.toSorted((a, b) => b - a))
  })

  test('the read mark stores when he opened it, also when nothing is new, and the stream says so', async () => {
    const thread = await chat('a')
    const answer = await say(thread, 'answer', 'Done.', { minutes: 72 * 60 })
    await read(thread, answer)
    await db.sql`UPDATE factory.threads SET read_at = ${ago(25 * 60)} WHERE thread = ${thread}`
    const changes = async () =>
      ((await db.sql`SELECT count(*)::int AS n FROM factory.changes WHERE kind = 'thread'`) as { n: number }[])[0]?.n ??
      0
    const before = await changes()
    await read(thread, answer)
    expect(await one(thread)).toMatchObject({ openedAt: NOW.toISOString() })
    expect(await changes()).toBe(before + 1)
    // the list as the Console asks for it on the stream's word
    const pushed = await app.handle(
      new Request('http://localhost/v1/threads', {
        headers: { authorization: `Bearer ${TOKENS.owner}`, 'x-factory-poll': '1' },
      }),
    )
    expect(ThreadsView.parse(await pushed.json())).toEqual(await list())
    // putting it away and bringing it back reach every open page too
    await db.sql`UPDATE factory.threads SET ended_at = ${ago(5)}, end_why = 'done' WHERE thread = ${thread}`
    for (const verb of ['put-away', 'put-back']) {
      const earlier = await changes()
      await call('owner', `/${thread}/${verb}`, {})
      expect(await changes()).toBe(earlier + 1)
    }
  })

  test('an answer to a quiet chat moves nothing', async () => {
    const all = await eighty()
    const before = (await list()).threads.map((item) => item.thread)
    await say(nth(all, 60), 'answer', 'There.', { minutes: 1 })
    const after = await list()
    expect(after.threads.map((item) => item.thread)).toEqual(before)
    expect(after.threads.find((item) => item.thread === all[60])).toMatchObject({ new: true })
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

describe('what a chat ordered', () => {
  /** An Issue the chat filed on his message: started 40 minutes ago, shipped tried live 5 minutes ago. */
  async function ordered(thread: number): Promise<number> {
    const n = await say(thread, 'message', 'Please page the export.', { minutes: 60 })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'poker', 'watching', 3)`
    let version = 0
    for (const [kind, minutes, from, to, payload] of [
      ['filed', 55, null, 'queued', { title: 't', kind: 'feature', origin: 'you' }],
      ['lead_started', 40, 'queued', 'working', { attempt: 1 }],
      ['shipped', 5, 'working', 'watching', { tried: 'live', decided: ['One list. Revert: split it', 'A plain one'] }],
    ] as const)
      await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
        VALUES (${`ev_${++version}`}, 'issue_1', ${`k_${version}`}, ${kind}, ${payload}, 'factory', ${ago(minutes)}, 'applied',
          ${version}, ${from}, ${to})`
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, at)
      VALUES (${thread}, 'issue.new', 'issue_1', ${n}, ${ago(56)})`
    return n
  }

  test('its work says when it was ordered, begun and seen live', async () => {
    const thread = await chat('a')
    await ordered(thread)
    const page = ThreadView.parse(await (await call('owner', `/${thread}`)).json())
    expect(page.work?.[0]).toMatchObject({
      orderedAt: ago(56).toISOString(),
      begunAt: ago(40).toISOString(),
      liveAt: ago(5).toISOString(),
      decided: [
        { text: 'One list. Revert: split it', choice: 'One list', revert: 'split it' },
        { text: 'A plain one', choice: null, revert: null },
      ],
    })
  })

  test('a wait on something broken says so, any other wait does not', async () => {
    const thread = await chat('a')
    const n = await say(thread, 'message', 'Please page the export.', { minutes: 60 })
    for (const [at, reason] of ['blocked', 'timer'].entries()) {
      await db.sql`INSERT INTO factory.issues (id, repo, state, version, wait_reason)
        VALUES (${`issue_${at + 1}`}, 'poker', 'waiting', 1, ${reason})`
      await db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, at)
        VALUES (${thread}, 'issue.new', ${`issue_${at + 1}`}, ${n}, ${ago(56 - at)})`
    }
    const page = ThreadView.parse(await (await call('owner', `/${thread}`)).json())
    const stalled = (issue: string) => page.work?.find((one) => one.ref.issue === issue)?.stalled
    expect([stalled('issue_1'), stalled('issue_2')]).toEqual([true, undefined])
  })

  test('a change names the chat that ordered it and his message word for word', async () => {
    const thread = await chat('a')
    const n = await ordered(thread)
    expect(await orderedByOfIssue(db.sql, { id: 'issue_1', plan: null })).toEqual({
      thread,
      title: 'Please page the export.',
      message: { n, text: 'Please page the export.', at: ago(60).toISOString() },
    })
  })

  test('a plan names the chat that landed it, and a change filed from it the same; a joined chat stands as the other', async () => {
    const thread = await chat('a')
    const into = await chat('b')
    await say(into, 'message', 'Mail in daily use.')
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, detail, at)
      VALUES (${thread}, 'plan.landed', 'poker/rooms@abc', ${{ plan: 'poker/rooms' }}, ${ago(20)})`
    await db.sql`UPDATE factory.threads SET joined_into = ${into} WHERE thread = ${thread}`
    const by = { thread: into, title: 'Mail in daily use.', message: null }
    expect((await orderedByOfPlans(db.sql, ['poker/rooms', 'poker/none'])).get('poker/rooms')).toEqual(by)
    expect(await orderedByOfIssue(db.sql, { id: 'issue_9', plan: 'poker/rooms' })).toEqual(by)
    expect(await orderedByOfIssue(db.sql, { id: 'issue_9', plan: null })).toBeNull()
  })

  test('the list shows each plan it holds by its steps, and the sums are theirs', () => {
    const steps = [
      { key: 'a', issue: 1, kind: 'shipped' as const },
      { key: 'b', issue: null, kind: 'cannot_yet' as const },
    ]
    const plan = {
      ref: 'poker/rooms',
      since: ago(60),
      name: 'Rooms',
      built: 1,
      total: 2,
      steps,
      atOnce: 1,
      end: null,
      next: null,
      now: null,
    }
    const facts: ChatFacts = {
      chat: {
        thread: 1,
        title: 't',
        product: 'poker',
        products: ['poker'],
        newProduct: null,
        standing: false,
        madeAt: ago(100),
        endedAt: null,
      },
      endWhy: null,
      endWords: null,
      pinned: false,
      inRail: false,
      putAway: false,
      question: null,
      held: null,
      openSince: null,
      session: null,
      unread: null,
      new: false,
      lastAt: ago(10),
      hisAt: ago(20),
      openedAt: null,
      plans: [{ ...plan, notLookedAt: 'Phones.' }],
      workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
      workAsk: null,
      workWait: null,
      workStuck: 0,
    }
    const [item] = chatsOf({ now: NOW, chats: [facts] }).threads
    expect(item?.plans).toEqual([
      {
        plan: 'poker/rooms',
        name: 'Rooms',
        built: 1,
        total: 2,
        steps,
        atOnce: 1,
        end: null,
        notLookedAt: 'Phones.',
      },
    ])
    expect([item?.built, item?.total]).toEqual([1, 2])
  })
})

describe('the places a plan counts with', () => {
  test('an override in force, else the places count under leads:, else leads:', async () => {
    await db.sql`INSERT INTO factory.repo_places (project, places, checked_at, stepped_at, reason)
      VALUES ('poker', 2, ${NOW}, ${NOW}, 'test'), ('iris', 2, ${NOW}, ${NOW}, 'test')`
    await db.sql`INSERT INTO factory.queue_places (project, places, until, by, at)
      VALUES ('poker', 6, ${ago(-60)}, 'owner', ${NOW}), ('iris', 6, ${ago(1)}, 'owner', ${NOW})`
    const projects = await loadProjects(db.sql)
    const places = await readLeadPlaces(db.sql, projects, NOW)
    expect([places.get('poker'), places.get('iris'), places.get('open-repo')]).toEqual([6, 2, 64])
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

test('talks counts what the page of Just talk lists: open, unseen and ended within its days, no other chat', async () => {
  const days = (n: number) => ago(n * 24 * 60)
  const talk = (endedAt: Date | null, unread = false, products: string[] = []) =>
    ({
      chat: { thread: 1, product: null, products, newProduct: null, endedAt, madeAt: days(500), standing: false },
      new: unread,
    }) as unknown as ChatFacts
  const facts = await readChatFacts(db.sql, [], async () => new Map())
  const count = (chats: ChatFacts[]) =>
    chatsOf({
      now: NOW,
      chats: chats.map((one) => ({
        ...one,
        plans: [],
        workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
        endWhy: null,
        endWords: null,
        question: null,
        workAsk: null,
        workWait: null,
        held: null,
        openSince: null,
        session: null,
        unread: null,
        pinned: false,
        inRail: false,
        putAway: false,
        lastAt: null,
        hisAt: null,
        openedAt: null,
      })),
      ended: 365,
    }).talks
  expect(facts).toEqual([])
  expect(count([talk(null), talk(days(300)), talk(days(400), true)])).toBe(3)
  expect(count([talk(days(400)), talk(null, false, ['iris', 'mixed'])])).toBe(0)
})
