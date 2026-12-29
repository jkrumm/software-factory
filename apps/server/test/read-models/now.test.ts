import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test'
import { NOW_WINDOWS, NowModel, type NowWindow, RunwayModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/api/app.ts'
import type { QueueReasons } from '../../src/read/flow.ts'
import { meansOf, nowBuckets, nowReader } from '../../src/read/now.ts'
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
const COUNTS = ['atWork', 'proving', 'queued', 'canStart', 'cannotYet', 'shipped', 'shipped24h'] as const

let db: TestCluster
let dir: string
let productsFile: string
let events = 0
let issues = 0
const reasons = new Map<string, { kind: 'claim'; message: string; opensAt: null; kinds?: string[] }>()

const ago = (ms: number) => new Date(NOW.getTime() - ms)

async function event(id: string, kind: string, version: number, to: string, at: Date) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind},
      ${JSON.stringify({ title: id, kind: 'feature', origin: 'you', attempt: 1, seat: { tier: 'opus', effort: 'high', role: 'lead' } })}::text::jsonb,
      'factory', ${at}, 'applied', ${version}, ${to})`
}

/** An Issue that went through `path`, each step so many milliseconds ago; the last state is the one it is in. */
async function issue(
  repo: string,
  path: readonly (readonly [state: string, ms: number])[],
  held?: { kind: string; kinds?: string[] },
): Promise<void> {
  const id = `issue_${++issues}`
  const state = path.at(-1)?.[0] ?? 'queued'
  const closedAt = state === 'closed' ? ago(path.at(-1)?.[1] ?? 0) : null
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version)
    VALUES (${id}, ${repo}, ${state}, ${closedAt ? 'done' : null}, ${closedAt}, ${path.length})`
  for (const [i, [to, ms]] of path.entries())
    await event(id, i === 0 ? 'filed' : to === 'working' ? 'lead_started' : 'moved', i + 1, to, ago(ms))
  if (held) reasons.set(id, { ...held, kind: held.kind as 'claim', message: held.kind, opensAt: null })
}

const shipped = (repo: string, ms: number) =>
  issue(repo, [
    ['queued', ms + 3 * HOUR],
    ['working', ms + 2 * HOUR],
    ['closed', ms],
  ])

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await mkdtemp(join(tmpdir(), 'now-test-'))
  productsFile = join(dir, 'products.json')
  await Bun.write(productsFile, JSON.stringify({ products: [{ name: 'Suite', repos: ['app', 'kit'] }] }))
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('kit', '/src/kit', 'file', '{}'::jsonb), ('full', '/src/full', 'file', '{}'::jsonb),
    ('idle', '/src/idle', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{}'::jsonb)`
  await db.sql`UPDATE factory.planning_projects SET project = '{"work": true}'::jsonb WHERE name = 'secret'`

  // a week of ships over the products and the work repo, one exactly a window ago, and one per earlier week
  for (let i = 0; i < 28; i++) await shipped(['app', 'kit', 'full', 'secret'][i % 4] ?? 'app', i * 6 * HOUR + 60_000)
  await shipped('app', DAY)
  await shipped('full', 20 * DAY)
  await shipped('secret', 29 * DAY)
  await shipped('app', 31 * DAY)
  // a repo of no project: in no figure, as `shipped24h` leaves it out
  await shipped('/elsewhere', HOUR)

  await issue('app', [
    ['queued', 5 * HOUR],
    ['working', 4 * HOUR],
  ])
  await issue('secret', [
    ['queued', 5 * HOUR],
    ['working', 2 * HOUR],
  ])
  // its watch began half an hour ago: an agent no more
  await issue('kit', [
    ['queued', 5 * HOUR],
    ['working', 4 * HOUR],
    ['watching', HOUR / 2],
  ])
  // Suite: one the host holds, one nothing holds, one behind another change
  await issue('app', [['queued', 3 * HOUR]], { kind: 'load' })
  await issue('kit', [['queued', 3 * HOUR]])
  await issue('app', [['queued', 3 * HOUR]], { kind: 'chain' })
  // full has its places taken; one of its Issues meets the host first
  await issue('full', [['queued', 3 * HOUR]], { kind: 'claim' })
  await issue('full', [['queued', 3 * HOUR]], { kind: 'memory', kinds: ['memory', 'claim'] })
  await issue('full', [['queued', 3 * HOUR]], { kind: 'lane' })
  await issue('secret', [['queued', 3 * HOUR]], { kind: 'drain' })
})
afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})

const queueReasons = async (): Promise<QueueReasons> => reasons
const read = async (window: NowWindow, now = NOW) =>
  NowModel.parse(await nowReader({ sql: db.sql, productsFile, queueReasons })({ now, window }))
const sum = (values: readonly (number | null)[]) => values.reduce<number>((total, n) => total + (n ?? 0), 0)
const productIn = (model: NowModel, name: string) => {
  const found = model.products.find((p) => p.product === name)
  if (!found) throw new Error(`no product ${name}`)
  return found
}

for (const window of NOW_WINDOWS)
  test(`${window}: the products and other add up to the headline in every count and every bucket`, async () => {
    const model = await read(window)
    const rows = [...model.products, ...(model.other ? [model.other] : [])]
    for (const key of COUNTS) expect([key, sum(rows.map((row) => row[key]))]).toEqual([key, model.counts[key] ?? -1])
    expect(model.buckets.map((_, i) => sum(rows.map((row) => row.shippedPerBucket[i] ?? null)))).toEqual(
      model.buckets.map((bucket) => bucket.shipped),
    )
    expect(sum(model.buckets.map((bucket) => bucket.shipped))).toBe(model.counts.shipped ?? -1)
    expect(sum(model.cannotYetReasons.map((reason) => reason.count))).toBe(model.counts.cannotYet ?? -1)
    // the buckets cover the window without a gap
    expect(model.buckets[0]?.from).toBe(ago({ '24h': 1, '7d': 7, '14d': 14, '30d': 30 }[window] * DAY).toISOString())
    expect(model.buckets.slice(1).map((bucket) => bucket.from)).toEqual(model.buckets.slice(0, -1).map((b) => b.to))
    expect(model.counts.shipped).toBe({ '24h': 5, '7d': 29, '14d': 29, '30d': 31 }[window])
  })

test("shipped24h and lasts are the runway's", async () => {
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW, queueReasons, productsFile },
  })
  const get = (path: string, token: string) =>
    app.handle(new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${token}` } }))
  const runway = RunwayModel.parse(await (await get('runway', TOKENS.agent)).json())
  const now = NowModel.parse(await (await get('now', TOKENS.agent)).json())
  expect(now.window).toBe('24h')
  expect(now.counts.shipped24h).toBe(runway.shipped24h)
  expect(now.counts.shipped).toBe(runway.shipped24h)
  expect(now.counts.lastsHours).toBe(runway.all.hours)
  expect(now.counts.lastsHours).toBeGreaterThan(0)
  expect(productIn(now, 'full').lastsHours).toBe(runway.projects.find((p) => p.project === 'full')?.hours ?? -1)
  expect(productIn(now, 'Suite').lastsHours).toBeGreaterThan(0)
  expect(productIn(now, 'idle').lastsHours).toBe(0)
  // the project a product's row opens: its first repo, its own name where it is one repo
  expect([productIn(now, 'Suite').project, productIn(now, 'idle').project]).toEqual(['app', 'idle'])
  expect((await get('now?window=2h', TOKENS.agent)).status).toBe(422)
  expect((await get('now', TOKENS.read)).status).toBe(403)
})

test('a watch is not at work, now or on the clock', async () => {
  const model = await read('24h')
  expect(model.counts).toMatchObject({ atWork: 2, proving: 1 })
  expect(productIn(model, 'Suite')).toMatchObject({ atWork: 1, proving: 1 })
  // 12:00 to 12:20: two agents, and for 19 minutes the one that shipped at 12:19; the watch began at 11:50 and is not in it
  expect(model.buckets.at(-1)).toMatchObject({ atWork: 2.95, queued: 7 })
})

test('a full product cannot start its Issues and names its own reason; the host is never one', async () => {
  const model = await read('24h')
  expect(productIn(model, 'full')).toMatchObject({ queued: 3, canStart: 0, cannotYet: 3 })
  // two of three share the place, though one meets the host first
  expect(productIn(model, 'full').own).toMatchObject({ kind: 'claim', count: 2 })
  expect(productIn(model, 'Suite')).toMatchObject({ queued: 3, canStart: 2, cannotYet: 1, own: null })
  expect(model.cannotYetReasons.map(({ kind, count }) => [kind, count])).toEqual([
    ['claim', 2],
    ['chain', 1],
    ['drain', 1],
    ['lane', 1],
  ])
})

test('a work repo is in other alone, without a name', async () => {
  const model = await read('7d')
  expect(model.other).toMatchObject({ atWork: 1, queued: 1, cannotYet: 1, shipped: 7 })
  expect(model.products.map((p) => p.product)).toEqual(['full', 'idle', 'Suite'])
  expect(JSON.stringify(model)).not.toContain('secret')
})

test('the running bucket ends now and says so; one whose hours are over does not', async () => {
  const model = await read('24h')
  expect(model.buckets.filter((bucket) => bucket.running)).toEqual(model.buckets.slice(-1))
  expect(model.buckets.at(-1)).toMatchObject({ from: '2026-12-06T12:00:00.000Z', to: NOW.toISOString() })
  const onTheHour = nowBuckets(new Date('2026-12-06T12:00:00Z'), '24h')
  expect(onTheHour).toHaveLength(24)
  expect(onTheHour.some((bucket) => bucket.running)).toBe(false)
  // half of the twenty minutes that have passed, not of the hour
  const last = nowBuckets(NOW, '24h').slice(-1)
  expect(meansOf(last, [{ from: ago(10 * 60_000), to: null }])).toEqual([0.5])
})

test('no limit is named yet', async () => {
  expect((await read('24h')).limit).toBeNull()
})

test('a part that fails leaves the others standing: null when it was never read, else its last figures with their time', async () => {
  let fails = true
  const reader = nowReader({
    sql: db.sql,
    productsFile,
    queueReasons: async () => {
      if (fails) throw new Error('no queue')
      return reasons
    },
  })
  const never = NowModel.parse(await reader({ now: NOW, window: '24h' }))
  expect(never.parts.queue).toEqual({ state: 'failed', readAt: null })
  expect(never.parts.lasts).toEqual({ state: 'failed', readAt: null })
  expect(never.parts.work).toEqual({ state: 'ok', readAt: NOW.toISOString() })
  expect(never.parts.clock.state).toBe('ok')
  expect(never.counts).toMatchObject({ atWork: 2, queued: 7, canStart: null, cannotYet: null, lastsHours: null })
  expect(never.counts.shipped).toBeGreaterThan(0)

  fails = false
  const good = await reader({ now: NOW, window: '24h' })
  fails = true
  const later = new Date(NOW.getTime() + 60_000)
  const old = NowModel.parse(await reader({ now: later, window: '24h' }))
  expect(old.parts.queue).toEqual({ state: 'old', readAt: NOW.toISOString() })
  expect(old.parts.work).toEqual({ state: 'ok', readAt: later.toISOString() })
  expect(old.counts).toMatchObject({ canStart: good.counts.canStart, lastsHours: good.counts.lastsHours })
})

test('a poll is served the kept answer for 15 seconds and never an older one', async () => {
  let runs = 0
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql: db.sql,
      now: () => NOW,
      productsFile,
      queueReasons: async () => {
        runs++
        return reasons
      },
    },
  })
  const poll = () =>
    app.handle(
      new Request('http://localhost/v1/now', {
        headers: { authorization: `Bearer ${TOKENS.owner}`, 'x-factory-poll': '1' },
      }),
    )
  try {
    for (const [seconds, expected] of [
      [0, 1],
      [14, 1],
      [16, 2],
    ] as const) {
      setSystemTime(new Date(NOW.getTime() + seconds * 1000))
      expect((await poll()).status).toBe(200)
      expect([seconds, runs]).toEqual([seconds, expected])
    }
  } finally {
    setSystemTime()
  }
})

test('a stretch: its counts are the buckets inside it, its rows add up, and its head names the limit of most hours', async () => {
  const day = await read('24h')
  const inside = day.buckets.slice(6, 18)
  const from = new Date(inside[0]?.from ?? '')
  const to = new Date(inside.at(-1)?.to ?? '')
  for (const [i, kind] of ['processor', 'processor', 'memory'].entries())
    await db.sql`INSERT INTO factory.limit_hours (hour, kind, rule_version)
      VALUES (${new Date(from.getTime() + i * HOUR)}, ${kind}, 1)`
  const model = NowModel.parse(
    await nowReader({ sql: db.sql, productsFile, queueReasons, zone: 'UTC' })({
      now: NOW,
      window: '24h',
      stretch: { from, to },
    }),
  )
  expect(model.counts.shipped).toBe(sum(inside.map((bucket) => bucket.shipped)))
  const meanOf = (key: 'atWork' | 'queued') => Math.round(sum(inside.map((bucket) => bucket[key])) / inside.length)
  expect(model.counts.atWork).toBe(meanOf('atWork'))
  expect(model.counts.queued).toBe(meanOf('queued'))
  const rows = [...model.products, ...(model.other ? [model.other] : [])]
  for (const key of ['atWork', 'proving', 'queued', 'shipped', 'shipped24h'] as const)
    expect([key, sum(rows.map((row) => row[key]))]).toEqual([key, model.counts[key] ?? -1])
  expect(model.counts.canStart).toBeNull()
  expect(model.counts.lastsHours).toBeNull()
  // the clock stays the window's
  expect(model.buckets).toEqual(day.buckets)
  expect(model.stretch).toEqual({ from: from.toISOString(), to: to.toISOString(), broke: [] })
  expect(model.head.kind).toBe('stretch')
  expect(model.head.title).toMatch(/to \d\d:\d\d: \d+ shipped, held back by the mini's processor$/)
})

test('GET /v1/now refuses half a stretch and one that begins after it ends', async () => {
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW, queueReasons, productsFile },
  })
  const get = (query: string) =>
    app.handle(new Request(`http://localhost/v1/now${query}`, { headers: { authorization: `Bearer ${TOKENS.owner}` } }))
  const at = (ms: number) => ago(ms).toISOString()
  expect((await get(`?from=${at(HOUR)}`)).status).toBe(422)
  expect((await get(`?from=${at(HOUR)}&to=${at(2 * HOUR)}`)).status).toBe(422)
  // one that reaches into the running hour ends at the reading
  const reply = await get(`?from=${at(HOUR)}&to=${at(-HOUR)}`)
  expect(NowModel.parse(await reply.json()).stretch?.to).toBe(NOW.toISOString())
})
