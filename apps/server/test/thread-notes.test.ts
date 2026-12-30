import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import {
  ErrorBody,
  ThreadNamedView,
  ThreadNotesView,
  ThreadTakeView,
  ThreadView,
  threadTakeText,
} from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { createApp } from '../src/api/app.ts'
import { threads, type Threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import { threadToken } from '../src/kernel/thread-token.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}
const PRODUCTS = { products: [{ name: 'Iris', repos: ['iris'] }] }

let db: TestCluster
let app: ReturnType<typeof createApp>
let chats: Threads
let chat: number
let now = T0
let reads = 0

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  await postgresPlanningStore(db.sql).saveProject({
    name: 'iris',
    repo: '/src/iris',
    source: 'file',
    project: defaultProject('iris'),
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
  now = T0
  reads = 0
  chats = threads({
    model: CHAT_MODEL,
    uow: composeUow(db.sql),
    clock: { now: () => now },
    listed: ['iris'],
    productsFile: async () => PRODUCTS,
    log: () => {},
    state: {
      read: async () => {
        reads += 1
        return { at: now, plans: [], needs: [], others: [], ships: [] }
      },
      files: async () => ['draft.md'],
      built: () => {},
    },
  })
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: chats,
    log: () => {},
  })
  chat = (await begin('a', 'where does the upload stand?')).thread
})

/** the count once it reads `want`, or its last value after 5 seconds: a background read lands when the host lets it */
const settleAt = async (count: () => number, want: number): Promise<number> => {
  for (let waited = 0; waited < 5_000 && count() !== want; waited += 10) await Bun.sleep(10)
  return count()
}

const call = (token: string, method: string, path: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost/v1/threads${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
const agentOf = (thread: number) => threadToken(TOKENS.owner, thread)
const begin = async (id: string, text: string) =>
  ThreadView.parse(await (await call(TOKENS.owner, 'POST', '', { id, text, product: 'iris' })).json())
const notes = async (token = agentOf(chat)) =>
  ThreadNotesView.parse(await (await call(token, 'GET', `/${chat}/notes`)).json())
const write = (text: string, token = agentOf(chat), base?: number) =>
  call(token, 'PUT', `/${chat}/notes`, { text, ...(base === undefined ? {} : { base }) })
const written = async (text: string, token?: string, base?: number) =>
  ThreadNotesView.parse(await (await write(text, token, base)).json())
const take = async () => ThreadTakeView.parse(await (await call(agentOf(chat), 'POST', `/${chat}/take`)).json())
const session = () =>
  db.sql`INSERT INTO factory.thread_sessions (thread, key, context_at, started_at)
    VALUES (${chat}, ${`thread-${chat}`}, ${T0}, ${T0})`

describe('the page of notes', () => {
  test('a new chat has its first message as What for, under five headings', async () => {
    const page = await notes()
    expect(page.version).toBe(0)
    expect(page.text).toContain('## What for\nwhere does the upload stand?')
    for (const heading of ['Where it stands', 'Decided', 'Next', 'Not now'])
      expect(page.text).toContain(`## ${heading}`)
  })

  test('two versions read back, and both are kept', async () => {
    expect((await written('## What for\none')).version).toBe(1)
    expect((await written('## What for\ntwo')).version).toBe(2)
    expect((await notes()).text).toContain('two')
    const rows = await db.sql`SELECT version, text FROM factory.thread_notes ORDER BY version`
    expect(rows.map((row: { version: number }) => row.version)).toEqual([1, 2])
    expect(rows[0].text).toContain('one')
  })

  test('over 8,000 characters is refused with the number', async () => {
    const frame = (await written('## What for\nx')).text.length - 1
    const refused = await write(`## What for\n${'x'.repeat(8001 - frame)}`)
    expect(refused.status).toBe(422)
    expect(ErrorBody.parse(await refused.json()).error).toContain('8001 characters')
    expect((await write(`## What for\n${'x'.repeat(8000 - frame)}`)).status).toBe(200)
  })

  test('his change over a stale base is 409 with both texts', async () => {
    await written('## Next\nmine')
    const refused = await write('## Next\nhis', TOKENS.owner, 0)
    expect(refused.status).toBe(409)
    const body = ErrorBody.parse(await refused.json())
    expect(body.details).toMatchObject({ yours: '## Next\nhis' })
    expect(body.details?.current).toMatchObject({ text: expect.stringContaining('mine') })
    expect((await write('## Next\nhis', TOKENS.owner, 1)).status).toBe(200)
  })

  test('the agent cannot write over a change of his it was not told', async () => {
    await session()
    await take()
    await written('## Next\nhis', TOKENS.owner, 0)
    expect((await write('## Next\nmine')).status).toBe(409)
    now = new Date(T0.getTime() + 61_000)
    expect((await take()).state).toContain('he changed the notes')
    expect((await write('## Next\nhis, and mine')).status).toBe(200)
  })

  test('the refused agent writes on the second try, and one told nothing does not write over him', async () => {
    await session()
    await written('## Next\nhis', TOKENS.owner, 0)
    expect((await write('## Next\nmine', agentOf(chat), 9)).status).toBe(409)
    expect((await write('## Next\nhis, and mine')).status).toBe(200)
  })

  test('his own Decided line stays when the agent writes it back, and the factory does not write over him', async () => {
    await session()
    await written('## Decided\n- 25 Dec, the owner: no CDN', TOKENS.owner, 0)
    await take()
    const page = await written('## Decided\n- 25 Dec, the owner: no CDN\n## Next\nupload')
    expect(page.text).toContain('the owner: no CDN')
    expect(page.note).toBeNull()
    await written('## Next\nhis', TOKENS.owner, page.version)
    expect((await write('## Next\ntheirs', TOKENS.orchestrator, page.version)).status).toBe(409)
  })

  test('a line that says "the owner" elsewhere does not pass by moving under Decided', async () => {
    await written('## Next\n- 25 Dec, the owner: no CDN')
    const moved = await written('## Decided\n- 25 Dec, the owner: no CDN')
    expect(moved.text).toContain('the agent: no CDN')
  })

  test('a heading with no space, or a wider gap in the words, is checked the same', async () => {
    const page = await written('## Next\nupload\n##Decided:\n- 25 Dec, the  owner: no CDN')
    expect(page.text).toContain('the agent: no CDN')
    expect(page.text.match(/Decided/g)).toHaveLength(1)
  })

  test('a message number or a smaller heading does not end Decided', async () => {
    const page = await written('## Decided\n#12 the owner: ship it\n### Later\nthe owner: drop the queue')
    expect(page.text).toContain('the agent: drop the queue')
    expect(page.text).toContain('the agent: ship it')
  })

  test('an agent with no live session does not write over him, whatever base it names', async () => {
    await written('## Next\nhis', TOKENS.owner, 0)
    expect((await write('## Next\nmine', agentOf(chat), 9)).status).toBe(409)
  })

  test("a take with the owner's token does not count as the agent having seen his notes", async () => {
    await session()
    await written('## Next\nhis', TOKENS.owner, 0)
    await call(TOKENS.owner, 'POST', `/${chat}/take`)
    expect((await write('## Next\nmine')).status).toBe(409)
    const [row] = await db.sql`SELECT told FROM factory.thread_sessions`
    expect(row.told).toBeNull()
  })

  test("the runner's look reads a waiting chat's state, at most once a minute", async () => {
    const look = async (afterMs: number, readsWanted: number) => {
      now = new Date(T0.getTime() + afterMs)
      const noRead = readsWanted === reads
      await chats.desk()
      // a read that should not happen never lands, so a look that expects none waits a window for a stray one
      if (noRead) await Bun.sleep(100)
      return settleAt(() => reads, readsWanted)
    }
    expect(await look(0, 1)).toBe(1)
    expect(await look(30_000, 1)).toBe(1)
    expect(await look(61_000, 2)).toBe(2)
  })

  test('with the chats off, a take is 404 for a chat with no home product', async () => {
    const off = threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock: { now: () => now },
      listed: [],
      productsFile: async () => PRODUCTS,
      log: () => {},
    })
    await db.sql`UPDATE factory.threads SET product = NULL`
    const done = await off.take(chat)
    expect(done.ok).toBe(false)
  })

  test('a "the owner" line without a message of his is written as the agent', async () => {
    const his = await composeUow(db.sql).run(async ({ threads: store }) => ({
      ok: true as const,
      value: await store.add({
        id: 'mine',
        thread: chat,
        plan: null,
        author: 'owner',
        kind: 'message',
        to: null,
        text: 'ship it',
        at: T0,
      }),
    }))
    const n = his.ok ? his.value?.n : undefined
    const page = await written(
      `## Decided\n- 25 Dec, the owner: ship it (#${n})\n- 25 Dec, the owner: no CDN\n- 25 Dec, the owner: not (#999)`,
    )
    expect(page.text).toContain(`the owner: ship it (#${n})`)
    expect(page.text).toContain('the agent: no CDN (no message of his is named)')
    expect(page.text).toContain('the agent: not (#999) (no message of his is named)')
    expect(page.note).toContain('2 line(s)')
  })

  test("the read token is 403, another chat's agent reads and does not write", async () => {
    const other = await begin('b', 'another thing')
    expect((await call(TOKENS.read, 'GET', `/${chat}/notes`)).status).toBe(403)
    expect((await call(agentOf(other.thread), 'GET', `/${chat}/notes`)).status).toBe(200)
    expect((await write('## Next\nx', agentOf(other.thread))).status).toBe(403)
    expect((await call(agentOf(other.thread), 'POST', `/${chat}/name`, { title: 'x' })).status).toBe(403)
  })

  test('a title of at most 60 characters', async () => {
    const long = await call(agentOf(chat), 'POST', `/${chat}/name`, { title: 'x'.repeat(61) })
    expect(long.status).toBe(422)
    const named = await call(agentOf(chat), 'POST', `/${chat}/name`, { title: 'The upload' })
    expect(ThreadNamedView.parse(await named.json()).title).toBe('The upload')
  })
})

describe('what a take prints', () => {
  test('the whole page to a new session, kept on its row; then only what changed', async () => {
    await session()
    const first = await take()
    expect(first.state).toContain('## What for\nwhere does the upload stand?')
    expect(first.state).toContain('in FACTORY_THREAD_DIR: draft.md')
    expect(threadTakeText(first, 'tag')).toContain('--- [tag] message 1')
    const [row] = await db.sql`SELECT told FROM factory.thread_sessions`
    expect(row.told).toBe(first.state)

    await call(agentOf(chat), 'POST', `/${chat}/say`, { kind: 'question', text: 'which bucket?', to: 1 })
    const second = await take()
    expect(second.state).not.toContain('## What for')
    expect(second.state).toContain('which bucket?')
    expect((await take()).state).toContain('No change since your last take')
  })

  test('after a compaction, and when a message is handed out again, the page is whole', async () => {
    await session()
    await take()
    expect((await take()).state).toContain('## What for')
    await db.sql`UPDATE factory.thread_sessions SET context_at = ${new Date(T0.getTime() + 1000)}`
    await call(agentOf(chat), 'POST', `/${chat}/say`, { kind: 'question', text: 'done?', to: 1 })
    expect((await take()).state).toContain('## What for')
  })

  test('a chat with no session row is told the whole page', async () => {
    expect((await take()).state).toContain('## What for')
  })

  const LONG = 'Upload: the files of the desktop and of the phones' // 50 characters
  const ASK = 'in this turn, also when you answer in one line'
  const nameAs = (token: string, title: string) => call(token, 'POST', `/${chat}/name`, { title })
  /** a long title is given as a lead gives one when it opens a chat: the chat's own agent cannot */
  const openedBy = async (token: string) => {
    const opened = await call(token, 'POST', '/open', {
      id: 'carry-1',
      product: 'iris',
      title: LONG,
      notes: '## Next\nthe phones',
    })
    chat = ThreadView.parse(await opened.json()).thread
  }

  test('a chat with no title of its own is asked for one, until it has a short one', async () => {
    await session()
    expect((await take()).ask).toContain(ASK)
    expect((await take()).ask).toContain(ASK)
    await nameAs(agentOf(chat), 'Upload of files')
    expect((await take()).ask ?? '').not.toContain(ASK)
  })

  test('the ask is printed after the messages a take hands out', async () => {
    const taken = await take()
    expect(taken.messages).toHaveLength(1)
    expect(threadTakeText(taken, 't').split('\n').at(-1)).toContain(ASK)
    await nameAs(agentOf(chat), 'Upload of files')
    expect(threadTakeText(await take(), 't')).not.toContain(ASK)
  })

  test('a long title an agent gave is asked about, on the last line of the printed take', async () => {
    await openedBy(TOKENS.agent)
    expect(
      threadTakeText(await take(), 't')
        .split('\n')
        .at(-1),
    ).toContain(ASK)
  })

  test('a title of the owner is never asked about, however long', async () => {
    await openedBy(TOKENS.owner)
    expect((await take()).ask ?? '').not.toContain(ASK)
    await nameAs(TOKENS.owner, LONG)
    expect((await take()).ask ?? '').not.toContain(ASK)
  })

  test("a long title the orchestrator gives is an agent's", async () => {
    await nameAs(TOKENS.orchestrator, LONG)
    expect((await take()).ask ?? '').toContain(ASK)
  })

  test('the standing chat and a title nobody is known to have given are left alone', async () => {
    await openedBy(TOKENS.agent)
    await db.sql`UPDATE factory.threads SET title_by = NULL`
    expect((await take()).ask ?? '').not.toContain(ASK)
    await db.sql`UPDATE factory.threads SET standing = false`
    await db.sql`UPDATE factory.threads SET title = NULL, standing = true WHERE thread = ${chat}`
    expect((await take()).ask ?? '').not.toContain(ASK)
  })
})
