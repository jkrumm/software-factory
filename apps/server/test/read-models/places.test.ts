import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { PlacesModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { createApp } from '../../src/api/app.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { readMachines, type StepHostReading } from '../../src/read/machines.ts'
import { readPlaces } from '../../src/read/places.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:30:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const OPEN = [{ name: 'app', repo: '/repos/app' }]

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
})
afterAll(() => db.stop())
beforeEach(async () => {
  await sql`DELETE FROM factory.slot_holds`
  await sql`DELETE FROM factory.lead_attempts`
  await sql`DELETE FROM factory.issue_events`
  await sql`DELETE FROM factory.issues`
  await sql`DELETE FROM factory.host_samples`
  await sql`DELETE FROM factory.step_host_samples`
  await sql`DELETE FROM factory.capacity_slots`
  await sql`DELETE FROM factory.step_placements`
  await sql`DELETE FROM factory.github_budget`
  await sql`DELETE FROM factory.ci_runs`
})

const answer = (at: Date, over: Partial<RemoteProbeAnswer['reading']> = {}): RemoteProbeAnswer => ({
  reading: {
    at,
    cores: 8,
    load1: 2,
    ramMib: 16_000,
    availableMib: 12_000,
    diskSizeBytes: 100,
    diskUsedBytes: 10,
    memoryPressure: 0,
    ioPressure: 0,
    cpuBusyPct: 18,
    swapUsedMib: 160,
    ...over,
  },
  copies: [],
  steps: [],
})

const host = (name: string, over: Partial<StepHostReading> = {}): StepHostReading => ({
  name,
  kind: 'server',
  answer: answer(ago(0)),
  memoryPressureLine: 5,
  leads: null,
  link: null,
  ...over,
})

const slot = (id: string, name: string, held: number | null, why: string | null = null) => sql`
  INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, why_kind)
  VALUES (${id}, ${name}, ${ago(3)}, ${NOW}, ${held}, ${held === null ? null : ago(-1)}, ${held === null ? null : ago(2)}, ${why})`

async function read(hosts: readonly StepHostReading[] = [], load: number | null = 4) {
  const machines = await readMachines(sql, { now: NOW, mini: { load, loadCeiling: 12, slots: 3 }, hosts })
  return PlacesModel.parse(await readPlaces(sql, { now: NOW, window: '24h', machines, ciCapJobs: 40, open: OPEN }))
}
test('the lane of a machine is the mean of the checks the ledger held there, and names their products', async () => {
  // on the mini: one check through the whole hour around 11:30, a second for half of it; a work repo's on the VPS
  await sql`INSERT INTO factory.host_samples (at, load, load_ceiling) VALUES (${ago(60)}, 4, 12)`
  await sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, load, cores)
    VALUES ('vps', ${ago(60)}, true, true, 1, 8)`
  const hold = (id: string, name: string, host: string | null, from: number, to: number) => sql`
    INSERT INTO factory.slot_holds (slot_id, granted_at, name, host, leased_until, released_at)
    VALUES (${id}, ${ago(from)}, ${name}, ${host}, ${ago(to)}, ${ago(to)})`
  await hold('a', 'app unit', null, 100, 20)
  await hold('b', 'other e2e', null, 90, 60)
  await hold('c', 'secret unit', 'vps', 90, 30)
  const model = await read([host('vps')])
  const at = (key: string) => place(model, key).lane?.find((point) => point.at === '2026-11-07T11:30:00.000Z')

  expect(at('mini')).toEqual({
    at: '2026-11-07T11:30:00.000Z',
    checks: 1.5,
    agents: 0,
    products: ['app', 'other work'],
  })
  expect(at('vps')).toMatchObject({ checks: 1, products: ['other work'] })
  // no stored minute in the stretch: a gap, not zero
  expect(place(model, 'mini').lane?.at(0)).toMatchObject({ checks: null, agents: null })
  expect(place(model, 'github-jobs').lane).toBeUndefined()
})

test('the lane counts each lead at work on the machine its attempt ran on', async () => {
  await sql`INSERT INTO factory.host_samples (at, load, load_ceiling) VALUES (${ago(60)}, 4, 12)`
  await sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, load, cores)
    VALUES ('vps', ${ago(60)}, true, true, 1, 8)`
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_1', 'app', 'working', 1)`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_1', 'issue_1', 'k_1', 'filed', ${JSON.stringify({ title: 't', origin: 'you' })}::text::jsonb,
      'factory', ${ago(150)}, 'applied', 1, 'working')`
  // on the mini until 11:30, then on the VPS
  await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, host)
    VALUES ('issue_1', 1, 'factory/1-1', ${ago(150)}, NULL), ('issue_1', 2, 'factory/1-2', ${ago(60)}, 'vps')`
  const model = await read([host('vps')])
  const agents = (key: string) =>
    place(model, key).lane?.find((point) => point.at === '2026-11-07T11:30:00.000Z')?.agents

  expect([agents('mini'), agents('vps')]).toEqual([0.5, 0.5])
})

const place = (model: PlacesModel, key: string) => {
  const found = model.places.find((p) => p.key === key)
  if (!found) throw new Error(`no place ${key}`)
  return found
}

test('a full mini with work in line says why it waits, and the sentence names every machine', async () => {
  await slot('a', 'app unit', 1)
  await slot('b', 'app e2e', null, 'memory')
  await sql`INSERT INTO factory.step_placements (at, name, host, reason, why)
    VALUES (${ago(3)}, 'app e2e', 'mini', 'free', 'an apple step runs on the mini only')`
  const model = await read([host('vps')])
  expect(place(model, 'mini')).toMatchObject({
    state: 'full',
    used: 4,
    limit: 12,
    running: [{ product: 'app', step: 'unit', since: ago(2).toISOString() }],
    waiting: [{ product: 'app', step: 'e2e', since: ago(3).toISOString() }],
    waitingWhy: 'for memory',
  })
  expect(model.head.title).toBe('The mini is full, the VPS has room')
  expect(model.head.line).toBe('1 check waits for the mini, for memory.')
  expect(model.head.waits).toBe('1 check waits for the mini.')
})

test('every kind of wait has its words: an exclusive step behind another', async () => {
  await slot('a', 'app-apple', null, 'class')
  expect(place(await read(), 'mini').waitingWhy).toBe('for the Apple step ahead to end')
})

test('only live waiters are counted among those that need the mini', async () => {
  await slot('a', 'app e2e', null, 'memory')
  await sql`INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, why_kind)
    VALUES ('gone', 'app unit', ${ago(8)}, ${ago(7)}, 'memory')`
  for (const [name, at] of [
    ['app e2e', ago(3)],
    ['app unit', ago(8)],
  ] as const)
    await sql`INSERT INTO factory.step_placements (at, name, host, reason, why)
      VALUES (${at}, ${name}, 'mini', 'local', 'an apple step runs on the mini only')`
  expect(place(await read(), 'mini').waitingWhy).toBe('for memory; 1 of them needs the mini')
})

test('a machine that does not answer has since, and no figure of its load', async () => {
  const model = await read([host('vps'), host('macbook', { kind: 'runner-mode', answer: answer(ago(42)) })])
  expect(place(model, 'macbook')).toMatchObject({ state: 'off', used: null, limit: null, since: ago(42).toISOString() })
  expect(model.head.title).toBe('The mini and the VPS have room, the MacBook does not answer')
})

test('a host never heard from has no since: no time is made up', async () => {
  const model = await read([host('macbook', { kind: 'runner-mode', answer: null })])
  expect(place(model, 'macbook')).toMatchObject({ state: 'off', silent: true, since: null })
  expect(model.head.title).toBe('The mini has room, the MacBook does not answer')
})

test('a step host that offers no slot takes no work, it is not full', async () => {
  const draining = { ...answer(ago(0)), offer: { serving: true, offered: 0, why: 'draining', reasons: [] } }
  const model = await read([host('macbook', { kind: 'runner-mode', answer: draining })])
  expect(place(model, 'macbook')).toMatchObject({ state: 'off', silent: false, since: null, used: null })
  expect(model.head.title).toBe('The mini has room, the MacBook takes no work')
})

test('a step host that rests by its own limit is named as resting, with the reason once', async () => {
  const rests = 'it ran over one core for 15 minutes, so it takes no new step and stays in the free plan'
  for (const serving of [true, false]) {
    const resting = { ...answer(ago(0)), offer: { serving, offered: 0, why: 'over', rests, reasons: [] } }
    const model = await read([host('macbook', { kind: 'runner-mode', answer: resting })])
    expect(place(model, 'macbook')).toMatchObject({ state: 'off', resting: true, reason: rests, silent: false })
    expect(model.head.title).toBe('The mini has room, the MacBook is resting')
  }
})

test('a machine over its ceiling is full', async () => {
  const model = await read([], 14)
  // its load line would repeat "14 of 12 load"
  expect(place(model, 'mini')).toMatchObject({ state: 'full', used: 14, limit: 12, reason: null })
  expect(model.head.title).toBe('The mini is full')
})

test('no reading at all is unread with no hours, never zero', async () => {
  const model = await read([], null)
  const mini = place(model, 'mini')
  expect(mini).toMatchObject({ state: 'unread', used: null, minutesAtLimit: null })
  expect(mini.hours).toHaveLength(24)
  expect(mini.hours.every((h) => h.share === null)).toBe(true)
  expect(place(model, 'github-reads')).toMatchObject({ state: 'unread', used: null, minutesAtLimit: null })
  expect(place(model, 'github-jobs').minutesAtLimit).toBeNull()
})

test('a work repo is a count: no step, product or name of it leaves the server', async () => {
  await slot('a', 'secret unit', 1)
  await slot('b', 'secret e2e', null)
  const model = await read()
  expect(place(model, 'mini')).toMatchObject({ running: [], waiting: [], workRunning: 1, workWaiting: 1 })
  expect(JSON.stringify(model)).not.toContain('secret')
})

test('the hours hold the share of the limit and the minutes at it, for the mini, a step host and the reads', async () => {
  const sample = (at: Date, load: number) =>
    sql`INSERT INTO factory.host_samples (at, load, load_ceiling) VALUES (${at}, ${load}, 10)`
  await sample(ago(10), 5)
  await sample(ago(11), 15)
  await sample(ago(90), 2)
  await sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, load, cores)
    VALUES ('vps', ${ago(5)}, true, true, 8, 8)`
  await sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls)
    VALUES (${ago(5)}, ${ago(-20)}, 2500, 5000, '{}'::jsonb)`
  const model = await read([host('vps')])
  const mini = place(model, 'mini')
  expect(mini.hours.at(-1)).toEqual({ at: '2026-11-07T12:00:00.000Z', share: 1 })
  expect(mini.hours.at(-2)?.share).toBe(0.2)
  expect(mini.minutesAtLimit).toBe(1)
  expect(place(model, 'vps').hours.at(-1)?.share).toBe(0.5)
  expect(place(model, 'github-reads')).toMatchObject({ used: 2500, limit: 5000, state: 'room' })
})

test('a used-up read budget counts the time each reading stands, not the readings', async () => {
  const reading = (minutes: number) =>
    sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls)
      VALUES (${ago(minutes)}, ${ago(-20)}, 5000, 5000, '{}'::jsonb)`
  // five minutes apart, the sampling step of a factory that waits for the reset
  for (const minutes of [30, 25, 20, 15, 10, 5]) await reading(minutes)
  const model = await read()
  expect(place(model, 'github-reads').minutesAtLimit).toBe(30)
})

test('one window stored under two reset times a moment apart counts each minute once', async () => {
  const reading = (minutes: number, reset: Date) =>
    sql`INSERT INTO factory.github_budget (at, reset_at, used, limit_total, calls)
      VALUES (${ago(minutes)}, ${reset}, 5000, 5000, '{}'::jsonb)`
  for (const minutes of [20, 10]) await reading(minutes, ago(-20))
  for (const minutes of [19, 9]) await reading(minutes, new Date(ago(-20).getTime() + 1000))
  // 20 to 14 and 10 to 4 minutes ago
  expect(place(await read(), 'github-reads').minutesAtLimit).toBe(12)
})

test('GitHub jobs: finished jobs fill the hours, the running minute is not counted', async () => {
  const spans = [
    [ago(90).toISOString(), ago(60).toISOString()],
    [ago(90).toISOString(), ago(60).toISOString(), 'macos'],
  ]
  await sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at, conclusion, job_spans)
    VALUES ('app', 1, 'ci', 'push', 'abc', ${ago(90)}, ${ago(90)}, ${ago(60)}, 'success', ${JSON.stringify(spans)}::text::jsonb)`
  const model = await read()
  const linux = place(model, 'github-jobs')
  expect(linux).toMatchObject({ used: null, limit: 40, state: 'unread' })
  // 30 minutes of a Linux and a Mac job in the hour from 11:00, of the account's 40 at once
  expect(linux.hours.at(-2)?.share).toBe(0.03)
  expect(linux.peak).toBe(2)
  expect(linux.minutesAtLimit).toBe(0)
})

test('GET /v1/places answers the owner and not the read token', async () => {
  const tokens = {
    owner: 'owner-token-0123456789',
    hermes: 'hermes-token-0123456789',
    agent: 'agent-token-0123456789',
    machine: 'machine-token-0123456789',
    read: 'read-token-0123456789',
  }
  const app = createApp({
    tokens,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql, now: () => NOW },
  })
  const get = (token: string) =>
    app.handle(new Request('http://localhost/v1/places?window=7d', { headers: { authorization: `Bearer ${token}` } }))
  const model = PlacesModel.parse(await (await get(tokens.owner)).json())
  expect(model.window).toBe('7d')
  expect(model.places.find((p) => p.key === 'mini')?.hours).toHaveLength(168)
  expect((await get(tokens.read)).status).toBe(403)
})
