import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NowModel, SHIPPED_PAGE, ShippedModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markNotUseful } from '../../src/adapters/postgres/owner-mark-store.ts'
import { createApp } from '../../src/api/app.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { issueDetail } from '../../src/read/issues.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:20:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}

let db: TestCluster
let dir: string
let productsFile: string
let issues = 0
let events = 0
const kept = new Set(['kept.png'])

async function event(id: string, kind: string, version: number, payload: object, at: Date) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb,
      'factory', ${at}, 'applied', ${version}, ${kind === 'filed' ? 'queued' : 'closed'})`
}

interface Closed {
  repo: string
  /** milliseconds before `NOW` */
  ago: number
  outcome?: 'done' | 'healed' | 'dropped'
  /** the payload of each ship, oldest first */
  ships?: object[]
  plan?: string
}

async function closed({ repo, ago, outcome = 'done', ships = [], plan }: Closed): Promise<string> {
  const id = `issue_${++issues}`
  const at = new Date(NOW.getTime() - ago)
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version, title, plan)
    VALUES (${id}, ${repo}, 'closed', ${outcome}, ${at}, ${ships.length + 1}, ${`Change ${issues}`}, ${plan ?? null})`
  await event(id, 'filed', 1, { title: id }, new Date(at.getTime() - HOUR))
  for (const [i, ship] of ships.entries()) await event(id, 'shipped', i + 2, ship, at)
  return id
}

const app = () =>
  createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW, productsFile },
    shipped: { sql: db.sql, now: () => NOW, productsFile, keptPicture: async (name) => kept.has(name) },
  })

const get = (path: string, token = TOKENS.owner) =>
  app().handle(new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${token}` } }))

const shipped = async (query: Record<string, string> = {}) =>
  ShippedModel.parse(await (await get(`shipped?${new URLSearchParams(query).toString()}`)).json())

const ids: Record<string, string> = {}

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await mkdtemp(join(tmpdir(), 'shipped-test-'))
  productsFile = join(dir, 'products.json')
  await Bun.write(productsFile, JSON.stringify({ products: [{ name: 'Suite', repos: ['app', 'kit'] }] }))
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('kit', '/src/kit', 'file', '{}'::jsonb), ('full', '/src/full', 'file', '{}'::jsonb),
    ('secret', '/src/secret', 'file', '{}'::jsonb)`
  await db.sql`UPDATE factory.planning_projects SET project = '{"work": true}'::jsonb WHERE name = 'secret'`
  await db.sql`INSERT INTO factory.plans (id, project, plan, blob, commit, synced_at)
    VALUES ('app/overview', 'app', 'overview', 'b', 'c', ${NOW})`

  ids.him = await closed({
    repo: 'app',
    ago: HOUR,
    plan: 'app/overview',
    // a later ship without a look or picture keeps the earlier ones and takes its own word
    ships: [
      { seenBy: 'others', look: 'https://example.com/a', picture: 'kept.png', result: 'The list opens at once.' },
      { seenBy: 'him' },
    ],
  })
  ids.deleted = await closed({ repo: 'kit', ago: 2 * HOUR, ships: [{ seenBy: 'others', picture: 'gone.png' }] })
  ids.unsaid = await closed({ repo: 'full', ago: 3 * HOUR, ships: [{}] })
  ids.bare = await closed({ repo: 'full', ago: 4 * HOUR, outcome: 'healed' })
  ids.agents = await closed({ repo: 'app', ago: 30 * 60_000, ships: [{ seenBy: 'agents' }] })
  await closed({ repo: 'app', ago: 5 * HOUR, ships: [{ seenBy: 'nobody', seenByFrom: 'code' }] })
  await closed({ repo: 'secret', ago: HOUR, ships: [{ seenBy: 'others', look: 'https://example.com/secret' }] })
  await closed({ repo: 'app', ago: HOUR, outcome: 'dropped' })
  await closed({ repo: '/elsewhere', ago: HOUR })
  // a week before: more than a page of one group
  for (let i = 0; i < SHIPPED_PAGE + 5; i++)
    await closed({ repo: 'kit', ago: 3 * DAY + i * 60_000, ships: [{ seenBy: 'library' }] })
})
afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})

const since = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

test('what a person can see comes first, nobody folds to a count and a work repo is one count', async () => {
  const model = await shipped()
  expect(model.lines.map((line) => line.issue)).toEqual(
    [ids.deleted, ids.him, ids.unsaid, ids.bare, ids.agents].map(String),
  )
  expect(model.counts).toEqual({ others: 1, him: 1, library: 0, agents: 1, nobody: 1, notSaid: 2 })
  expect([model.otherWork, model.dropped, model.total, model.next]).toEqual([1, 1, 7, null])
  expect(JSON.stringify(model)).not.toContain('secret')
  expect(model.products).toEqual(['full', 'Suite'])
})

test('the newest ship counts every group, the ones nobody sees too, whatever the lines are filtered to', async () => {
  const all = await shipped()
  const him = await shipped({ seenBy: 'him' })
  expect(him.newestAt).toBe(all.newestAt)
  expect(Date.parse(all.newestAt ?? '')).toBeGreaterThanOrEqual(
    Math.max(...all.lines.map((line) => Date.parse(line.at))),
  )
  expect((await shipped({ from: since(12 * HOUR), to: since(11 * HOUR) })).newestAt).toBeNull()
})

test('a line says he called it not useful, and no more once taken back', async () => {
  const of = async () => (await shipped()).lines.find((line) => line.issue === ids.him)?.notUseful
  const him = String(ids.him)
  await markNotUseful(db.sql, him, NOW)
  expect(await of()).toBe(true)
  await markNotUseful(db.sql, him, null)
  expect(await of()).toBeUndefined()
})

test('a line carries its product, plan, address and whether the picture is still kept', async () => {
  const { lines } = await shipped()
  expect(lines.find((line) => line.issue === ids.him)).toMatchObject({
    product: 'Suite',
    project: 'app',
    plan: 'overview',
    seenBy: 'him',
    look: 'https://example.com/a',
    picture: true,
  })
  expect(lines.find((line) => line.issue === ids.deleted)).toMatchObject({ picture: false, look: null })
  expect(lines.find((line) => line.issue === ids.unsaid)).toMatchObject({ seenBy: null, plan: null })
})

test('a line says the sentence of the ship, else the name, and a done change says it as its summary', async () => {
  const { lines } = await shipped()
  const said = lines.find((line) => line.issue === ids.him)
  expect(said?.line).toBe('The list opens at once.')
  const silent = lines.find((line) => line.issue === ids.unsaid)
  expect(silent?.line).toBe('')
  const deps = { sql: db.sql, clock: fixedClock(NOW.toISOString()), deriveSession }
  const summaryOf = async (id: string | undefined) =>
    (await issueDetail(deps, { id: id ?? '', quota: new Map() }))?.summary
  expect(await summaryOf(ids.him)).toBe('The list opens at once.')
  expect(await summaryOf(ids.unsaid)).toBe('Closed as done.')
})

test('the sum is what GET /v1/now counts in the same window', async () => {
  for (const [window, ms] of [
    ['24h', DAY],
    ['7d', 7 * DAY],
  ] as const) {
    const now = NowModel.parse(await (await get(`now?window=${window}`)).json())
    const model = await shipped({ from: since(ms) })
    expect(model.total).toBe(now.counts.shipped ?? -1)
    const { others, him, library, agents, nobody, notSaid } = model.counts
    expect(others + him + library + agents + nobody + notSaid + model.otherWork).toBe(model.total)
  }
})

test('outcome=dropped lists the dropped changes with why, as many as the count beside them', async () => {
  const gone = await closed({ repo: 'kit', ago: 6 * HOUR, outcome: 'dropped' })
  await event(gone, 'closed', 2, { reason: 'Gone on master' }, new Date(NOW.getTime() - 6 * HOUR))
  await closed({ repo: 'secret', ago: HOUR, outcome: 'dropped' })
  const model = await shipped({ outcome: 'dropped', window: '24h' })
  expect(model.lines).toHaveLength(model.dropped - model.droppedWork)
  expect(model.droppedWork).toBe(1)
  // none had a lead, so the Ended page would list none
  expect(model.droppedUnled).toBe(model.dropped)
  expect(model.lines.find((line) => line.issue === gone)).toMatchObject({ line: 'Gone on master', seenBy: null })
  expect(JSON.stringify(model)).not.toContain('secret')
  expect((await shipped()).counts).toEqual(model.counts)
  // the other tests count one dropped change: these two leave the window
  await db.sql`UPDATE factory.issues SET closed_at = ${new Date(NOW.getTime() - 20 * DAY)}
    WHERE id = ${gone} OR (repo = 'secret' AND outcome = 'dropped')`
})

test('person, unchecked, q and order=newest filter the lines, never the counts', async () => {
  const all = await shipped()
  const person = await shipped({ seenBy: 'person', order: 'newest' })
  expect(person.lines.map((line) => line.issue)).toEqual([ids.him, ids.deleted].map(String))
  const unchecked = await shipped({ seenBy: 'unchecked', order: 'newest' })
  expect(unchecked.lines.map((line) => line.issue)).toContain(ids.unsaid as never)
  expect(all.unchecked).toBe(all.total - all.otherWork)
  const words = await shipped({ q: 'CHANGE 1' })
  expect(words.lines.map((line) => line.issue)).toContain(ids.him as never)
  expect([person.counts, unchecked.counts, words.counts]).toEqual([all.counts, all.counts, all.counts])
  // `all` lists what nobody sees too, which the default only counts
  expect((await shipped({ seenBy: 'all' })).lines.length).toBe(all.lines.length + all.counts.nobody)
})

test('a window is the from it stands for, and is refused beside a from or a filter of dropped', async () => {
  expect((await shipped({ window: '14d' })).from).toBe(since(14 * DAY))
  expect((await get(`shipped?window=7d&from=${since(DAY)}`)).status).toBe(422)
  expect((await get('shipped?outcome=dropped&seenBy=him')).status).toBe(422)
})

test('filters: a product, one group, and nobody only when asked for', async () => {
  const full = await shipped({ product: 'full' })
  expect([full.total, full.otherWork, full.lines.length]).toEqual([2, 0, 2])
  expect((await shipped({ seenBy: 'him' })).lines.map((line) => line.issue)).toEqual([String(ids.him)])
  const nobody = await shipped({ seenBy: 'nobody' })
  expect([nobody.lines.length, nobody.counts.him]).toEqual([1, 1])
})

test('an hour with none is an empty list', async () => {
  const model = await shipped({ from: since(12 * HOUR), to: since(11 * HOUR) })
  expect([model.total, model.lines, model.next]).toEqual([0, [], null])
})

test('the second page takes up where the first ended', async () => {
  const query = { from: since(7 * DAY), seenBy: 'library' }
  const first = await shipped(query)
  expect(first.lines.length).toBe(SHIPPED_PAGE)
  const second = await shipped({ ...query, cursor: first.next ?? '' })
  expect([second.lines.length, second.next]).toEqual([5, null])
  expect(new Set([...first.lines, ...second.lines].map((line) => line.issue)).size).toBe(SHIPPED_PAGE + 5)
})

test('first=picture puts the pictured changes of a group before newer ones, across its pages', async () => {
  const old = await closed({
    repo: 'kit',
    ago: 3 * DAY + 2 * DAY,
    ships: [{ seenBy: 'library', picture: 'kept.png' }],
  })
  const query = { from: since(7 * DAY), seenBy: 'library' }
  const plain = await shipped(query)
  expect(plain.lines.map((line) => line.issue)).not.toContain(old)
  const first = await shipped({ ...query, first: 'picture' })
  expect(first.lines[0]).toMatchObject({ issue: old, picture: true })
  const second = await shipped({ ...query, first: 'picture', cursor: first.next ?? '' })
  expect(new Set([...first.lines, ...second.lines].map((line) => line.issue)).size).toBe(SHIPPED_PAGE + 6)
})

test('first=picture puts a dependency update after every other change, a pictured one too', async () => {
  const bump = await closed({ repo: 'kit', ago: HOUR, ships: [{ seenBy: 'library', picture: 'kept.png' }] })
  await db.sql`UPDATE factory.issues SET title = 'Bump basalt-ui to 9.9.9' WHERE id = ${bump}`
  const query = { from: since(7 * DAY), seenBy: 'library', first: 'picture' }
  const first = await shipped(query)
  expect(first.lines.map((line) => line.issue)).not.toContain(bump)
  const second = await shipped({ ...query, cursor: first.next ?? '' })
  expect(second.lines.at(-1)?.issue).toBe(bump)
})

test('a bad window or cursor is refused, and the read token gets nothing', async () => {
  expect((await get('shipped?from=2026-01-01T00:00:00Z')).status).toBe(422)
  expect((await get('shipped?cursor=nonsense')).status).toBe(422)
  expect((await get('shipped', TOKENS.read)).status).toBe(403)
})

test("a chat's results: its plan's ships and those of Issues it filed that show a picture or an address", async () => {
  await db.sql`INSERT INTO factory.plans (id, project, plan, blob, commit, synced_at)
    VALUES ('app/talk', 'app', 'talk', 'b', 'c', ${NOW}), ('app/other', 'app', 'other', 'b', 'c', ${NOW})`
  const chatOf = async (made: string, plan: string): Promise<number> => {
    const [row] = await db.sql`INSERT INTO factory.threads (made_id, title, product, products, made_at)
      VALUES (${made}, ${made}, 'suite', ARRAY['suite'], ${NOW}) RETURNING thread`
    await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${row.thread}, 'app', ${plan}, ${NOW})`
    return Number(row.thread)
  }
  const mine = await chatOf('mine', 'talk')
  const theirs = await chatOf('theirs', 'other')
  const look = 'https://example.com/r'
  const ofPlan = await closed({
    repo: 'app',
    ago: 2 * HOUR,
    plan: 'app/talk',
    ships: [{ seenBy: 'others', picture: 'kept.png', live: 'the mini', tried: 'live' }],
  })
  const filed = await closed({ repo: 'kit', ago: HOUR, ships: [{ seenBy: 'nobody', look, tried: 'tested' }] })
  const gone = await closed({ repo: 'kit', ago: 3 * HOUR, ships: [{ seenBy: 'others', picture: 'gone.png' }] })
  const elsewhere = await closed({ repo: 'app', ago: HOUR, plan: 'app/other', ships: [{ look }] })
  const nothing = await closed({ repo: 'kit', ago: HOUR, ships: [{ seenBy: 'others' }] })
  const work = await closed({ repo: 'secret', ago: HOUR, ships: [{ look }] })
  for (const target of [filed, gone, nothing, work])
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, detail, at)
      VALUES (${mine}, 'issue.new', ${target}, '{}'::jsonb, ${NOW})`

  // filed by `mark file` in a chat since joined into this one, and one filed again, which only its replacement ships
  const joined = await chatOf('joined', 'aside')
  await db.sql`UPDATE factory.threads SET joined_into = ${mine} WHERE thread = ${joined}`
  const marked = await closed({ repo: 'kit', ago: 4 * HOUR, ships: [{ look }] })
  const replaced = await closed({ repo: 'kit', ago: 6 * HOUR, ships: [] })
  const again = await closed({ repo: 'kit', ago: 5 * HOUR, ships: [{ look }] })
  await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
    VALUES (${again}, ${replaced}, 'supersedes', ${NOW})`
  for (const [act, target] of [
    ['mark.file', marked],
    ['issue.new', replaced],
  ])
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, detail, at)
      VALUES (${joined}, ${act}, ${target}, '{}'::jsonb, ${NOW})`

  const model = await shipped({ thread: String(mine) })
  expect(model.lines.map((line) => line.issue)).toEqual([filed, ofPlan, gone, marked, again])
  expect(model.next).toBeNull()
  expect(model.lines[0]).toMatchObject({ look, tried: 'tested', live: null, picture: false, pictureGone: false })
  expect(model.lines[1]).toMatchObject({
    plan: 'talk',
    planRef: 'app/talk',
    picture: true,
    live: 'the mini',
    tried: 'live',
  })
  expect(model.lines[2]).toMatchObject({ picture: false, pictureGone: true })
  expect((await shipped({ thread: String(theirs) })).lines.map((line) => line.issue)).toEqual([elsewhere])
})

test('eleven equal bumps are one line with its members, and the counts still count changes', async () => {
  const bumps: string[] = []
  for (let i = 0; i < 11; i++) {
    const id = await closed({
      repo: i % 2 ? 'full' : 'app',
      ago: DAY + i * 60_000,
      ships: [{ seenBy: i === 3 ? 'others' : 'him', ...(i === 4 ? { picture: 'kept.png', result: 'New kit.' } : {}) }],
    })
    await db.sql`UPDATE factory.issues SET title = 'Bump basalt-ui to 3.69.0 (three point six nine)' WHERE id = ${id}`
    bumps.push(id)
  }
  const model = await shipped({ from: since(DAY + HOUR), to: since(DAY - HOUR) })
  expect(model.lines).toHaveLength(1)
  expect(model.lines[0]).toMatchObject({
    issue: bumps[4],
    title: 'basalt-ui 3.69.0 in 2 products',
    line: 'New kit.',
    product: '',
    seenBy: 'others',
    picture: true,
    at: since(DAY),
  })
  expect(model.lines[0]?.members?.map((member) => member.issue) as string[]).toEqual(bumps)
  expect([model.total, model.counts.him, model.counts.others]).toEqual([11, 10, 1])
})
