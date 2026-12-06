import { afterAll, beforeAll, expect, test } from 'bun:test'
import { emptyUpkeep, RoadmapModel, type ShipSplitModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import type { ProjectGroups } from '../../src/read/project-groups.ts'
import { productsOf } from '../../src/read/products.ts'
import {
  type RoadmapFacts,
  type RoadmapIssue,
  type RoadmapPlan,
  type RoadmapPlanRow,
  roadmapOf,
} from '../../src/read/roadmap.ts'

/** `roadmapOf` on a fixture shaped like 6 December 2026: every product's strip sums to its rows, each row once. */
const NOW = new Date('2026-12-06T12:00:00Z')
const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']

const projects = [
  { name: 'software-factory', repo: '/src/software-factory', work: false },
  { name: 'argo', repo: '/src/argo', work: false },
  { name: 'basalt-ui', repo: '/src/basalt-ui', work: false },
  { name: 'basalt-server', repo: '/src/basalt-server', work: false },
  { name: 'basalt-config', repo: '/src/basalt-config', work: false },
  { name: 'dotfiles', repo: '/src/dotfiles', work: false },
  { name: 'vps', repo: '/src/vps', work: false },
  { name: 'employer-app', repo: '/work/employer-app', work: true },
]

const GROUP_OF: Record<string, string> = {
  'software-factory': 'Infra',
  dotfiles: 'Infra',
  vps: 'Infra',
  argo: 'Apps',
  'basalt-ui': 'Tooling',
  'basalt-server': 'Tooling',
  'basalt-config': 'Tooling',
  'employer-app': 'Work',
}
const groups: ProjectGroups = {
  order: ['Infra', 'Tooling', 'Apps', 'Work', 'Other'],
  of: ({ name }) => GROUP_OF[name] ?? 'Other',
}
const products = productsOf(
  { products: [{ name: 'basalt', repos: ['basalt-ui', 'basalt-server', 'basalt-config'] }] },
  groups,
  projects,
)

const row = (key: string, state: RoadmapPlanRow['state'], extra: Partial<RoadmapPlanRow> = {}): RoadmapPlanRow => ({
  key,
  state,
  issue: null,
  reason: null,
  outcome: null,
  target: null,
  ...extra,
})
const done = (key: string, outcome = 'done') => row(key, 'done', { issue: `issue_${key}`, outcome })
const open = (key: string) => row(key, 'open', { issue: `issue_${key}` })

/** Eighteen rows of the factory's own plan: a Decision holds two of them, a drain one, a stopped row none. */
const factoryPlan: RoadmapPlan = {
  project: 'software-factory',
  pruned: 41,
  rows: [
    ...['d1', 'd2', 'd3'].map((key) => done(key)),
    done('d4', 'healed'),
    done('d5', 'shipped_elsewhere'),
    done('s1', 'dropped'),
    open('run1'),
    open('run2'),
    open('dec1'),
    open('dec2'),
    open('timer'),
    open('ready'),
    open('drain'),
    row('w1', 'waiting', { reason: 'after run1' }),
    row('w2', 'waiting', { reason: 'after run2' }),
    row('w3', 'waiting', { reason: 'not before 2026-12-20' }),
    row('held', 'waiting', { reason: 'held: x (issue_1 closed dropped); after_needs shipped' }),
    row('f1', 'filable'),
  ],
}

const issues = new Map<string, RoadmapIssue>([
  ['issue_run1', { state: 'working' }],
  ['issue_run2', { state: 'watching' }],
  ['issue_dec1', { state: 'waiting', waitReason: 'decision' }],
  ['issue_dec2', { state: 'waiting', waitReason: 'decision' }],
  ['issue_timer', { state: 'waiting', waitReason: 'timer' }],
  ['issue_ready', { state: 'queued', queueKind: null }],
  ['issue_drain', { state: 'queued', queueKind: 'drain' }],
  ['issue_a1', { state: 'queued', queueKind: null }],
  ['issue_a2', { state: 'queued', queueKind: 'window' }],
  ['issue_b1', { state: 'working' }],
  ['issue_e1', { state: 'working' }],
])

const plans: RoadmapPlan[] = [
  factoryPlan,
  // argo: two rows, both ready, five planned ships a day
  { project: 'argo', pruned: 3, rows: [open('a1'), open('a2')] },
  // basalt: one product, plans in two of its three repos, a row filed in the third
  {
    project: 'basalt-ui',
    pruned: 0,
    rows: [done('u1'), open('b1'), row('u3', 'waiting', { reason: 'after b1', target: 'basalt-config' })],
  },
  { project: 'basalt-server', pruned: 0, rows: [done('v1')] },
  // dotfiles: a plan that was worked off and pruned, 522 rows
  { project: 'dotfiles', pruned: 522, rows: [] },
  // a work repo's plan and its ships never show
  { project: 'employer-app', pruned: 9, rows: [open('e1'), row('e2', 'waiting', { reason: 'after e1' })] },
]

/** The split of a 7 times 24 hours window: 8 UTC days, the oldest partial, each project with a ship in it that the roadmap leaves out. */
const PARTIAL_DAY = '2026-11-29'
function splitOf(ships: Record<string, { planned: number; upkeep: number }>): ShipSplitModel {
  return {
    from: '2026-11-29T12:00:00.000Z',
    to: NOW.toISOString(),
    days: [PARTIAL_DAY, ...DAYS],
    projects: projects.map((p) => {
      const ship = ships[p.name] ?? { planned: 0, upkeep: 0 }
      const days = DAYS.map((day, i) => ({
        day,
        planned: i === 6 ? ship.planned - Math.floor(ship.planned / 7) * 6 : Math.floor(ship.planned / 7),
        upkeep: {
          ...emptyUpkeep(),
          other: i === 6 ? ship.upkeep - Math.floor(ship.upkeep / 7) * 6 : Math.floor(ship.upkeep / 7),
        },
      }))
      const partial = { day: PARTIAL_DAY, planned: 1, upkeep: { ...emptyUpkeep(), other: 1 } }
      return {
        project: p.name,
        planned: ship.planned + 1,
        upkeep: { ...emptyUpkeep(), other: ship.upkeep + 1 },
        days: [partial, ...days],
      }
    }),
  }
}

const facts = (extra: Partial<RoadmapFacts> = {}): RoadmapFacts => ({
  now: NOW,
  projects,
  plans,
  issues,
  products,
  groups,
  split: splitOf({
    'software-factory': { planned: 14, upkeep: 6 },
    argo: { planned: 35, upkeep: 5 },
    'basalt-ui': { planned: 4, upkeep: 2 },
    'basalt-server': { planned: 1, upkeep: 0 },
    dotfiles: { planned: 0, upkeep: 3 },
    vps: { planned: 0, upkeep: 2 },
    'employer-app': { planned: 8, upkeep: 8 },
  }),
  drain: { all: false, projects: new Set(['basalt-server']) },
  ...extra,
})

const model = roadmapOf(facts())
const drawn = model.groups.flatMap((g) => g.products)
const product = (name: string) => {
  const found = drawn.find((p) => p.name === name)
  if (!found) throw new Error(`no product ${name}`)
  return found
}
const sum = (strip: Record<string, number>) => Object.values(strip).reduce((a, b) => a + b, 0)

test("every product's strip sums to its open rows plus its done rows, no row twice", () => {
  const strip = product('software-factory').plan.strip
  expect(strip).toEqual({ done: 5, inWork: 2, ready: 2, waitingFactory: 4, onYou: 2, held: 2 })
  // eighteen rows, one stopped (dropped): it holds nothing and is in no class
  expect(sum(strip)).toBe(17)
  expect(product('software-factory').plan).toMatchObject({ done: 46, total: 58, label: '46/58' })
  for (const p of drawn) expect(p.plan.total).toBe(sum(p.plan.strip) + (p.plan.done - p.plan.strip.done))
})

test('a Decision puts the rows of its Issues on you, a drain holds, a timer is the clock', () => {
  const strip = product('software-factory').plan.strip
  expect(strip.onYou).toBe(2)
  expect(strip.held).toBe(2)
  // supply: running, ready and the factory's or clock's waits; the rows behind a person are none
  expect(product('software-factory').horizon.supplyRows).toBe(2 + 2 + 4)
})

test("argo's horizon reads 0.4 days: two rows at five planned ships a day", () => {
  const argo = product('argo')
  expect(argo.horizon).toEqual({ days: 0.4, supplyRows: 2, plannedPerDay: 5, offScale: false })
  expect(argo.health).toBe('runsDry')
  expect(argo.plan.label).toBe('3/5')
  expect(argo.week).toHaveLength(7)
  // the partial eighth day is in neither the bars nor the totals
  expect(argo.week.map((day) => day.day)).toEqual(DAYS)
  expect(argo.week.reduce((sum, day) => sum + day.planned + day.upkeep, 0)).toBe(argo.shipped7d)
  expect(argo.week.reduce((sum, day) => sum + day.planned, 0)).toBe(35)
  expect(argo.shipped7d).toBe(40)
  expect(argo.planned7d).toBe(35)
  expect(argo.plannedShare).toBe(0.88)
})

test('basalt is one product of three repos, its plans and the repo a row files in together', () => {
  expect(drawn.filter((p) => p.name.startsWith('basalt'))).toHaveLength(1)
  const basalt = product('basalt')
  expect(basalt.repos).toEqual(['basalt-ui', 'basalt-server', 'basalt-config'])
  expect(basalt.homeProjects).toEqual(['basalt-ui'])
  expect(basalt.plan.strip).toEqual({ done: 2, inWork: 1, ready: 0, waitingFactory: 1, onYou: 0, held: 0 })
  expect(basalt.shipped7d).toBe(7)
  // a drain on one of its repos pauses the product
  expect(basalt.health).toBe('pausedByOwner')
})

test('the whole queue drained pauses every product with an open row', () => {
  const all = roadmapOf(facts({ drain: { all: true, projects: new Set() } }))
  const healths = all.groups.flatMap((g) => g.products.map((p) => p.health))
  expect(healths.length).toBeGreaterThan(0)
  expect(new Set(healths)).toEqual(new Set(['pausedByOwner']))
})

test('a product with no open row is folded per group, with its ships', () => {
  const infra = model.groups.find((g) => g.group === 'Infra')
  expect(infra?.products.map((p) => p.name)).toEqual(['software-factory'])
  // dotfiles: 522 pruned rows, none open; vps never had a plan
  expect(infra?.folded).toEqual({ count: 2, names: ['dotfiles', 'vps'], shipped7d: 5, planned7d: 0, plannedShare: 0 })
  const all = model.groups.flatMap((g) => g.folded?.count ?? 0).reduce((a, b) => a + b, 0)
  expect(all + drawn.length).toBe(5)
  expect(model.groups.map((g) => g.group)).toEqual(['Infra', 'Tooling', 'Apps'])
})

test('a plan that was worked off is noPlan, never planned is upkeep', () => {
  const one = roadmapOf(facts({ plans: [{ project: 'dotfiles', pruned: 522, rows: [] }] }))
  expect(one.groups.flatMap((g) => g.products)).toEqual([])
  expect(one.fleet).toEqual({ supplyRows: 0, plannedPerDay: 0, days: null })
})

test('the fleet adds the products with an open row', () => {
  const supply = drawn.reduce((a, p) => a + p.horizon.supplyRows, 0)
  expect(model.fleet.supplyRows).toBe(supply)
  expect(model.fleet.plannedPerDay).toBeCloseTo((14 + 35 + 5) / 7, 1)
  expect(model.fleet.days).toBe(Math.round((supply / Math.max((14 + 35 + 5) / 7, 1)) * 10) / 10)
  expect(model.target).toEqual({ home: 2, away: 3, scaleDays: 5 })
})

test('the products of a group come with the most open rows first', () => {
  const tooling = model.groups.find((g) => g.group === 'Tooling')
  expect(tooling?.products.map((p) => p.name)).toEqual(['basalt'])
  const extra = roadmapOf(facts({ plans: [...plans, { project: 'vps', pruned: 0, rows: [open('x1')] }] }))
  const infra = extra.groups.find((g) => g.group === 'Infra')
  expect(infra?.products.map((p) => p.name)).toEqual(['software-factory', 'vps'])
})

test('a work repo is on the answer nowhere: no product, no repo, no ship, no group', () => {
  const text = JSON.stringify(model)
  expect(text).not.toContain('employer-app')
  expect(text).not.toContain('"group":"Work"')
  // its Issues are not counted: the factory's fleet equals the three products' sum
  expect(model.groups.flatMap((g) => g.products.map((p) => p.name)).sort()).toEqual([
    'argo',
    'basalt',
    'software-factory',
  ])
})

test('a row whose target is a work repo names it nowhere', () => {
  const leaky: RoadmapPlan = {
    project: 'argo',
    pruned: 0,
    rows: [row('t1', 'waiting', { reason: 'after x', target: 'employer-app' })],
  }
  const text = JSON.stringify(roadmapOf(facts({ plans: [leaky] })))
  expect(text).not.toContain('employer-app')
})

/** The route behind the real auth plugin, over a database: the same answer for the owner, the agent and the read token. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const base = { tokens: TOKENS, health: { read: () => Promise.reject(new Error('unused')) }, log: () => {} }
const get = (target: ReturnType<typeof createApp>, token?: string) =>
  target.handle(
    new Request('http://localhost/v1/roadmap', { headers: token ? { authorization: `Bearer ${token}` } : {} }),
  )

let db: TestCluster
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan) VALUES
    ('shop', '/src/shop', 'file', '{}'::jsonb, '{"version":1,"rows":[]}'::jsonb),
    ('work-app', '/src/work-app', 'defaults', '{}'::jsonb, '{"version":1,"rows":[]}'::jsonb)`
  for (const [n, id, repo, state, wait] of [
    [1, 'issue_1', 'shop', 'working', null],
    [2, 'issue_2', 'work-app', 'working', null],
  ] as const) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, ${repo}, ${state}, ${wait}, 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_${n}`}, ${id}, ${`key_${n}`}, 'filed', ${JSON.stringify({ repo, title: id, kind: 'feature', origin: 'factory' })}::text::jsonb,
        'factory', now(), 'applied', 1, 'working')`
  }
  await db.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('shop', 'drain', now())`
  const rows = (project: string): RoadmapPlan => ({
    project,
    pruned: 1,
    rows: [
      row('r1', 'open', { issue: project === 'shop' ? 'issue_1' : 'issue_2' }),
      row('r2', 'waiting', { reason: 'after r1' }),
    ],
  })
  app = createApp({ ...base, roadmap: { sql: db.sql, plans: async () => [rows('shop'), rows('work-app')] } })
})
afterAll(() => db.stop())

test('the route answers the owner, the agent and the read token alike, and a work repo is on none of them', async () => {
  expect((await get(app)).status).toBe(401)
  expect((await get(app, TOKENS.machine)).status).toBe(403)
  const models: RoadmapModel[] = []
  for (const token of [TOKENS.owner, TOKENS.agent, TOKENS.read]) {
    const response = await get(app, token)
    expect(response.status).toBe(200)
    models.push(RoadmapModel.parse(await response.json()))
  }
  const [owner] = models
  for (const other of models) expect(other.groups).toEqual(owner?.groups ?? [])
  const shop = owner?.groups.flatMap((g) => g.products).find((p) => p.name === 'shop')
  expect(shop?.plan.strip).toMatchObject({ inWork: 1, waitingFactory: 1 })
  expect(shop?.plan.label).toBe('1/3')
  // the drain on the project is the owner's switch
  expect(shop?.health).toBe('pausedByOwner')
  expect(JSON.stringify(models)).not.toContain('work-app')
})

test('unbound, the route answers 503', async () => {
  expect((await get(createApp(base), TOKENS.owner)).status).toBe(503)
})
