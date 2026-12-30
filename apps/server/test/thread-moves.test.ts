import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { replyToComment } from '../src/app/document-messages.ts'
import { askProbe, threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import type { PlanLook } from '../src/domains/threads/news.ts'
import { ok, type Result } from '../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const PRODUCTS = { products: [{ name: 'Argo', repos: ['argo'] }] }
const MIN = 60_000

let db: TestCluster
let now = T0
const clock = { now: () => now }
const pass = (ms: number) => {
  now = new Date(now.getTime() + ms)
}
let looks: PlanLook[]
let sent = 0

const chatsOf = () =>
  threads({
    model: CHAT_MODEL,
    uow: composeUow(db.sql),
    clock,
    listed: ['argo', 'software-factory'],
    productsFile: async () => PRODUCTS,
    planLooks: async (refs) => looks.filter((look) => refs.includes(look.ref)),
    log: () => {},
  })

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  for (const name of ['argo', 'software-factory'])
    await postgresPlanningStore(db.sql).saveProject({
      name,
      repo: `/src/${name}`,
      source: 'file',
      project: defaultProject(name),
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
  looks = []
})

function value<T>(result: Result<T, unknown>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value
}
const chats = () => chatsOf()
const begun = async (product: string | null = 'argo') => {
  const page = value(
    await chats().create({ id: `m${++sent}`, text: 'his words', product, products: [], author: 'host' }),
  )
  return { thread: page.thread.thread, n: page.messages[0]?.n ?? 0 }
}
const send = async (thread: number, text = 'more words') =>
  value(await chats().send(thread, { id: `m${++sent}`, text, author: 'host' })).n
const answer = async (thread: number, to: number) => value(await chats().answer(thread, { to, text: 'done' }))
/** a chat whose first message has its answer */
const answered = async () => {
  const chat = await begun()
  await answer(chat.thread, chat.n)
  return chat.thread
}
const rows = async (
  thread: number,
): Promise<{ n: number; id: string; kind: string; author: string; text: string; answered: boolean }[]> =>
  db.sql`SELECT n::int AS n, id, kind, author, text, answered_at IS NOT NULL AS answered
    FROM factory.thread_messages WHERE thread = ${thread} ORDER BY n`
const chatRow = async (thread: number) =>
  (
    await db.sql`SELECT ended_at, end_why, end_words, joined_into, product, products FROM factory.threads WHERE thread = ${thread}`
  )[0]

const plans = async (thread: number) =>
  (await db.sql`SELECT plan FROM factory.thread_plans WHERE thread = ${thread} AND until IS NULL ORDER BY plan`).map(
    (row: { plan: string }) => row.plan,
  )
const hold = async (thread: number, plan: string) => {
  await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', ${plan}, ${now})`
}
const page = async (thread: number) => value(await chats().read(thread, {}))

describe('a split', () => {
  test('begins with the message and a copy of the notes, and the two point at each other', async () => {
    const { thread } = await begun()
    const n = await send(thread, 'another subject')
    value(await chats().writeNotes(thread, { text: '## What for\nthe queue', base: 0, author: 'owner' }))
    const made = value(await chats().split(thread, { n, id: 'split-1' }))
    expect(value(await chats().split(thread, { n, id: 'split-1' }))).toEqual(made)
    const fresh = await page(made.thread)
    expect(fresh.messages.map((m) => [m.text, m.answeredAt, m.travel?.from])).toEqual([
      ['another subject', null, { thread, n }],
    ])
    expect(value(await chats().notes(made.thread, { agent: false })).text).toContain('the queue')
    const old = await page(thread)
    expect(old.messages.at(-1)?.travel?.passed?.thread).toBe(made.thread)
    expect(old.messages.at(-1)?.answeredAt).not.toBeNull()
    expect(fresh.thread.product).toBe('argo')
  })
})

describe('a join', () => {
  test('moves two plans and an open message, hands over both pages and ends the chat', async () => {
    const [into, from] = [await answered(), await begun()]
    await hold(from.thread, 'one')
    await hold(from.thread, 'two')
    value(await chats().join(from.thread, { into }))
    expect(await plans(into)).toEqual(['one', 'two'])
    expect(await plans(from.thread)).toEqual([])
    const moved = (await rows(into)).filter((r) => r.n === from.n)
    expect(moved).toMatchObject([{ text: 'his words', answered: false }])
    expect((await rows(into)).at(-1)?.text).toContain('name what contradicts')
    expect(await chatRow(from.thread)).toMatchObject({ joined_into: into, end_why: 'Went on in his words' })
    expect((await page(from.thread)).ending.joinedInto).toBe(into)
  })

  test('is refused into itself, into an ended chat and two into each other', async () => {
    const [a, b, c] = [await answered(), await answered(), await answered()]
    const refused = { ok: false, error: { kind: 'move' } }
    expect(await chats().join(a, { into: a })).toMatchObject(refused)
    value(await chats().end(c, { agent: false }))
    expect(await chats().join(a, { into: c })).toMatchObject(refused)
    value(await chats().join(a, { into: b }))
    expect(await chats().join(b, { into: a })).toMatchObject(refused)
  })

  test('two into each other at once end one of them', async () => {
    const [a, b] = [await answered(), await answered()]
    const done = await Promise.all([chats().join(a, { into: b }), chats().join(b, { into: a })])
    expect(done.map((one) => one.ok).toSorted()).toEqual([false, true])
  })

  test('is put back after 10 minutes', async () => {
    const [into, from] = [await answered(), await begun()]
    await hold(from.thread, 'one')
    value(await chats().join(from.thread, { into }))
    pass(10 * MIN)
    value(await chats().undo(from.thread))
    expect(await plans(from.thread)).toEqual(['one'])
    expect(await plans(into)).toEqual([])
    expect((await rows(from.thread)).map((r) => r.n)).toEqual([from.n])
    expect(await chatRow(from.thread)).toMatchObject({ ended_at: null, joined_into: null })
    expect((await rows(into)).at(-1)?.answered).toBe(true)
  })

  test('cannot be put back after the hour, or once the moved message was answered', async () => {
    const [into, from] = [await answered(), await begun()]
    value(await chats().join(from.thread, { into }))
    await answer(into, from.n)
    expect(await chats().undo(from.thread)).toMatchObject({ ok: false, error: { kind: 'move' } })
    const [other, later] = [await answered(), await begun()]
    value(await chats().join(later.thread, { into: other }))
    pass(61 * MIN)
    expect(await chats().undo(later.thread)).toMatchObject({ ok: false, error: { kind: 'move' } })
  })
})

describe('what a join leaves behind', () => {
  test('a pending ask to close stays with its chat, closed', async () => {
    const [into, from] = [await answered(), await answered()]
    await db.sql`INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
      VALUES (${`end:${from}:x`}, ${from}, 'factory', 'message', 'Nothing is open here. Close it.', ${now})`
    value(await chats().join(from, { into }))
    expect((await rows(from)).at(-1)).toMatchObject({ answered: true })
    expect((await rows(into)).filter((r) => r.id.startsWith('end:'))).toEqual([])
  })
})

describe('a passed comment', () => {
  test('stays in the family its reply closes', async () => {
    const [to, from] = [await answered(), await answered()]
    const n = await send(from)
    await db.sql`UPDATE factory.thread_messages SET id = 'annotation:a1', kind = 'comment' WHERE n = ${n}`
    value(await chats().pass(from, { n, to }))
    expect((await rows(to)).at(-1)?.id).toBe('annotation:a1:pass')
    value(
      await composeUow(db.sql).run(async ({ threads: store }) =>
        ok(await replyToComment(store, 'a1', { note: 'done', at: now })),
      ),
    )
    expect((await rows(to)).filter((r) => r.kind === 'comment')).toMatchObject([{ answered: true }])
  })
})

describe('a passed message', () => {
  test('keeps author and text, is open in the other chat only and is answered once', async () => {
    const [to, from] = [await answered(), await begun()]
    const done = value(await chats().pass(from.thread, { n: from.n, to }))
    expect(value(await chats().pass(from.thread, { n: from.n, to }))).toEqual(done)
    const copy = (await rows(to)).find((r) => r.n === done.n)
    expect(copy).toMatchObject({ author: 'host', text: 'his words', answered: false })
    expect((await rows(from.thread)).map((r) => r.answered)).toEqual([true])
    expect((await page(from.thread)).messages[0]?.travel?.passed).toMatchObject({ thread: to })
  })

  test('to a new chat makes one of the same product', async () => {
    const from = await begun()
    const done = value(await chats().pass(from.thread, { n: from.n, fresh: true }))
    expect((await page(done.thread)).thread.product).toBe('argo')
    expect(done.thread).not.toBe(from.thread)
  })

  test('to an ended chat opens it', async () => {
    const [to, from] = [await answered(), await begun()]
    value(await chats().end(to, { agent: false }))
    value(await chats().pass(from.thread, { n: from.n, to }))
    expect((await chatRow(to)).ended_at).toBeNull()
  })
})

describe('a move', () => {
  test('gives another home and changes nothing else', async () => {
    const thread = await answered()
    value(await chats().move(thread, { product: 'software-factory' }))
    expect(await chatRow(thread)).toMatchObject({ product: 'software-factory', products: ['software-factory', 'argo'] })
    expect(await rows(thread)).toHaveLength(2)
  })
})

describe('an end taken back', () => {
  test('opens the chat with its rhythm, its next look an interval away, and asks no agent anything', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.thread_rhythms (thread, every_min, until, what, made_at)
      VALUES (${thread}, 60, '2027-01-02', 'look', ${now})`
    value(await chats().end(thread, { agent: false }))
    pass(3 * 24 * 60 * MIN)
    expect(value(await chats().reopen(thread))).toEqual({ thread, reopened: true })
    expect(value(await chats().reopen(thread))).toEqual({ thread, reopened: false })
    expect(await chatRow(thread)).toMatchObject({ ended_at: null })
    const [rhythm] =
      await db.sql`SELECT what, every_min, last_slot FROM factory.thread_rhythms WHERE thread = ${thread}`
    expect(rhythm).toMatchObject({ what: 'look', every_min: 60, last_slot: now })
    expect((await rows(thread)).filter((r) => r.kind === 'message' && !r.answered)).toEqual([])
    const facts = value(await composeUow(db.sql).run(async ({ threads: store }) => ok(await store.endingFacts(thread))))
    expect(facts.facts.takenBack).toBe(true)
  })

  test('is no way back for a joined chat', async () => {
    const [into, from] = [await answered(), await answered()]
    value(await chats().join(from, { into }))
    expect(await chats().reopen(from)).toMatchObject({ ok: false, error: { kind: 'move' } })
  })
})

describe('a move and a name taken back', () => {
  test('the move answers where the chat stood, a new product\u2019s name included, and puts it back', async () => {
    const { thread } = await begun(null)
    await db.sql`UPDATE factory.threads SET new_product = 'Kitchen', products = '{software-factory}' WHERE thread = ${thread}`
    const moved = value(await chats().move(thread, { product: 'argo' }))
    expect(moved.was).toEqual([{ thread, product: null, products: ['software-factory'], newProduct: 'Kitchen' }])
    const [was] = moved.was
    if (!was) throw new Error('no way back')
    value(await chats().move(thread, was))
    const back = (await page(thread)).thread
    expect([back.product, back.products, back.newProduct]).toEqual([null, ['software-factory'], 'Kitchen'])
  })

  test('a name answers the one before, and none sent back removes it', async () => {
    const thread = await answered()
    expect(value(await chats().name(thread, 'Queue speed', { agent: false }))).toEqual({
      thread,
      title: 'Queue speed',
      was: null,
    })
    expect(value(await chats().name(thread, 'Faster', { agent: false }))).toEqual({
      thread,
      title: 'Faster',
      was: 'Queue speed',
    })
    expect(value(await chats().name(thread, null, { agent: false }))).toEqual({
      thread,
      title: 'his words',
      was: 'Faster',
    })
  })
})

describe('a split probe chat', () => {
  test('is a probe chat too, which probe-end ends', async () => {
    const { thread, n } = value(await askProbe(chats(), { id: 'p1', product: 'argo', case: 1, step: 0 }))
    const made = value(await chats().split(thread, { n, id: 'split-1' }))
    expect(value(await chats().list()).map((chat) => chat.thread)).toEqual([])
    expect(value(await chats().end(made.thread, { agent: false, probe: true })).ended).toBe(true)
  })
})

describe('a split taken back', () => {
  test('joins the two again with every message in its old order, and it can be split off again', async () => {
    const { thread, n: first } = await begun()
    await answer(thread, first)
    const n = await send(thread, 'another subject')
    pass(MIN)
    const made = value(await chats().split(thread, { n, id: 'split-1' }))
    const copy = (await rows(made.thread))[0]?.n ?? 0
    pass(MIN)
    await answer(made.thread, copy)
    const later = await send(thread, 'meanwhile')
    const more = await send(made.thread, 'and more')
    await hold(made.thread, 'one')
    const before = (await rows(thread)).map((r) => r.text)
    expect(before).not.toContain('and more')
    pass(5 * MIN)
    expect(value(await chats().undo(made.thread))).toEqual({ thread: made.thread, into: thread })
    const back = (await page(thread)).messages
    expect(back.filter((m) => m.kind === 'message').map((m) => [m.n, m.text])).toEqual([
      [first, 'his words'],
      [n, 'another subject'],
      [later, 'meanwhile'],
      [more, 'and more'],
    ])
    expect(back.map((m) => m.n)).toEqual(back.map((m) => m.n).toSorted((a, b) => a - b))
    expect(back.find((m) => m.n === n)?.travel?.passed).toBeFalsy()
    expect(back.find((m) => m.n === n)?.answeredAt).not.toBeNull()
    expect((await rows(thread)).filter((r) => r.kind === 'answer')).toHaveLength(2)
    expect(await plans(thread)).toEqual(['one'])
    expect(await chatRow(made.thread)).toMatchObject({ joined_into: thread })
    expect(await chats().undo(made.thread)).toMatchObject({ ok: false, error: { kind: 'move' } })
    const again = value(await chats().split(thread, { n, id: 'split-2' }))
    expect((await rows(again.thread)).map((r) => r.text)).toEqual(['another subject'])
  })

  test('leaves an open message open again, and is refused after the hour', async () => {
    const { thread } = await begun()
    const n = await send(thread, 'another subject')
    pass(MIN)
    const made = value(await chats().split(thread, { n, id: 'split-1' }))
    value(await chats().undo(made.thread))
    expect((await page(thread)).messages.find((m) => m.n === n)?.answeredAt).toBeNull()
    const again = value(await chats().split(thread, { n, id: 'split-2' }))
    pass(61 * MIN)
    expect(await chats().undo(again.thread)).toMatchObject({ ok: false, error: { kind: 'move' } })
  })
})
