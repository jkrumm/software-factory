import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import type { ThreadUow } from '../src/app/thread-hooks.ts'
import { threadWakes } from '../src/app/thread-wakes.ts'
import { threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import { type EndingFacts, holdsOf, mayEnd } from '../src/domains/threads/ending.ts'
import type { PlanLook } from '../src/domains/threads/news.ts'
import { ok, type Result } from '../src/kernel/result.ts'
import { readChatFacts, chatsOf as listOf } from '../src/read/chats.ts'
import { questionsById, questionsOfIssues, readChatQuestions } from '../src/read/questions.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const PRODUCTS = { products: [{ name: 'Argo', repos: ['argo'] }] }
const MIN = 60_000
const DAY = 24 * 60 * MIN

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

const look = (plan: string, over: Partial<PlanLook> = {}): PlanLook => ({
  ref: `argo/${plan}`,
  name: plan,
  state: 'other',
  holds: true,
  until: null,
  since: now,
  rows: [],
  card: null,
  still: null,
  ...over,
})
const hold = async (thread: number, plan: string, seen: string | null = null) => {
  await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since, seen)
    VALUES (${thread}, 'argo', ${plan}, ${now}, ${seen})`
}
const wakes = () =>
  threadWakes({
    clock,
    uow: composeUow(db.sql),
    chats: chats().every,
    news: async (refs) => looks.filter((one) => refs.includes(one.ref)),
    questions: async () => [],
  })
/** a look a minute on, with a fresh server each time */
const woken = async (ms = 61_000) => {
  pass(ms)
  return value(await wakes().tick())
}
const asks = async (thread: number) =>
  (await rows(thread)).filter((r) => r.id.startsWith(`end:${thread}:`) && r.kind === 'message')

const clear: EndingFacts = {
  pinned: false,
  open: 0,
  question: null,
  background: false,
  rhythm: false,
  issues: [],
  titles: {},
  results: [],
  plans: [],
  since: T0,
  answer: null,
  takenBack: false,
}
const later = new Date(T0.getTime() + 3 * DAY)

describe('a chat taken back from its end', () => {
  test('is not asked again for its finished plans until it has been quiet', () => {
    const over = { ...clear, plans: [{ ref: 'argo/x', since: T0, seen: 'over' }] }
    // past the day an unknown plan holds, short of the quiet days
    const soon = new Date(T0.getTime() + 1.5 * DAY)
    expect(mayEnd(over, new Map(), soon)).toBe(true)
    expect(mayEnd({ ...over, takenBack: true }, new Map(), soon)).toBe(false)
    expect(mayEnd({ ...over, takenBack: true }, new Map(), later)).toBe(true)
  })
})

describe('what holds a chat', () => {
  test('nothing holds a quiet one', () => {
    expect(holdsOf(clear, new Map(), later)).toEqual([])
    expect(mayEnd(clear, new Map(), later)).toBe(true)
  })

  test.each<[string, Partial<EndingFacts>]>([
    ['an open message', { open: 1 }],
    ['a question to him', { question: 'which?' }],
    ['background work', { background: true }],
    ['a rhythm', { rhythm: true }],
    ['an Issue it filed', { issues: ['issue_1'] }],
    ['a plan the roadmap does not carry yet', { plans: [{ ref: 'argo/x', since: later, seen: null }] }],
  ])('%s holds it', (_, held) => {
    expect(holdsOf({ ...clear, ...held }, new Map(), later)).toHaveLength(1)
    expect(mayEnd({ ...clear, ...held }, new Map(), later)).toBe(false)
  })

  test('a plan building or waiting holds it, one with only a dated reading does not', () => {
    const facts = { ...clear, plans: [{ ref: 'argo/talk', since: T0, seen: 'other' }] }
    expect(mayEnd(facts, new Map([['argo/talk', look('talk')]]), later)).toBe(false)
    expect(mayEnd(facts, new Map([['argo/talk', look('talk', { holds: false, until: later })]]), later)).toBe(true)
  })

  test('a plan that is over holds it until its news is stored', () => {
    const over = new Map([['argo/talk', look('talk', { state: 'over', holds: false })]])
    const facts = { ...clear, plans: [{ ref: 'argo/talk', since: T0, seen: 'other' }] }
    expect(mayEnd(facts, over, later)).toBe(false)
    expect(mayEnd({ ...clear, plans: [{ ref: 'argo/talk', since: T0, seen: 'over' }] }, over, later)).toBe(true)
  })

  test('pinned is never closed by itself', () => {
    expect(mayEnd({ ...clear, pinned: true }, new Map(), later)).toBe(false)
  })
})

describe('a chat that ends by itself', () => {
  test('a talk is never asked, a chat over several products is', async () => {
    const talks = [await begun(null), await begun(null)]
    const several = value(
      await chats().create({
        id: 'many',
        text: 'w',
        product: null,
        products: ['argo', 'software-factory'],
        author: 'host',
      }),
    )
    for (const talk of talks) await answer(talk.thread, talk.n)
    await answer(several.thread.thread, several.messages[0]?.n ?? 0)
    expect(await woken(3 * DAY)).toEqual([several.thread.thread])
    for (const talk of talks) expect(await asks(talk.thread)).toEqual([])
  })

  test('a probe talk a broken run left open is asked as any chat', async () => {
    const probe = value(
      await chats().create({ id: 'probe:left', text: 'w', product: null, products: [], author: 'probe' }),
    )
    await answer(probe.thread.thread, probe.messages[0]?.n ?? 0)
    expect(await woken(3 * DAY)).toEqual([probe.thread.thread])
  })

  test('without a plan it is asked after two quiet days, once', async () => {
    const thread = await answered()
    expect(await woken(2 * DAY - 2 * MIN)).toEqual([])
    expect(await woken(3 * MIN)).toEqual([thread])
    expect((await asks(thread)).map((r) => r.text.split('\n')[0])).toEqual(['Nothing is open here. Close it.'])
    expect(await woken()).toEqual([])
    expect(await asks(thread)).toHaveLength(1)
  })

  test('one nobody has written in is neither told of its plan nor asked to close', async () => {
    const page = value(
      await chats().open({
        id: 'carry',
        product: 'argo',
        title: 'Queue speed',
        notes: 'what stands',
        plans: [],
        agent: false,
      }),
    )
    await hold(page.thread.thread, 'talk', 'other')
    looks = [look('talk', { state: 'over', holds: false })]
    expect(await woken()).toEqual([])
    expect(await woken(5 * DAY)).toEqual([])
    expect(await rows(page.thread.thread)).toEqual([])
    expect(await chatRow(page.thread.thread)).toMatchObject({ ended_at: null })
    // End stores the factory's closing lines, which are nobody's word: a plan that stops still starts no agent
    value(await chats().end(page.thread.thread, { agent: false }))
    looks = [look('talk', { state: 'stopped' })]
    expect(await woken()).toEqual([])
    expect((await rows(page.thread.thread)).map((row) => row.kind)).toEqual(['news'])
  })

  test('with a plan it is asked once the plan is over and its news answered', async () => {
    const thread = await answered()
    await hold(thread, 'talk', 'other')
    looks = [look('talk')]
    expect(await woken()).toEqual([])
    looks = [look('talk', { state: 'over', holds: false })]
    expect(await woken()).toEqual([thread]) // the news
    expect(await asks(thread)).toHaveLength(0)
    await answer(thread, (await rows(thread)).at(-1)?.n ?? 0)
    expect(await woken()).toEqual([thread])
    expect(await asks(thread)).toHaveLength(1)
  })

  test('its agent ends it with three lines, which he has read here, and a message opens it again', async () => {
    const thread = await answered()
    await woken(2 * DAY + MIN)
    const lines = { out: 'the queue reads in 40 ms', waits: 'nothing', yours: 'nothing' }
    const done = value(await chats().end(thread, { agent: true, lines }))
    expect(done).toMatchObject({ ended: true, lines: 'Out: the queue reads in 40 ms' })
    expect((await asks(thread))[0]?.answered).toBe(true)
    expect(await chatRow(thread)).toMatchObject({ end_why: 'Closed by its agent' })
    await db.sql`UPDATE factory.threads SET read_n = ${1_000}`
    const list = async () => {
      const facts = await readChatFacts(db.sql, value(await chats().list()), async () => new Map())
      return listOf({ now, chats: facts }).threads
    }
    // it ended by itself: read, it stays listed until he puts it away
    expect(await list()).toMatchObject([{ state: 'ended', held: true }])
    value(await chats().putAway(thread, true))
    expect(await list()).toEqual([])
    expect(value(await chats().end(thread, { agent: false }))).toMatchObject({ ended: false })
    await send(thread)
    expect(await chatRow(thread)).toMatchObject({ ended_at: null, end_why: null, end_words: null })
    expect(await list()).toHaveLength(1)
  })

  test('one with something unread ends and stays in the list', async () => {
    const thread = await answered()
    await woken(2 * DAY + MIN)
    await woken(61 * MIN)
    expect(await chatRow(thread)).toMatchObject({ end_why: 'Nothing was open' })
    const facts = await readChatFacts(db.sql, value(await chats().list()), async () => new Map())
    expect(listOf({ now, chats: facts }).threads).toHaveLength(1)
  })

  test('no answer within an hour: code writes the lines from what it holds', async () => {
    const thread = await answered()
    await woken(2 * DAY + MIN)
    expect(await woken(58 * MIN)).toEqual([])
    expect(await woken(3 * MIN)).toEqual([thread])
    // an answer and no result: nothing is new, so no news is stored
    expect((await chatRow(thread)).end_words).toBeNull()
    expect((await rows(thread)).filter((r) => r.id.includes(':lines:'))).toEqual([])
    expect((await asks(thread))[0]?.answered).toBe(true)
  })

  test('with no account to run on it, code closes it at once', async () => {
    const thread = await answered()
    await woken(2 * DAY + MIN)
    await db.sql`UPDATE factory.thread_messages SET held_why = 'no account is open' WHERE id LIKE 'end:%'`
    expect(await woken()).toEqual([thread])
    expect((await chatRow(thread)).ended_at).not.toBeNull()
  })

  test('two passes at once close it once', async () => {
    const thread = await answered()
    await woken(2 * DAY + MIN)
    pass(61 * MIN)
    await Promise.all([wakes().tick(), wakes().tick()])
    // the ask and the one answer to it that a closing stores
    expect((await rows(thread)).filter((r) => r.kind === 'answer')).toHaveLength(2)
  })

  test('pinned is left, and he ends it while its plan runs', async () => {
    const thread = await answered()
    value(await chats().pin(thread, true))
    expect(await woken(3 * DAY)).toEqual([])
    await hold(thread, 'talk', 'other')
    looks = [look('talk')]
    const done = value(await chats().end(thread, { agent: false }))
    expect(done.lines).toContain('Waits: the plan [talk](/products/argo/plans/talk) goes on')
    expect(await chatRow(thread)).toMatchObject({ end_why: 'Closed by you' })
  })

  test('with answers and no results it ends without a news block', async () => {
    const thread = await answered()
    const done = value(await chats().end(thread, { agent: false }))
    expect(done).toMatchObject({ ended: true, lines: null })
    expect((await rows(thread)).filter((r) => r.kind === 'news')).toEqual([])
  })

  test('an Issue it filed and a document it wrote are named once each, as links', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
      VALUES ('issue_7', 'argo', 'closed', 'done', 1), ('issue_8', 'argo', 'closed', 'dropped', 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, result, version, to_state, payload, at)
      VALUES (7, 'issue_7', 'filed:7', 'filed', 'owner', 'applied', 1, 'queued', ${{ title: 'Read the queue [fast]' }}, ${now})`
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_7', message: null }))
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_8', message: null }))
    const done = value(await chats().end(thread, { agent: false }))
    expect(done.lines).toBe('Out: [Read the queue fast](/issues/7)')
  })

  test('an open Issue waits under its title, and never its code alone', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'argo', 'queued', 1)`
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_1', message: null }))
    const done = value(await chats().end(thread, { agent: false }))
    expect(done.lines).toBe('Waits: [issue_1](/issues/1) goes on')
  })

  test('an agent cannot end it by saying its last answer again', async () => {
    const thread = (await begun()).thread
    const n = (await rows(thread))[0]?.n ?? 0
    const answer = '**All nine.** Message #119 named every open plan and where each of them stands.'
    value(await chats().answer(thread, { to: n, text: answer }))
    const lines = { out: `${answer.slice(0, 60)}…`, waits: 'nothing', yours: 'Pick the next one' }
    expect(value(await chats().end(thread, { agent: true, lines })).lines).toBe('Yours: Pick the next one')
  })

  test('a document it wrote is a result, one it only commented on is none, and its agent ends with the link', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.artifacts (id, key, repo, kind, format, title, author, created_at)
      VALUES ('artifact_wrote', 'a', 'argo', 'report', 'markdown', 'Where the queue stands', 'factory', ${now}),
        ('artifact_read', 'b', 'argo', 'report', 'markdown', 'An older report', 'factory', ${now})`
    value(await chats().record(thread, { act: 'artifact.new', target: 'artifact_wrote', message: null }))
    value(await chats().record(thread, { act: 'artifact.annotation-reply', target: 'artifact_read', message: null }))
    const lines = { out: 'the report on the queue', waits: 'nothing', yours: 'nothing' }
    const done = value(await chats().end(thread, { agent: true, lines }))
    expect(done.lines).toBe('Out: [Where the queue stands](/artifacts/artifact_wrote)')
  })

  test('the agent cannot end it over a message it has not seen', async () => {
    const thread = await answered()
    await send(thread)
    const refused = await chats().end(thread, { agent: true, lines: { out: 'a', waits: 'b', yours: 'c' } })
    expect(refused).toMatchObject({ ok: false, error: { kind: 'kept' } })
    value(await chats().take(thread))
    expect(
      value(await chats().end(thread, { agent: true, lines: { out: 'a', waits: 'b', yours: 'c' } })),
    ).toMatchObject({
      ended: true,
    })
  })

  test('an Issue filed by a chat joined twice over still holds the last one', async () => {
    const [a, b, c] = [await answered(), await answered(), await answered()]
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'argo', 'queued', 1)`
    value(await chats().record(a, { act: 'issue.new', target: 'issue_1', message: null }))
    value(await chats().join(a, { into: b }))
    value(await chats().join(b, { into: c }))
    await db.sql`UPDATE factory.thread_messages SET answered_at = ${now} WHERE thread = ${c}`
    pass(3 * DAY)
    await wakes().tick()
    expect(await asks(c)).toEqual([])
  })

  test('what replaced an Issue it filed holds it', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
      VALUES ('issue_1', 'argo', 'closed', 'dropped', 1)`
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_2', 'argo', 'queued', 1)`
    await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
      VALUES ('issue_2', 'issue_1', 'supersedes', ${now})`
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_1', message: null }))
    expect(await woken(3 * DAY)).toEqual([])
  })

  test('an open Issue it filed holds it, a closed one does not', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'argo', 'queued', 1)`
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_1', message: null }))
    expect(await woken(3 * DAY)).toEqual([])
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = 'issue_1'`
    expect(await woken()).toEqual([thread])
  })
})

describe('what a chat ordered', () => {
  const END = new Date('2026-12-29T09:00:00Z')
  /** a chat whose answered message of his filed these Issues */
  const ordered = async (...issues: string[]) => {
    const chat = await begun()
    for (const id of issues) {
      await db.sql`INSERT INTO factory.issues (id, repo, state, title, version) VALUES (${id}, 'argo', 'queued', ${id}, 1)`
    }
    await db.sql`UPDATE factory.thread_messages SET author = 'owner' WHERE n = ${chat.n}`
    for (const id of issues) value(await chats().record(chat.thread, { act: 'issue.new', target: id, message: chat.n }))
    await answer(chat.thread, chat.n)
    return chat
  }
  const close = async (id: string, outcome = 'done', at = END) => {
    await db.sql`UPDATE factory.issues SET state = 'closed', wait_reason = NULL, outcome = ${outcome}, closed_at = ${at}
      WHERE id = ${id}`
  }
  const told = async (thread: number) =>
    (await rows(thread)).filter((r) => r.id.startsWith('order:')).map((r) => r.text)

  test('three Issues of one message are one wake when the third closes, and never a second', async () => {
    const { thread, n } = await ordered('issue_1', 'issue_2', 'issue_3')
    await close('issue_1')
    await close('issue_2', 'healed')
    await woken()
    expect(await told(thread)).toEqual([])
    await close('issue_3')
    expect(await woken()).toEqual([thread])
    await woken()
    expect(await told(thread)).toEqual([
      `Everything you filed on message #${n} has ended:\n- done: issue_1 (issue_1)\n- done: issue_2 (issue_2)\n- done: issue_3 (issue_3)`,
    ])
  })

  test('a set over tells what its ship shows, once: a later ship changes nothing it said', async () => {
    const { thread, n } = await ordered('issue_1')
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ship_ev_1', 'issue_1', 'ship_key_1', 'shipped',
        ${{ result: 'Mail saves at once.', look: '/mail', tried: 'live' }}, 'lead', ${END}, 'applied', 1, 'closed')`
    await db.sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported, live_seen_at, live_seen_by, live_commit)
      VALUES ('quality_ship_1', 'issue_1', 1, 'ship_key_1', ${END}, 'accepted', ${['abcdef1234567890']}, ${END}, 'watch', 'abcdef1234567890')`
    await close('issue_1')
    expect(await woken()).toEqual([thread])
    const said = `Everything you filed on message #${n} has ended:\n- done: issue_1 (issue_1): Mail saves at once. · /mail · version abcdef123 · tried live`
    expect(await told(thread)).toEqual([said])
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ship_ev_2', 'issue_1', 'ship_key_2', 'shipped',
        ${{ result: 'Changed it.', look: null, tried: 'tested' }}, 'lead', ${END}, 'applied', 2, 'closed')`
    await woken()
    expect(await told(thread)).toEqual([said])
  })

  test('a ship is read with who sees it', async () => {
    await ordered('issue_1')
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ship_ev_1', 'issue_1', 'ship_key_1', 'shipped',
        ${{ result: 'Mail saves at once.', seenBy: 'library' }}, 'lead', ${END}, 'applied', 1, 'closed')`
    const read = await composeUow(db.sql).run(async ({ threads }) => ok(await threads.shipsOfIssues(['issue_1'])))
    expect(value(read).get('issue_1')?.seenBy).toBe('library')
  })

  test('a second pass over a set that is over reads no ship', async () => {
    const { thread } = await ordered('issue_1')
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ship_ev_1', 'issue_1', 'ship_key_1', 'shipped',
        ${{ result: 'Mail saves at once.', look: '/mail', tried: 'live' }}, 'lead', ${END}, 'applied', 1, 'closed')`
    await close('issue_1')
    const uow = composeUow(db.sql)
    let shipReads = 0
    const counted: ThreadUow = {
      ...uow,
      run: (fn) =>
        uow.run((ctx) =>
          fn({
            ...ctx,
            threads: {
              ...ctx.threads,
              shipsOfIssues: (issues) => {
                shipReads++
                return ctx.threads.shipsOfIssues(issues)
              },
            },
          }),
        ),
    }
    const wakeNow = () =>
      threadWakes({ clock, uow: counted, chats: chats().every, news: async () => [], questions: async () => [] })
    pass(61_000)
    value(await wakeNow().tick())
    expect(shipReads).toBe(1)
    expect(await told(thread)).toHaveLength(1)
    pass(61_000)
    value(await wakeNow().tick())
    expect(shipReads).toBe(1)
    expect(await told(thread)).toHaveLength(1)
  })

  test('one closed without its result, or waiting for him, is told at once and once', async () => {
    const { thread } = await ordered('issue_1', 'issue_2', 'issue_3')
    await close('issue_1', 'dropped')
    await db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id = 'issue_2'`
    await woken()
    await woken()
    const news = await told(thread)
    expect(news).toHaveLength(2)
    expect(news[0]).toContain('not done: issue_1')
    expect(news[1]).toContain('waits for him')
  })

  test('one that waits with a question is left to the news of the question', async () => {
    const { thread } = await ordered('issue_1', 'issue_2')
    await db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id = 'issue_2'`
    await db.sql`INSERT INTO factory.decisions
      (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
      VALUES ('decision_1', 'k', 'issue_2', 'argo', 1, 'Which?', 'A', 'c', '[]'::jsonb,
        ${{ consequence: 'it waits', default: 'A', waitMinutes: 60 }}::jsonb, ${now})`
    await woken()
    expect(await told(thread)).toEqual([])
  })

  test('a replaced Issue does not end the set, and its replacement does', async () => {
    const { thread } = await ordered('issue_1')
    await db.sql`INSERT INTO factory.issues (id, repo, state, title, version) VALUES ('issue_2', 'argo', 'queued', 'again', 1)`
    await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
      VALUES ('issue_2', 'issue_1', 'supersedes', ${now})`
    await close('issue_1', 'dropped')
    await woken()
    expect(await told(thread)).toEqual([])
    await close('issue_2', 'cancelled')
    await woken()
    expect(await told(thread)).toEqual([expect.stringContaining('taken back: again (issue_2)')])
  })

  test('a set waits for the answer to its message, and an ended chat stays ended', async () => {
    const chat = await ordered('issue_1')
    await db.sql`UPDATE factory.thread_messages SET answered_at = NULL WHERE n = ${chat.n}`
    await close('issue_1')
    await woken()
    expect(await told(chat.thread)).toEqual([])
    await db.sql`UPDATE factory.thread_messages SET answered_at = ${now} WHERE n = ${chat.n}`
    value(await chats().end(chat.thread, { agent: false }))
    expect(await woken()).toEqual([])
    expect(await told(chat.thread)).toEqual([])
    expect((await chatRow(chat.thread))?.ended_at).not.toBeNull()
  })

  test('what ended before the news began is not told', async () => {
    const { thread } = await ordered('issue_1')
    await close('issue_1', 'done', new Date('2026-12-27T09:00:00Z'))
    await woken()
    expect(await told(thread)).toEqual([])
  })
})

describe('a question of an agent under a chat', () => {
  /** an open Decision with the owner, asked at this minute after the news of questions began */
  const asked = async (id: string, issue: string, question: string, minute: number) => {
    const at = new Date(Date.UTC(2026, 11, 29, 9, minute))
    const options = [
      { label: 'Keep', cost: 'nothing changes' },
      { label: 'Drop', leadsTo: 'the page is gone' },
    ]
    await db.sql`INSERT INTO factory.decisions
      (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
      VALUES (${id}, ${id}, ${issue}, 'argo', 1, ${question}, 'Keep', 'the code', ${options}::jsonb,
        ${{ consequence: 'the change waits', default: null, waitMinutes: null }}::jsonb, ${at})`
    await db.sql`INSERT INTO factory.decision_steps (decision_id, step, outcome, at) VALUES (${id}, 'owner', 'open', ${at})`
  }
  const told = async () => {
    pass(61_000)
    value(
      await threadWakes({
        clock,
        uow: composeUow(db.sql),
        chats: chats().list,
        news: async () => [],
        questions: (on, since) => readChatQuestions(db.sql, on, since),
      }).tick(),
    )
  }

  test('of a filed change and of a plan step: told in order with its answers, and told its answer once', async () => {
    const thread = await answered()
    await db.sql`INSERT INTO factory.issues (id, repo, state, title, version) VALUES ('issue_1', 'argo', 'working', 'Mail saves', 1)`
    await db.sql`INSERT INTO factory.issues (id, repo, state, title, version, plan)
      VALUES ('issue_2', 'argo', 'working', 'Mail sends', 1, 'argo/p')`
    await hold(thread, 'p', 'other')
    value(await chats().record(thread, { act: 'issue.new', target: 'issue_1', message: null }))
    await asked('decision_b', 'issue_2', 'Keep the old send page?', 1)
    await asked('decision_a', 'issue_1', 'Keep the old save page?', 2)

    const open = await questionsOfIssues(db.sql, ['issue_1', 'issue_2'])
    expect(open.map((one) => [one.id, one.proposed, one.answers[1]?.means])).toEqual([
      ['decision_b', 0, 'the page is gone'],
      ['decision_a', 0, 'the page is gone'],
    ])
    await told()
    await told()
    const news = async () => (await rows(thread)).filter((r) => r.id.startsWith('question:')).map((r) => r.text)
    expect(await news()).toHaveLength(2)
    expect((await news())[0]).toContain('Keep the old send page?\n- Keep: nothing changes (proposed)')

    await db.sql`UPDATE factory.decisions SET answer = 'Drop', settled_by = 'owner', answered_at = ${now}
      WHERE id = 'decision_b'`
    await told()
    await told()
    expect((await news()).slice(2)).toEqual([
      expect.stringContaining('Asked: Keep the old send page?\nHe answered: Drop'),
    ])
    expect((await questionsOfIssues(db.sql, ['issue_1', 'issue_2'])).map((one) => one.id)).toEqual(['decision_a'])

    // "Not now" rests it: off the chat and the change until its time, as off Yours
    const rest = async (until: Date) =>
      db.sql`INSERT INTO factory.matters_later (matter_id, until, by, at) VALUES ('decision_a', ${until}, 'owner', now())
        ON CONFLICT (matter_id) DO UPDATE SET until = EXCLUDED.until`
    await rest(new Date(Date.now() + DAY))
    expect(await questionsOfIssues(db.sql, ['issue_1'])).toEqual([])
    expect([...(await questionsById(db.sql, ['decision_a'])).keys()]).toEqual(['decision_a'])
    await rest(new Date(Date.now() - DAY))
    expect((await questionsOfIssues(db.sql, ['issue_1'])).map((one) => one.id)).toEqual(['decision_a'])

    // a chat that takes the plan over later is asked what is open and told none of the old answers
    const later = await answered()
    await db.sql`UPDATE factory.thread_plans SET until = ${now} WHERE thread = ${thread}`
    await hold(later, 'p', 'other')
    pass(DAY)
    await told()
    expect((await rows(later)).filter((r) => r.id.startsWith('question:'))).toEqual([])
  })
})
