import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ErrorBody, MarkFileReply, THREAD_TEXT_MAX } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresThreadStore } from '../../src/adapters/postgres/thread-store.ts'
import { createApp } from '../../src/api/app.ts'
import { marksHandler } from '../../src/api/marks.ts'
import type { NewIssueInput } from '../../src/app/issue-new.ts'
import { marksSend } from '../../src/app/marks-send.ts'
import { marksVerbs } from '../../src/app/marks-verbs.ts'
import { marksWire } from '../../src/app/marks-wire.ts'
import { threads, type Threads } from '../../src/app/threads.ts'
import { composeUow } from '../../src/compose-store.ts'
import { markKey } from '../../src/domains/marks/mark.ts'
import { hisPart, PAGE_BLOCK } from '../../src/domains/marks/route.ts'
import type { MarkStore } from '../../src/domains/marks/ports.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { ok, type Result } from '../../src/kernel/result.ts'
import { threadToken } from '../../src/kernel/thread-token.ts'
import { PROXIED } from '../../../../tests/tailnet-proxy.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { CHAT_MODEL } from '../support/chat-model.ts'

const REPO = 'poker'
const ORIGIN = 'https://example.com'
const T0 = new Date('2026-12-19T10:00:00Z')
const VIEWPORT = { width: 1800, height: 1200, dpr: 2 }
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}

let db: TestCluster
let marks: MarkStore
let clock: FixedClock
let filed: NewIssueInput[]
let chats: Threads
let send: ReturnType<typeof marksSend>
let app: ReturnType<typeof createApp>

const value = <T>(result: Result<T, unknown>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const must = <T>(found: T | null | undefined): T => {
  if (found === null || found === undefined) throw new Error('expected a value')
  return found
}

beforeAll(async () => {
  db = await startMigratedCluster()
  marks = postgresMarkStore(db.sql)
})
afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  for (const name of [REPO, 'quiet-repo']) {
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
  }
  clock = fixedClock(T0)
  filed = []
  const uow = composeUow(db.sql)
  chats = threads({
    model: CHAT_MODEL,
    uow,
    clock,
    listed: ['planning-poker'],
    productsFile: async () => ({ products: [{ name: 'Planning Poker', repos: [REPO] }] }),
    log: () => {},
  })
  const issues = new Map<string, IssueId>()
  send = marksSend({
    uow,
    clock,
    ids: sequentialIds(),
    file: async (input) => {
      const before = issues.get(String(input.key))
      if (before) return ok({ issue: { id: before }, filed: false })
      const id = `issue_${issues.size + 1}` as IssueId
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${input.repo}, 'queued', 1)`
      issues.set(String(input.key), id)
      filed.push(input)
      return ok({ issue: { id }, filed: true })
    },
    type: async () => ok('typed' as const),
    chat: chats.sendMarks,
  })
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: chats,
    marks: marksVerbs({ uow, clock, hears: async () => ok(undefined), fromChat: send.fromChat }),
    log: () => {},
  })
})

async function draftsOn(repo: string, pathname: string, ...comments: string[]) {
  const session = await marks.session({
    id: `marksession_${repo}${pathname}`,
    repo,
    origin: ORIGIN,
    pathname,
    url: `${ORIGIN}${pathname}`,
    at: T0,
  })
  return Promise.all(
    comments.map((comment) => {
      const elementPath = `main > ${comment.replaceAll(' ', '-')}`
      return marks.add({
        key: markKey({ sessionId: session.id, clientAt: clock.now().getTime(), elementPath, comment }),
        sessionId: session.id,
        comment,
        element: 'button "delete the plan"',
        elementPath,
        fullPath: null,
        reactComponents: [],
        sourceFile: null,
        sourceLoc: null,
        boundingBox: null,
        payload: { nearbyText: 'delete the plan' },
        reopens: null,
        at: clock.now(),
      })
    }),
  )
}

const submit = (pathname = '/', author: 'owner' | 'host' = 'owner', repo = REPO) =>
  send.submit({ repo, url: `${ORIGIN}${pathname}`, origin: ORIGIN, pathname, viewport: VIEWPORT, author })

const messagesOf = async (thread: number) => value(await chats.read(thread, {})).messages
const open = async (id: string, author: 'owner' | 'host' = 'owner') =>
  value(await chats.create({ id, text: 'about the site', product: 'planning-poker', products: [], author })).thread
    .thread
const chatOf = async (n: number) => must(must(await marks.get(n)).thread)

describe('which chat', () => {
  test('a new chat of the product, titled by the page: one Send is one message and no Issue, also after 60 s', async () => {
    const [one, two] = await draftsOn(REPO, '/poker', 'make it smaller', 'make it bluer')
    expect(value(await submit('/poker'))).toMatchObject({ marks: 2, routed: 'chat', issue: null })
    const thread = await chatOf(must(one).n)
    const page = value(await chats.read(thread, {}))
    expect(page.thread).toMatchObject({ product: 'planning-poker', title: 'Marks on /poker' })
    const batch = must(must(await marks.get(must(one).n)).batch)
    expect(page.messages).toHaveLength(1)
    const [message] = page.messages
    expect(message).toMatchObject({ id: `marks:${batch}`, kind: 'marks', author: 'owner' })
    expect(must(await marks.get(must(two).n))).toMatchObject({ thread, threadMessage: message?.n, issueId: null })

    clock.advance(2 * MINUTE)
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    expect(value(await submit('/poker'))).toMatchObject({ marks: 0, routed: 'chat' })
    expect(await messagesOf(thread)).toHaveLength(1)
    expect(filed).toEqual([])
  })

  test('the chat of the product written in last, within 14 days', async () => {
    await open('a')
    const second = await open('b')
    const [mark] = await draftsOn(REPO, '/', 'make it smaller')
    value(await submit())
    expect(await chatOf(must(mark).n)).toBe(second)

    clock.advance(15 * DAY)
    const [late] = await draftsOn(REPO, '/later', 'move it')
    value(await submit('/later'))
    expect(await chatOf(must(late).n)).toBeGreaterThan(second)
  })

  test('his comment on a document counts as writing in a chat', async () => {
    const commented = await open('a', 'host')
    await postgresThreadStore(db.sql).add({
      id: 'annotation:1',
      thread: commented,
      plan: null,
      author: 'owner',
      kind: 'comment',
      to: null,
      text: 'too long',
      at: T0,
    })
    const [mark] = await draftsOn(REPO, '/', 'make it smaller')
    value(await submit())
    expect(await chatOf(must(mark).n)).toBe(commented)
  })

  test("the chat that holds the plan of the Issue whose ship carries the page's address comes first", async () => {
    const holder = await open('a')
    await open('b')
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_90', ${REPO}, 'queued', 1)`
    await db.sql`
      INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
      VALUES (${REPO}, 'row', 'issue_90', ${T0}, ${`${REPO}/demo`})`
    await db.sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, payload, result, version, to_state, at)
      VALUES ('event_90', 'issue_90', 'ship', 'shipped', 'lead', ${{ look: `${ORIGIN}/table/?x=1` }}, 'applied', 2, 'watching', ${T0})`
    await postgresThreadStore(db.sql).holdPlan({ thread: holder, project: REPO, plan: 'demo', at: T0 })
    const [mark] = await draftsOn(REPO, '/table', 'make it smaller')
    value(await submit('/table'))
    expect(await chatOf(must(mark).n)).toBe(holder)
  })

  test('a plan set on the Issue itself counts too', async () => {
    const holder = await open('a')
    await open('b')
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, plan)
      VALUES ('issue_91', ${REPO}, 'queued', 1, ${`${REPO}/demo`})`
    await db.sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, payload, result, version, to_state, at)
      VALUES ('event_91', 'issue_91', 'ship-91', 'shipped', 'lead', ${{ look: `${ORIGIN}/set` }}, 'applied', 2, 'watching', ${T0})`
    await postgresThreadStore(db.sql).holdPlan({ thread: holder, project: REPO, plan: 'demo', at: T0 })
    const [mark] = await draftsOn(REPO, '/set', 'make it smaller')
    value(await submit('/set'))
    expect(await chatOf(must(mark).n)).toBe(holder)
  })

  test('a product without a chat behaves as before, and a probe makes no message', async () => {
    const [quiet] = await draftsOn('quiet-repo', '/', 'make it smaller')
    expect(value(await submit('/', 'owner', 'quiet-repo'))).toMatchObject({ routed: 'issue', issue: 1 })
    expect(must(await marks.get(must(quiet).n)).thread).toBeNull()

    const [probe] = await draftsOn(REPO, '/probe', '[probe] does it work')
    expect(value(await submit('/probe'))).toMatchObject({ routed: 'none' })
    expect(must(await marks.get(must(probe).n)).thread).toBeNull()
    expect(value(await chats.list())).toEqual([])
  })
})

describe('the message', () => {
  test('his words verbatim, then what was read off the page, which a quote of him leaves out', async () => {
    const [mark] = await draftsOn(REPO, '/', 'keep  the\nspacing')
    value(await submit())
    const [message] = await messagesOf(await chatOf(must(mark).n))
    const text = must(message).text
    const at = text.indexOf(PAGE_BLOCK)
    expect(text.slice(0, at)).toContain('keep  the\nspacing')
    expect(text.slice(0, at)).not.toContain('delete the plan')
    expect(text.slice(at)).toContain('delete the plan')
    expect(hisPart(text)).not.toContain('delete the plan')
  })

  test('over 20,000 characters the page block is cut first and says so', async () => {
    const long = 'word '.repeat(3_970)
    const [mark] = await draftsOn(REPO, '/', long)
    value(await submit())
    const [message] = await messagesOf(await chatOf(must(mark).n))
    const text = must(message).text
    expect(Array.from(text).length).toBe(THREAD_TEXT_MAX)
    expect(text).toContain(long)
    expect(text).toContain('(cut:')
  })

  test("a Send brought in from a tailnet device is the owner's, any other the host's", async () => {
    const handle = marksHandler({
      uses: marksWire({ uow: composeUow(db.sql), clock, ids: sequentialIds() }),
      send,
      signal: new AbortController().signal,
      ownAddresses: () => [],
    })
    // the same peer as the host's own address: its own call through the tailnet door
    const own = marksHandler({
      uses: marksWire({ uow: composeUow(db.sql), clock, ids: sequentialIds() }),
      send,
      signal: new AbortController().signal,
      ownAddresses: () => [PROXIED['x-forwarded-for']],
    })
    for (const [path, listener, peer, author] of [
      ['/a', handle, PROXIED['x-forwarded-for'], 'owner'],
      ['/b', handle, '127.0.0.1', 'host'],
      ['/c', own, PROXIED['x-forwarded-for'], 'host'],
    ] as const) {
      const [mark] = await draftsOn(REPO, path, 'make it smaller')
      const response = await listener(
        new Request(`http://marks.test/marks/r/${REPO}/submit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': peer },
          body: JSON.stringify({ url: `${ORIGIN}${path}`, viewport: VIEWPORT }),
        }),
      )
      expect(response.status).toBe(200)
      const messages = await messagesOf(await chatOf(must(mark).n))
      expect(messages.at(-1)?.author).toBe(author)
    }
  })
})

describe('the agent of the chat', () => {
  const as = (thread: number, path: string, body: unknown) =>
    app.handle(
      new Request(`http://localhost/v1${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${threadToken(TOKENS.owner, thread)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    )

  test('answers a mark, files the rest once, and only the marks sent to its chat', async () => {
    const [asked, wanted, other] = await draftsOn(REPO, '/', 'why blue?', 'make it smaller', 'move it')
    value(await submit())
    const thread = await chatOf(must(asked).n)
    const batch = must(must(await marks.get(must(asked).n)).batch)
    const stranger = await open('other-chat')

    expect((await as(stranger, '/marks/file', { batch })).status).toBe(404)
    const refused = await as(stranger, `/marks/${must(asked).n}/reply`, { disposition: 'applied', note: 'no' })
    expect(refused.status).toBe(403)
    ErrorBody.parse(await refused.json())

    const reply = await as(thread, `/marks/${must(asked).n}/reply`, { disposition: 'applied', note: 'it is the brand' })
    expect(reply.status).toBe(200)

    const first = MarkFileReply.parse(
      await (await as(thread, '/marks/file', { batch, marks: `${must(wanted).n}` })).json(),
    )
    const again = MarkFileReply.parse(
      await (await as(thread, '/marks/file', { batch, marks: `mark_${must(wanted).n}` })).json(),
    )
    expect(first).toEqual({ issue: 'issue_1', marks: [`mark_${must(wanted).n}`], filed: true })
    expect(again).toEqual({ ...first, filed: false })
    expect(filed).toHaveLength(1)

    // the rest: left open for 30 minutes after their message, filed once
    clock.advance(29 * MINUTE)
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    clock.advance(2 * MINUTE)
    expect(value(await send.routeUnrouted())).toEqual({ batches: 1, failed: 0 })
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    expect(filed).toHaveLength(2)
    expect(filed[1]?.facts?.why).toContain('move it')
    expect(filed[1]?.facts?.why).not.toContain('make it smaller')
    expect(must(await marks.get(must(other).n))).toMatchObject({ issueId: 'issue_2', thread })
  })
})
