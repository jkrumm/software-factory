import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { ThreadsView } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { createApp } from '../src/api/app.ts'
import { threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import { noteStreamed } from '../src/kernel/fresh-for.ts'
import { changesAfter } from '../src/read/stream.ts'
import { CHAT_MODEL } from './support/chat-model.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const NOW = new Date('2026-12-30T12:00:00Z')
const TOKENS = { owner: 'owner-token-0000000001' }

let db: TestCluster
beforeAll(async () => {
  // its own cluster: the stream waits for the commit horizon, which another file's transaction would hold back
  db = await startMigratedCluster({ own: true })
})
afterAll(() => db.stop())

let reads = 0
let broken = false
let thread = 0
let chats: ReturnType<typeof threads>
let app: ReturnType<typeof createApp>

/** What the stream says of the test's writes; a change it told before drops nothing again. */
const stream = async () => {
  const { changes } = await changesAfter(db.sql, { cursor: { txid: 0n, seq: 0n }, limit: 100 })
  changes.forEach(noteStreamed)
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  await postgresPlanningStore(db.sql).saveProject({
    name: 'poker',
    repo: '/src/poker',
    source: 'file',
    project: defaultProject('poker'),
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
  const real = threads({
    model: CHAT_MODEL,
    uow: composeUow(db.sql),
    clock: { now: () => NOW },
    listed: ['poker'],
    productsFile: async () => ({ products: [{ name: 'Poker', repos: ['poker'] }] }),
    log: () => {},
  })
  reads = 0
  broken = false
  chats = {
    ...real,
    list: async () => {
      reads += 1
      return broken ? { ok: false, error: { kind: 'no_product', product: null } } : real.list()
    },
  }
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: chats,
    readModels: { sql: db.sql, now: () => NOW },
    log: () => {},
  })
  const rows = (await db.sql`
    INSERT INTO factory.threads (made_id, product, products, made_at)
    VALUES ('a', 'poker', ${db.sql.array(['poker'], 'TEXT')}, ${NOW}) RETURNING thread`) as { thread: number }[]
  thread = rows[0]?.thread ?? 0
  await stream()
})

const ask = (query = '', poll = true) =>
  app.handle(
    new Request(`http://localhost/v1/threads${query}`, {
      headers: { authorization: `Bearer ${TOKENS.owner}`, ...(poll ? { 'x-factory-poll': '1' } : {}) },
    }),
  )
const list = async (query = '') => ThreadsView.parse(await (await ask(query)).json())

/** Whether the poll after `write` reads the list again. */
const readsAgain = async (write: () => Promise<unknown>): Promise<boolean> => {
  await list()
  const before = reads
  await write()
  await stream()
  await list()
  return reads > before
}

let message = 0
const store = async () => {
  message += 1
  const rows = (await db.sql`
    INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
    VALUES (${`m${message}`}, ${thread}, 'thread', 'answer', 'Done.', ${NOW}) RETURNING n`) as { n: string }[]
  return Number(rows[0]?.n)
}
const done = async (result: Promise<{ ok: boolean }>) => expect((await result).ok).toBe(true)

test('two polls read the list once, an agent’s step keeps it', async () => {
  const first = await list()
  expect(await list()).toEqual(first)
  expect(reads).toBe(1)
  expect(await readsAgain(() => db.sql`INSERT INTO factory.changes (kind, subject) VALUES ('agent', 'step')`)).toBe(
    false,
  )
})

test('a stored message, a read and an unread mark, an ended chat and a moved Issue each drop it', async () => {
  let n = 0
  expect(await readsAgain(async () => (n = await store()))).toBe(true)
  expect(await readsAgain(() => done(chats.markRead(thread, n)))).toBe(true)
  expect(await readsAgain(() => done(chats.markUnread(thread)))).toBe(true)
  expect(await readsAgain(() => done(chats.end(thread, { agent: false })))).toBe(true)
  expect(
    await readsAgain(async () => {
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'poker', 'queued', 1)`
      await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES ('event_1', 'issue_1', 'key_1', 'filed',
          ${JSON.stringify({ repo: 'poker', title: 'Probe', kind: 'feature', origin: 'you' })}::text::jsonb,
          'factory', ${NOW}, 'applied', 1, 'queued')`
    }),
  ).toBe(true)
})

test('each ended window is an answer of its own, and an ask without the header always reads', async () => {
  await done(chats.end(thread, { agent: false }))
  await stream()
  expect((await list('?ended=7')).threads).toHaveLength(1)
  expect((await list()).threads).toHaveLength(0)
  expect((await list('?ended=7')).threads).toHaveLength(1)
  expect(reads).toBe(2)
  await ask('', false)
  await ask('', false)
  expect(reads).toBe(4)
})

test('a failed read answers its status and the next ask reads again', async () => {
  broken = true
  expect((await ask()).status).toBe(404)
  broken = false
  expect((await ask()).status).toBe(200)
  expect(reads).toBe(2)
})
