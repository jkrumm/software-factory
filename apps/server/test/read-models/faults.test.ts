import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { type Fault, FaultsModel, type LoopView } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/api/app.ts'
import { awaySpells, loginSpells, readFaults } from '../../src/read/faults.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}

let db: TestCluster
let dir: string
let productsFile: string
let events = 0

const ago = (ms: number) => new Date(NOW.getTime() - ms)

async function event(id: string, kind: string, version: number, payload: object, at: Date) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb,
      'factory', ${at}, 'applied', ${version}, 'working')`
}

interface Incident {
  repo: string
  title: string
  group?: string
  /** how long ago it opened */
  opened: number
  /** how long ago each alert came up again; null: it is still down */
  alerts?: (number | null)[]
  /** the monitor's type; null: a threshold, which has none */
  monitor?: 'http' | 'push' | null
  /** filed after its grace: the monitor sits under `details` */
  graced?: boolean
  /** on no known host: no incident row */
  hostless?: boolean
  /** how long ago the Issue closed; left out, it is open */
  closed?: number
}

let issues = 0
async function incident({
  repo,
  title,
  group = 'host:vps',
  opened,
  alerts = [null],
  closed,
  monitor = 'http',
  graced,
  hostless,
}: Incident): Promise<string> {
  const id = `issue_${++issues}`
  const at = ago(opened)
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version)
    VALUES (${id}, ${repo}, ${closed === undefined ? 'working' : 'closed'}, ${closed === undefined ? null : 'done'},
      ${closed === undefined ? null : ago(closed)}, 2)`
  await event(id, 'filed', 1, { title, kind: 'incident', origin: 'factory' }, at)
  await event(id, 'lead_started', 2, { attempt: 1 }, ago(opened - MIN))
  if (!hostless)
    await db.sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at)
      VALUES (${id}, ${group}, ${at}, ${at})`
  const seen = monitor === null ? {} : { monitor: { type: monitor } }
  const facts = graced ? { details: seen } : seen
  for (const i of alerts.keys())
    await db.sql`INSERT INTO factory.intake_signals
      (id, source, kind, origin, trust, repo, fingerprint, title, text, alert, received_at, state, issue_id)
      VALUES (${`sig_${id}_${i}`}, 'kuma', 'alert', 'infrastructure', 'machine', ${repo}, ${id}, ${title}, ${title},
        ${JSON.stringify({ subject: `${id}-${i}`, status: 'down', facts })}::text::jsonb, ${at}, 'filed', ${id})`
  for (const [i, up] of alerts.entries())
    await db.sql`INSERT INTO factory.intake_subjects (source, subject, issue_id, filed_at, last_seen, up_at)
      VALUES ('kuma', ${`${id}-${i}`}, ${id}, ${at}, ${at}, ${up === null ? null : ago(up)})`
  return id
}

const faults = async (loops: LoopView[] = [], hosts: string[] = ['vps']): Promise<Fault[]> =>
  FaultsModel.parse(
    await readFaults({ sql: db.sql, loops: () => loops, productsFile, serverHosts: async () => hosts }, NOW),
  ).faults

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await mkdtemp(join(tmpdir(), 'faults-test-'))
  productsFile = join(dir, 'products.json')
  await Bun.write(
    productsFile,
    JSON.stringify({
      products: [
        { name: 'Argo', repos: ['app'] },
        { name: 'the-factory', repos: ['software-factory'] },
      ],
    }),
  )
}, 60_000)

beforeEach(async () => {
  await resetMigrated(db.sql)
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('software-factory', '/src/software-factory', 'file', '{}'::jsonb),
    ('app', '/src/app', 'file', '{}'::jsonb), ('kit', '/src/kit', 'file', '{}'::jsonb),
    ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
  // the readings are fresh
  await db.sql`INSERT INTO factory.host_samples (at, load) VALUES (${ago(MIN)}, 1)`
})

afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})

test('none', async () => {
  expect(await faults()).toEqual([])
})

test('three at once: what hits others first, then him, then the agents; in each the oldest first', async () => {
  await incident({ repo: 'kit', title: 'Kit errors', group: 'a', opened: 3 * HOUR })
  await incident({ repo: 'app', title: 'Argo does not answer', group: 'b', opened: HOUR })
  await incident({ repo: 'kit', title: 'Kit is slow', group: 'c', opened: 2 * HOUR })
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version)
    VALUES ('issue_900', 'app', 'closed', 'done', ${ago(48 * HOUR)}, 1)`
  await event('issue_900', 'shipped', 1, { seenBy: 'others' }, ago(48 * HOUR))
  const found = await faults()
  expect(found.map((f) => f.what)).toEqual(['Argo does not answer', 'Kit errors', 'Kit is slow'])
  expect(found[0]).toMatchObject({
    hits: 'others',
    name: 'Argo',
    products: ['Argo'],
    projects: ['app'],
    onIt: { issue: issues - 1, station: 'working' },
    matter: null,
    since: ago(HOUR).toISOString(),
    endedAt: null,
  })
  expect(found[0]?.steps).toMatchObject({ repair: ago(59 * MIN).toISOString(), up: null })
})

test('one host with nine alerts is one, and it takes the Issue of its incident', async () => {
  const down = await incident({
    repo: 'app',
    title: 'vps monitors down',
    opened: 30 * MIN,
    alerts: Array(9).fill(null),
  })
  await db.sql`INSERT INTO factory.step_host_state (host, answered, at) VALUES ('vps', false, ${ago(MIN)})`
  await db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES
    ('vps', ${ago(40 * MIN)}, true, true), ('vps', ${ago(39 * MIN)}, false, false)`
  const found = await faults()
  expect(found).toHaveLength(1)
  expect(found[0]).toMatchObject({ kind: 'host', name: 'vps', onIt: { issue: Number(down.slice(6)) } })
  expect(found[0]?.since).toBe(ago(40 * MIN).toISOString())
})

test('an incident whose alerts are up again is over, stays a day, then goes', async () => {
  await incident({ repo: 'app', title: 'Argo was down', opened: 3 * HOUR, alerts: [2 * HOUR, 90 * MIN] })
  await incident({ repo: 'kit', title: 'Long ago', group: 'x', opened: 60 * HOUR, alerts: [30 * HOUR] })
  const found = await faults()
  expect(found.map((f) => f.what)).toEqual(['Argo was down'])
  expect(found[0]?.endedAt).toBe(ago(90 * MIN).toISOString())
})

test('incidents that wait on one another are one', async () => {
  const root = await incident({ repo: 'kit', title: 'The database is down', group: 'a', opened: 2 * HOUR })
  const leaf = await incident({ repo: 'app', title: 'Argo errors', group: 'b', opened: HOUR })
  await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at) VALUES (${leaf}, ${root}, ${NOW})`
  const found = await faults()
  expect(found.map((f) => f.what)).toEqual(['The database is down'])
  expect(found[0]?.since).toBe(ago(2 * HOUR).toISOString())
})

test('reads used up, and back once the window has reset', async () => {
  const row = (at: number, reset: number, used: number) =>
    db.sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total) VALUES (${ago(at)}, ${ago(reset)}, ${used}, 5000)`
  await row(50 * MIN, -20 * MIN, 4000)
  await row(30 * MIN, -20 * MIN, 5000)
  await row(3 * HOUR, 2 * HOUR, 5000)
  const [open, over] = await faults()
  expect(open).toMatchObject({
    kind: 'github',
    endedAt: null,
    since: ago(30 * MIN).toISOString(),
    lookAgainAt: ago(-20 * MIN).toISOString(),
  })
  expect(over).toMatchObject({ endedAt: ago(2 * HOUR).toISOString() })
})

test('an account signed out, and in again', async () => {
  const reading = (at: number, account: string, ok: boolean) =>
    db.sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok) VALUES (${account}, ${ago(at)}, true, ${ok})`
  await reading(3 * HOUR, 'a', true)
  await reading(2 * HOUR, 'a', false)
  await reading(HOUR, 'a', false)
  await reading(3 * HOUR, 'b', false)
  await reading(HOUR, 'b', true)
  const found = await faults()
  expect(found.map((f) => [f.name, f.endedAt !== null])).toEqual([
    ['account a', false],
    ['account b', true],
  ])
  expect(found[0]?.since).toBe(ago(2 * HOUR).toISOString())
})

test('while the readings are old, what only they say is one fault', async () => {
  await db.sql`DELETE FROM factory.host_samples`
  await db.sql`INSERT INTO factory.host_samples (at, load) VALUES (${ago(20 * MIN)}, 1)`
  await db.sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok) VALUES ('a', ${ago(HOUR)}, true, false)`
  await db.sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total) VALUES (${ago(30 * MIN)}, ${ago(-MIN)}, 5000, 5000)`
  const found = await faults()
  expect(found.map((f) => f.what)).toEqual(["The factory's figures stand still"])
  // the factory's own fault carries its product's name, which is what lights that product's lamp
  expect(found[0]).toMatchObject({ name: 'the-factory', hits: 'him', since: ago(20 * MIN).toISOString() })
})

test('a hung loop is the factory standing still', async () => {
  const loop = {
    name: 'planning',
    intervalMs: 1000,
    passCountedMs: HOUR,
    passSince: ago(HOUR).toISOString(),
  } as unknown as LoopView
  const found = await faults([loop])
  expect(found.map((f) => f.what)).toEqual(["The factory's planning loop stands still"])
})

test('a work repo is counted and not named, and the act of his is named where an Errand helps', async () => {
  const secret = await incident({ repo: 'secret', title: 'Customer words', group: 'a', opened: HOUR })
  const own = await incident({ repo: 'app', title: 'Argo errors', group: 'b', opened: HOUR })
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at, need)
    VALUES ('errand_1', 'k', ${own}, 1, 'Press the button on the box', ${ago(MIN)}, ${ago(MIN)}, 'hands')`
  const found = await faults()
  const work = found.find((f) => f.onIt?.issue === Number(secret.slice(6)))
  expect(work).toMatchObject({ name: 'a work product', what: 'A work product has a fault', products: [], projects: [] })
  expect(JSON.stringify(found)).not.toContain('Customer words')
  expect(found.find((f) => f.name === 'Argo')?.matter).toEqual({ id: 'errand_1', act: 'Press the button on the box' })
})

test('GET /v1/faults and the count of GET /v1/now are one answer', async () => {
  await incident({ repo: 'app', title: 'Argo does not answer', opened: HOUR })
  const app = createApp({
    health: { version: 'test', database: () => null, tickAt: () => null, queueMovedAt: () => null },
    tokens: TOKENS,
    readModels: { sql: db.sql, productsFile, now: () => NOW },
  } as never)
  const get = async (path: string, token: string) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))
  const list = await get('/v1/faults', TOKENS.agent)
  expect(list.status).toBe(200)
  expect(FaultsModel.parse(await list.json()).faults).toHaveLength(1)
  expect((await get('/v1/faults', TOKENS.read)).status).toBe(403)
  const now = (await (await get('/v1/now', TOKENS.owner)).json()) as { faults: unknown }
  expect(now.faults).toEqual({ count: 1, names: ['Argo'] })
})

test('spells: a host that missed one probe was never away; a login that came back has an end', () => {
  const at = (ms: number) => ago(ms)
  const samples = [
    { at: at(20 * MIN), answered: true },
    { at: at(19 * MIN), answered: false },
    { at: at(18 * MIN), answered: true },
  ]
  expect(awaySpells(samples, NOW, false)).toEqual([])
  expect(
    loginSpells([
      { at: at(HOUR), ok: false },
      { at: at(MIN), ok: true },
    ]),
  ).toEqual([{ from: at(HOUR), to: at(MIN) }])
})

test('a host fault keeps what its incidents bring: their projects, and nothing a work repo said', async () => {
  const work = await incident({ repo: 'secret', title: 'Customer words', opened: 30 * MIN })
  await incident({ repo: 'app', title: 'Argo errors', opened: 29 * MIN })
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at, need)
    VALUES ('errand_1', 'k', ${work}, 1, 'Customer words again', ${ago(MIN)}, ${ago(MIN)}, 'hands')`
  await db.sql`INSERT INTO factory.step_host_state (host, answered, at) VALUES ('vps', false, ${ago(MIN)})`
  await db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES ('vps', ${ago(40 * MIN)}, true, true)`
  const found = await faults()
  expect(found).toHaveLength(1)
  expect(found[0]).toMatchObject({ kind: 'host', projects: ['app'], products: ['Argo'] })
  expect(JSON.stringify(found)).not.toContain('Customer words')
})

test('one missed probe is no fault, and a host long away is dated from its last answer', async () => {
  await db.sql`INSERT INTO factory.step_host_state (host, answered, at) VALUES ('vps', false, ${ago(MIN)})`
  await db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES
    ('vps', ${ago(2 * MIN)}, true, true), ('vps', ${ago(MIN)}, false, false)`
  expect(await faults()).toEqual([])
  await db.sql`DELETE FROM factory.step_host_samples`
  await db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES
    ('vps', ${ago(72 * HOUR)}, true, true), ('vps', ${ago(2 * HOUR)}, false, false)`
  expect((await faults()).map((f) => f.since)).toEqual([ago(72 * HOUR).toISOString()])
})

test('a host that is back leaves the incident that is still down as its own', async () => {
  await incident({ repo: 'app', title: 'Argo does not answer', opened: 50 * MIN })
  await db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering) VALUES
    ('vps', ${ago(HOUR)}, true, true), ('vps', ${ago(59 * MIN)}, false, false), ('vps', ${ago(30 * MIN)}, true, true)`
  const found = await faults()
  expect(found.map((f) => [f.kind, f.endedAt === null])).toEqual([
    ['product', true],
    ['host', false],
  ])
})

test('a cleared mark does not end a sign-out the readings still say, however old', async () => {
  const reading = (at: number, ok: boolean) =>
    db.sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok) VALUES ('a', ${ago(at)}, true, ${ok})`
  await reading(80 * HOUR, true)
  await reading(70 * HOUR, false)
  await reading(30 * HOUR, false)
  await reading(HOUR, false)
  await db.sql`INSERT INTO factory.account_auth_marks (account, marked_at, cleared_at, errand_key, label)
    VALUES ('a', ${ago(5 * HOUR)}, ${ago(4 * HOUR)}, 'k', 'a')`
  const found = await faults()
  expect(found.map((f) => [f.since, f.endedAt])).toEqual([[ago(70 * HOUR).toISOString(), null]])
})

test('a gap in the readings that began before the window still counts', async () => {
  await db.sql`INSERT INTO factory.host_samples (at, load) VALUES (${ago(25 * HOUR)}, 1), (${ago(23 * HOUR)}, 1)`
  const gap = (await faults()).find((f) => f.since === ago(25 * HOUR).toISOString())
  expect(gap).toMatchObject({ kind: 'factory', endedAt: ago(23 * HOUR).toISOString() })
})

test('broken is what a monitor cannot reach: a job report, a threshold and a regression are not', async () => {
  await incident({ repo: 'app', title: 'tailscale one release behind', group: 'a', opened: HOUR, monitor: 'push' })
  await incident({ repo: 'kit', title: 'disk at 90 %', group: 'b', opened: HOUR, monitor: null })
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_800', 'app', 'working', 1)`
  await event('issue_800', 'regressed', 1, {}, ago(HOUR))
  expect(await faults()).toEqual([])
})

test('a monitor filed after its grace, or on no known host, is as down as any', async () => {
  await incident({ repo: 'app', title: 'Argo does not answer', opened: HOUR, graced: true })
  await incident({ repo: 'kit', title: 'Kit does not answer', opened: HOUR / 2, hostless: true })
  expect((await faults()).map((f) => f.what)).toEqual(['Argo does not answer', 'Kit does not answer'])
})

/** One more down or up of an incident's first alert. */
async function beat(id: string, status: 'down' | 'up', at: number) {
  await db.sql`INSERT INTO factory.intake_signals
    (id, source, kind, origin, trust, repo, fingerprint, title, text, alert, received_at, state, issue_id)
    VALUES (${`sig_${id}_${status}_${at}`}, 'kuma', 'alert', 'infrastructure', 'machine', 'app', ${id}, 't', 't',
      ${JSON.stringify({ subject: `${id}-0`, status })}::text::jsonb, ${ago(at)}, 'amended', ${id})`
}

async function headTitle(): Promise<string> {
  const app = createApp({
    health: { version: 'test', database: () => null, tickAt: () => null, queueMovedAt: () => null },
    tokens: TOKENS,
    readModels: { sql: db.sql, productsFile, now: () => NOW },
  } as never)
  const response = await app.handle(
    new Request('http://localhost/v1/now', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
  )
  return ((await response.json()) as { head: { title: string } }).head.title
}

test('a monitor down, up and down again under one Issue is dated from its last down', async () => {
  const id = await incident({ repo: 'app', title: 'Argo does not answer', opened: 5 * HOUR })
  await beat(id, 'up', 4 * HOUR)
  await beat(id, 'down', HOUR)
  // a repeat while down does not move the date
  await beat(id, 'down', HOUR / 2)
  const [fault] = await faults()
  expect(fault).toMatchObject({ since: ago(HOUR).toISOString(), endedAt: null })
})

test('the heading counts an outage that came and went under an Issue still open', async () => {
  await db.sql`INSERT INTO factory.console_visit (seen_at, since_at) VALUES (${ago(3 * HOUR)}, ${ago(3 * HOUR)})`
  const id = await incident({ repo: 'app', title: 'Argo does not answer', opened: 10 * HOUR })
  await beat(id, 'up', 9 * HOUR)
  await beat(id, 'down', 2 * HOUR)
  expect(await headTitle()).toBe('One is broken: Argo')
  await beat(id, 'up', HOUR)
  await db.sql`UPDATE factory.intake_subjects SET up_at = ${ago(HOUR)} WHERE issue_id = ${id}`
  expect(await headTitle()).toEndWith('one broke and is repaired')
  expect((await faults())[0]).toMatchObject({
    since: ago(2 * HOUR).toISOString(),
    endedAt: ago(HOUR).toISOString(),
  })
})

test('a signed-out account carries the act of his that signs it in', async () => {
  await db.sql`INSERT INTO factory.errands (id, key, request_key, source, summary, raised_at, need)
    VALUES ('errand_9', 'derived', 'account-login:a', 'machine', 'Log in account a', ${ago(HOUR)}, 'hands')`
  await db.sql`INSERT INTO factory.account_auth_marks (account, marked_at, errand_key, label)
    VALUES ('a', ${ago(HOUR)}, 'account-login:a', 'a')`
  expect((await faults())[0]?.matter).toEqual({ id: 'errand_9', act: 'Log in account a' })
})

test('the heading names what is still broken, though it broke before he left', async () => {
  await db.sql`INSERT INTO factory.console_visit (seen_at, since_at) VALUES (${ago(3 * HOUR)}, ${ago(3 * HOUR)})`
  await incident({ repo: 'app', title: 'Argo does not answer', opened: 10 * HOUR })
  const app = createApp({
    health: { version: 'test', database: () => null, tickAt: () => null, queueMovedAt: () => null },
    tokens: TOKENS,
    readModels: { sql: db.sql, productsFile, now: () => NOW },
  } as never)
  const response = await app.handle(
    new Request('http://localhost/v1/now', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
  )
  const { head } = (await response.json()) as { head: { title: string } }
  expect(head.title).toBe('One is broken: Argo')
})

test('one GitHub window stored under two reset times a second apart is one fault', async () => {
  for (const [at, reset] of [
    [30 * MIN, -20 * MIN],
    [20 * MIN, -20 * MIN - 1000],
  ] as const)
    await db.sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total) VALUES (${ago(at)}, ${ago(reset)}, 5000, 5000)`
  const found = await faults()
  expect(found.map((f) => [f.kind, f.since])).toEqual([['github', ago(30 * MIN).toISOString()]])
})

test('two GitHub windows refused over the same time are one fault', async () => {
  for (const [at, reset, used] of [
    [30 * MIN, -20 * MIN, 5000],
    [30 * MIN, -23 * MIN, 100],
  ] as const)
    await db.sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls) VALUES (${ago(at)}, ${ago(reset)}, ${used}, 5000, ${{ lead: { counted: 0, free: 0, refused: 1 } }})`
  const found = await faults()
  expect(found.map((f) => [f.kind, f.what, f.since, f.lookAgainAt, f.endedAt])).toEqual([
    [
      'github',
      "GitHub's reads for this hour are used up",
      ago(30 * MIN).toISOString(),
      ago(-20 * MIN).toISOString(),
      null,
    ],
  ])
})
