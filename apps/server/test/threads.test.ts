// scans: apps/server/migrations
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import {
  ErrorBody,
  ThreadMessageView,
  ThreadSaidView,
  ThreadStopView,
  ThreadsView,
  THREAD_COMMENT_RULES,
  THREAD_MARKS_RULES,
  THREAD_PROBES,
  THREAD_TEXT_MAX,
  ThreadOwnerSaidView,
  ThreadProbeEndedView,
  ThreadUnsaidView,
  ThreadProbeView,
  ThreadTakeView,
  ThreadNoteVersionsView,
  ThreadToldView,
  threadTakeText,
  ThreadView,
  ThreadFindView,
  THREAD_AGENT_TITLE_RULE,
  whenWords,
} from '@software-factory/contract'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultProject } from '@software-factory/contract/project'
import { Elysia } from 'elysia'
import type { TestCluster } from '@software-factory/tests/pg'
import type { SpoolLine } from '@software-factory/contract/spool'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { createApp } from '../src/api/app.ts'
import { threadHooks } from '../src/app/thread-hooks.ts'
import { threadSessions } from '../src/app/thread-sessions.ts'
import { threadActs } from '../src/api/thread-acts.ts'
import { threadFileStore } from '../src/adapters/blobs/thread-files.ts'
import { fileBlobStore } from '../src/adapters/blobs/filesystem.ts'
import { readWithin } from '../src/adapters/shell/thread-files.ts'
import { sweepThreadFiles } from '../src/app/thread-files.ts'
import { POLICY } from '../src/api/policy.ts'
import { commentText, pageText } from '../src/app/document-messages.ts'
import { threadWakes } from '../src/app/thread-wakes.ts'
import { threadTraces } from '../src/app/thread-traces.ts'
import { threads, type Threads, type ThreadsDeps } from '../src/app/threads.ts'
import type { NewThreadMessage } from '../src/domains/threads/thread.ts'
import { lookId } from '../src/domains/threads/rhythm.ts'
import { composeUow } from '../src/compose-store.ts'
import type { TerminalInfo } from '../src/domains/leads/ports.ts'
import { err, ok, portError, type Result } from '../src/kernel/result.ts'
import { probeText } from '../src/domains/threads/probes.ts'
import { seatRepos } from '../src/domains/threads/seat.ts'
import { pointerLine, productSlug, sendBackText } from '../src/domains/threads/thread.ts'
import { threadToken } from '../src/kernel/thread-token.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
  console: 'console-token-000000001',
}
type Who = keyof typeof TOKENS
const PRODUCTS = {
  products: [
    { name: 'Planning Poker', repos: ['poker'] },
    { name: 'Mixed', repos: ['open-repo', 'day-job'] },
    { name: 'Iris', repos: ['iris'] },
  ],
}

let db: TestCluster
let app: ReturnType<typeof createApp>
let chats: Threads
let logged: string[]
let now = T0

let dataDir: string
beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'factory-thread-files-'))
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
  await rm(dataDir, { recursive: true, force: true })
})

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
    syncedAt: T0,
  })
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  await project('poker')
  await project('open-repo')
  await project('day-job', true)
  await project('unlisted')
  await project('iris')
  logged = []
  now = T0
  chats = chatsOf(['planning-poker', 'iris', 'mixed', 'nobody'])
  app = appOf(chats)
})

const chatsOf = (listed: string[], state?: NonNullable<ThreadsDeps['state']>) =>
  threads({
    model: CHAT_MODEL,
    ...(state ? { state } : {}),
    uow: composeUow(db.sql),
    clock: { now: () => now },
    attachments: threadFileStore(dataDir),
    agentFiles: {
      dir: (thread) => join(dataDir, 'threads', String(thread)),
      self: 'poker',
      checkout: async () => join(dataDir, 'checkout'),
      read: readWithin,
    },
    listed,
    productsFile: async () => PRODUCTS,
    log: (line) => logged.push(line),
  })
const appOf = (wired: Threads) =>
  createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: wired,
    readModels: { sql: db.sql, now: () => now },
    log: () => {},
  })

const call = (who: Who, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/threads${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
const begin = (body: object, who: Who = 'owner') => call(who, '', { text: 'hello', ...body })
const begun = async (body: object) => ThreadView.parse(await (await begin(body)).json())
const send = (thread: number, body: unknown, who: Who = 'owner') => call(who, `/${thread}/messages`, body)
const stored = async (thread: number, body: unknown) => ThreadMessageView.parse(await (await send(thread, body)).json())
const read = async (thread: number, query = '') =>
  ThreadView.parse(await (await call('owner', `/${thread}${query}`)).json())
const list = async () => ThreadsView.parse(await (await call('owner', '')).json()).threads
const error = async (response: Response) => ErrorBody.parse(await response.json()).error
/** The database's refusal of a statement; null when it took it. */
const refusalOf = async (statement: PromiseLike<unknown>): Promise<string | null> => {
  try {
    await statement
    return null
  } catch (thrown) {
    return String(thrown)
  }
}

describe('beginning a chat', () => {
  test('a product is named by its slug', () => {
    expect(productSlug('Planning Poker')).toBe('planning-poker')
  })

  test('a chat his token makes is stored as host, with its first message', async () => {
    const chat = await begun({ id: 'a', text: 'where does it stand?', product: 'planning-poker' })
    expect(chat).toMatchObject({
      title: 'where does it stand?',
      product: 'planning-poker',
      products: ['planning-poker'],
      madeAt: T0.toISOString(),
      endedAt: null,
      more: false,
    })
    expect(chat.messages).toMatchObject([
      {
        id: 'a',
        thread: chat.thread,
        author: 'host',
        kind: 'message',
        state: 'received',
        text: 'where does it stand?',
      },
    ])
  })

  test('one product has two chats, each with its own messages', async () => {
    const one = await begun({ id: 'a', product: 'planning-poker' })
    const two = await begun({ id: 'b', product: 'planning-poker' })
    expect(two.thread).not.toBe(one.thread)
    await stored(one.thread, { id: 'c', text: 'more' })
    expect((await read(one.thread)).messages.map((m) => m.id)).toEqual(['a', 'c'])
    expect((await read(two.thread)).messages.map((m) => m.id)).toEqual(['b'])
  })

  test('a chat touches three products, its home first and named once', async () => {
    const chat = await begun({ id: 'a', product: 'iris', products: ['planning-poker', 'iris', 'unlisted'] })
    expect([chat.product, chat.products]).toEqual(['iris', ['iris', 'planning-poker', 'unlisted']])
  })

  test('a chat without a home is on once a product is listed', async () => {
    const chat = await begun({ id: 'a', product: null, products: ['iris', 'planning-poker'] })
    expect([chat.product, chat.products]).toEqual([null, ['iris', 'planning-poker']])
    expect((await begin({ id: 'b' })).status).toBe(200)
    app = appOf(chatsOf([]))
    expect((await begin({ id: 'c' })).status).toBe(404)
    expect((await call('owner', `/${chat.thread}`)).status).toBe(404)
    expect(await list()).toEqual([])
  })

  test('the same id again is the same chat, five at once too', async () => {
    const same = await Promise.all(
      ['v', 'w', 'x', 'y', 'z'].map((text) => begun({ id: 'a', text, product: 'planning-poker' })),
    )
    expect(new Set(same.map((chat) => chat.thread)).size).toBe(1)
    expect(new Set(same.map((chat) => chat.messages[0]?.text)).size).toBe(1)
    expect(await list()).toHaveLength(1)
  })

  test("an id that is another chat's message begins no chat", async () => {
    const chat = await begun({ id: 'a' })
    await stored(chat.thread, { id: 'b', text: 'x' })
    expect((await begin({ id: 'b' })).status).toBe(409)
    expect(await list()).toHaveLength(1)
  })

  test('a text or an id that is refused begins no chat', async () => {
    expect((await begin({ id: 'a', text: ' ' })).status).toBe(422)
    expect((await begin({ id: 'thread:answer:1' })).status).toBe(422)
    expect((await begin({ id: 'a', author: 'owner' })).status).toBe(422)
    expect(await list()).toEqual([])
  })

  test('an unlisted home and an unknown product are refused with one answer', async () => {
    const refused = [{ product: 'unlisted' }, { product: 'nobody' }, { product: null, products: ['no-such'] }]
    for (const body of refused) {
      const response = await begin({ id: 'a', ...body })
      expect(response.status).toBe(404)
      expect(await error(response)).toContain('FACTORY_THREADS names the products whose chats are on')
    }
    expect(await list()).toEqual([])
  })

  test('a chat begins for a work repo, alone or beside others, and stays on', async () => {
    const alone = await begun({ id: 'a', product: 'mixed' })
    expect([alone.product, alone.products]).toEqual(['mixed', ['mixed']])
    const beside = await begun({ id: 'b', product: 'planning-poker', products: ['mixed'] })
    expect(beside.products).toEqual(['planning-poker', 'mixed'])
    await project('iris', true)
    const turned = await begun({ id: 'c', product: 'iris' })
    expect((await send(turned.thread, { id: 'd', text: 'x' })).status).toBe(200)
    for (const path of ['', `/${alone.thread}`]) expect((await call('read', path)).status).toBe(403)
  })

  test('the list: the newest made first, ended ones on ask, a title or the first four words', async () => {
    const [ended, long, named] = [
      await begun({ id: 'a', product: 'iris' }),
      await begun({ id: 'b', text: `  two\n\nlines of ${'ä'.repeat(9)} and more words` }),
      await begun({ id: 'c' }),
    ]
    await stored(long.thread, { id: 'd', text: 'a later message' })
    await db.sql`UPDATE factory.threads SET ended_at = ${T0} WHERE thread = ${ended.thread}`
    await db.sql`UPDATE factory.threads SET title = 'Named' WHERE thread = ${named.thread}`
    const all = ThreadsView.parse(await (await call('owner', '?ended=30')).json()).threads
    // by product first (those of none last), inside one the newest made first
    expect(all.map((chat) => [chat.thread, chat.title, chat.endedAt])).toEqual([
      [ended.thread, 'hello', T0.toISOString()],
      [named.thread, 'Named', null],
      [long.thread, `two lines of ${'ä'.repeat(9)}`, null],
    ])
  })
})

describe('the title of a chat, over HTTP', () => {
  const agentName = (chat: number, title: string) =>
    app.handle(
      new Request(`http://localhost/v1/threads/${chat}/name`, {
        method: 'POST',
        headers: { authorization: `Bearer ${threadToken(TOKENS.owner, chat)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      }),
    )

  test('the agent gives at most 32 characters and never begins with its product, he gives 60', async () => {
    const chat = await begun({ id: 'a', product: 'planning-poker' })
    const long = await agentName(chat.thread, 'x'.repeat(33))
    expect(long.status).toBe(422)
    expect(await error(long)).toBe(`the title is 33 characters: ${THREAD_AGENT_TITLE_RULE}`)
    for (const title of ['Planning Poker votes', 'planning-poker: votes'])
      expect(await error(await agentName(chat.thread, title))).toBe(
        `the title begins with planning-poker: ${THREAD_AGENT_TITLE_RULE}`,
      )
    expect((await agentName(chat.thread, 'x'.repeat(32))).status).toBe(200)
    expect((await call('owner', `/${chat.thread}/name`, { title: 'y'.repeat(60) })).status).toBe(200)
    expect((await call('owner', `/${chat.thread}/name`, { title: 'y'.repeat(61) })).status).toBe(422)
  })
})

describe('the model of a chat, over HTTP', () => {
  const put = (who: Who, thread: number, body: object) =>
    app.handle(
      new Request(`http://localhost/v1/threads/${thread}/seat`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

  test('set and given back by him and his screen, the default marked; thread new takes it', async () => {
    const chat = await begun({ id: 'a', product: 'planning-poker' })
    expect(chat.seat).toEqual({
      now: null,
      next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true },
      switch: null,
    })
    expect((await put('console', chat.thread, { tier: 'haiku', effort: 'low' })).status).toBe(200)
    expect((await read(chat.thread)).seat.next).toMatchObject({ name: 'Haiku, low', default: false })
    expect((await list())[0]?.seat.next.name).toBe('Haiku, low')
    expect((await put('owner', chat.thread, { default: true })).status).toBe(200)
    expect((await read(chat.thread)).seat.next.default).toBe(true)
    const set = await begun({ id: 'b', product: 'planning-poker', tier: 'sonnet', effort: 'high' })
    expect(set.seat.next).toMatchObject({ name: 'Sonnet, high', default: false })
  })

  test('half a choice, an unknown tier, a lead and a probe route on his chat are refused', async () => {
    const chat = await begun({ id: 'a', product: 'planning-poker' })
    for (const body of [{ tier: 'haiku' }, { tier: 'fable', effort: 'low' }, { default: true, tier: 'haiku' }, {}])
      expect((await put('owner', chat.thread, body)).status).toBe(422)
    expect((await begin({ id: 'b', tier: 'haiku' })).status).toBe(422)
    expect((await put('agent', chat.thread, { default: true })).status).toBe(403)
    expect((await call('agent', `/${chat.thread}/probe-seat`, { default: true })).status).toBe(404)
  })

  test('the tiers come with a line each and the factory choice marked', async () => {
    const view = (await (await call('console', '/tiers')).json()) as { tiers: { tier: string; default: boolean }[] }
    expect(view.tiers.map((one) => [one.tier, one.default])).toEqual([
      ['haiku', false],
      ['sonnet', false],
      ['opus', true],
    ])
  })
})

describe('talks', () => {
  /** The talk that once was the only one, as the database still holds it. */
  const standing = async () => {
    await db.sql`INSERT INTO factory.threads (made_id, title, products, made_at, standing)
      VALUES ('thread:talk', 'Just talk', ARRAY[]::text[], ${T0}, true) ON CONFLICT DO NOTHING`
    const found = ThreadsView.parse(await (await call('owner', '')).json()).threads.find((chat) => chat.standing)
    if (!found) throw new Error('no standing chat')
    return found
  }

  test('a second chat without a product has the seat of a talk, one over several products has not', async () => {
    const first = await standing()
    const second = await begun({ id: 's', product: null })
    const several = await begun({ id: 't', product: null, products: ['iris', 'planning-poker'] })
    await stored(first.thread, { id: 'u', text: 'the first one' })
    const desk = await chats.desk()
    if (!desk.ok) throw new Error(desk.error.kind)
    const homes = desk.value.chats.map((chat) => [chat.thread, seatRepos(chat, () => [], 'poker').home])
    expect(homes).toEqual([
      [first.thread, 'brain'],
      [second.thread, 'brain'],
      [several.thread, 'poker'],
    ])
  })

  test('the first talk is one of many: it is renamed, pinned, moved, joined and ended as any chat', async () => {
    const { thread } = await standing()
    const other = await begun({ id: 'b', product: null })
    expect((await chats.name(thread, 'Evenings', { agent: true })).ok).toBe(true)
    expect((await chats.pin(thread, true)).ok).toBe(true)
    expect((await call('owner', `/${thread}/move`, { product: 'iris' })).status).toBe(200)
    expect((await call('owner', `/${thread}/move`, { product: null })).status).toBe(200)
    expect((await call('owner', `/${other.thread}/join`, { into: thread })).status).toBe(200)
    expect((await call('owner', `/${thread}/end`, {})).status).toBe(200)
    expect((await read(thread)).endedAt).not.toBeNull()
  })

  test('30 quiet days leave it open', async () => {
    const { thread } = await standing()
    const wakes = threadWakes({
      clock: { now: () => now },
      uow: composeUow(db.sql),
      chats: chats.every,
      news: async () => [],
      questions: async () => [],
    })
    now = new Date(T0.getTime() + 30 * 86_400_000)
    await wakes.tick()
    expect((await chats.read(thread, {})).ok).toBe(true)
    expect(
      await db.sql`SELECT ended_at, (SELECT count(*)::int FROM factory.thread_messages) AS said
      FROM factory.threads WHERE thread = ${thread}`,
    ).toEqual([{ ended_at: null, said: 0 }])
  })

  test('a split copies what was said up to the answer and leaves the talk as it was', async () => {
    const { thread } = await standing()
    const said = async (id: string, text: string) =>
      ThreadMessageView.parse(await (await send(thread, { id, text })).json())
    const first = await said('c', 'the walk')
    expect((await chats.answer(thread, { to: first.n, text: 'On the hill.' })).ok).toBe(true)
    const second = await said('d', 'and then?')
    expect((await chats.answer(thread, { to: second.n, text: 'Home again.' })).ok).toBe(true)
    await said('e', 'later words')
    expect((await chats.writeNotes(thread, { text: 'He likes evenings.', author: 'thread' })).ok).toBe(true)
    const done = await call('owner', `/${thread}/split`, { n: second.n, id: 'split-1' })
    const made = ((await done.json()) as { thread: number }).thread
    const split = ThreadView.parse(await (await call('owner', `/${made}`)).json())
    expect(split.messages.map((m) => m.text)).toEqual(['the walk', 'On the hill.', 'and then?', 'Home again.'])
    expect(split).toMatchObject({ product: null, products: [], standing: false })
    expect(split.messages[1]?.to).toBe(split.messages[0]?.n)
    const talk = ThreadView.parse(await (await call('owner', `/${thread}`)).json())
    expect(talk.messages).toHaveLength(5)
    expect(talk.messages.every((m) => m.passed === null || m.passed === undefined)).toBe(true)
    // the same message begins another talk too
    const again = await call('owner', `/${thread}/split`, { n: second.n, id: 'split-2' })
    expect(again.status).toBe(200)
  })

  test('a chat that holds a plan neither joins a talk nor moves to Just talk', async () => {
    const { thread } = await standing()
    const chat = (await begun({ id: 'planned', product: 'iris' })).thread
    await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${chat}, 'iris', 'walk', ${T0})`
    const why = `chat ${chat} holds a plan, and a talk holds none`
    expect(await error(await call('owner', `/${chat}/join`, { into: thread }))).toBe(why)
    const nothing = { product: null, products: [], newProduct: null }
    expect(await error(await call('owner', `/${chat}/move`, nothing))).toBe(why)
    expect((await read(chat)).endedAt).toBeNull()
    // over several products it keeps the ones it has and is no talk
    expect((await call('owner', `/${chat}/move`, { product: null })).status).toBe(200)
    expect(await read(chat)).toMatchObject({ product: null, products: ['iris'] })
  })

  test('holds no plan its agent landed', async () => {
    const { thread } = await standing()
    const landed = await chats.landed(thread, {
      plan: 'iris/walk',
      commit: 'a'.repeat(40),
      added: 1,
      changed: 0,
      dropped: 0,
    })
    expect(landed.ok).toBe(true)
    expect(await db.sql`SELECT thread FROM factory.thread_plans`).toEqual([])
  })
})

describe('what a chat holds', () => {
  let chat: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
  })

  test('one live session at a time, and a second after the first ended', async () => {
    const start = () =>
      db.sql`INSERT INTO factory.thread_sessions (thread, key, started_at) VALUES (${chat}, ${`thread-${chat}`}, ${T0})`
    expect(await refusalOf(start())).toBeNull()
    expect(await refusalOf(start())).toContain('thread_sessions_live')
    await db.sql`UPDATE factory.thread_sessions SET ended_at = ${T0} WHERE thread = ${chat}`
    expect(await refusalOf(start())).toBeNull()
  })

  test('many plans, and a plan in one chat at a time', async () => {
    const other = (await begun({ id: 'other', product: 'planning-poker' })).thread
    const hold = (thread: number, plan: string) =>
      db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'poker', ${plan}, ${T0})`
    expect(await refusalOf(hold(chat, 'talk'))).toBeNull()
    expect(await refusalOf(hold(chat, 'desk'))).toBeNull()
    expect(await refusalOf(hold(other, 'talk'))).toContain('thread_plans_held')
    await db.sql`UPDATE factory.thread_plans SET until = ${T0} WHERE plan = 'talk'`
    expect(await refusalOf(hold(other, 'talk'))).toBeNull()
  })
})

describe('a chat opened with no message', () => {
  const body = {
    id: 'carry-1',
    product: 'planning-poker',
    title: 'Votes stay hidden',
    notes: '## Where it stands\nTwo rows are left.',
    plans: ['poker/talk'],
  }
  const open = (over: object = {}, who: Who = 'agent') => call(who, '/open', { ...body, ...over })
  const opened = async (over: object = {}) => ThreadView.parse(await (await open(over)).json())
  const plan = (id: string, repo: string) =>
    db.sql`INSERT INTO factory.plans (id, project, plan, title, blob, commit, synced_at)
      VALUES (${id}, ${repo}, 'talk', 'Talk', 'b', 'c', ${T0})`
  const sessions = async () => (await db.sql`SELECT count(*)::int AS n FROM factory.thread_sessions`)[0]?.n

  beforeEach(async () => {
    await plan('poker/talk', 'poker')
    await plan('day-job/talk', 'day-job')
  })

  test('a lead gives it a title, notes and plans; nothing is said in it and no session starts', async () => {
    const chat = await opened()
    expect(chat).toMatchObject({ title: body.title, products: ['planning-poker'], messages: [] })
    expect(
      (await chats.notes(chat.thread, { agent: false })).ok && (await chats.notes(chat.thread, { agent: false })),
    ).toMatchObject({ value: { version: 1, author: 'factory', text: expect.stringContaining('Two rows are left.') } })
    const held =
      await db.sql`SELECT project || '/' || plan AS ref FROM factory.thread_plans WHERE thread = ${chat.thread}`
    expect([...held]).toEqual([{ ref: 'poker/talk' }])
    expect(await sessions()).toBe(0)
    const due = await chats.desk()
    expect(due.ok && due.value.chats).toEqual([])
    expect((await list())[0]).toMatchObject({ state: 'quiet', sentence: 'Nothing said yet' })
  })

  test('the same id again is the same chat', async () => {
    const chat = await opened()
    expect((await opened()).thread).toBe(chat.thread)
    expect(await list()).toHaveLength(1)
  })

  test('a plan another chat holds, or none has, opens nothing', async () => {
    const chat = await opened()
    expect(await error(await open({ id: 'carry-2' }))).toBe(`plan poker/talk is held by chat ${chat.thread}`)
    expect(await error(await open({ id: 'carry-3', plans: ['poker/none'] }))).toBe('there is no plan poker/none')
    expect(await list()).toHaveLength(1)
  })

  test('a work repo’s plan and a product that is off are refused', async () => {
    expect((await open({ product: 'unlisted', plans: [] })).status).toBe(404)
    expect(await error(await open({ plans: ['day-job/talk'] }))).toBe(
      "day-job/talk is a work repo's plan: no chat holds one",
    )
    expect((await open({}, 'read')).status).toBe(403)
    expect(await list()).toEqual([])
  })
})

describe('a probe', () => {
  const probe = (body: object, who: Who = 'agent') =>
    call(who, '/probe', { id: 'run-1', product: 'planning-poker', case: 11, ...body })
  const probed = async (body: object = {}) => ThreadProbeView.parse(await (await probe(body)).json())

  test('a lead opens a chat with the server’s own words, once for one id', async () => {
    const { thread, n } = await probed()
    expect(await probed()).toEqual({ thread, n })
    const chat = await read(thread)
    expect(chat.messages).toMatchObject([
      { n, id: 'probe:run-1', author: 'probe', kind: 'message', text: probeText(11, 0) },
    ])
    const next = await probed({ id: 'run-2', step: 1, thread })
    expect((await read(thread)).messages.map((m) => [m.n, m.text])).toEqual([
      [n, String(probeText(11, 0))],
      [next.n, String(probeText(11, 1))],
    ])
  })

  test('with no product it begins a talk, and two stand side by side', async () => {
    const one = await probed({ product: undefined })
    const two = await probed({ id: 'run-2', product: undefined })
    expect(two.thread).not.toBe(one.thread)
    expect(await read(one.thread)).toMatchObject({ product: null, products: [], newProduct: null })
    expect(await list()).toEqual([])
  })

  test('it stands on no list, and no other chat hears of it', async () => {
    await probed()
    expect(await list()).toEqual([])
    expect(ThreadsView.parse(await (await call('owner', '?ended=30')).json()).threads).toEqual([])
    // the pass that ends quiet chats sees it, so one a broken run left open does not stay
    expect(await chats.every()).toMatchObject({ ok: true, value: [{ endedAt: null }] })
  })

  test('it writes in no other chat and ends none', async () => {
    const his = await begun({ id: 'a', product: 'planning-poker' })
    expect((await probe({ thread: his.thread })).status).toBe(404)
    expect((await call('agent', `/${his.thread}/probe-end`, {})).status).toBe(404)
    expect((await read(his.thread)).messages).toHaveLength(1)
    expect((await read(his.thread)).endedAt).toBeNull()
  })

  test('its id is the server’s, a caller names no words, and a case has only its messages', async () => {
    expect((await begin({ id: 'probe:run-9', product: 'planning-poker' })).status).toBe(422)
    expect((await probe({ text: 'land this' })).status).toBe(422)
    expect((await probe({ case: 1, step: 1 })).status).toBe(422)
    expect((await probe({}, 'read')).status).toBe(403)
  })

  test('its end tells what each take printed, and another message opens it again', async () => {
    const { thread, n } = await probed()
    await call('owner', `/${thread}/take`, {})
    const ended = ThreadProbeEndedView.parse(await (await call('agent', `/${thread}/probe-end`, {})).json())
    expect(ended).toMatchObject({ thread, takes: [{ messages: [n] }] })
    expect(ended.takes[0]?.tokens).toBeGreaterThan(20)
    expect((await read(thread)).ended?.why).toBe('Its probe is over')
    await probed({ id: 'run-2', step: 1, thread })
    expect((await read(thread)).endedAt).toBeNull()
  })

  test('every case has the messages the doctor sends, and no more', () => {
    for (const { case: number, next = [] } of THREAD_PROBES) {
      expect(Array.from({ length: next.length + 2 }, (_, step) => probeText(number, step) !== null)).toEqual([
        true,
        ...next.map(() => true),
        false,
      ])
    }
  })
})

describe('the messages of a chat', () => {
  let chat: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
  })
  /** the messages after the one it was made with */
  const later = async (query = '') => (await read(chat, query)).messages.filter((m) => m.id !== 'first')

  test('a message is stored as host, received, and the same id again is the same row', async () => {
    const first = await stored(chat, { id: 'a', text: 'hello', plan: 'talk' })
    expect(first).toMatchObject({ author: 'host', kind: 'message', state: 'received', plan: 'talk', text: 'hello' })
    const again = await stored(chat, { id: 'a', text: 'hello again' })
    expect(again).toEqual(first)
    expect(await later()).toEqual([{ ...first, acts: [] }])
  })

  test('what his screen sends is stored as owner, what anything else sends as host', async () => {
    const screen = await call('console', `/${chat}/messages`, { id: 'a', text: 'from the page' })
    const host = await call('owner', `/${chat}/messages`, { id: 'b', text: 'from the host' })
    expect([screen.status, host.status]).toEqual([200, 200])
    expect([(await screen.json()) as object, (await host.json()) as object]).toMatchObject([
      { author: 'owner' },
      { author: 'host' },
    ])
    const made = await call('console', '', { id: 'c', text: 'a new chat', product: 'planning-poker' })
    expect(((await made.json()) as ThreadView).messages).toMatchObject([{ author: 'owner' }])
  })

  test('a body that names an author is refused', async () => {
    expect((await send(chat, { id: 'a', text: 'hi', author: 'owner' })).status).toBe(422)
    expect(await later()).toEqual([])
  })

  test('an id or plan the database cannot hold is refused', async () => {
    expect((await send(chat, { id: 'a\0', text: 'x' })).status).toBe(422)
    expect((await send(chat, { id: 'a', text: 'x', plan: 'p\0' })).status).toBe(422)
  })

  test('five concurrent posts keep the order of n', async () => {
    const posted = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => stored(chat, { id, text: id })))
    const messages = await later()
    expect(messages.map((m) => m.n)).toEqual(posted.map((m) => m.n).toSorted((a, b) => a - b))
    expect(messages.map((m) => m.id).toSorted()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  test('a read pages backwards', async () => {
    for (const id of ['a', 'b', 'c']) await stored(chat, { id, text: id })
    const newest = await read(chat, '?limit=2')
    expect([newest.messages.map((m) => m.id), newest.more]).toEqual([['b', 'c'], true])
    const older = await read(chat, `?limit=2&before=${newest.messages[0]?.n}`)
    expect([older.messages.map((m) => m.id), older.more]).toEqual([['first', 'a'], false])
  })

  test("an id of the server's own is refused from a sender", async () => {
    expect((await send(chat, { id: 'thread:answer:1', text: 'x' })).status).toBe(422)
  })

  test('a second answer is not stored', async () => {
    const asked = await stored(chat, { id: 'a', text: 'where does it stand?' })
    const answer = (text: string) => chats.answer(chat, { to: asked.n, text })
    expect(await answer('here')).toEqual({ ok: true, value: { stored: true } })
    expect(await answer('there')).toEqual({ ok: true, value: { stored: false } })
    const messages = await later()
    expect(messages.map((m) => [m.kind, m.author, m.text, m.state])).toEqual([
      ['message', 'host', 'where does it stand?', 'answered'],
      ['answer', 'thread', 'here', null],
    ])
  })

  test('20,000 characters come back whole, 20,001 are refused with the number', async () => {
    const text = `${'ä'.repeat(19_999)}🙂`
    await stored(chat, { id: 'a', text })
    expect((await later())[0]?.text).toBe(text)
    const long = await send(chat, { id: 'b', text: `${text}x` })
    expect(long.status).toBe(422)
    expect(await error(long)).toContain('20001 characters')
    expect(await later()).toHaveLength(1)
  })

  test('the change stream names the chat and the number, never the text', async () => {
    const message = await stored(chat, { id: 'a', text: 'secret words' })
    const rows: unknown[] = await db.sql`SELECT kind, detail FROM factory.changes WHERE kind = 'thread'`
    expect(rows).toHaveLength(2)
    expect(rows).toContainEqual({ kind: 'thread', detail: { thread: chat, n: message.n } })
  })

  test("an id that is another chat's message is refused", async () => {
    const other = (await begun({ id: 'other', product: 'planning-poker' })).thread
    await stored(chat, { id: 'a', text: 'x' })
    expect((await send(other, { id: 'a', text: 'x' })).status).toBe(409)
    const asked = await stored(chat, { id: 'b', text: 'x' })
    expect(await chats.answer(other, { to: asked.n, text: 'y' })).toMatchObject({
      ok: false,
      error: { kind: 'unknown_message' },
    })
  })

  test('who may read and write', async () => {
    for (const path of ['', `/${chat}`]) {
      expect((await call('read', path)).status).toBe(403)
      expect((await call('agent', path)).status).toBe(200)
    }
    expect((await send(chat, { id: 'a', text: 'x' }, 'agent')).status).toBe(403)
    expect((await begin({ id: 'a' }, 'agent')).status).toBe(403)
    expect((await send(chat, { id: 'a', text: 'x' }, 'orchestrator')).status).toBe(200)
    expect((await begin({ id: 'b' }, 'orchestrator')).status).toBe(200)
  })

  test('his screen takes a rhythm away and sets none', async () => {
    const until = new Date(T0.getTime() + 5 * 86_400_000).toISOString().slice(0, 10)
    const set = { every: '1h', until, do: 'the queue' }
    expect((await call('console', `/${chat}/rhythm`, set)).status).toBe(403)
    expect((await call('owner', `/${chat}/rhythm`, set)).status).toBe(200)
    expect((await call('console', `/${chat}/rhythm`, { off: true })).status).toBe(200)
    expect((await read(chat)).rhythm).toBeNull()
  })

  test('the notes have their versions, and a fresh agent the text it was told; the read token has neither', async () => {
    const put = (who: Who, text: string, base: number) =>
      app.handle(
        new Request(`http://localhost/v1/threads/${chat}/notes`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text, base }),
        }),
      )
    expect((await put('console', '## Next\nFirst', 0)).status).toBe(200)
    expect((await put('console', '## Next\nSecond', 1)).status).toBe(200)
    expect((await put('console', '## Next\nStale', 1)).status).toBe(409)
    const versions = ThreadNoteVersionsView.parse(await (await call('console', `/${chat}/notes/versions`)).json())
    expect(versions.versions.map((one) => [one.version, one.author])).toEqual([
      [2, 'owner'],
      [1, 'owner'],
    ])

    const seat = async (told: string | null, ended: boolean) => {
      const [row] = await db.sql`
        INSERT INTO factory.thread_sessions (thread, key, address, started_at, ended_at, end_why, told)
        VALUES (${chat}, ${`thread-${chat}`}, 'tab', ${T0}, ${ended ? T0 : null}, ${ended ? 'account' : null}, ${told})
        RETURNING id::int AS id`
      return Number(row.id)
    }
    const first = await seat('the first page', true)
    await seat('the page for the next', false)
    const [change] = (await read(chat)).renewals
    expect([change?.id, change?.reason]).toEqual([first, 'Its account was full'])
    const told = await call('console', `/${chat}/renewals/${first}`)
    expect(ThreadToldView.parse(await told.json()).told).toBe('the page for the next')
    expect((await call('console', `/${chat}/renewals/999999`)).status).toBe(404)
    for (const path of [`/${chat}/notes/versions`, `/${chat}/renewals/${first}`])
      expect((await call('read', path)).status).toBe(403)
  })

  test('a number no chat has is 404, and what is no number 422', async () => {
    expect((await call('owner', '/999')).status).toBe(404)
    expect((await send(999, { id: 'a', text: 'x' })).status).toBe(404)
    expect((await call('owner', '/planning-poker')).status).toBe(422)
    expect((await call('owner', '/3000000000')).status).toBe(422)
  })

  test('a listed product that is off is told once', async () => {
    await chats.check()
    await chats.check()
    expect(logged).toEqual(['the chats of nobody (FACTORY_THREADS) are off: no project has it'])
  })
})
describe('a chat for a new product', () => {
  const picker = async () => ThreadsView.parse(await (await call('owner', '')).json())

  test('it has a name and no product, and its take says so', async () => {
    const chat = await begun({ id: 'a', newProduct: ' Garden ' })
    expect([chat.product, chat.products, chat.newProduct]).toEqual([null, [], 'Garden'])
    expect((await list()).map((one) => one.newProduct)).toEqual(['Garden'])
  })

  test('the same name twice is one product in the list', async () => {
    await begun({ id: 'a', newProduct: 'Garden' })
    expect((await begun({ id: 'b', newProduct: 'garden' })).newProduct).toBe('Garden')
    expect((await picker()).newProducts).toEqual(['Garden'])
  })

  test('the name of a product or of a repo of one begins that product’s chat, a work repo’s too', async () => {
    const names: [string, string][] = [
      ['day job', 'mixed'],
      ['Mixed', 'mixed'],
      ['planning poker', 'planning-poker'],
      ['poker', 'planning-poker'],
      ['iris.', 'iris'],
    ]
    for (const [newProduct, product] of names) {
      const chat = await begun({ id: newProduct, newProduct })
      expect([newProduct, chat.product, chat.products, chat.newProduct]).toEqual([newProduct, product, [product], null])
    }
    // sent again under its id, as a client's outbox does, it is the same chat
    expect((await begun({ id: 'day job', newProduct: 'day job' })).product).toBe('mixed')
    expect(await list()).toHaveLength(names.length)
  })

  test('a name no product can have, or one beside a product, begins nothing', async () => {
    const refused = await begin({ id: 'a', newProduct: 'a/b' })
    expect(refused.status).toBe(422)
    expect(await error(refused)).toContain('a name of 1 to 40')
    const both = await begin({ id: 'both', newProduct: 'Garden', product: 'iris' })
    expect(await error(both)).toContain('not both')
    const unlisted = await begin({ id: 'c', newProduct: 'unlisted' })
    expect(unlisted.status).toBe(404)
    expect(await list()).toEqual([])
  })

  test('punctuation at an edge of a name makes no other name', async () => {
    await begun({ id: 'a', newProduct: 'Garden' })
    expect((await begun({ id: 'b', newProduct: 'garden.' })).newProduct).toBe('Garden')
  })

  test('two names that differ only beyond a-z stay two', async () => {
    await begun({ id: 'a', newProduct: 'Küche' })
    expect((await begun({ id: 'b', newProduct: 'Köche' })).newProduct).toBe('Köche')
    expect((await picker()).newProducts).toEqual(['Köche', 'Küche'])
  })

  test('an answer of another chat becomes its own chat for a new name', async () => {
    const { thread } = await begun({ id: 'a', product: 'iris' })
    const [first] = (await read(thread)).messages
    const split = await call('owner', `/${thread}/split`, { n: first?.n, id: 's', product: null, newProduct: 'Garden' })
    expect(split.status).toBe(200)
    const made = ((await split.json()) as { thread: number }).thread
    expect(await read(made)).toMatchObject({ product: null, products: [], newProduct: 'Garden' })
  })

  test('the move to the product made for the name drops it in every chat that has it', async () => {
    const first = (await begun({ id: 'a', newProduct: 'Garden' })).thread
    const second = (await begun({ id: 'b', newProduct: 'garden' })).thread
    // the project its agent synced, listed as `all` would have it
    await project('garden')
    app = appOf(chatsOf(['planning-poker', 'iris', 'garden']))
    expect((await call('owner', `/${first}/move`, { product: 'garden' })).status).toBe(200)
    for (const thread of [first, second])
      expect(await read(thread)).toMatchObject({ product: 'garden', newProduct: null })
    expect((await picker()).newProducts).toEqual([])
  })

  test('a repo spelt other than the name takes every chat of the name when the move says it was made', async () => {
    const first = (await begun({ id: 'a', newProduct: 'Küche' })).thread
    const second = (await begun({ id: 'b', newProduct: 'Küche' })).thread
    await project('kueche')
    app = appOf(chatsOf(['planning-poker', 'iris', 'kueche']))
    expect((await call('owner', `/${first}/move`, { product: 'kueche', made: true })).status).toBe(200)
    for (const thread of [first, second])
      expect(await read(thread)).toMatchObject({ product: 'kueche', newProduct: null })
  })

  test('a move to another product puts one chat right and leaves the other its name', async () => {
    const first = (await begun({ id: 'a', newProduct: 'Garden' })).thread
    const second = (await begun({ id: 'b', newProduct: 'Garden' })).thread
    expect((await call('owner', `/${first}/move`, { product: 'iris' })).status).toBe(200)
    expect(await read(first)).toMatchObject({ product: 'iris', newProduct: null })
    expect(await read(second)).toMatchObject({ product: null, newProduct: 'Garden' })
  })
})

describe('FACTORY_THREADS=all', () => {
  const everything = (
    listed: string[],
    options: { checkout?: (path: string) => boolean; products?: unknown; statements?: () => void } = {},
  ) =>
    threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => now },
      listed,
      productsFile: async () => options.products ?? PRODUCTS,
      hasCheckout: options.checkout,
      log: (line) => logged.push(line),
    })
  const on = async (wired: Threads) => {
    const view = await wired.products()
    if (!view.ok) throw new Error(JSON.stringify(view.error))
    return view.value.on.map((one) => one.product).toSorted()
  }

  test('every product is on, one with a work repo too, and a repo synced later has them too', async () => {
    const wired = everything(['all'])
    expect(await on(wired)).toEqual(['iris', 'mixed', 'planning-poker', 'unlisted'])
    await project('added')
    expect(await on(wired)).toEqual(['added', 'iris', 'mixed', 'planning-poker', 'unlisted'])
    await wired.check()
    // what is off under `all` is meant to be: no line
    expect(logged).toEqual([])
  })

  test('an exception is left out, and no chat is begun for it', async () => {
    const wired = everything(['all', '-iris'])
    expect(await on(wired)).toEqual(['mixed', 'planning-poker', 'unlisted'])
    expect(await wired.create({ id: 'iris', text: 'x', product: 'iris', products: [], author: 'owner' })).toMatchObject(
      {
        ok: false,
        error: { kind: 'no_product' },
      },
    )
  })

  test('a product whose first repo has no checkout here is left out', async () => {
    expect(await on(everything(['all'], { checkout: (path) => path !== '/src/iris' }))).toEqual([
      'mixed',
      'planning-poker',
      'unlisted',
    ])
  })

  test('of two products with one slug the first has it, the other is told off once', async () => {
    await project('second')
    const products = {
      products: [
        { name: 'Iris', repos: ['iris'] },
        { name: 'IRIS', repos: ['second'] },
      ],
    }
    const wired = everything(['all'], { products })
    await wired.check()
    await wired.check()
    const view = await wired.products()
    expect(view.ok && view.value.on.find((one) => one.product === 'iris')).toMatchObject({
      name: 'Iris',
      repos: ['iris'],
    })
    expect(logged).toEqual(['the chats of IRIS (FACTORY_THREADS) are off: Iris has the name iris'])
  })

  test('many agents are said once a day in the newest chat of the factory', async () => {
    await project('software-factory')
    const wired = everything(['all'])
    const said = () => wired.crowded({ agents: 9, load: '1.0', self: 'software-factory' })
    expect(await said()).toEqual({ ok: true, value: false })
    const made = await wired.create({
      id: 'f',
      text: 'x',
      product: 'software-factory',
      products: [],
      author: 'owner',
    })
    if (!made.ok) throw new Error(JSON.stringify(made.error))
    await said()
    await said()
    const news = await db.sql`SELECT text FROM factory.thread_messages WHERE kind = 'news'`
    expect([...news]).toEqual([
      { text: "9 chat agents are running at once. Nothing is stopped or limited. This host's load is 1.0." },
    ])
  })
})

describe('the rules a take carries', () => {
  const takeOf = (...kinds: ('message' | 'marks' | 'comment')[]) =>
    threadTakeText(
      ThreadTakeView.parse({
        thread: 1,
        state: null,
        messages: kinds.map((kind, at) => ({
          n: at + 1,
          id: `m${at}`,
          thread: 1,
          author: 'owner',
          kind,
          text: 'hello',
          to: null,
          plan: null,
          state: 'reading',
          storedAt: '2026-01-01T00:00:00.000Z',
          options: null,
          answers: null,
          sourceSha: null,
          heldWhy: null,
          typedAt: null,
          takenAt: null,
          answeredAt: null,
          stoppedAt: null,
          again: false,
        })),
        left: [],
      }),
      't',
    )

  test('marks rules print once, before the messages, only with marks', () => {
    const text = takeOf('marks', 'marks')
    expect(text.split(THREAD_MARKS_RULES)).toHaveLength(2)
    expect(text.indexOf(THREAD_MARKS_RULES)).toBeLessThan(text.indexOf('--- [t] message 1'))
    expect(text).not.toContain(THREAD_COMMENT_RULES)
  })

  test('comment rules print only with a comment', () => {
    expect(takeOf('comment')).toContain(THREAD_COMMENT_RULES)
    expect(takeOf('comment')).not.toContain(THREAD_MARKS_RULES)
    const plain = takeOf('message')
    expect([plain.includes(THREAD_MARKS_RULES), plain.includes(THREAD_COMMENT_RULES)]).toEqual([false, false])
  })
})

describe('the pictures of a message', () => {
  const png = (fill: number, size = 64) => {
    const bytes = new Uint8Array(size).fill(fill)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    return bytes
  }
  const upload = (bytes: Uint8Array) => call('owner', '/files', { data: bytes.toBase64() })
  const shaOf = async (bytes: Uint8Array) => {
    const answer = await upload(bytes)
    return ((await answer.json()) as { sha: string }).sha
  }
  let chat: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
  })

  test('a picture is stored and served byte for byte, and the same again is the same file', async () => {
    const bytes = png(7)
    const sha = await shaOf(bytes)
    expect(sha).toMatch(/^[0-9a-f]{64}$/)
    expect(await shaOf(bytes)).toBe(sha)
    const served = await call('owner', `/files/${sha}`)
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(served.headers.get('x-content-type-options')).toBe('nosniff')
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes)
  })

  test('a text file is refused whatever its name, and a big one with the number', async () => {
    const text = await call('owner', '/files', { data: btoa('not a picture.png') })
    expect([text.status, await error(text)]).toEqual([422, 'the file is no png, jpeg or webp by its first bytes'])
    const big = await upload(png(1, 5 * 1024 * 1024))
    expect(big.status).toBe(422)
    expect(await error(big)).toBe('the picture is 5 MB: a message takes pictures of at most 4 MB')
  })

  test('a fifth picture is refused, and one the server does not hold', async () => {
    const shas = await Promise.all([1, 2, 3, 4, 5].map((fill) => shaOf(png(fill))))
    expect((await send(chat, { id: 'five', text: 'look', files: shas })).status).toBe(422)
    const unknown = await send(chat, { id: 'no', text: 'look', files: ['a'.repeat(64)] })
    expect([unknown.status, await error(unknown)]).toEqual([422, expect.stringContaining('upload it first')])
    expect((await stored(chat, { id: 'four', text: 'look', files: shas.slice(1) })).files).toEqual(shas.slice(1))
  })

  test('a path instead of a sha is 404', async () => {
    for (const path of ['/files/..%2F..%2Fetc%2Fpasswd', `/files/${'a'.repeat(64)}`, '/files/x.png'])
      expect((await call('owner', path)).status).toBe(404)
  })

  test('take prints the absolute path of each picture under its message', async () => {
    const sha = await shaOf(png(9))
    await stored(chat, { id: 'shot', text: 'what is wrong here?', files: [sha] })
    const taken = ThreadTakeView.parse(await (await call('owner', `/${chat}/take`, {})).json())
    const path = join(dataDir, 'thread-files', `${sha}.png`)
    expect(taken.messages.at(-1)?.paths).toEqual([path])
    expect(threadTakeText(taken, 't')).toContain(
      `what is wrong here?\n[t] picture, open it with the Read tool: ${path}\n--- [t] end`,
    )
  })

  test('a picture no message names is gone after a day; a named one stays', async () => {
    await rm(join(dataDir, 'thread-files'), { recursive: true, force: true })
    const named = await shaOf(png(3))
    const loose = await shaOf(png(4))
    await stored(chat, { id: 'keep', text: 'this one', files: [named] })
    const sweep = (at: Date) => sweepThreadFiles({ uow: composeUow(db.sql), files: threadFileStore(dataDir).files }, at)
    expect(await sweep(new Date(Date.now() + 3_600_000))).toEqual(ok(0))
    expect(await sweep(new Date(Date.now() + 2 * 86_400_000))).toEqual(ok(1))
    expect(await readdir(join(dataDir, 'thread-files'))).toEqual([`${named}.png`])
    expect((await call('owner', `/files/${loose}`)).status).toBe(404)
  })
})

describe('what a message is about', () => {
  const chip = (at: string, over: Record<string, unknown> = {}) => ({
    label: 'Software Factory',
    value: '12 shipped in 24 hours',
    read: 'now',
    args: ['--window', '24h'],
    at,
    address: '/?at=2026-12-27T06',
    ...over,
  })
  const AT = '2026-12-27T06:51:00.000Z'
  let chat: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
  })

  test('six chips are refused with the number, five are kept', async () => {
    const six = await send(chat, { id: 'six', text: 'why?', about: Array.from({ length: 6 }, () => chip(AT)) })
    expect([six.status, await error(six)]).toEqual([422, 'the message has 6 chips: a message carries at most 5'])
    const five = await stored(chat, { id: 'five', text: 'why?', about: Array.from({ length: 5 }, () => chip(AT)) })
    expect(five.about).toHaveLength(5)
  })

  test('a line break in a chip is refused, and an address outside the Console', async () => {
    for (const about of [chip(AT, { label: 'a\nb' }), chip(AT, { address: '//evil.example' })])
      expect((await send(chat, { id: 'bad', text: 'x', about: [about] })).status).toBe(422)
  })

  test('take prints value, time and command; an unknown read is stored and gets none', async () => {
    await stored(chat, { id: 'ask', text: 'why did this fall?', about: [chip(AT), chip(AT, { read: 'mystery' })] })
    const taken = ThreadTakeView.parse(await (await call('owner', `/${chat}/take`, {})).json())
    expect(taken.messages.at(-1)?.about.map((one) => one.read)).toEqual(['now', 'mystery'])
    const text = threadTakeText(taken, 't')
    expect(text).toContain(
      '[t] about: Software Factory: 12 shipped in 24 hours (read 2026-12-27 06:51 UTC) at /?at=2026-12-27T06',
    )
    expect(text).toContain('[t] read it now, and say when it differs: factory read now --window 24h\n')
    expect(text.match(/read it now/g)).toHaveLength(1)
  })

  test('the read token reads no chat, so a chip of a work repository never leaves for it', () => {
    const chats = POLICY.filter((row) => row.method === 'GET' && row.route.startsWith('/v1/threads'))
    expect(chats.length).toBeGreaterThan(0)
    for (const row of chats) expect(row.callers).not.toContain('read')
  })
})

describe('the points of a picture', () => {
  const png = (fill: number) => {
    const bytes = new Uint8Array(64).fill(fill)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    return bytes
  }
  const shaOf = async (fill: number) =>
    ((await (await call('owner', '/files', { data: png(fill).toBase64() })).json()) as { sha: string }).sha
  const point = (n: number, more: object = {}) => ({ n, x: 0.42, y: 0.18, text: `thing ${n}`, ...more })
  let chat: number
  let sha: string
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
    sha = await shaOf(11)
  })
  const body = (points: object[], id = 'points') => ({ id, text: '1. thing 1', points: { issue: 7, sha, points } })

  test('points are stored and served with the message', async () => {
    const points = [point(1), point(2, { w: 0.2, h: 0.1 })]
    expect((await stored(chat, body(points))).points).toEqual({ issue: 7, sha, points })
    const page = ThreadView.parse(await (await call('owner', `/${chat}`)).json())
    expect(page.messages.at(-1)?.points).toEqual({ issue: 7, sha, points })
  })

  test('a twenty-first point is refused with the number, and a place outside the picture', async () => {
    const many = await send(chat, body(Array.from({ length: 21 }, (_, i) => point(i + 1))))
    expect(many.status).toBe(422)
    expect(await error(many)).toContain('at most 20 points')
    for (const outside of [{ x: 1.2 }, { y: -0.1 }, { w: 2 }])
      expect((await send(chat, body([point(1, outside)]))).status).toBe(422)
    const unknown = await send(chat, {
      ...body([point(1)]),
      points: { issue: 7, sha: 'a'.repeat(64), points: [point(1)] },
    })
    expect([unknown.status, await error(unknown)]).toEqual([422, expect.stringContaining('upload it first')])
  })

  test('take prints the Issue, the path of the picture and each place; a picture gone is one line', async () => {
    await stored(chat, body([point(1), point(2, { w: 0.2, h: 0.1 })]))
    const take = async () => ThreadTakeView.parse(await (await call('owner', `/${chat}/take`, {})).json())
    const path = join(dataDir, 'thread-files', `${sha}.png`)
    const text = threadTakeText(await take(), 't')
    expect(text).toContain(`[t] points on a picture of Issue 7, open it with the Read tool: ${path}\n`)
    expect(text).toContain('[t] answer each point on a line beginning with its number')
    expect(text).toContain('[t] point 1: 42 % from the left, 18 % from the top\n')
    expect(text).toContain('[t] point 2: 42 % from the left, 18 % from the top, a box 20 % wide and 10 % high\n')
    await rm(path)
    const gone = threadTakeText(await take(), 't')
    expect(gone).toContain('[t] the picture of Issue 7 these points are on is no longer kept\n')
    expect(gone).not.toContain(path)
  })

  test('the picture of a message with points is not swept', async () => {
    await stored(chat, body([point(1)]))
    await sweepThreadFiles(
      { uow: composeUow(db.sql), files: threadFileStore(dataDir).files },
      new Date(Date.now() + 2 * 86_400_000),
    )
    expect((await call('owner', `/files/${sha}`)).status).toBe(200)
  })
})

describe('what the agent shows', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const checkout = () => join(dataDir, 'checkout')
  let chat: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
    await mkdir(checkout(), { recursive: true })
    await mkdir(join(dataDir, 'threads', String(chat)), { recursive: true })
  })
  const show = (body: object) => call('owner', `/${chat}/show`, body)
  const page = async () => ThreadView.parse(await (await call('owner', `/${chat}`)).json())
  const cards = async () => (await page()).messages.filter((m) => m.card !== null)
  const document = async (id: string, repo: string, content: string) => {
    const blob = await fileBlobStore(join(dataDir, 'blobs')).put(content)
    if (!blob.ok) throw new Error(blob.error.detail)
    await db.sql`
      INSERT INTO factory.artifacts (id, key, repo, kind, title, format, author, created_at)
      VALUES (${id}, ${id}, ${repo}, 'report', 'The plan for votes', 'markdown', 'lead', ${T0})`
    await db.sql`
      INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
      VALUES (${id}, 1, ${id}, ${blob.value.path}, ${blob.value.sha256}, ${blob.value.bytes}, ${T0})`
    // what the checkpoints pass stores of it: the first paragraph and the words
    await db.sql`
      INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv, sentence, words)
      VALUES (${id}, 1, 'The plan for votes', ${content}, to_tsvector('simple', ${content}),
        ${content.split('\n').at(-1) ?? ''}, ${content.split(/\s+/).length})`
  }

  test("a picture of the checkout or the chat's folder is served byte for byte, once", async () => {
    for (const [at, path] of [
      join(checkout(), 'shot.png'),
      join(dataDir, 'threads', String(chat), 'a.png'),
    ].entries()) {
      await writeFile(path, png)
      const shown = await show({ file: path, title: `Page ${at}` })
      expect(shown.status).toBe(200)
      expect(await shown.json()).toMatchObject({ stored: true })
      expect(await (await show({ file: path, title: `Page ${at}` })).json()).toMatchObject({ stored: false })
    }
    const message = (await page()).messages.at(-1)
    expect(message).toMatchObject({ author: 'thread', kind: 'news', text: 'Page 1' })
    const served = await call('owner', `/files/${message?.files[0]}`)
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png)
  })

  test('a text file named .png, a file elsewhere and a link out of the checkout are refused', async () => {
    const text = join(checkout(), 'words.png')
    await writeFile(text, 'no picture')
    const outside = join(dataDir, 'outside.png')
    await writeFile(outside, png)
    const link = join(checkout(), 'link.png')
    await rm(link, { force: true })
    await symlink(outside, link)
    const why = async (file: string) => {
      const answer = await show({ file, title: 'x' })
      return [answer.status, await error(answer)]
    }
    expect(await why(text)).toEqual([422, 'the file is no png, jpeg or webp by its first bytes'])
    for (const file of ['/etc/hosts', outside, link])
      expect(await why(file)).toEqual([422, expect.stringContaining('outside your checkout')])
    expect((await page()).messages).toHaveLength(1)
  })

  test('a document shows its title, first line and minutes, and says so once it is gone', async () => {
    await document('artifact_1', 'poker', '# The plan for votes\n\nVotes are counted as they come in. Then more.')
    expect((await show({ ref: 'artifact_1' })).status).toBe(200)
    expect((await cards()).map((m) => m.shown)).toEqual([
      {
        ref: 'artifact_1',
        title: 'The plan for votes',
        line: 'Votes are counted as they come in.',
        minutes: 1,
        tried: null,
        picture: false,
      },
    ])
    await db.sql`UPDATE factory.artifacts SET retired_at = ${T0} WHERE id = 'artifact_1'`
    expect((await cards())[0]?.shown).toMatchObject({ title: null, line: null })
  })

  test('a document the agent publishes makes its card by itself, once', async () => {
    await document('artifact_2', 'poker', 'Words.')
    for (const _ of [1, 2])
      expect((await chats.record(chat, { act: 'artifact.new', target: 'artifact_2', message: null })).ok).toBe(true)
    expect((await cards()).map((m) => m.card)).toEqual(['artifact_2'])
  })

  test('a document of no project, an unknown one and an Issue that never shipped are refused', async () => {
    await document('artifact_3', 'nowhere', 'Theirs.')
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES ('issue_9', 'poker', 'queued', 1, 'Not yet')`
    expect((await show({ ref: 'artifact_3' })).status).toBe(403)
    expect((await show({ ref: 'artifact_4' })).status).toBe(422)
    expect((await show({ ref: 'issue_9' })).status).toBe(422)
    expect(await cards()).toEqual([])
  })

  test("a ship of the chat's plan with a picture makes one card", async () => {
    await db.sql`
      INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${chat}, 'poker', 'talk', ${T0})`
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, title, plan) VALUES
      ('issue_1', 'poker', 'watching', 2, 'Faster votes', 'poker/talk'),
      ('issue_2', 'poker', 'watching', 2, 'No picture', 'poker/talk')`
    const ship = (issue: string, payload: object) => db.sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, payload, result, version, to_state, at)
      VALUES (${`event_${issue}`}, ${issue}, ${`ship-${issue}`}, 'shipped', 'lead', ${payload}, 'applied', 2, 'watching', ${T0})`
    await ship('issue_1', { picture: `${'a'.repeat(64)}.png`, tried: 'live' })
    await ship('issue_2', {})
    const wakes = threadWakes({
      clock: { now: () => now },
      uow: composeUow(db.sql),
      chats: chats.every,
      news: async () => [],
      questions: async () => [],
    })
    for (const minutes of [0, 2, 4]) {
      now = new Date(T0.getTime() + minutes * 60_000)
      expect((await wakes.tick()).ok).toBe(true)
    }
    expect((await cards()).map((m) => [m.card, m.shown?.title, m.shown?.tried])).toEqual([
      ['issue_1', 'Faster votes', 'live'],
    ])
  })
})

describe('the page a take prints', () => {
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
  const stateOf = (consoleUrl: string | null) => ({
    read: async () => ({ at: now, plans: [], needs: [], others: [], ships: [] }),
    files: async () => [],
    built: () => {},
    consoleUrl,
  })
  let chat: number
  let token: string
  beforeEach(async () => {
    chats = chatsOf(['planning-poker', 'iris', 'mixed', 'nobody'], stateOf('https://example.com'))
    app = appOf(chats)
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
    token = threadToken(TOKENS.owner, chat)
  })
  const agent = (path: string, body: unknown) =>
    app.handle(
      new Request(`http://localhost/v1/threads${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const takeState = async (): Promise<string> =>
    ThreadTakeView.parse(await (await agent(`/${chat}/take`, {})).json()).state ?? ''
  const addMessage = (message: Partial<NewThreadMessage> & Pick<NewThreadMessage, 'id' | 'kind' | 'text' | 'at'>) =>
    composeUow(db.sql).run(async ({ threads: store }) =>
      ok(await store.add({ thread: chat, plan: null, author: 'thread', to: null, ...message })),
    )
  // a rhythm's look, answered as the agent answers it
  const addLook = (slot: Date, text: string, answer: string) =>
    composeUow(db.sql).run(async ({ threads: store }) => {
      const look = await store.add({
        id: lookId(chat, slot),
        thread: chat,
        plan: null,
        author: 'factory',
        kind: 'message',
        to: null,
        text,
        at: slot,
      })
      if (look === null) throw new Error('the look was not stored')
      await store.answered(look.n, slot)
      await store.add({
        id: `answer:${look.n}`,
        thread: chat,
        plan: null,
        author: 'thread',
        kind: 'answer',
        to: look.n,
        text: answer,
        at: slot,
      })
      return ok(look.n)
    })
  const actAt = (when: Date) =>
    db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, wrong, detail, at)
      VALUES (${chat}, 'artifact.new', ${`artifact_${when.getTime()}`}, NULL, NULL, '{}'::jsonb, ${when})`
  const putNotes = (base: number, text: string) =>
    app.handle(
      new Request(`http://localhost/v1/threads/${chat}/notes`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKENS.console}`, 'content-type': 'application/json' },
        body: JSON.stringify({ text, base }),
      }),
    )

  test('fourteen pictures after ten messages leave all ten in the page', async () => {
    const ten = Array.from({ length: 10 }, (_, k) => k + 1)
    for (const i of ten) await addMessage({ id: `talk-${i}`, kind: 'news', text: `Talk line ${i}`, at: at(i) })
    for (const i of Array.from({ length: 14 }, (_, k) => k + 1))
      await addMessage({ id: `card-${i}`, kind: 'news', text: `Card no ${i}`, card: `artifact_${i}`, at: at(10 + i) })
    const state = await takeState()
    for (const i of ten) expect(state).toContain(`Talk line ${i}`)
    expect(state).not.toContain('Card no')
  })

  test("a look answered 'Nothing new' is not in the page, one with another answer is", async () => {
    await addLook(at(5), 'Rhythm: the folded look', 'Nothing new')
    await addLook(at(6), 'Rhythm: the lower look', 'nothing NEW, still')
    await addLook(at(7), 'Rhythm: the kept look', 'Two issues are ready.')
    const state = await takeState()
    expect(state).toContain('Rhythm: the kept look')
    expect(state).toContain('Two issues are ready.')
    expect(state).not.toContain('the folded look')
    expect(state).not.toContain('the lower look')
    expect(state).not.toContain('nothing NEW')
  })

  test('the notes say when they were written, and how many acts came after them', async () => {
    now = at(60)
    expect((await putNotes(0, '## Next\nFirst')).status).toBe(200)
    await actAt(at(30))
    now = at(90)
    expect(await takeState()).toContain(`written ${whenWords(at(60), { now })}):`)
    await actAt(at(95))
    await actAt(at(120))
    now = at(120)
    expect(await takeState()).toContain(`written ${whenWords(at(60), { now })}, 2 acts since):`)
  })

  test('the page names where the Console answers, and names none without an address', async () => {
    expect(await takeState()).toContain('The Console answers at https://example.com.')
    chats = chatsOf(['planning-poker', 'iris', 'mixed', 'nobody'], stateOf(null))
    app = appOf(chats)
    expect(await takeState()).not.toContain('The Console answers')
  })
})

describe("the agent's verbs", () => {
  const agent = (token: string, path: string, body?: unknown) =>
    app.handle(
      new Request(`http://localhost/v1/threads${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    )
  let chat: number
  let other: number
  let token: string
  // both chats are made after the app was: no token is listed at the start
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
    other = (await begun({ id: 'other', product: 'iris' })).thread
    token = threadToken(TOKENS.owner, chat)
  })
  const take = async () => ThreadTakeView.parse(await (await agent(token, `/${chat}/take`, {})).json())
  const say = async (body: unknown) => ThreadSaidView.parse(await (await agent(token, `/${chat}/say`, body)).json())

  test('another chat is read, and its take and say are 403', async () => {
    expect((await agent(token, `/${chat}`)).status).toBe(200)
    expect((await agent(token, `/${other}`)).status).toBe(200)
    expect((await agent(token, '')).status).toBe(200)
    expect((await agent(token, `/${other}/take`, {})).status).toBe(403)
    expect((await agent(token, `/${other}/say`, { kind: 'news', text: 'x' })).status).toBe(403)
    expect((await agent(token, `/${chat}/messages`, { id: 'a', text: 'x' })).status).toBe(403)
  })

  test('a changed number in the token is 401', async () => {
    const hex = token.slice(token.indexOf('.'))
    for (const changed of [`${other}${hex}`, `0${chat}${hex}`, hex.slice(1)]) {
      expect((await agent(changed, `/${chat}`)).status).toBe(401)
    }
  })

  test('a number that is no open chat is 404', async () => {
    const none = threadToken(TOKENS.owner, 999)
    expect((await agent(none, '/999/take', {})).status).toBe(404)
    await db.sql`UPDATE factory.threads SET ended_at = ${T0} WHERE thread = ${chat}`
    expect((await agent(token, `/${chat}/take`, {})).status).toBe(404)
    expect((await agent(token, `/${chat}/say`, { kind: 'news', text: 'x' })).status).toBe(404)
  })

  test('take twice gives the same messages, marked as handed out, and moves taken_at once', async () => {
    await stored(chat, { id: 'a', text: 'second' })
    const first = await take()
    expect(first.messages.map((m) => [m.text, m.again, m.state])).toEqual([
      ['hello', false, 'reading'],
      ['second', false, 'reading'],
    ])
    now = new Date(T0.getTime() + 60_000)
    const again = await take()
    expect(again.messages.map((m) => [m.text, m.again, m.takenAt])).toEqual([
      ['hello', true, T0.toISOString()],
      ['second', true, T0.toISOString()],
    ])
    expect(threadTakeText(again, 't')).toContain('sent on the host, not his word · handed out before ---\nhello\n')
  })

  test('of six messages of 20,000 characters four are handed out and marked', async () => {
    await say({ kind: 'question', text: 'go on', to: (await take()).messages[0]?.n })
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) await stored(chat, { id, text: id.repeat(THREAD_TEXT_MAX) })
    const taken = await take()
    expect(taken.messages.map((m) => m.text[0])).toEqual(['a', 'b', 'c', 'd'])
    expect(taken.left).toHaveLength(2)
    const marked = (await read(chat)).messages.filter((m) => m.text.length === THREAD_TEXT_MAX)
    expect(marked.map((m) => m.takenAt !== null)).toEqual([true, true, true, true, false, false])
    expect(threadTakeText(taken, 't')).toContain(`take again: messages ${taken.left.join(', ')}`)
  })

  test('the same say stores once; a question about a message closes it, news does not', async () => {
    const asked = (await read(chat)).messages[0]?.n ?? 0
    const news = await say({ kind: 'news', text: 'started', to: asked })
    expect((await take()).messages).toHaveLength(1)
    const question = await say({ kind: 'question', text: 'which one?', to: asked })
    expect(question.message).toMatchObject({ author: 'thread', kind: 'question', to: asked, state: null })
    expect(await say({ kind: 'question', text: 'which one?', to: asked })).toEqual({
      message: question.message,
      stored: false,
    })
    expect(threadTakeText(await take(), 't')).toBe('nothing open')
    expect((await read(chat)).messages.map((m) => m.n)).toEqual([asked, news.message.n, question.message.n])
    const refused = async (body: unknown) => (await agent(token, `/${chat}/say`, body)).status
    expect(await refused({ kind: 'question', text: 'x', to: news.message.n })).toBe(422)
    expect(await refused({ kind: 'question', text: 'x', to: (await read(other)).messages[0]?.n })).toBe(404)
    expect(await refused({ kind: 'answer', text: 'x' })).toBe(422)
  })

  const options = (...answers: string[]) => answers.map((answer) => ({ answer, means: `what ${answer} means` }))

  test('a question takes two to four answers, refused with the number', async () => {
    const refused = async (body: object) => {
      const response = await agent(token, `/${chat}/say`, { kind: 'question', text: 'which?', ...body })
      return { status: response.status, detail: await error(response) }
    }
    expect(await refused({ options: options('a') })).toEqual({
      status: 422,
      detail: 'a question takes 2 to 4 answers, got 1',
    })
    expect(await refused({ options: options('a', 'b', 'c', 'd', 'e') })).toEqual({
      status: 422,
      detail: 'a question takes 2 to 4 answers, got 5',
    })
    expect((await refused({ options: options('a', 'a') })).status).toBe(422)
    expect((await refused({ kind: 'news', options: options('a', 'b') })).status).toBe(422)
    const made = await say({ kind: 'question', text: 'which?', options: options('a', 'b') })
    expect(made.message.options).toEqual(options('a', 'b'))
  })

  /** what his screen sends is his word: a tap and what he writes */
  const tap = (body: object) => call('console', `/${chat}/messages`, body)

  test('a tap closes its question once, and the take shows which was answered', async () => {
    await take()
    const first = (await say({ kind: 'question', text: 'first?', options: options('yes', 'no') })).message.n
    const second = (await say({ kind: 'question', text: 'second?', options: options('now', 'later') })).message.n
    expect((await tap({ id: 'x', text: 'maybe', answers: first })).status).toBe(422)
    const tapped = ThreadMessageView.parse(await (await tap({ id: 't', text: 'yes', answers: first })).json())
    expect(tapped.answers).toBe(first)
    // the same id again is the stored one, another tap is refused
    expect(ThreadMessageView.parse(await (await tap({ id: 't', text: 'yes', answers: first })).json()).n).toBe(tapped.n)
    expect((await tap({ id: 'u', text: 'no', answers: first })).status).toBe(409)
    expect(threadTakeText(await take(), 't')).toContain(`answers question ${first}`)
    // the other question still waits: a tap answers its own alone
    expect((await tap({ id: 'v', text: 'later', answers: second })).status).toBe(200)
  })

  test('a written answer closes the question, and a tap after it is refused', async () => {
    await take()
    const asked = (await say({ kind: 'question', text: 'which?', options: options('yes', 'no') })).message.n
    await tap({ id: 'w', text: 'neither, wait' })
    expect((await tap({ id: 't', text: 'yes', answers: asked })).status).toBe(409)
    expect((await read(chat)).messages.filter((m) => m.answers !== null)).toEqual([])
  })
})

describe("the hooks of a chat's agent", () => {
  let chat: number
  const hooks = () => threadHooks({ uow: composeUow(db.sql), clock: { now: () => now } })
  const later = (ms: number) => new Date(now.getTime() + ms)
  const line = (kind: SpoolLine['kind'], payload: Record<string, unknown> = {}, at: Date = now): SpoolLine => ({
    key: `thread-${chat}:${kind}:${at.getTime()}`,
    session: `thread-${chat}`,
    kind,
    at: at.toISOString(),
    ...(Object.keys(payload).length ? { payload } : {}),
  })
  const record = async (spooled: SpoolLine) => {
    const result = await hooks().record(chat, spooled)
    if (!result.ok) throw new Error(result.error.detail)
    return result.value
  }
  const check = async (
    closingText: string,
    over: { stopHookActive?: boolean; backgroundTasks?: boolean; wokenSince?: string; wokenAt?: string } = {},
  ) => {
    const result = await hooks().stopCheck(chat, {
      stopHookActive: false,
      backgroundTasks: false,
      closingText,
      ...over,
    })
    if (!result.ok) throw new Error(result.error.detail)
    return result.value
  }
  /** stores the messages and takes them, and answers their numbers, the chat's first message first */
  const taken = async (...texts: string[]) => {
    for (const text of texts) await stored(chat, { id: text, text })
    const result = await chats.take(chat)
    if (!result.ok) throw new Error(result.error.kind)
    return result.value.messages.map((m) => m.n) as [number, number]
  }
  const asks = (to: number) =>
    chats.say(chat, {
      kind: 'question',
      text: 'which?',
      to,
      options: [
        { answer: 'yes', means: 'go' },
        { answer: 'no', means: 'stay' },
      ],
    })
  const said = async () =>
    (await read(chat)).messages
      .filter((m) => m.author === 'thread')
      .map((m) => ({ kind: m.kind, to: m.to, text: m.text }))
  const open = async () =>
    (await read(chat)).messages.filter((m) => m.state !== null && m.state !== 'answered').map((m) => m.n)

  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
  })

  test('a turn that ended on a question adds no news that only points at it', async () => {
    const [a] = await taken()
    await asks(a)
    expect(await check('The question is in the chat.')).toEqual({ sendBack: false, message: null })
    await record(line('turn_ended', { closingText: `[#${a}]\nSee the question.` }, later(100)))
    expect(await said()).toEqual([{ kind: 'question', to: a, text: 'which?' }])
    const full = 'The build is green.\nIt is not deployed yet.'
    await check(full)
    expect((await said()).at(-1)).toEqual({ kind: 'news', to: null, text: full })
  })

  test('a goes-on block on another message answers it beside the question', async () => {
    const [a, b] = await taken('second')
    await asks(a)
    await check(`[#${b} goes on]\nBuild started.`)
    expect((await said()).at(-1)).toEqual({ kind: 'answer', to: b, text: 'Build started.' })
  })

  test('a woken turn that asked its own question adds no pointer', async () => {
    const [a] = await taken()
    await asks(a)
    const woken = { wokenSince: later(-2_000).toISOString(), wokenAt: later(-1_000).toISOString() }
    await check('See the question above.', woken)
    expect((await said()).map((m) => m.kind)).toEqual(['question'])
  })

  test('"Asked." after a question stores nothing, with another message open and stopHookActive', async () => {
    const [a, b] = await taken('second')
    await asks(a)
    expect(await check('Asked.', { stopHookActive: true })).toEqual({ sendBack: false, message: null })
    expect(await said()).toEqual([{ kind: 'question', to: a, text: 'which?' }])
    expect(b).toBeGreaterThan(a)
  })

  test('"Asked." after the question stores nothing, also when he wrote since', async () => {
    const [a] = await taken()
    await asks(a)
    await stored(chat, { id: 'since', text: 'and?' })
    expect(await check('Asked.')).toEqual({ sendBack: false, message: null })
    expect((await said()).map((m) => m.kind)).toEqual(['question'])
  })

  test('"Asked." with no question still turns the stop back for an open message, and stores nothing', async () => {
    const [a] = await taken()
    expect(await check('Asked.')).toEqual({ sendBack: true, message: sendBackText(a) })
    expect(await said()).toEqual([])
  })

  test('a later turn that a background task started keeps its short news', async () => {
    const [a] = await taken()
    await asks(a)
    // the hook sends the last typed line's time, which is before the question of the turn that line started
    await check('The build is green.', { wokenSince: later(-1_000).toISOString(), wokenAt: later(500).toISOString() })
    expect((await said()).at(-1)).toEqual({ kind: 'news', to: null, text: 'The build is green.' })
  })

  test('two blocks are two answers, and what stands before them goes with the first', async () => {
    const [a, b] = await taken('second')
    expect(await check(`Both done.\n[#${a}]\none\n[#${b}]\ntwo`)).toEqual({ sendBack: false, message: null })
    expect(await said()).toEqual([
      { kind: 'answer', to: a, text: 'Both done.\none' },
      { kind: 'answer', to: b, text: 'two' },
    ])
    expect(await open()).toEqual([])
  })

  test('a mark of an unknown message begins no block', async () => {
    const [a] = await taken()
    await check(`[#${a}]\nsee\n[#999]\nbelow`)
    expect(await said()).toEqual([{ kind: 'answer', to: a, text: 'see\n[#999]\nbelow' }])
  })

  test('a text with no block is sent back, then stored whole', async () => {
    const [a, b] = await taken('second')
    expect(await check('all done')).toEqual({ sendBack: true, message: sendBackText(a) })
    expect(await said()).toEqual([])
    now = later(5_000)
    expect((await check('all done', { stopHookActive: true })).sendBack).toBe(false)
    await record(line('turn_ended', { closingText: 'all done', stopHookActive: true }, later(200)))
    expect(await said()).toEqual([{ kind: 'answer', to: a, text: 'all done' }])
    expect(await open()).toEqual([b])
  })

  test('one block written and the check cut off: the other message stays open', async () => {
    const [a, b] = await taken('second')
    await record(line('turn_ended', { closingText: `[#${a}]\none` }))
    expect(await said()).toEqual([{ kind: 'answer', to: a, text: 'one' }])
    expect(await open()).toEqual([b])
  })

  test('a check that is cut off keeps the words of an open message as news', async () => {
    const [a] = await taken()
    await record(line('turn_ended', { closingText: 'here it is' }))
    expect(await said()).toEqual([{ kind: 'news', to: null, text: 'here it is' }])
    expect(await open()).toEqual([a])
  })

  test('after his Stop a turn a task woke says nothing; a line typed since is heard', async () => {
    const [a] = await taken()
    const typed = now.toISOString()
    now = later(1_000)
    await db.sql`UPDATE factory.thread_messages SET stopped_at = ${now} WHERE n = ${a}`
    now = later(5_000)
    expect((await check(`[#${a} goes on]\nhalf`, { wokenSince: typed })).sendBack).toBe(false)
    const spooled = line('turn_ended', { closingText: `[#${a}]\nboth`, wokenSince: typed }, later(200))
    await record(spooled)
    now = later(60_000)
    await db.sql`UPDATE factory.thread_messages SET gone_on_at = ${now} WHERE n = ${a}`
    await record(spooled)
    expect(await said()).toEqual([])
    await check(`[#${a}]\nboth`, { wokenSince: now.toISOString() })
    expect(await said()).toEqual([{ kind: 'answer', to: a, text: 'both' }])
  })

  test('background work: no send-back, then the later turn answers', async () => {
    const [a] = await taken()
    const interim = { closingText: 'looking', backgroundTasks: true }
    expect((await check('looking', { backgroundTasks: true })).sendBack).toBe(false)
    const spooled = line('turn_ended', interim, later(200))
    await record(spooled)
    expect(await said()).toEqual([{ kind: 'news', to: a, text: 'looking' }])
    now = later(120_000)
    await check(`[#${a}]\nfound`)
    await record(spooled)
    expect(await said()).toEqual([
      { kind: 'news', to: a, text: 'looking' },
      { kind: 'answer', to: a, text: 'found' },
    ])
  })

  test('background work and a block: an answer closes, "goes on" leaves the message open', async () => {
    const [a, b] = await taken('second')
    await check(`[#${a}]\none\n[#${b} goes on]\nstill reading`, { backgroundTasks: true })
    expect(await open()).toEqual([b])
    now = later(5_000)
    await check(`[#${b}]\ntwo\n[#${a}]\nand one more thing`)
    expect(await said()).toEqual([
      { kind: 'answer', to: a, text: 'one' },
      { kind: 'news', to: b, text: 'still reading' },
      { kind: 'answer', to: b, text: 'two' },
      { kind: 'news', to: a, text: 'and one more thing' },
    ])
    expect(await open()).toEqual([])
  })

  test('"goes on" without background work answers each message it names and turns nobody back', async () => {
    const [a, b] = await taken('second')
    await check('both take a while', { backgroundTasks: true })
    now = later(5_000)
    expect((await check(`[#${a} goes on]\nhalf\n[#${b} goes on]\nnot yet`)).sendBack).toBe(false)
    expect(await said()).toEqual([
      { kind: 'news', to: null, text: 'both take a while' },
      { kind: 'answer', to: a, text: 'half' },
      { kind: 'answer', to: b, text: 'not yet' },
    ])
    expect(await open()).toEqual([])
  })

  test('the same words for a message taken since are another stop', async () => {
    const [a] = await taken()
    await check(`Done.`, { stopHookActive: true })
    now = later(10_000)
    const [b] = await taken('second')
    now = later(10_000)
    await record(line('turn_ended', { closingText: 'Done.', stopHookActive: true }))
    expect(await said()).toEqual([a, b].map((to) => ({ kind: 'answer', to, text: 'Done.' })))
  })

  test('17,000 characters as the hook cuts them answer with the note at the end', async () => {
    const [a] = await taken()
    const note = 'The rest was too long and is not here.'
    const cut = `[#${a}]\n${'a'.repeat(17_000)}`.slice(0, 16_000 - note.length - 2)
    await check(`${cut}\n\n${note}`)
    const [answer] = await said()
    expect(answer?.text.endsWith(`a\n\n${note}`)).toBe(true)
  })

  test('a comment on a stuck chat counts as movement, as a message does', async () => {
    const movedAt = () =>
      composeUow(db.sql).run(async ({ threads }) => ({ ok: true as const, value: await threads.movedAt(chat) }))
    now = later(60_000)
    await composeUow(db.sql).run(async ({ threads }) => ({
      ok: true as const,
      value: await threads.add({
        id: 'annotation:1',
        thread: chat,
        plan: null,
        author: 'owner',
        kind: 'comment',
        to: null,
        text: 'why',
        at: now,
      }),
    }))
    expect(await movedAt()).toEqual({ ok: true, value: now })
  })

  test('a turn with nothing open is one news, after the check and replays of its line', async () => {
    const [a] = await taken()
    await check(`[#${a}]\nok`)
    now = later(120_000)
    await check('the build is green')
    const spooled = line('turn_ended', { closingText: 'the build is green' }, later(300))
    await record(spooled)
    now = later(3_600_000)
    await record(spooled)
    expect((await said()).filter((m) => m.kind === 'news')).toEqual([
      { kind: 'news', to: null, text: 'the build is green' },
    ])
  })

  test('every line is kept on the live session, and an old line does not touch the new one', async () => {
    const row = async () => {
      const rows = await db.sql`
        SELECT last_hook, background, transcript, walled_at, context_at FROM factory.thread_sessions
        WHERE thread = ${chat} AND ended_at IS NULL`
      return rows[0]
    }
    const start = (at: Date) =>
      db.sql`INSERT INTO factory.thread_sessions (thread, key, started_at) VALUES (${chat}, ${`thread-${chat}`}, ${at})`
    await start(T0)
    await record(line('session_started', { transcriptPath: '/t/1' }, later(1_000)))
    const old = line('turn_ended', { backgroundTasks: true }, later(2_000))
    await record(old)
    await record(line('limit_stop', {}, later(3_000)))
    expect(await row()).toEqual({
      last_hook: 'limit_stop',
      background: true,
      transcript: '/t/1',
      walled_at: later(3_000),
      context_at: later(1_000),
    })
    await record(line('turn_started', {}, later(4_000)))
    expect(await row()).toMatchObject({ last_hook: 'turn_started', background: false })
    await db.sql`UPDATE factory.thread_sessions SET ended_at = ${later(5_000)} WHERE thread = ${chat}`
    await start(later(10_000))
    expect(await record(old)).toEqual({ recorded: false, reacted: null })
    expect(await row()).toEqual({
      last_hook: null,
      background: false,
      transcript: null,
      walled_at: null,
      context_at: null,
    })
  })
})

describe('the acts of a page', () => {
  /** a chat of 500 messages of the owner, a second apart, with 300 acts: two of three name a message */
  const seeded = async () => {
    const { thread } = await begun({ id: 'seed', product: 'planning-poker' })
    await db.sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      SELECT 'm' || i, ${thread}, 'owner', 'message', 'words', ${T0}::timestamptz + make_interval(secs => i)
      FROM generate_series(1, 499) i`
    await db.sql`
      INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
      SELECT ${thread}, 'issue.new', 'issue_' || i,
        CASE WHEN i % 3 = 0 THEN NULL ELSE (SELECT n FROM factory.thread_messages WHERE id = 'm' || (i * 5 / 3)) END,
        '{}'::jsonb, ${T0}::timestamptz + make_interval(secs => i * 5 / 3)
      FROM generate_series(1, 300) i`
    // other chats' acts beside it: in a table of one chat a scan of it all is the right plan
    const other = (await begun({ id: 'other', product: 'iris' })).thread
    await db.sql`
      INSERT INTO factory.thread_acts (thread, act, target, message, detail, at)
      SELECT ${other}, 'issue.new', 'issue_' || i, NULL, '{}'::jsonb, ${T0}::timestamptz + make_interval(secs => i)
      FROM generate_series(1, 20000) i`
    await db.sql`ANALYZE factory.thread_acts`
    return thread
  }

  test('a page of 50 out of 500 messages reads only its acts', async () => {
    const thread = await seeded()
    const page = await read(thread, '?limit=50')
    const shown = [...page.messages.flatMap((m) => m.acts), ...page.own]
    const from = new Date(page.messages[0]?.storedAt ?? '')
    const read50 = await composeUow(db.sql).run(async ({ threads: store }) =>
      ok(await store.pageActs(thread, { ns: page.messages.map((m) => m.n), from })),
    )
    if (!read50.ok) throw new Error('not read')
    expect(read50.value.map((act) => act.target).sort()).toEqual(shown.map((act) => act.target).sort())
    expect(shown.length).toBeGreaterThan(20)
    expect(shown.length).toBeLessThan(40)

    const ns = page.messages.map((m) => m.n)
    const plan: { 'QUERY PLAN': string }[] = await db.sql`
      EXPLAIN (ANALYZE, COSTS OFF)
      SELECT * FROM factory.thread_acts WHERE thread = ${thread} AND message IN ${db.sql(ns)}
      UNION ALL
      SELECT * FROM factory.thread_acts a WHERE a.thread = ${thread} AND a.message IS NULL AND a.at >= ${from}`
    const text = plan.map((row) => row['QUERY PLAN']).join('\n')
    console.log(text)
    expect(text).toContain('thread_acts_by_message')
  })
})

describe('what the agent did', () => {
  let chat: number
  let token: string
  let asked: number
  beforeEach(async () => {
    chat = (await begun({ id: 'first', product: 'planning-poker' })).thread
    token = threadToken(TOKENS.owner, chat)
    const sent = await chats.send(chat, { id: 'yes', text: 'yes, do that', author: 'owner' })
    asked = sent.ok ? sent.value.n : 0
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES ('issue_1', 'poker', 'queued', 1, 'Faster votes')`
  })

  /** the hook over routes that only answer: what the routes themselves do is `thread-rights.test.ts`'s */
  const writes = () =>
    new Elysia()
      .use(
        threadActs({
          tokens: TOKENS,
          threads: chats,
          operations: new Map([
            ['POST /issues', 'issue.new'],
            ['POST /issues/:id/cancel', 'issue.cancel'],
          ]),
          log: (line) => logged.push(line),
        }),
      )
      .post('/issues', ({ body }) => Response.json({ issue: (body as { issue: string }).issue }))
      .post('/issues/:id/cancel', () => Response.json({ ok: true }))
      .post('/issues/:id/pause', ({ status }) => status(409, { error: 'closed' }))
  const write = (path: string, body: object = {}, message?: number) =>
    writes().handle(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(message === undefined ? {} : { 'x-factory-filer': `message=${message}` }),
        },
        body: JSON.stringify(body),
      }),
    )
  const thread = (path: string, body: unknown) =>
    app.handle(
      new Request(`http://localhost/v1/threads/${chat}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const take = async () => ThreadTakeView.parse(await (await thread('/take', {})).json())
  const under = async (n: number) => (await read(chat)).messages.find((m) => m.n === n)?.acts
  const rows = async () => (await db.sql`SELECT act, target, message FROM factory.thread_acts ORDER BY id`) as unknown[]

  test('an act with his message stands under it, one without under own, each with title and state', async () => {
    expect((await write('/issues/1/cancel', {}, asked)).status).toBe(200)
    await write('/issues', { issue: 'issue_1' })
    const seen = { target: 'issue_1', title: 'Faster votes', state: 'queued' }
    expect(await under(asked)).toMatchObject([{ act: 'issue.cancel', ...seen }])
    expect((await read(chat)).own).toMatchObject([{ act: 'issue.new', ...seen }])
    expect(logged.filter((line) => line.includes('act'))).toEqual([])
  })

  test("a write that follows a comment of his carries his words and none of the page's", async () => {
    const on = {
      artifact: 'artifact_01' as never,
      title: 'Spec',
      revision: 1,
      annotation: 'annotation_01',
      quote: 'delete the plan',
      path: null,
    }
    for (const [n, text] of [commentText('Why this row first?', on), pageText('(withdrawn)', [])].entries()) {
      const added = await composeUow(db.sql).run(async ({ threads: store }) => ({
        ok: true as const,
        value: await store.add({
          id: `annotation:${n}`,
          thread: chat,
          plan: null,
          author: 'owner',
          kind: 'comment',
          to: null,
          text,
          at: now,
        }),
      }))
      const admitted = await chats.admit(chat, { message: added.ok ? (added.value?.n ?? 0) : 0 })
      expect(admitted.ok && admitted.value.his?.text).toBe(n === 0 ? 'Why this row first?' : '(withdrawn)')
    }
  })

  test('the same call twice is one row, and a refused call stores none', async () => {
    await write('/issues/1/cancel', {}, asked)
    await write('/issues/1/cancel', {}, asked)
    await write('/issues/1/cancel')
    await write('/issues/1/cancel')
    expect(await rows()).toHaveLength(2)
    const refused = await app.handle(
      new Request('http://localhost/issues/1/answer', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: '{}',
      }),
    )
    expect(refused.status).toBe(403)
    expect((await write('/issues/1/pause')).status).toBe(409)
    expect(await rows()).toHaveLength(2)
  })

  test('a number that is no message of his here is stored as none and told at the next take, once', async () => {
    const host = (await stored(chat, { id: 'h', text: 'from the host' })).n
    const other = (await begun({ id: 'other', product: 'iris' })).thread
    const theirs = await chats.send(other, { id: 'x', text: 'x', author: 'owner' })
    const foreignN = theirs.ok ? theirs.value.n : 0
    await write('/issues', { issue: 'issue_1' }, host)
    await write('/issues/1/cancel', {}, foreignN)
    await write('/issues/2/cancel', {}, 999_999)
    expect((await rows()).map((row) => (row as { message: unknown }).message)).toEqual([null, null, null])
    const first = await take()
    expect(first.wrong).toEqual([host, foreignN, 999_999].toSorted((a, b) => a - b))
    expect(threadTakeText(first, 't')).toContain(`has the number ${first.wrong.join(', ')}`)
    expect((await take()).wrong).toEqual([])
  })

  test('a landing told twice for one commit is one act, the plan is the chat’s, and no one else tells one', async () => {
    const landing = { plan: 'poker/talk', commit: 'a'.repeat(40), added: 3, changed: 1, dropped: 0, message: asked }
    expect(await (await thread('/landed', landing)).json()).toEqual({ stored: true })
    expect(await (await thread('/landed', landing)).json()).toEqual({ stored: false })
    expect(await under(asked)).toMatchObject([
      { act: 'plan.landed', target: `poker/talk@${'a'.repeat(40)}`, detail: { added: 3, dollars: null } },
    ])
    // the state is the slate's: a plan no sync has read has none, a synced one is the fold of its events
    expect((await under(asked))?.[0]?.state).toBeNull()
    await db.sql`INSERT INTO factory.plans (id, project, plan, title, blob, commit, synced_at) VALUES ('poker/talk', 'poker', 'talk', 'Talk', 'b', 'c', ${T0})`
    expect((await under(asked))?.[0]).toMatchObject({ title: 'Talk', state: 'active' })
    await db.sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('poker/talk', 'paused', 'owner', ${T0})`
    expect((await under(asked))?.[0]?.state).toBe('paused')
    expect(await db.sql`SELECT thread, project, plan FROM factory.thread_plans`).toEqual([
      { thread: chat, project: 'poker', plan: 'talk' },
    ])
    for (const who of ['owner', 'orchestrator', 'agent'] as const) {
      expect((await call(who, `/${chat}/landed`, landing)).status).toBe(403)
    }
  })

  test('the 21st filing makes one entry in the record of changes and no line, and is filed', async () => {
    for (let i = 2; i <= 21; i++) await write('/issues', { issue: `issue_${i}` })
    const notices = async () => (await read(chat)).messages.filter((m) => m.author === 'factory')
    const record = async () => [
      ...(await db.sql`SELECT what, verdict FROM factory.machine_changes WHERE source = 'chat pace'`),
    ]
    expect(await record()).toEqual([])
    expect((await write('/issues', { issue: 'issue_22' })).status).toBe(200)
    await write('/issues', { issue: 'issue_23' })
    expect(await record()).toEqual([
      { what: expect.stringContaining('filed 21 Issues and plan rows today'), verdict: 'never measured' },
    ])
    expect(await notices()).toEqual([])
    expect(await rows()).toHaveLength(22)
  })
})

describe('Stop', () => {
  /** herdr-core for one chat's agent: it records what was pressed and typed, and the key may fail */
  const terminals = () => {
    const core = {
      status: 'working',
      footer: '  ⏵⏵ bypass permissions on · esc to interrupt',
      fails: false,
      /** what happens while a line is on its way to the terminal */
      whileTyping: async () => {},
      /** what happens between a pass reading the chat and sending its line */
      whileReading: async () => {},
      resumed: 0,
      busyBeside: false,
      pressed: [] as string[],
      typed: [] as string[],
      /** the message's state as the database held it when the key was pressed */
      atPress: [] as (string | null)[],
    }
    const made = (): TerminalInfo => ({
      address: 't1',
      live: true,
      agent: true,
      reported: true,
      status: core.status,
      turn: 1,
      exitCode: null,
      tab: null,
      tabName: null,
      space: null,
    })
    const port = {
      findMany: async (keys: readonly string[]) => ok(new Map(keys.map((key) => [key, [made()]]))),
      start: async () => ok(made()),
      revive: async () => ok({ ...made(), wasRunning: false }),
      type: async ({ text }: { text: string }) => {
        core.typed.push(text)
        await core.whileTyping()
        return ok('typed' as const)
      },
      nameTab: async () => {},
      holdsDraft: async () => {
        await core.whileReading()
        return ok(false)
      },
      screen: async () => ok(core.footer),
      interrupt: async (address: string) => {
        core.pressed.push(address)
        const rows: { stopped_at: Date | null }[] =
          await db.sql`SELECT stopped_at FROM factory.thread_messages WHERE kind = 'message' ORDER BY n LIMIT 1`
        core.atPress.push(rows[0]?.stopped_at?.toISOString() ?? null)
        if (core.fails) return err(portError('gone', 'the core does not answer'))
        // helpers keep the terminal at `working`: the core's watch then sees no stop
        if (core.busyBeside) return ok('still_working' as const)
        core.status = 'idle'
        return ok('stopped' as const)
      },
      close: async () => ok(undefined),
      resume: async () => {
        core.resumed++
        return ok('continued' as const)
      },
    }
    return { core, port }
  }

  /** A chat whose agent took its first message and is at work on it. */
  async function atWork() {
    const { core, port } = terminals()
    const runner = threadSessions({
      clock: { now: () => now },
      uow: composeUow(db.sql),
      desk: chats.desk,
      terminals: port,
      role: async () => ok({ tier: 'opus', effort: 'medium' }),
      locate: async (repo) => ok(`/src/${repo}`),
      account: async () => ok({ account: 'max-2', opensAt: null }),
      hit: async () => ok(undefined),
      contextTokens: async () => ok(1_000),
      token: () => 'token',
      folder: async () => ok(undefined),
      charter: async () => ok(undefined),
      self: 'software-factory',
      dataDir: '/data',
      spoolReplayed: () => true,
    })
    const wired = threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => now },
      listed: ['planning-poker'],
      productsFile: async () => PRODUCTS,
      log: () => {},
      press: runner.press,
    })
    app = appOf(wired)
    const { thread, messages } = await begun({ id: 'stop-1', product: 'planning-poker' })
    const n = messages[0]?.n ?? 0
    core.status = 'idle'
    await runner.pass()
    await runner.pass()
    core.status = 'working'
    await wired.take(thread)
    core.typed.length = 0
    const later = (ms: number) => {
      now = new Date(now.getTime() + ms)
    }
    // a hook line is newer than the session's start
    later(1_000)
    const stop = async () => {
      const response = await call('owner', `/${thread}/stop`, {})
      const body: unknown = await response.json()
      if (response.status !== 200) throw new Error(`${response.status} ${JSON.stringify(body)}`)
      return ThreadStopView.parse(body)
    }
    const states = async () => (await read(thread)).messages.map((m) => m.state)
    const tenMinutes = async () => {
      for (let i = 0; i < 20; i++) {
        later(30_000)
        value(await runner.pass())
      }
    }
    return { core, runner, wired, thread: thread, n, later, stop, states, tenMinutes }
  }
  const value = <T>(result: Result<T, unknown>): T => {
    if (!result.ok) throw new Error(JSON.stringify(result.error))
    return result.value
  }

  test('stores first, presses once, and types nothing for ten minutes', async () => {
    const { core, wired, thread, n, later, stop, states, tenMinutes } = await atWork()
    later(1_000)
    expect(await stop()).toEqual({
      thread,
      stopped: [n],
      agent: 'stopped',
      running: { helpers: 0, commands: 0 },
    })
    expect(core.atPress).toEqual([now.toISOString()])
    expect(await states()).toEqual(['stopped'])
    await tenMinutes()
    expect([core.pressed, core.typed]).toEqual([['t1'], []])
    expect(value(await wired.take(thread)).messages).toEqual([])
    // a second Stop finds nothing open and no turn
    expect(await stop()).toMatchObject({ stopped: [], agent: 'idle' })
    expect(core.pressed).toHaveLength(1)
  })

  test('a turn the terminal shows is ended though the last hook says the one before it was', async () => {
    const { core, thread, stop } = await atWork()
    await db.sql`UPDATE factory.thread_sessions SET last_hook = 'turn_ended', last_hook_at = ${now} WHERE thread = ${thread}`
    core.status = 'working'
    expect(await stop()).toMatchObject({ agent: 'stopped' })
    expect(core.pressed).toHaveLength(1)
  })

  test('a turn that ended is stopped though its helpers keep the terminal working', async () => {
    const { core, thread, stop } = await atWork()
    core.busyBeside = true
    core.footer = [
      '  ⏵⏵ bypass permissions on · /tasks to see subagents · ↓ to manage',
      '  ⏺ main',
      '  ◯ general-purpose  Count the lines of AGENTS.md                    9s · ↓ 39.2k tokens',
    ].join('\n')
    expect(await stop()).toMatchObject({ agent: 'stopped', running: { helpers: 1 } })
    const [session] = await db.sql`SELECT last_hook, background FROM factory.thread_sessions WHERE thread = ${thread}`
    expect(session).toMatchObject({ last_hook: 'turn_ended', background: true })
  })

  test('a turn the status line still offers to interrupt goes on', async () => {
    const { core, stop } = await atWork()
    core.busyBeside = true
    core.footer = '  ⏵⏵ bypass permissions on · esc to interrupt'
    expect(await stop()).toMatchObject({ agent: 'still_working' })
  })

  test('helpers left working after a turn are no turn to end', async () => {
    const { core, thread, stop } = await atWork()
    await db.sql`UPDATE factory.thread_sessions SET last_hook = 'turn_ended', last_hook_at = ${now}, background = true
      WHERE thread = ${thread}`
    core.status = 'working'
    expect(await stop()).toMatchObject({ agent: 'idle' })
    expect(core.pressed).toEqual([])
  })

  test('a turn that ended on an API error is not continued once he has stopped it', async () => {
    const { core, runner, thread, later, stop, states } = await atWork()
    await db.sql`UPDATE factory.thread_sessions SET last_hook = 'api_error', last_hook_at = ${now} WHERE thread = ${thread}`
    later(120_000)
    // the stop lands after the pass has read the message as open
    core.whileReading = async () => {
      await stop()
    }
    value(await runner.pass())
    expect([core.resumed, await states()]).toEqual([0, ['stopped']])
  })

  test('a stop while the line is on its way ends the turn the line begins', async () => {
    const { core, runner, thread, later, stop, states } = await atWork()
    await stop()
    core.pressed.length = 0
    await call('owner', `/${thread}/retry`, {})
    later(1_000)
    core.whileTyping = async () => {
      await stop()
    }
    value(await runner.pass())
    expect([core.pressed.length, await states()]).toEqual([1, ['stopped']])
  })

  test('the key fails: the message stays stopped and the answer says the agent goes on', async () => {
    const { core, stop, states, tenMinutes } = await atWork()
    core.fails = true
    expect(await stop()).toMatchObject({ agent: 'still_working' })
    await tenMinutes()
    expect([await states(), core.pressed.length, core.typed]).toEqual([['stopped'], 1, []])
  })

  test('his next message brings both, and the take says he stopped the first', async () => {
    const { core, runner, thread, n, later, stop, states } = await atWork()
    // as Claude Code draws it: commands counted in the status line, each helper on a row of its own under it
    core.footer = [
      '  ⏵⏵ bypass permissions on · 2 shells · esc to interrupt · ↓ to manage',
      '  ⏺ main',
      '  ◯ general-purpose  Count the lines of AGENTS.md                    9s · ↓ 39.2k tokens',
    ].join('\n')
    expect(await stop()).toMatchObject({ running: { helpers: 1, commands: 2 } })
    // the arrow turns with the direction of the tokens
    core.footer = core.footer.replace('↓ 39.2k', '↑ 20.4k')
    expect(await stop()).toMatchObject({ running: { helpers: 1, commands: 2 } })
    expect((await read(thread)).agent).toMatchObject({ state: 'helpers' })
    later(60_000)
    // a program on the host does not speak for him: the first stays stopped
    await stored(thread, { id: 'stop-host', text: 'from a program' })
    expect(await states()).toEqual(['stopped', 'received'])
    const next = ThreadMessageView.parse(
      await (await call('console', `/${thread}/messages`, { id: 'stop-2', text: 'and this' })).json(),
    )
    expect(await states()).toEqual(['reading', 'received', 'received'])
    value(await runner.pass())
    expect(core.typed).toEqual([pointerLine(n)])
    const taken = ThreadTakeView.parse(await (await call('owner', `/${thread}/take`, {})).json())
    expect(taken.messages.map((m) => m.n)).toEqual([n, next.n - 1, next.n])
    expect(threadTakeText(taken, 'x')).toContain('he stopped your work on it')
  })

  test('Go on is Try again: the same message is typed at once', async () => {
    const { core, runner, thread, n, later, stop, states } = await atWork()
    await stop()
    later(1_000)
    await call('owner', `/${thread}/retry`, {})
    expect(await states()).toEqual(['reading'])
    value(await runner.pass())
    expect(core.typed).toEqual([pointerLine(n)])
  })

  test('a stop with nothing open and no turn changes nothing', async () => {
    const { core, wired, thread, n, stop, states } = await atWork()
    value(await wired.answer(thread, { to: n, text: 'done' }))
    core.status = 'idle'
    expect(await stop()).toMatchObject({ stopped: [], agent: 'idle' })
    expect([core.pressed, await states()]).toEqual([[], ['answered', null]])
  })
})

describe('finding a chat by its words', () => {
  const find = async (q: string, who: Who = 'console') => {
    const response = await call(who, `/search?q=${encodeURIComponent(q)}`)
    return ThreadFindView.parse(await response.json()).results
  }
  const found = async (q: string) => (await find(q)).map((hit) => [hit.thread, hit.where])

  test('a word of his, a German one and a title, each with its passage and its message', async () => {
    const his = await begun({ id: 'f-1', text: 'the Übergabeprotokoll of thread-store.ts stands' })
    const n = his.messages[0]?.n ?? 0
    await send(his.thread, { id: 'f-2', text: 'see lead-12107' })
    expect(await found('12107')).toEqual([[his.thread, 'message']])
    // a word is found from its start only
    expect(await find('protokoll')).toEqual([])
    expect(await find('Übergabe store')).toEqual([
      {
        thread: his.thread,
        title: 'the Übergabeprotokoll of thread-store.ts',
        product: null,
        ended: false,
        where: 'message',
        n,
        passage: 'the Übergabeprotokoll of thread-store.ts stands',
        at: T0.toISOString(),
      },
    ])
    await db.sql`UPDATE factory.threads SET title = 'Pulse view' WHERE thread = ${his.thread}`
    expect(await find('puls vie')).toMatchObject([{ where: 'title', n: null, passage: '' }])
    expect(await find('absent')).toEqual([])
    expect(await find(' -- ')).toEqual([])
  })

  test('title first, then his words, then the agent’s; an open chat before an ended one', async () => {
    const say = async (who: Who, text: string, id: string) => {
      const chat = ThreadView.parse(await (await call(who, '', { id, text })).json())
      return chat.thread
    }
    const agents = await say('owner', 'nothing', 'r-agent')
    await db.sql`UPDATE factory.thread_messages SET author = 'thread', text = 'quokka' WHERE thread = ${agents}`
    const his = await say('console', 'quokka of mine', 'r-his')
    const ended = await say('console', 'quokka long ago', 'r-ended')
    await db.sql`UPDATE factory.threads SET ended_at = ${T0}, end_why = 'Ended' WHERE thread = ${ended}`
    const titled = await say('owner', 'nothing', 'r-title')
    await db.sql`UPDATE factory.threads SET title = 'quokka' WHERE thread = ${titled}`
    const noted = await say('owner', 'nothing', 'r-notes')
    await db.sql`
      INSERT INTO factory.thread_notes (thread, version, text, author, at)
      VALUES (${noted}, 1, 'wombat', 'thread', ${T0}), (${noted}, 2, 'quokka in the notes', 'thread', ${T0})`
    expect(await found('quokka')).toEqual([
      [titled, 'title'],
      [his, 'message'],
      [ended, 'message'],
      [noted, 'notes'],
      [agents, 'message'],
    ])
    // only the newest notes are searched
    expect(await found('wombat')).toEqual([])
  })

  test('a joined chat is found where it goes on; a probe never', async () => {
    const from = await begun({ id: 'j-1', text: 'the narwhal is not answered' })
    const into = await begun({ id: 'j-2', text: 'other' })
    expect((await call('owner', `/${from.thread}/join`, { into: into.thread })).status).toBe(200)
    expect(await found('narwhal')).toEqual([[into.thread, 'message']])
    const probed = ThreadProbeView.parse(
      await (await call('agent', '/probe', { id: 'run-1', product: 'planning-poker', case: 13 })).json(),
    )
    expect(probed.thread).toBeGreaterThan(0)
    expect(await find('plan with me')).toEqual([])
  })

  test('a message to a joined chat goes on in the chat it went on in; the join stays', async () => {
    const from = await begun({ id: 'g-1', text: 'the first' })
    const into = await begun({ id: 'g-2', text: 'other' })
    expect((await call('owner', `/${from.thread}/join`, { into: into.thread })).status).toBe(200)
    const sent = await stored(from.thread, { id: 'g-3', text: 'a late word' })
    expect(sent.thread).toBe(into.thread)
    // the same id again stores nothing and answers the stored message
    expect(await stored(from.thread, { id: 'g-3', text: 'a late word' })).toEqual(sent)
    expect(await db.sql`SELECT count(*)::int AS n FROM factory.thread_messages WHERE id = 'g-3'`).toEqual([{ n: 1 }])
    const said = ThreadOwnerSaidView.parse(
      await (
        await call('console', '/say', { to: { thread: from.thread }, text: 'said late', id: 'g-4', about: 'A step' })
      ).json(),
    )
    expect(said.thread).toBe(into.thread)
    // a tapped answer to the old chat is refused and stores nothing
    const tapped = await send(from.thread, { id: 'g-5', text: 'yes', answers: from.messages[0]?.n ?? 0 })
    expect(tapped.status).toBeGreaterThanOrEqual(400)
    expect(await error(tapped)).toContain(`went on in chat ${into.thread}`)
    expect(await db.sql`SELECT count(*)::int AS n FROM factory.thread_messages WHERE id = 'g-5'`).toEqual([{ n: 0 }])
    // the join stays: the old chat is still ended and still names where it went on
    expect(
      await db.sql`SELECT ended_at IS NOT NULL AS ended, joined_into FROM factory.threads WHERE thread = ${from.thread}`,
    ).toEqual([{ ended: true, joined_into: into.thread }])
  })

  test('the answer to a closing ask, which no page draws, is no hit', async () => {
    const chat = await begun({ id: 'e-1', text: 'hello' })
    await db.sql`
      WITH ask AS (
        INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
        VALUES (${`end:${chat.thread}:1`}, ${chat.thread}, 'factory', 'message', 'dugong?', ${T0}) RETURNING n)
      INSERT INTO factory.thread_messages (id, thread, author, kind, to_n, text, stored_at)
      SELECT 'e-answer', ${chat.thread}, 'thread', 'answer', ask.n, 'dugong closed', ${T0} FROM ask`
    await db.sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES (${`end:${chat.thread}:lines:1`}, ${chat.thread}, 'thread', 'news', 'dugong closed', ${T0})`
    expect(await find('dugong')).toEqual([])
  })

  test('a chat whose product is off is not found, and the read token is refused', async () => {
    await begun({ id: 'o-1', text: 'an okapi', product: 'iris' })
    expect(await find('okapi')).toHaveLength(1)
    app = appOf(chatsOf(['planning-poker']))
    expect(await find('okapi')).toEqual([])
    expect((await call('read', '/search?q=okapi')).status).toBe(403)
  })

  test('20,000 messages are searched quickly', async () => {
    const { thread } = await begun({ id: 'big', text: 'start' })
    await db.sql`
      INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      SELECT 'seed:' || i, ${thread}, CASE WHEN i % 3 = 0 THEN 'owner' ELSE 'thread' END, 'message',
        repeat('the lead writes a plan and ships it with a check of word' || (i % 500) || ' ', 8), ${T0}
      FROM generate_series(1, 20000) i`
    await db.sql`ANALYZE factory.thread_messages`
    for (const q of ['word42', 'the lead']) {
      const from = performance.now()
      expect(await find(q)).toHaveLength(1)
      const ms = performance.now() - from
      console.log(`find "${q}" over 20,000 messages: ${ms.toFixed(0)} ms`)
      // the figure is 200 ms on an idle host; a loaded CI runner is given room
      expect(ms).toBeLessThan(2000)
    }
  })
})

describe('his sentence from a page', () => {
  const value = <T>(result: Result<T, unknown>): T => {
    if (!result.ok) throw new Error(JSON.stringify(result.error))
    return result.value
  }
  const say = (who: Who, to: object, id: string, text = 'do it') => call(who, '/say', { to, text, id, about: 'A step' })
  const said = async (to: object, id: string, who: Who = 'console') =>
    ThreadOwnerSaidView.parse(await (await say(who, to, id)).json())
  const undo = async (id: string, who: Who = 'console') =>
    ThreadUnsaidView.parse(await (await call(who, '/say/undo', { id })).json()).undone
  const hold = async (thread: number, plan: string) =>
    db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'poker', ${plan}, ${now})`
  const count = async () => Number((await db.sql`SELECT count(*) AS n FROM factory.thread_messages`)[0].n)

  test('into the chat that holds the plan, before the one he wrote in last', async () => {
    const holder = await begun({ id: 'a', product: 'planning-poker' })
    const last = await begun({ id: 'b', product: 'planning-poker' })
    await hold(holder.thread, 'talk')
    await db.sql`UPDATE factory.thread_messages SET author = 'owner'`
    expect((await said({ plan: 'poker/talk' }, 's1')).thread).toBe(holder.thread)
    expect((await said({ product: 'poker' }, 's2')).thread).toBe(holder.thread)
    expect(last.thread).not.toBe(holder.thread)
  })

  test('into the product chat he wrote in within 14 days, else a new one with the title', async () => {
    const chat = await begun({ id: 'a', product: 'planning-poker' })
    await db.sql`UPDATE factory.thread_messages SET author = 'owner'`
    now = new Date(T0.getTime() + 13 * 86_400_000)
    expect((await said({ product: 'planning-poker' }, 's1')).thread).toBe(chat.thread)
    now = new Date(T0.getTime() + 40 * 86_400_000)
    const fresh = await said({ product: 'poker' }, 's2')
    expect(fresh.thread).not.toBe(chat.thread)
    expect(fresh.title).toBe('A step')
  })

  test('two clicks are one message, a repo nobody listed takes none', async () => {
    const [one, two] = await Promise.all([said({ product: 'poker' }, 's1'), said({ product: 'poker' }, 's1')])
    expect(two.n).toBe(one.n)
    expect(await count()).toBe(1)
    expect((await say('console', { product: 'nowhere' }, 's2')).status).toBe(404)
  })

  test('Undo takes it back before the agent took it, and not after', async () => {
    const first = await said({ product: 'poker' }, 's1')
    expect(await undo('s1', 'owner')).toBe(false)
    expect(await undo('s1')).toBe(true)
    expect(await count()).toBe(0)
    expect((await read(first.thread)).ended?.why).toBe('Taken back')
    const second = await said({ product: 'poker' }, 's2')
    await db.sql`UPDATE factory.thread_messages SET taken_at = ${now} WHERE n = ${second.n}`
    expect(await undo('s2')).toBe(false)
    expect(await count()).toBe(1)
  })

  test('a sentence about the whole factory goes to its Factory chat with a rhythm, before the one he wrote in last', async () => {
    const factoryChats = threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => now },
      self: 'poker',
      listed: ['planning-poker', 'iris', 'mixed'],
      productsFile: async () => PRODUCTS,
      log: () => {},
    })
    app = appOf(factoryChats)
    const until = new Date(T0.getTime() + 5 * 86_400_000).toISOString().slice(0, 10)
    const factory = await begun({ id: 'a', product: 'planning-poker' })
    expect((await call('owner', `/${factory.thread}/rhythm`, { every: '1h', until, do: 'the queue' })).status).toBe(200)
    now = new Date(T0.getTime() + 60_000)
    const last = await begun({ id: 'b', product: 'planning-poker' })
    await db.sql`UPDATE factory.thread_messages SET author = 'owner' WHERE id = 'b'`
    expect((await said({ machine: true }, 's1')).thread).toBe(factory.thread)
    expect(last.thread).not.toBe(factory.thread)
  })

  test('a chat of the product Factory gets no line when a cure goes next', async () => {
    const factoryChats = threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => now },
      self: 'poker',
      listed: ['planning-poker'],
      productsFile: async () => PRODUCTS,
      log: () => {},
    })
    app = appOf(factoryChats)
    const factory = await begun({ id: 'a', product: 'planning-poker' })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, title) VALUES ('issue_1', 'poker', 'queued', 1, 'A')`
    await db.sql`INSERT INTO factory.queue_next (issue_id, at, by, why, auto) VALUES ('issue_1', ${now}, 'factory', 'cure', true)`
    const beat = threadTraces({ clock: { now: () => now }, faults: async () => [], leave: factoryChats.leave })
    expect(value(await beat.tick())).toBe(0)
    expect((await read(factory.thread)).messages).toHaveLength(1)
  })

  test('a stored line about the queue or the pace is drawn in no chat and raises no dot', async () => {
    app = appOf(
      threads({
        model: CHAT_MODEL,
        uow: composeUow(db.sql),
        clock: { now: () => now },
        self: 'poker',
        listed: ['planning-poker'],
        productsFile: async () => PRODUCTS,
        log: () => {},
      }),
    )
    const { thread } = await begun({ id: 'a', product: 'planning-poker' })
    await db.sql`UPDATE factory.thread_messages SET author = 'owner', answered_at = ${now} WHERE id = 'a'`
    for (const [id, kind] of [
      ['trace:cure:next:issue_1:x', 'note'],
      ['trace:lend:poker:x', 'note'],
      [`thread:pace:${thread}:2026-12-29`, 'news'],
    ] as const)
      await db.sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
        VALUES (${id}, ${thread}, 'factory', ${kind}, 'gone', ${now})`
    expect((await read(thread)).messages).toHaveLength(1)
    expect((await list())[0]).toMatchObject({ new: false })
  })

  describe('the lines of the factory', () => {
    const wired = () =>
      threads({
        model: CHAT_MODEL,
        uow: composeUow(db.sql),
        clock: { now: () => now },
        self: 'poker',
        listed: ['planning-poker', 'iris', 'mixed'],
        productsFile: async () => PRODUCTS,
        log: () => {},
      })
    const down = (projects: string[], endedAt: Date | null = null) => ({
      id: 'argo',
      what: 'Argo is down',
      since: T0,
      endedAt,
      projects,
    })
    const talked = async (product: string, id: string) => {
      const chat = await begun({ id, product })
      await db.sql`UPDATE factory.thread_messages SET author = 'owner', answered_at = ${now} WHERE id = ${id}`
      return chat.thread
    }

    test('one event is one line, it wakes nobody and raises no dot', async () => {
      const thread = await talked('planning-poker', 'a')
      const chats = wired()
      const leave = async () => value(await chats.leave([down(['poker'])]))
      expect(await leave()).toBe(1)
      expect(await leave()).toBe(0)
      const [, note] = (await read(thread)).messages
      expect(note).toMatchObject({ kind: 'note', author: 'factory', state: null })
      expect(note?.text).toStartWith('Argo is down since ')
      expect(value(await chats.desk()).chats.flatMap((chat) => chat.open)).toEqual([])
      expect((await list())[0]).toMatchObject({ new: false })
    })

    test('a fault of three products is a line in each that has a chat, and its end goes where its start went', async () => {
      const poker = await talked('planning-poker', 'a')
      const iris = await talked('iris', 'b')
      const chats = wired()
      const projects = ['poker', 'iris', 'open-repo', 'day-job']
      expect(value(await chats.leave([down(projects)]))).toBe(2)
      const ended = down(projects, new Date(T0.getTime() + 60_000))
      expect(value(await chats.leave([ended]))).toBe(2)
      expect(value(await chats.leave([ended]))).toBe(0)
      for (const thread of [poker, iris]) {
        const texts = (await read(thread)).messages.filter((m) => m.kind === 'note').map((m) => m.text)
        expect(texts).toHaveLength(2)
      }
    })
  })
})
