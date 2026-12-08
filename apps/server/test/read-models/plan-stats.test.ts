import { afterAll, beforeAll, expect, test } from 'bun:test'
import { PlanStatsModel, type PlanStatsRows } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/api/app.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3_600_000
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const PRODUCTS = join(tmpdir(), `plan-stats-products-${process.pid}.json`)

let db: TestCluster
let app: ReturnType<typeof createApp>
let events = 0
let issues = 0
const reasons = new Map<string, { kind: 'chain'; message: string; opensAt: null }>()
const shipped: string[] = []

const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR)

async function event(id: string, kind: string, version: number, to: string, at: Date, payload: object = {}) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
}

/** An Issue of a plan, filed 10 hours ago. */
async function issue(project: string, plan: string, state: 'queued' | 'working' | 'closed', outcome?: string) {
  const id = `issue_${++issues}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version, plan)
    VALUES (${id}, ${project}, ${state}, ${outcome ?? null}, 2, ${plan})`
  await event(id, 'filed', 1, 'queued', ago(10), { repo: project, title: id, kind: 'feature', origin: 'you' })
  if (state === 'closed') await event(id, outcome === 'done' ? 'shipped' : 'cancelled', 2, 'closed', ago(6))
  return id
}

/** A row the factory filed, as `planning_filed_rows` keeps it whatever its file says later. */
async function filed(plan: string, state: 'queued' | 'working' | 'closed', outcome?: string) {
  const project = plan.slice(0, plan.indexOf('/'))
  const id = await issue(project, plan, state, outcome)
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
    VALUES (${project}, ${`row-${id}`}, ${id}, ${ago(10)}, ${plan})`
  if (outcome === 'done') shipped.push(id)
  return id
}

function wait(id: string, kind: 'chain' | 'gate') {
  reasons.set(id, { kind: kind as 'chain', message: kind, opensAt: null })
}

const link = (id: string, blocker: string, kind: 'after' | 'follows') =>
  db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES (${id}, ${blocker}, ${kind}, ${NOW})`

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await Bun.write(PRODUCTS, JSON.stringify({ products: [{ name: 'suite', repos: ['app', 'side'] }] }))
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('side', '/src/side', 'file', '{}'::jsonb)`
  await sql`INSERT INTO factory.plans (id, project, plan, appetite, blob, commit, synced_at)
    VALUES ('app/alpha', 'app', 'alpha', '{"usd": 50, "days": 7}'::jsonb, 'b', 'c', ${NOW})`

  // app/alpha, 20 rows: 6 shipped, 2 dropped, 2 cancelled, 3 running, 2 behind running work, 1 owner gate, 2 held,
  // 1 ready, 1 not filed
  for (let i = 0; i < 6; i++) await filed('app/alpha', 'closed', 'done')
  for (let i = 0; i < 2; i++) await filed('app/alpha', 'closed', 'dropped')
  for (let i = 0; i < 2; i++) await filed('app/alpha', 'closed', 'cancelled')
  const running = await filed('app/alpha', 'working')
  await filed('app/alpha', 'working')
  await filed('app/alpha', 'working')
  for (let i = 0; i < 2; i++) {
    const behind = await filed('app/alpha', 'queued')
    await link(behind, running, 'after')
    wait(behind, 'chain')
  }
  const asked = await filed('app/alpha', 'queued')
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES (${asked}, 'owner', 'which', 'plan', ${NOW})`
  wait(asked, 'gate')
  // two that wait on each other: nothing in the graph moves them
  const [one, other] = [await filed('app/alpha', 'queued'), await filed('app/alpha', 'queued')]
  await link(one, other, 'after')
  await link(other, one, 'after')
  wait(one, 'chain')
  wait(other, 'chain')
  await filed('app/alpha', 'queued')
  await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
    VALUES ('app', 'unfiled', 'alpha', 'docs/plan/alpha/unfiled.yaml', true, 'b', 'c', '{"title": "later"}'::jsonb, ${NOW})`

  // two follow-ups of shipped rows, which joined the plan and are no rows; an after edge is none
  const [first, second] = shipped
  if (!first || !second) throw new Error('no shipped rows')
  await link(await issue('app', 'app/alpha', 'closed', 'done'), first, 'follows')
  await link(await issue('app', 'app/alpha', 'closed', 'done'), second, 'follows')
  await link(await issue('app', 'app/alpha', 'closed', 'done'), first, 'after')

  // side/plan.yaml: the legacy file holds one unfiled row; the done one was pruned from it and is still counted
  await filed('side/plan.yaml', 'closed', 'done')
  await sql`UPDATE factory.planning_projects SET plan = '{"rows": [{"key": "later"}]}'::jsonb WHERE name = 'side'`

  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql, now: () => NOW, queueReasons: async () => reasons, productsFile: PRODUCTS },
  })
})
afterAll(async () => {
  await Bun.file(PRODUCTS).delete()
  await db.stop()
})

const call = (path: string) =>
  app.handle(new Request(`http://localhost/v1/plans/${path}`, { headers: { authorization: `Bearer ${TOKENS.agent}` } }))

const stats = async (name: string, query = '') => {
  const response = await call(`${encodeURIComponent(name)}/stats${query}`)
  expect(response.status).toBe(200)
  return PlanStatsModel.parse(await response.json())
}

const sumOf = ({ planned, filed: ready, running, blocked, held, shipped: done, dropped, cancelled }: PlanStatsRows) =>
  [planned, ready, running, ...Object.values(blocked), held, done, dropped, cancelled].reduce((sum, n) => sum + n, 0)

test('each of 20 rows is in one class, and the classes sum to 20', async () => {
  const found = await stats('app/alpha')
  expect(found.rows).toEqual({
    total: 20,
    planned: 1,
    filed: 1,
    running: 3,
    blocked: { work: 2, gate: 0, owner: 1, stranded: 0 },
    held: 2,
    shipped: 6,
    dropped: 2,
    cancelled: 2,
  })
  expect(sumOf(found.rows)).toBe(20)
  expect(found.medianFiledToClosedHours).toBe(4)
  expect(found.appetite?.usd).toBe(50)
})

test('a row done and pruned from the legacy file is still counted', async () => {
  expect((await stats('side/plan.yaml')).rows).toMatchObject({ total: 2, planned: 1, shipped: 1 })
})

test('follow-ups per shipped row counts follows edges', async () => {
  expect((await stats('app/alpha')).followUpsByEdge).toEqual({ followUps: 2, shippedRows: 6, perShippedRow: 0.33 })
})

test("a product's stats are the sum of its plans'", async () => {
  const [product, alpha, side] = await Promise.all([stats('suite'), stats('app/alpha'), stats('side/plan.yaml')])
  expect(product.plans).toEqual(['app/alpha', 'side/plan.yaml'])
  expect(product.rows.total).toBe(alpha.rows.total + side.rows.total)
  expect(product.rows.shipped).toBe(alpha.rows.shipped + side.rows.shipped)
  expect(sumOf(product.rows)).toBe(product.rows.total)
  expect(product.followUpsByEdge.shippedRows).toBe(alpha.followUpsByEdge.shippedRows + side.followUpsByEdge.shippedRows)
})

test('--days narrows the figures, never the rows, and a name that is neither is a 404', async () => {
  const later = await stats('app/alpha', '?days=1')
  expect(later.rows.total).toBe(20)
  expect(later.days).toBe(1)
  expect((await call('nothing/stats')).status).toBe(404)
  expect((await call(`${encodeURIComponent('app/nothing')}/stats`)).status).toBe(404)
})
