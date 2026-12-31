import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { irisPostPort } from '../src/adapters/iris/posts.ts'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { chatPostsPass } from '../src/app/loops/chat-posts.ts'
import { threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import type { PostBody, PostPort } from '../src/domains/threads/outbox.ts'
import type { Key } from '../src/kernel/keys.ts'
import { ok, type Result } from '../src/kernel/result.ts'
import { CHAT_MODEL } from './support/chat-model.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

/** A chat's words go back to Iris: the real pass and port, a real Postgres and an Iris that keeps posts by their key. */

const NOON = new Date(2027, 0, 5, 12)
const TOKEN = 't'.repeat(40)
const CONSOLE = 'https://console.example.com/'

type Asked = 'up' | 'down' | 'takes and says nothing'
interface Taken {
  hash: string
  body: PostBody
}

let db: TestCluster
let now = NOON
const clock = { now: () => now }
const later = (ms: number) => {
  now = new Date(now.getTime() + ms)
}

const memos = new Set<string>()
const posts = new Map<string, Taken>()
let asked: string[] = []
let iris: Asked = 'up'
let server: ReturnType<typeof Bun.serve>

async function answerOf(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  asked.push(`${request.method} ${pathname}`)
  if (request.headers.get('authorization') !== `Bearer ${TOKEN}`)
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  if (iris === 'down') return Response.json({ error: 'internal' }, { status: 503 })
  if (request.method === 'GET') {
    const id = decodeURIComponent(pathname.replace('/v1/memos/', ''))
    return memos.has(id)
      ? Response.json({ id, device: 'phone', transcript: 'his words', createdAt: NOON.toISOString() })
      : Response.json({ error: 'not_found', message: 'no such memo' }, { status: 404 })
  }
  const body = (await request.json()) as PostBody
  const hash = JSON.stringify([body.title, body.body, body.conversation, body.replyTo, body.chat])
  const before = posts.get(body.key)
  if (before && before.hash !== hash) return Response.json({ error: 'conflict' }, { status: 409 })
  if (!before) posts.set(body.key, { hash, body })
  if (iris === 'takes and says nothing') return new Response(null, { status: 502 })
  return Response.json({ id: 'p', conversationId: `c-${body.replyTo}` }, { status: before ? 200 : 201 })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: answerOf })
})
afterAll(async () => {
  void server.stop(true)
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  await postgresPlanningStore(db.sql).saveProject({
    name: 'argo',
    repo: '/src/argo',
    source: 'file',
    project: defaultProject('argo'),
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: NOON,
  })
  now = NOON
  iris = 'up'
})
afterEach(() => {
  memos.clear()
  posts.clear()
  asked = []
})

function value<T>(result: Result<T, unknown>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value
}
const chats = () =>
  threads({
    model: CHAT_MODEL,
    uow: composeUow(db.sql),
    clock,
    listed: ['argo'],
    productsFile: async () => ({ products: [{ name: 'Argo', repos: ['argo'] }] }),
    log: () => {},
  })
const port = () => irisPostPort({ url: `http://127.0.0.1:${server.port}`, token: TOKEN })
const pass = async (through: PostPort = port()) =>
  value(await chatPostsPass({ uow: composeUow(db.sql), clock, iris: through, consoleUrl: CONSOLE }))
/** The pass after the time a message is left alone. */
const passSoon = async () => {
  later(31_000)
  return pass()
}

const begun = async (id: string, text = 'his words') => {
  const made = value(await chats().create({ id, text, product: 'argo', products: [], author: 'owner' }))
  return { thread: made.thread.thread, n: made.messages[0]?.n ?? 0 }
}
/** A chat begun by a memo Iris knows. */
const spoken = (id = 'memo-1') => {
  memos.add(id)
  return begun(id)
}
const answer = async (thread: number, to: number, text = 'It is done.') =>
  value(await chats().answer(thread, { to, text }))
const inStore = <T>(work: (store: Parameters<Parameters<ReturnType<typeof composeUow>['run']>[0]>[0]) => Promise<T>) =>
  composeUow(db.sql).run(async (stores) => ok(await work(stores)))
/** The factory's news that what message `n` ordered is over, as the chat's agent gets it. */
const orderOver = async (thread: number, n: number) => {
  const id = `order:${n}:over:abc` as Key
  const text = `Everything you filed on message #${n} has ended:`
  const added = value(
    await inStore(({ threads: store }) =>
      store.add({ id, thread, plan: null, author: 'factory', kind: 'message', to: null, text, at: now }),
    ),
  )
  return added?.n ?? 0
}
const held = async (n: number, why: string | null) => value(await inStore((s) => s.threads.held([n], why)))
const bodies = () => [...posts.values()].map((one) => one.body)
const outcomes = async (): Promise<[string, string | null][]> =>
  (await db.sql`SELECT key, outcome FROM factory.thread_outbox ORDER BY message, key`).map(
    (row: { key: string; outcome: string | null }) => [row.key, row.outcome],
  )

describe('what goes back', () => {
  test('the answer to a spoken message lands under its memo, whole, with the address of the chat', async () => {
    const { thread, n } = await spoken()
    await answer(thread, n, '**Done.**\n\n- one\n- two')
    expect(await pass()).toMatchObject({ stored: 0, sent: 0 })
    expect(await passSoon()).toMatchObject({ stored: 1, sent: 1, problems: [] })
    const url = `https://console.example.com/chats/${thread}`
    expect(bodies()).toEqual([
      {
        key: `thread:${n + 1}`,
        from: 'factory',
        title: 'his words',
        body: `**Done.**\n\n- one\n- two\n\n${url}`,
        notify: 'push',
        replyTo: 'memo-1',
        conversation: `chat-${thread}`,
        chat: { number: thread, message: n + 1, title: 'his words', url },
      },
    ])
    expect([...(await db.sql`SELECT outcome, conversation_id FROM factory.thread_outbox`)]).toMatchObject([
      { outcome: 'sent', conversation_id: 'c-memo-1' },
    ])
  })

  test('a question goes as text with its answers, also one that names no message; a title is cut to 100', async () => {
    const { thread, n } = await spoken()
    await db.sql`UPDATE factory.threads SET title = ${'x'.repeat(130)} WHERE thread = ${thread}`
    const options = [
      { answer: 'Now', means: 'it starts at once' },
      { answer: 'Later', means: 'it starts tomorrow' },
    ]
    value(await chats().say(thread, { kind: 'question', text: 'When?', to: n, options }))
    value(await chats().say(thread, { kind: 'question', text: 'And who?' }))
    await passSoon()
    const url = `https://console.example.com/chats/${thread}`
    expect(bodies().map((one) => one.body)).toEqual([
      `When?\n\n- Now: it starts at once\n- Later: it starts tomorrow\n\n${url}`,
      `And who?\n\n${url}`,
    ])
    expect(bodies()[0]?.title).toHaveLength(100)
  })

  test('a chat he did not speak into, news, and what he has read post nothing; a memo is asked about once', async () => {
    const typed = await begun('typed-1')
    await answer(typed.thread, typed.n)
    value(await chats().say(typed.thread, { kind: 'question', text: 'Which one?' }))
    const read = await spoken()
    value(await chats().say(read.thread, { kind: 'news', text: 'It runs.', to: read.n }))
    await answer(read.thread, read.n)
    value(await chats().markRead(read.thread, read.n + 2))
    await passSoon()
    await answer(typed.thread, value(await chats().send(typed.thread, { id: 'x:1', text: 'more', author: 'host' })).n)
    await passSoon()
    expect(posts.size).toBe(0)
    expect(asked).toEqual(['GET /v1/memos/typed-1'])
    expect((await outcomes()).map(([, outcome]) => outcome)).toEqual(['none', 'none', 'read', 'none'])
  })

  test('nothing stored before the way back existed is posted', async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    await db.sql`UPDATE factory.thread_messages SET stored_at = '2026-12-30T10:00:00Z'`
    await passSoon()
    expect([posts.size, await outcomes()]).toEqual([0, []])
  })

  test('a message passed to another chat is answered under its memo', async () => {
    const from = await spoken()
    const into = await begun('typed-1')
    const copy = value(await chats().pass(from.thread, { n: from.n, to: into.thread }))
    await answer(copy.thread, copy.n)
    await passSoon()
    expect(bodies()).toMatchObject([{ replyTo: 'memo-1', conversation: `chat-${from.thread}` }])
  })
})

describe('his quiet hours', () => {
  test("an order's end answered at 02:00 waits for 07:00, an answer to his own words does not", async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    now = new Date(2027, 0, 6, 2)
    await answer(thread, await orderOver(thread, n), 'All of it is live.')
    await passSoon()
    expect(bodies().map((one) => one.chat.message)).toEqual([n + 1])
    now = new Date(2027, 0, 6, 6, 59)
    expect(await pass()).toMatchObject({ sent: 0 })
    now = new Date(2027, 0, 6, 7)
    expect(await pass()).toMatchObject({ sent: 1 })
    expect(bodies()[1]).toMatchObject({ replyTo: 'memo-1', chat: { message: n + 3 } })
  })

  test("a question that takes the place of an order's answer goes the same way", async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    const over = await orderOver(thread, n)
    const options = [
      { answer: 'Again', means: 'it is filed once more' },
      { answer: 'Leave it', means: 'nothing more happens' },
    ]
    value(await chats().say(thread, { kind: 'question', text: 'One is not done. What now?', to: over, options }))
    await passSoon()
    expect(bodies()[1]).toMatchObject({ replyTo: 'memo-1', chat: { message: over + 1 } })
  })

  test('one that Iris did not take before the night waits for the morning too', async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    await passSoon()
    now = new Date(2027, 0, 5, 22)
    await answer(thread, await orderOver(thread, n))
    iris = 'down'
    expect(await passSoon()).toMatchObject({ stored: 1, sent: 0 })
    iris = 'up'
    now = new Date(2027, 0, 6, 2)
    expect(await pass()).toMatchObject({ stored: 0, sent: 0 })
    now = new Date(2027, 0, 6, 7)
    expect(await pass()).toMatchObject({ sent: 1 })
  })

  test('what he read before the morning is not sent', async () => {
    const { thread, n } = await spoken()
    now = new Date(2027, 0, 6, 2)
    await answer(thread, await orderOver(thread, n))
    await passSoon()
    value(await chats().markRead(thread, n + 2))
    now = new Date(2027, 0, 6, 7)
    await pass()
    expect([posts.size, await outcomes()]).toEqual([0, [[`thread:${n + 2}`, 'read']]])
  })
})

describe('news marked as a risk', () => {
  const tell = async (thread: number) =>
    value(await chats().say(thread, { kind: 'news', tell: 'risk', text: 'Do not restart it now.' })).message.n

  test('is posted once, into the conversation of the newest message he spoke; plain news is not', async () => {
    const { thread } = await spoken()
    value(await chats().say(thread, { kind: 'news', text: 'It runs.' }))
    memos.add('memo-2')
    value(await chats().send(thread, { id: 'memo-2', text: 'and this', author: 'owner' }))
    value(await chats().send(thread, { id: 'typed-2', text: 'typed', author: 'owner' }))
    const n = await tell(thread)
    expect(await passSoon()).toMatchObject({ stored: 1, sent: 1, problems: [] })
    expect(await passSoon()).toMatchObject({ stored: 0, sent: 0 })
    expect(bodies()).toMatchObject([
      { key: `thread:${n}`, notify: 'push', replyTo: 'memo-2', conversation: `chat-${thread}` },
    ])
    expect(bodies()[0]?.body.split('\n')[0]).toBe('Do not restart it now.')
  })

  test('a chat with no message he spoke posts nothing', async () => {
    const typed = await begun('typed-1')
    const n = await tell(typed.thread)
    await passSoon()
    expect([posts.size, await outcomes()]).toEqual([0, [[`thread:${n}`, 'none']]])
  })

  test('at 02:00 it waits for 07:00', async () => {
    const { thread } = await spoken()
    now = new Date(2027, 0, 6, 2)
    await tell(thread)
    expect(await passSoon()).toMatchObject({ stored: 1, sent: 0 })
    now = new Date(2027, 0, 6, 7)
    expect(await pass()).toMatchObject({ sent: 1 })
  })

  test('at 02:00 it goes at once when he wrote in the chat 10 minutes before', async () => {
    const { thread } = await spoken()
    now = new Date(2027, 0, 6, 1, 50)
    value(await chats().send(thread, { id: 'x:1', text: 'still here', author: 'owner' }))
    now = new Date(2027, 0, 6, 2)
    await tell(thread)
    expect(await passSoon()).toMatchObject({ stored: 1, sent: 1 })
  })

  test('what he read is dropped', async () => {
    const { thread } = await spoken()
    const n = await tell(thread)
    value(await chats().markRead(thread, n))
    await passSoon()
    expect([posts.size, await outcomes()]).toEqual([0, [[`thread:${n}`, 'read']]])
  })

  test('only news is marked', async () => {
    const { thread } = await spoken()
    const asked = await chats().say(thread, { kind: 'question', tell: 'risk', text: 'Now?' })
    expect(asked).toMatchObject({ ok: false, error: { kind: 'text' } })
  })
})

describe('a chat that is stuck', () => {
  test('is told once, also when he has read the chat, and its answer still comes', async () => {
    const { thread, n } = await spoken()
    value(await chats().markRead(thread, n))
    await held(n, 'stuck: its agent did not start three times')
    await passSoon()
    await held(n, 'its model gave an error, tried again')
    await passSoon()
    expect(bodies()).toMatchObject([
      {
        key: `thread:${n}:stuck`,
        body: `This chat is stuck on your message: its agent did not start three times.\n\nhttps://console.example.com/chats/${thread}`,
      },
    ])
    await answer(thread, n)
    await passSoon()
    expect(bodies().map((one) => one.key)).toEqual([`thread:${n}:stuck`, `thread:${n + 1}`])
  })

  test('at night it waits, and is dropped when the answer came first', async () => {
    const { thread, n } = await spoken()
    now = new Date(2027, 0, 5, 23, 30)
    await held(n, 'no account until 03:00')
    await passSoon()
    expect(posts.size).toBe(0)
    await answer(thread, n)
    await passSoon()
    now = new Date(2027, 0, 6, 7)
    await pass()
    expect(bodies().map((one) => one.key)).toEqual([`thread:${n + 1}`])
    expect(await outcomes()).toEqual([
      [`thread:${n}:stuck`, 'over'],
      [`thread:${n + 1}`, 'sent'],
    ])
  })

  test('a message he takes back takes its waiting post along', async () => {
    const { thread, n } = await spoken()
    const more = value(await chats().send(thread, { id: 'memo-2', text: 'and this', author: 'owner' })).n
    memos.add('memo-2')
    await answer(thread, n)
    now = new Date(2027, 0, 6, 2)
    await held(more, 'no account')
    await pass()
    expect(value(await inStore((s) => s.threads.unsay(more)))).toBe(true)
    expect((await outcomes()).map(([key]) => key)).toEqual([`thread:${more + 1}`])
  })
})

describe('the five faults', () => {
  test('a memo sent twice is one message and one post', async () => {
    const { thread, n } = await spoken()
    const again = await begun('memo-1')
    expect(again).toEqual({ thread, n })
    await answer(thread, n)
    await passSoon()
    await passSoon()
    expect(posts.size).toBe(1)
    expect(asked.filter((one) => one.startsWith('POST'))).toHaveLength(1)
  })

  test('a restart between storing and posting, or between posting and noting it, gives one post', async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    later(31_000)
    const real = port()
    const died = async (): Promise<never> => {
      throw new Error('the process ended')
    }
    const failed = async (through: PostPort) => {
      try {
        await pass(through)
        return null
      } catch (error) {
        return String(error)
      }
    }
    expect(await failed({ ...real, post: died })).toContain('the process ended')
    expect([posts.size, await outcomes()]).toEqual([0, [[`thread:${n + 1}`, null]]])
    const thenDied: PostPort['post'] = async (body) => {
      await real.post(body)
      return died()
    }
    expect(await failed({ ...real, post: thenDied })).toContain('the process ended')
    expect(posts.size).toBe(1)
    expect(await pass()).toMatchObject({ sent: 1 })
    expect(await pass()).toMatchObject({ sent: 0 })
    expect(posts.size).toBe(1)
  })

  test('Iris down for ten minutes loses nothing and doubles nothing, and a retry sends the body as first built', async () => {
    const one = await spoken()
    await answer(one.thread, one.n, 'the first')
    iris = 'takes and says nothing'
    expect((await passSoon()).problems).toHaveLength(1)
    await db.sql`UPDATE factory.threads SET title = 'Another name' WHERE thread = ${one.thread}`
    iris = 'down'
    const two = await spoken('memo-2')
    await answer(two.thread, two.n, 'the second')
    for (let i = 0; i < 60; i += 1) {
      later(10_000)
      expect(await pass()).toMatchObject({ sent: 0 })
    }
    iris = 'up'
    expect(await pass()).toMatchObject({ sent: 2, problems: [] })
    expect(await pass()).toMatchObject({ stored: 0, sent: 0 })
    expect(bodies().map((body) => body.body.split('\n')[0])).toEqual(['the first', 'the second'])
    expect((await outcomes()).map(([, outcome]) => outcome)).toEqual(['sent', 'sent'])
  })

  test('an agent gone after its answer is not started again for the post', async () => {
    const { thread, n } = await spoken()
    await answer(thread, n)
    const messages = () => db.sql`SELECT * FROM factory.thread_messages ORDER BY n`
    const before = await messages()
    await passSoon()
    expect(posts.size).toBe(1)
    expect(await messages()).toEqual(before)
    expect(value(await inStore((s) => s.threads.due()))).toEqual([])
  })

  test('a chat joined into another answers into the first conversation', async () => {
    const from = await spoken()
    const into = await begun('typed-1')
    value(await chats().join(from.thread, { into: into.thread }))
    await answer(into.thread, from.n)
    await passSoon()
    expect(bodies()).toMatchObject([
      { replyTo: 'memo-1', conversation: `chat-${from.thread}`, chat: { number: into.thread } },
    ])
  })
})

describe('what Iris says', () => {
  const line = async (response: () => Response, work: (through: PostPort) => Promise<unknown>) => {
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: response })
    try {
      return await work(irisPostPort({ url: `http://127.0.0.1:${other.port}`, token: TOKEN }))
    } finally {
      void other.stop(true)
    }
  }
  const post = (through: PostPort) => through.post({} as PostBody)

  test('a held key is a post that arrived; a wrong body is refused; a limit, a token or a fault passes', async () => {
    const says = (status: number) => line(() => Response.json({ error: 'x', message: 'y' }, { status }), post)
    expect(await says(409)).toEqual({ ok: true, value: { conversationId: null } })
    for (const status of [400, 413]) expect(await says(status)).toMatchObject({ error: { kind: 'refused' } })
    for (const status of [401, 404, 429, 503]) expect(await says(status)).toMatchObject({ error: { kind: 'gone' } })
  })

  test('a 404 that is not its own is no answer about a memo', async () => {
    const found = await line(
      () => new Response('NOT FOUND', { status: 404 }),
      (through) => through.memo('memo-1'),
    )
    expect(found).toMatchObject({ ok: false, error: { kind: 'unreadable' } })
  })
})
