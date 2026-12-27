import { afterAll, beforeAll, expect, test } from 'bun:test'
import { RunwayModel, runwayHoursWords, runwayPaceOf, runwayRangeOf } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}

let db: TestCluster
let app: ReturnType<typeof createApp>
let events = 0
let issues = 0
const reasons = new Map<string, { kind: 'chain'; message: string; opensAt: null }>()

async function event(id: string, kind: string, version: number, to: string, at: Date, payload: object = {}) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
}

async function open(repo: string, filed: object = {}, state: 'queued' | 'working' = 'queued'): Promise<string> {
  const id = `issue_${++issues}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, ${state}, 1)`
  await event(id, 'filed', 1, state, new Date(NOW.getTime() - HOUR), {
    repo,
    title: id,
    kind: 'feature',
    origin: 'you',
    ...filed,
  })
  return id
}

/** An Issue shipped `ago` days back after `hours` working hours on the tier. */
async function shipped(repo: string, tier: string, hours: number, ago: number): Promise<void> {
  const id = `issue_${++issues}`
  const started = new Date(NOW.getTime() - ago * DAY)
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, ${repo}, 'closed', 'done', 3)`
  await event(id, 'filed', 1, 'queued', started, { repo, title: id, kind: 'feature', origin: 'you' })
  await event(id, 'lead_started', 2, 'working', started, { attempt: 1, seat: { tier, effort: 'high', role: 'lead' } })
  await event(id, 'shipped', 3, 'closed', new Date(started.getTime() + hours * HOUR))
}

async function behind(issue: string, blocker: string, days: number | null = null): Promise<void> {
  await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, days, created_at)
    VALUES (${issue}, ${blocker}, 'after', ${days}, ${NOW})`
  reasons.set(issue, { kind: 'chain', message: 'chain', opensAt: null })
}

const gate = (issue: string, kind: 'date' | 'owner', ref: string) =>
  db.sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES (${issue}, ${kind}, ${ref}, 'plan', ${NOW})`

const ids = { dated: '', lagged: '', asked: '', behindWork: '' }

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('fresh', '/src/fresh', 'file', '{}'::jsonb), ('idle', '/src/idle', 'file', '{}'::jsonb),
    ('other', '/src/other', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{}'::jsonb)`
  await sql`UPDATE factory.planning_projects SET project = '{"work": true}'::jsonb WHERE name = 'secret'`
  await sql`UPDATE factory.planning_projects SET plan = '{"rows": [{"key": "far", "title": "Far off", "not_before": "2027-01-15"}]}'::jsonb
    WHERE name = 'idle'`

  // app, last 7 days: three sonnet Issues of 2 h and one opus of 6 h (12 h); 10 days ago: 30 h more
  for (let i = 0; i < 3; i++) await shipped('app', 'sonnet', 2, 1)
  await shipped('app', 'opus', 6, 2)
  await shipped('app', 'sonnet', 30, 10)
  // other's longer sonnet Issues move all projects' median to 6 h; app keeps its own 2 h
  for (let i = 0; i < 3; i++) await shipped('other', 'sonnet', 10, 1)

  // app's work: one ready on opus, one ready on sonnet, one behind it on sonnet; none of the waits below is work
  const first = await open('app', { seat: { tier: 'opus', effort: 'high' } })
  const second = await open('app', { seat: { tier: 'sonnet', effort: 'high' } })
  await behind(await open('app', { seat: { tier: 'sonnet', effort: 'high' } }), second)
  ids.dated = await open('app')
  await gate(ids.dated, 'date', '2026-12-20T00:00:00Z')
  reasons.set(ids.dated, { kind: 'date' as 'chain', message: 'date', opensAt: null })
  ids.lagged = await open('app')
  await behind(ids.lagged, first, 14)
  ids.asked = await open('app')
  await gate(ids.asked, 'owner', 'which one')
  reasons.set(ids.asked, { kind: 'gate' as 'chain', message: 'gate', opensAt: null })

  // an app Issue behind a work repo's owner gate
  const hidden = await open('secret')
  await gate(hidden, 'owner', 'rotate the acme key')
  reasons.set(hidden, { kind: 'gate' as 'chain', message: 'gate', opensAt: null })
  ids.behindWork = await open('app')
  await behind(ids.behindWork, hidden)

  // fresh has no history: its Issue weighs all projects' median
  await open('fresh', { seat: { tier: 'opus', effort: 'high' } })

  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql, now: () => NOW, queueReasons: async () => reasons },
  })
})
afterAll(() => db.stop())

async function get(path: string, token = TOKENS.agent): Promise<unknown> {
  const response = await app.handle(
    new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return response.json()
}

const runway = async () => RunwayModel.parse(await get('runway'))
const project = async (name: string) => {
  const found = (await runway()).projects.find((p) => p.project === name)
  if (!found) throw new Error(`no project ${name}`)
  return found
}

test("an Issue weighs its tier's median, and a date or owner wait is no work", async () => {
  // opus 360 min, sonnet 120 min twice
  expect(await project('app')).toMatchObject({ minutes: 600, running: 0, ready: 2, blocked: 1, why: null })
  const { dated } = await runway()
  const of = (ref: string) => dated.find((l) => l.ref === ref)
  expect(of(ids.dated)).toMatchObject({ kind: 'date', date: '2026-12-20T00:00:00.000Z' })
  expect(of(ids.lagged)).toMatchObject({ kind: 'date', date: null })
  expect(of(ids.asked)).toMatchObject({ kind: 'owner' })
  expect(of('row:idle:far')).toMatchObject({ kind: 'plan_start', date: '2027-01-15T00:00:00.000Z' })
})

test('a row of a later plan adds to no runway count', async () => {
  const before = await runway()
  await db.sql`INSERT INTO factory.plans (id, project, plan, later, blob, commit, synced_at)
    VALUES ('app/next', 'app', 'next', '{}'::jsonb, 'b', 'c', ${NOW})`
  await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
    VALUES ('app', 'soon', 'next', 'docs/plan/next/soon.yaml', true, 'b', 'c',
      '{"title": "soon", "gates": [{"owner": "which one"}]}'::jsonb, ${NOW})`
  expect(await runway()).toEqual(before)
  await db.sql`DELETE FROM factory.plan_rows WHERE plan = 'next'`
  await db.sql`DELETE FROM factory.plans WHERE id = 'app/next'`
})

test('the two paces give the range and the weekday it runs dry', async () => {
  const app = await project('app')
  // 12 h in 7 days, 42 h in 14 days
  expect(app.paces.map((p) => [p.windowDays, p.minutesPerDay])).toEqual([
    [7, 102.86],
    [14, 180],
  ])
  expect(app.days).toEqual({ low: 3.33, high: 5.83 })
  expect(app.paces.map((p) => p.weekday)).toEqual(['Saturday', 'Wednesday'])
  expect(app.shipped).toHaveLength(14)
  expect(app.shipped.reduce((sum, day) => sum + day.count, 0)).toBe(5)
})

test('nothing queued reads 0 with a reason; queued work and no lead gives no days', async () => {
  expect(await project('idle')).toMatchObject({ minutes: 0, days: { low: 0, high: 0 }, why: 'nothing queued' })
  // fresh's opus Issue weighs the one opus Issue of all projects
  expect(await project('fresh')).toMatchObject({ minutes: 360, days: null, why: 'no lead worked in the last 14 days' })
  expect((await runway()).all).toMatchObject({ minutes: 960, ready: 3, blocked: 1 })
})

test('what shipped in all counts a work repo, as the headline does; its rows stay off', async () => {
  const before = await runway()
  await shipped('secret', 'sonnet', 1, 0.5)
  const after = await runway()
  expect(after.shipped24h).toBe(before.shipped24h + 1)
  const sum = (model: typeof after) => model.all.shipped.reduce((total, day) => total + day.count, 0)
  expect(sum(after)).toBe(sum(before) + 1)
  expect(after.projects.map((p) => p.project)).not.toContain('secret')
})

test("the read token gets no work repo's words", async () => {
  const why = async (token?: string) => {
    const { dated } = RunwayModel.parse(await get('runway', token))
    return dated.find((l) => l.ref === ids.behindWork)?.why
  }
  expect(await why()).toContain('rotate the acme key')
  expect(await why(TOKENS.read)).toStartWith('owner gate')
  expect(await why(TOKENS.read)).not.toContain('acme')
})

test('a day wait lifts no floor of the horizon', async () => {
  const { horizon } = (await get('pulse')) as { horizon: { all: { criticalPathDays: number } } }
  expect(horizon.all.criticalPathDays).toBeLessThan(1)
})

test('the figure says whole hours at the slower pace, in days from 72', async () => {
  expect((await project('app')).hours).toBe(140)
  expect((await project('idle')).hours).toBe(0)
  expect((await project('fresh')).hours).toBeNull()
  expect([0, 1, 2, 71, 72].map(runwayHoursWords)).toEqual(['under 1 h', '1 h', '2 h', '71 h', '3 days'])
})

test('his own pause is a switch, and what his items hold counts each item once', async () => {
  const paused = await open('app')
  await db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'paused' WHERE id = ${paused}`
  const held = await open('app')
  await behind(held, paused)
  const second = await open('app')
  await behind(second, ids.asked)

  const { dated, behindYou } = await runway()
  const of = (ref: string) => dated.find((l) => l.ref === ref)
  expect(of(paused)).toMatchObject({ kind: 'switch', by: paused })
  expect(of(held)).toMatchObject({ kind: 'switch', by: paused })
  expect(of(second)).toMatchObject({ kind: 'owner', by: ids.asked })
  // the asked Issue and the one behind it are one item, the work repo's gate the other
  expect(behindYou).toEqual({ issues: 3, items: 2 })
})

test('the headline names a product with a plan and nothing queued, never a drained one', async () => {
  const headline = async () => ((await get('pulse')) as { headline: { line: string } }).headline.line
  expect(await headline()).toContain('3 Issues held behind your 2 items')
  expect(await headline()).toContain('nothing queued for idle')
  await db.sql`INSERT INTO factory.capacity_queue_states (project, state, prio, set_at, set_by, reason)
    VALUES ('idle', 'drain', 0, ${NOW}, 'owner', 'parked')`
  expect(await headline()).not.toContain('nothing queued')
})

test('a pace that delivered nothing leaves the range open', () => {
  const paces = [0, 120].map((deliveredMinutes) =>
    runwayPaceOf({ now: NOW, minutes: 120, deliveredMinutes, windowDays: 1 }),
  )
  expect(runwayRangeOf(paces)).toEqual({ low: 1, high: null })
})

test('an Issue in the watch has shipped: it is no queued work and runs no lead', async () => {
  const watched = await open('idle', {}, 'working')
  await db.sql`UPDATE factory.issues SET state = 'watching' WHERE id = ${watched}`
  await event(watched, 'shipped', 2, 'watching', NOW)
  expect(await project('idle')).toMatchObject({ running: 0, ready: 0, blocked: 0, why: 'nothing queued' })
})
