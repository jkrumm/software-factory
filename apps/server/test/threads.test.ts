import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ErrorBody, ThreadMessageView, ThreadView } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { createApp } from '../src/api/app.ts'
import { threads, type Threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import { productSlug } from '../src/domains/threads/thread.ts'
import { fixedClock } from '../src/kernel/clock.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}
type Who = keyof typeof TOKENS
const PRODUCTS = {
  products: [
    { name: 'Planning Poker', repos: ['poker'] },
    { name: 'Mixed', repos: ['open-repo', 'day-job'] },
  ],
}

let db: TestCluster
let app: ReturnType<typeof createApp>
let conversations: Threads
let logged: string[]

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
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
  logged = []
  conversations = threads({
    uow: composeUow(db.sql),
    clock: fixedClock(T0),
    listed: ['planning-poker', 'mixed', 'nobody'],
    productsFile: async () => PRODUCTS,
    log: (line) => logged.push(line),
  })
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: conversations,
    log: () => {},
  })
})

const call = (who: Who, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/threads/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
const send = (body: unknown, who: Who = 'owner', product = 'planning-poker') => call(who, `${product}/messages`, body)
const stored = async (body: unknown) => ThreadMessageView.parse(await (await send(body)).json())
const read = async (query = '') => ThreadView.parse(await (await call('owner', `planning-poker${query}`)).json())
const error = async (response: Response) => ErrorBody.parse(await response.json()).error

describe('a product conversation', () => {
  test('a product is named by its slug', () => {
    expect(productSlug('Planning Poker')).toBe('planning-poker')
  })

  test('a message is stored as host, received, and the same id again is the same row', async () => {
    const first = await stored({ id: 'a', text: 'hello', plan: 'talk' })
    expect(first).toMatchObject({ author: 'host', kind: 'message', state: 'received', plan: 'talk', text: 'hello' })
    const again = await stored({ id: 'a', text: 'hello again' })
    expect(again).toEqual(first)
    expect((await read()).messages).toEqual([first])
  })

  test('a body that names an author is refused', async () => {
    expect((await send({ id: 'a', text: 'hi', author: 'owner' })).status).toBe(422)
    expect((await read()).messages).toEqual([])
  })

  test('an id or plan the database cannot hold is refused', async () => {
    expect((await send({ id: 'a\0', text: 'x' })).status).toBe(422)
    expect((await send({ id: 'a', text: 'x', plan: 'p\0' })).status).toBe(422)
  })

  test('five concurrent posts keep the order of n', async () => {
    const posted = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => stored({ id, text: id })))
    const { messages } = await read()
    expect(messages.map((m) => m.n)).toEqual(posted.map((m) => m.n).toSorted((a, b) => a - b))
    expect(messages.map((m) => m.id).toSorted()).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  test('a read pages backwards', async () => {
    for (const id of ['a', 'b', 'c']) await stored({ id, text: id })
    const newest = await read('?limit=2')
    expect([newest.messages.map((m) => m.id), newest.more]).toEqual([['b', 'c'], true])
    const older = await read(`?limit=2&before=${newest.messages[0]?.n}`)
    expect([older.messages.map((m) => m.id), older.more]).toEqual([['a'], false])
  })

  test("an id of the server's own is refused from a sender", async () => {
    expect((await send({ id: 'thread:answer:1', text: 'x' })).status).toBe(422)
  })

  test('a second answer is not stored', async () => {
    const asked = await stored({ id: 'a', text: 'where does it stand?' })
    const answer = (text: string) => conversations.answer('planning-poker', { to: asked.n, text })
    expect(await answer('here')).toEqual({ ok: true, value: { stored: true } })
    expect(await answer('there')).toEqual({ ok: true, value: { stored: false } })
    const { messages } = await read()
    expect(messages.map((m) => [m.kind, m.author, m.text, m.state])).toEqual([
      ['message', 'host', 'where does it stand?', 'answered'],
      ['answer', 'thread', 'here', null],
    ])
  })

  test('20,000 characters come back whole, 20,001 are refused with the number', async () => {
    const text = `${'ä'.repeat(19_999)}🙂`
    await stored({ id: 'a', text })
    expect((await read()).messages[0]?.text).toBe(text)
    const long = await send({ id: 'b', text: `${text}x` })
    expect(long.status).toBe(422)
    expect(await error(long)).toContain('20001 characters')
    expect((await read()).messages).toHaveLength(1)
  })

  test('the change stream names the product and the number, never the text', async () => {
    const message = await stored({ id: 'a', text: 'secret words' })
    const rows = await db.sql`SELECT kind, detail FROM factory.changes WHERE kind = 'thread'`
    expect([...rows]).toEqual([{ kind: 'thread', detail: { product: 'planning-poker', n: message.n } }])
  })

  test('who may read and write', async () => {
    expect((await call('read', 'planning-poker')).status).toBe(403)
    expect((await call('agent', 'planning-poker')).status).toBe(200)
    expect((await send({ id: 'a', text: 'x' }, 'agent')).status).toBe(403)
    expect((await send({ id: 'a', text: 'x' }, 'orchestrator')).status).toBe(200)
  })

  test('an unlisted product is 404, and a listed one with a work repo or with no project', async () => {
    for (const product of ['unlisted', 'mixed', 'nobody']) {
      expect((await call('owner', product)).status).toBe(404)
      expect((await send({ id: product, text: 'x' }, 'owner', product)).status).toBe(404)
    }
    await conversations.check()
    expect(logged).toEqual([
      'the conversation of mixed (FACTORY_THREADS) is off: it has a work repo',
      'the conversation of nobody (FACTORY_THREADS) is off: no project has it',
    ])
  })
})
