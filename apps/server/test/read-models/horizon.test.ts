import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { HorizonModel, PlanListModel, PulseModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { type PathNode, pathDaysOf, productOfPlan } from '../../src/read/horizon.ts'
import { productsOf } from '../../src/read/products.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3_600_000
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

async function event(id: string, kind: string, version: number, to: string, at: Date, payload: object = {}) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
}

async function open(repo: string, plan: string, state: 'queued' | 'working' = 'queued'): Promise<string> {
  const id = `issue_${++issues}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, plan) VALUES (${id}, ${repo}, ${state}, 1, ${plan})`
  await event(id, 'filed', 1, state, new Date(NOW.getTime() - HOUR), {
    repo,
    title: id,
    kind: 'feature',
    origin: 'you',
  })
  return id
}

/** An Issue shipped yesterday after three working hours on the lead row. */
async function shippedOne(repo: string): Promise<void> {
  const id = `issue_${++issues}`
  const started = new Date(NOW.getTime() - 24 * HOUR)
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, ${repo}, 'closed', 'done', 3)`
  await event(id, 'filed', 1, 'queued', started, { repo, title: id, kind: 'feature', origin: 'you' })
  await event(id, 'lead_started', 2, 'working', started, { attempt: 1, seat: { tier: 'sonnet', role: 'lead' } })
  await event(id, 'shipped', 3, 'closed', new Date(started.getTime() + 3 * HOUR))
}

const after = (issue: string, blocker: string) =>
  db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES (${issue}, ${blocker}, 'after', ${NOW})`

const reasons = new Map<string, { kind: 'chain'; message: string; opensAt: null }>()
async function behind(issue: string, blocker: string): Promise<void> {
  await after(issue, blocker)
  reasons.set(issue, { kind: 'chain', message: 'chain', opensAt: null })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('long', '/src/long', 'file', '{}'::jsonb), ('bare', '/src/bare', 'file', '{}'::jsonb),
    ('adopt', '/src/adopt', 'file', '{}'::jsonb), ('dated', '/src/dated', 'file', '{}'::jsonb),
    ('stubbed', '/src/stubbed', 'file', '{}'::jsonb)`
  for (const [plan, appetite] of [
    ['alpha', '{"usd": 100, "days": 7}'],
    ['beta', null],
  ] as const)
    await sql`INSERT INTO factory.plans (id, project, plan, appetite, blob, commit, synced_at)
      VALUES (${`app/${plan}`}, 'app', ${plan}, ${appetite}::text::jsonb, 'b', 'c', ${NOW})`
  await sql`INSERT INTO factory.plan_events (plan_id, kind, above, actor, at) VALUES
    ('app/alpha', 'ranked', NULL, 'owner', ${NOW}), ('app/beta', 'ranked', 'app/alpha', 'owner', ${NOW})`

  // app ships 2 a day. alpha: two ready, one running with one behind it, one behind an owner gate. beta: one ready.
  for (let i = 0; i < 14; i++) await shippedOne('app')
  await open('app', 'app/alpha')
  await open('app', 'app/alpha')
  const running = await open('app', 'app/alpha', 'working')
  await behind(await open('app', 'app/alpha'), running)
  const asked = await open('app', 'app/alpha')
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES (${asked}, 'owner', 'which one', 'plan', ${NOW})`
  reasons.set(asked, { kind: 'gate' as 'chain', message: 'gate', opensAt: null })
  await open('app', 'app/beta')

  // a plan file row adopts an Issue filed by hand, another waits to be filed: both make bare's neighbour planned
  const adopted = `issue_${++issues}`
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${adopted}, 'adopt', 'queued', 1)`
  await event(adopted, 'filed', 1, 'queued', NOW, { repo: 'adopt', title: adopted, kind: 'feature', origin: 'you' })
  await sql`UPDATE factory.planning_projects SET plan = ${JSON.stringify({ rows: [{ key: 'by-hand', issue: Number(adopted.slice(6)) }] })}::text::jsonb WHERE name = 'adopt'`
  await sql`UPDATE factory.planning_projects SET plan = '{"rows": [{"key": "later"}]}'::jsonb WHERE name = 'dated'`

  // a plan folder's done stub adopts an Issue still open, and a chained Issue waits for a date ten days out
  const stub = `issue_${++issues}`
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${stub}, 'stubbed', 'queued', 1)`
  await event(stub, 'filed', 1, 'queued', NOW, { repo: 'stubbed', title: stub, kind: 'feature', origin: 'you' })
  await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
    VALUES ('stubbed', 'by-hand', 'gamma', 'docs/plan/gamma/done/by-hand.yaml', false, 'b', 'c',
      ${JSON.stringify({ issue: Number(stub.slice(6)) })}::text::jsonb, ${NOW})`
  const first = await open('stubbed', 'stubbed/gamma')
  const later = await open('stubbed', 'stubbed/gamma')
  await behind(later, first)
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
    VALUES (${later}, 'date', '2026-12-16T12:00:00Z', 'plan', ${NOW})`

  // long ships 10 a day and holds one chain of eleven, from its plan file
  for (let i = 0; i < 70; i++) await shippedOne('long')
  let last: string | null = null
  for (let i = 0; i < 11; i++) {
    const id = await open('long', 'long/plan.yaml')
    if (last) await behind(id, last)
    last = id
  }

  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql, now: () => NOW, queueReasons: async () => reasons },
  })
})
afterAll(() => db.stop())

const get = async (path: string): Promise<unknown> => {
  const response = await app.handle(
    new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${TOKENS.agent}` } }),
  )
  expect(response.status).toBe(200)
  return response.json()
}

describe('the horizon', () => {
  const product = async (name: string) => {
    const found = HorizonModel.parse(await get('horizon')).products.find((p) => p.product === name)
    if (!found) throw new Error(`no product ${name}`)
    return found
  }

  test('is the ready and work-blocked Issues over the 7-day shipped rate, in days', async () => {
    // 3 ready and 1 behind running work; the running one and the owner's are no supply; 14 shipped in 7 days
    expect(await product('app')).toMatchObject({
      ready: 3,
      workBlocked: 1,
      supply: 4,
      shipped7d: 14,
      days: 2,
      why: null,
    })
  })

  test('a chain of eleven floors it at its critical path', async () => {
    // eleven Issues at three working hours each are 1.375 days; the supply alone would be 1.1
    expect(await product('long')).toMatchObject({ supply: 11, shipped7d: 70, criticalPathDays: 1.38, days: 1.38 })
  })

  test('a product with no plan reads 0 and says why', async () => {
    expect(await product('bare')).toMatchObject({ supply: 0, days: 0, why: 'no plan' })
  })

  test('a later plan adds to no count of the horizon', async () => {
    await db.sql`INSERT INTO factory.plans (id, project, plan, later, blob, commit, synced_at)
      VALUES ('bare/next', 'bare', 'next', '{}'::jsonb, 'b', 'c', ${NOW})`
    expect(await product('bare')).toMatchObject({ supply: 0, why: 'no plan' })
    const { plans } = PlanListModel.parse(await get('plans'))
    expect(plans.find((p) => p.plan === 'bare/next')).toMatchObject({ status: 'later', rank: null, supply: 0 })
    await db.sql`DELETE FROM factory.plans WHERE id = 'bare/next'`
  })

  test("a plan file's adopted Issue is supply, and its unfiled row is still a plan", async () => {
    expect(await product('adopt')).toMatchObject({ ready: 1, supply: 1 })
    expect(await product('dated')).toMatchObject({ supply: 0, why: 'no ready or work-blocked Issue' })
  })

  test("a folder stub's open Issue is supply, and a date gated one is not", async () => {
    // the stub's Issue and the first are ready; the dated one is no supply, and 2 over one a week are 14 days
    const found = await product('stubbed')
    expect(found.supply).toBe(2)
    expect(found.days).toBeGreaterThan(10)
  })

  test('plan list is the slate in rank order with its waits and appetite', async () => {
    const { plans } = PlanListModel.parse(await get('plans'))
    expect(plans.map((p) => [p.plan, p.rank])).toEqual([
      ['app/beta', 1],
      ['app/alpha', 2],
      ['adopt/plan.yaml', null],
      ['dated/plan.yaml', null],
      ['long/plan.yaml', null],
      ['stubbed/gamma', null],
    ])
    expect(plans[1]).toMatchObject({
      ready: 2,
      days: 1.5,
      blocked: { work: 1, gate: 0, owner: 1, stranded: 0 },
      held: 0,
      appetite: { usd: 100 },
    })
    expect(PlanListModel.parse(await get('plans?product=long')).plans).toHaveLength(1)
  })

  test("the pulse horizon is the sum of plan list's", async () => {
    const { horizon } = PulseModel.parse(await get('pulse'))
    const { plans } = PlanListModel.parse(await get('plans'))
    expect(horizon.all.supply).toBe(plans.reduce((sum, p) => sum + p.supply, 0))
    const app = plans.filter((p) => p.product === 'app')
    expect(horizon.products.find((p) => p.product === 'app')?.days).toBe(app.reduce((sum, p) => sum + p.days, 0))
  })
})

test('a date wait counts at its date, and a cycle ends', () => {
  const node = (days: number, notBefore: number, blockers: string[]) => ({ days, notBefore, blockers })
  const finish = pathDaysOf(
    new Map([
      ['a', node(1, 0, [])],
      ['b', node(1, 5, ['a'])],
      ['c', node(1, 0, ['b'])],
      ['x', node(1, 0, ['y'])],
      ['y', node(1, 0, ['x'])],
    ]),
  )
  expect(finish('c')).toBe(7)
  expect(finish('x')).toBe(2)
  // a day wait on an open blocker follows its end
  const waited = pathDaysOf(
    new Map<string, PathNode>([
      ['a', node(1, 0, [])],
      ['b', { ...node(1, 0, ['a']), lags: new Map([['a', 14]]) }],
    ]),
  )
  expect(waited('b')).toBe(16)
})

test('a plan is the product of the first open project it builds, else of the project that hosts it', () => {
  const open = [
    { name: 'host', repo: '/src/host', work: false },
    { name: 'basalt-ui', repo: '/src/basalt-ui', work: false },
    { name: 'basalt-server', repo: '/src/basalt-server', work: false },
  ]
  const projects = [...open, { name: 'employer-app', repo: '/work/employer-app', work: true }]
  const read = {
    open,
    products: productsOf(
      { products: [{ name: 'basalt', repos: ['basalt-ui', 'basalt-server'] }] },
      { order: [], of: () => 'Other' },
      projects,
    ),
    plans: [
      { id: 'host/umbrella', appetite: null, about: ['employer-app', 'basalt-server'] },
      { id: 'host/work', appetite: null, about: ['employer-app'] },
      { id: 'host/bare', appetite: null, about: null },
    ],
  }
  // basalt-server is the first about entry that names an open project: a work repo is skipped
  expect(productOfPlan(read, 'host/umbrella')).toBe('basalt')
  // about naming only a work repo, no about, and a plan with no stored row (a plan file) fall back to the hosting project
  expect(productOfPlan(read, 'host/work')).toBe('host')
  expect(productOfPlan(read, 'host/bare')).toBe('host')
  expect(productOfPlan(read, 'host/plan.yaml')).toBe('host')
})
