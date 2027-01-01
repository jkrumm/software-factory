import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  type ChainNode,
  emptySeen,
  emptyUpkeep,
  type HorizonFigure,
  type HorizonFigures,
  horizonOf,
  RoadmapModel,
  type ShipSplitModel,
} from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { LaterPlanFacts } from '../../src/read/later-plans.ts'
import { planningOf, windowsOf } from '../../src/read/needs-next.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import type { ProjectGroups } from '../../src/read/project-groups.ts'
import { productsOf } from '../../src/read/products.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import {
  type RoadmapFacts,
  type RoadmapIssue,
  type RoadmapPlan,
  type RoadmapPlanRow,
  readRoadmap,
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
    went: [],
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
        seen: emptySeen(),
      }))
      const partial = { day: PARTIAL_DAY, planned: 1, upkeep: { ...emptyUpkeep(), other: 1 }, seen: emptySeen() }
      return {
        project: p.name,
        planned: ship.planned + 1,
        upkeep: { ...emptyUpkeep(), other: ship.upkeep + 1 },
        days: [partial, ...days],
        weeks: [],
      }
    }),
  }
}

/** A product's figure as the horizon read would hand it in. */
const figure = (supply: number, shipped7d: number): HorizonFigure => ({
  days: horizonOf({ supply, shipped7d, criticalPathDays: 0 }),
  supply,
  ready: supply,
  workBlocked: 0,
  shipped7d,
  criticalPathDays: 0,
  why: null,
})
const horizonFor = (products: Record<string, [supply: number, shipped7d: number]>): HorizonFigures => {
  const list = Object.entries(products).map(([product, [supply, shipped7d]]) => ({
    product,
    ...figure(supply, shipped7d),
  }))
  return {
    all: figure(
      list.reduce((sum, p) => sum + p.supply, 0),
      list.reduce((sum, p) => sum + p.shipped7d, 0),
    ),
    products: list,
  }
}

const facts = (extra: Partial<RoadmapFacts> = {}): RoadmapFacts => ({
  horizon: horizonFor({ 'software-factory': [8, 20], argo: [2, 35], basalt: [2, 7] }),
  now: NOW,
  projects,
  plans,
  later: [],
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
  drains: new Map([['basalt-server', new Date('2026-12-01T08:00:00Z')]]),
  chain: { nodes: [], edges: [] },
  queueOrder: [],
  gates: new Map(),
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
})

test("argo's horizon is the one the horizon read gives: 0.4 days, two Issues at five ships a day", () => {
  const argo = product('argo')
  expect(argo.horizon).toEqual({ days: 0.4, supply: 2, shipped7d: 35, offScale: false })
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
  const all = roadmapOf(facts({ drains: new Map([['', NOW]]) }))
  const healths = all.groups.flatMap((g) => g.products.map((p) => p.health))
  expect(healths.length).toBeGreaterThan(0)
  expect(new Set(healths)).toEqual(new Set(['pausedByOwner']))
})

test('a plan hosted by one project tallies its rows under the product each builds', () => {
  const split = roadmapOf(
    facts({
      plans: [{ project: 'software-factory', pruned: 4, rows: [open('x1'), open('x2'), done('x3')] }],
      rowProducts: new Map([
        ['software-factory:x1', 'argo'],
        ['software-factory:x3', 'argo'],
      ]),
      drains: new Map(),
    }),
  )
  const find = (name: string) => split.groups.flatMap((g) => g.products).find((p) => p.name === name)
  expect(find('argo')?.plan.strip).toMatchObject({ done: 1 })
  expect(find('argo')?.plan.total).toBe(2)
  expect(find('software-factory')?.plan.total).toBe(1 + 4)
  // the pruned rows and the home stay with the plan's project
  expect(find('software-factory')?.homeProjects).toEqual(['software-factory'])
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
  const one = roadmapOf(facts({ plans: [{ project: 'dotfiles', pruned: 522, rows: [] }], horizon: horizonFor({}) }))
  expect(one.groups.flatMap((g) => g.products)).toEqual([])
  expect(one.fleet).toEqual({ supply: 0, shipped7d: 0, days: null })
})

test("the fleet is the horizon's figure in all", () => {
  expect(model.fleet).toEqual({ supply: 12, shipped7d: 62, days: 1.4 })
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

/** A chain node as `readChain` gives it: an Issue by its id, a row not yet filed by `row:project:key`. */
const node = (id: string, repo: string, extra: Partial<ChainNode> = {}): ChainNode => ({
  id,
  kind: id.startsWith('row:') ? 'row' : 'issue',
  repo,
  title: id,
  short: extra.title ?? id,
  state: id.startsWith('row:') ? 'waiting' : 'queued',
  planned: null,
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: null,
  seat: null,
  ...extra,
})

/** `count` rows of a project's plan that wait behind `head`, as plan rows and as chain. */
const behind = (project: string, head: string, count: number, prefix = 'r') => {
  const keys = Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`)
  return {
    rows: keys.map((key) => row(key, 'waiting', { reason: `after ${head}` })),
    nodes: keys.map((key) => node(`row:${project}:${key}`, project)),
    edges: keys.map((key) => ({ from: `row:${project}:${key}`, to: head, closed: false })),
  }
}

const only = (answer: RoadmapModel, name: string) => {
  const found = answer.groups.flatMap((g) => g.products).find((p) => p.name === name)
  if (!found) throw new Error(`no product ${name}`)
  return found
}

const verdict = node('issue_4439', 'argo', {
  title: 'Give the arena verdict',
  state: 'waiting',
  waitReason: 'decision',
  since: '2026-12-03T09:00:00.000Z',
})
const waitingOnDecision = new Map<string, RoadmapIssue>([['issue_4439', { state: 'waiting', waitReason: 'decision' }]])

test('a Decision that holds 17 rows makes its product blocked on you, with those rows on you', () => {
  const held = behind('argo', 'issue_4439', 17)
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: held.rows }],
        issues: waitingOnDecision,
        chain: { nodes: [verdict, ...held.nodes], edges: held.edges },
        drains: new Map(),
      }),
    ),
    'argo',
  )
  expect(argo.root).toEqual({
    kind: 'you',
    ref: 'issue_4439',
    title: 'Give the arena verdict',
    short: 'Give the arena verdict',
    ageMs: 3 * 86_400_000 + 3 * 3_600_000,
    holdsRows: 17,
    holdsIssues: 0,
    words: 'Give the arena verdict, decision 4439, 3 days, holds 17 rows',
  })
  expect(argo.plan.strip).toMatchObject({ onYou: 17, waitingFactory: 0 })
  expect(argo.health).toBe('blockedOnYou')
})

test('a drain with no setter makes the product paused by you, not blocked, and names what it keeps out', () => {
  const kept = ['issue_k1', 'issue_k2']
  const held = behind('argo', 'issue_k1', 3)
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: [open('k1'), open('k2'), ...held.rows] }],
        issues: new Map(kept.map((id) => [id, { state: 'queued', queueKind: 'drain' }])),
        chain: { nodes: [...kept.map((id) => node(id, 'argo')), ...held.nodes], edges: held.edges },
        drains: new Map([['argo', new Date('2026-11-22T10:00:00Z')]]),
      }),
    ),
    'argo',
  )
  expect(argo.health).toBe('pausedByOwner')
  expect(argo.root).toMatchObject({
    kind: 'you',
    ref: 'switch:argo',
    holdsIssues: 2,
    holdsRows: 3,
    words: 'your drain since 22 Nov, holds 2 Issues, 3 rows',
  })
  expect(argo.plan.strip).toMatchObject({ held: 2, onYou: 3, waitingFactory: 0 })
})

test('two roots in one product pick the larger; a timer is the clock and its rows stay supply', () => {
  const small = behind('argo', 'issue_4439', 2, 'a')
  const large = behind('argo', 'issue_t', 5, 'b')
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: [...small.rows, ...large.rows] }],
        issues: new Map([...waitingOnDecision, ['issue_t', { state: 'waiting', waitReason: 'timer' }]]),
        chain: {
          nodes: [verdict, node('issue_t', 'argo', { state: 'waiting' }), ...small.nodes, ...large.nodes],
          edges: [...small.edges, ...large.edges],
        },
        drains: new Map(),
      }),
    ),
    'argo',
  )
  expect(argo.root).toMatchObject({ kind: 'clock', ref: 'issue_t', holdsRows: 5 })
  // the smaller root still ends with the owner: its rows are on him, the product is not blocked by it
  expect(argo.plan.strip).toMatchObject({ onYou: 2, waitingFactory: 5 })
  // nothing is ready or running, so it runs dry; it is not blocked on the owner
  expect(argo.health).toBe('runsDry')
})

test('days of supply with nothing ready or running say so as the reason to plan', () => {
  const held = behind('argo', 'issue_t', 5)
  const answer = roadmapOf(
    facts({
      plans: [{ project: 'argo', pruned: 0, rows: held.rows }],
      issues: new Map([['issue_t', { state: 'waiting', waitReason: 'timer' }]]),
      split: splitOf({}),
      horizon: horizonFor({ argo: [5, 7] }),
      chain: { nodes: [node('issue_t', 'argo', { state: 'waiting' }), ...held.nodes], edges: held.edges },
      drains: new Map(),
    }),
  )
  expect(answer.toPlan.map((entry) => entry.why)).toEqual(['5 days, 5 Issues of supply, none ready or running'])
})

test('the next row is the first ready Issue in queue order, else the first row due to be filed', () => {
  const next = (queueOrder: string[], rows: RoadmapPlanRow[]) =>
    only(
      roadmapOf(
        facts({
          plans: [{ project: 'argo', pruned: 0, rows }],
          issues: new Map([
            ['issue_q1', { state: 'queued', queueKind: null }],
            ['issue_q2', { state: 'queued', queueKind: null }],
          ]),
          chain: {
            nodes: [
              node('issue_q1', 'argo', { title: 'First' }),
              node('issue_q2', 'argo', { title: 'Second' }),
              node('row:argo:due', 'argo', { title: 'Due', short: 'Due', state: 'filable' }),
            ],
            edges: [],
          },
          queueOrder,
        }),
      ),
      'argo',
    ).next
  const rows = [row('due', 'filable'), open('q1'), open('q2')]
  expect(next(['issue_q2', 'issue_q1'], rows)).toEqual({
    key: 'argo:q2',
    title: 'Second',
    short: 'Second',
    state: 'ready',
  })
  expect(next([], [row('due', 'filable')])).toEqual({ key: 'argo:due', title: 'Due', short: 'Due', state: 'filable' })
  expect(next([], [row('due', 'waiting', { reason: 'after x' })])).toBeNull()
})

test('to plan lists what runs dry and what has no plan, and not a product on track', () => {
  const answer = roadmapOf(
    facts({
      plans: [
        { project: 'argo', pruned: 3, rows: [open('a1'), open('a2')] },
        { project: 'basalt-ui', pruned: 105, rows: [] },
        { project: 'software-factory', pruned: 0, rows: ['f1', 'f2', 'f3', 'f4', 'f5'].map((k) => row(k, 'filable')) },
      ],
      split: splitOf({ argo: { planned: 35, upkeep: 5 }, 'basalt-ui': { planned: 0, upkeep: 105 } }),
      horizon: horizonFor({ 'software-factory': [5, 7], argo: [2, 35] }),
      drains: new Map(),
    }),
  )
  expect(only(answer, 'software-factory').health).toBe('onTrack')
  expect(answer.toPlan).toEqual([
    { product: 'basalt', health: 'noPlan', why: 'no open row, 105 shipped, all upkeep', start: '/plan basalt-ui' },
    { product: 'argo', health: 'runsDry', why: '0.4 days, 2 Issues of supply', start: '/plan argo' },
  ])
})

const laterPlan = (extra: Partial<LaterPlanFacts> = {}): LaterPlanFacts => ({
  plan: 'vps/return',
  product: 'vps',
  now: { state: 'later', holder: 'you', since: null, until: null, sentence: 'Later, until you take it up.' },
  name: 'Return',
  about: ['vps'],
  outcome: null,
  window: null,
  when: null,
  after: [],
  releasedBy: 'owner',
  rows: 3,
  ...extra,
})
const toPlanOfVps = (later: LaterPlanFacts[], extra: Partial<RoadmapFacts> = {}) =>
  roadmapOf(
    facts({ plans: [{ project: 'vps', pruned: 7, rows: [] }], later, drains: new Map(), ...extra }),
  ).toPlan.filter((entry) => entry.product === 'vps')

test('a product whose only open work is a later plan says which to promote, and does not lack a plan', () => {
  const later = [
    laterPlan({ plan: 'vps/b', name: 'Bee' }),
    laterPlan({ plan: 'vps/z', name: 'Zed', window: { from: '2027-03', to: null } }),
  ]
  expect(toPlanOfVps(later)).toEqual([
    { product: 'vps', health: 'later', why: 'next: Zed', start: 'factory plan promote vps/z' },
  ])
  // no plan of its own at all, ever: the later plan still is what comes next
  expect(toPlanOfVps(later, { plans: [] }).map((entry) => entry.health)).toEqual(['later'])
})

test("a later plan's own waiting rows are no open work: the product still says which plan to promote", () => {
  const rows = [row('n1', 'waiting', { reason: 'plan vps/return is later: its rows are not filed' })]
  const rowPlans = new Map([['vps:n1', 'vps/return']])
  const later = [laterPlan()]
  const answer = toPlanOfVps(later, { plans: [{ project: 'vps', pruned: 7, rows }], rowPlans })
  expect(answer.map((entry) => entry.health)).toEqual(['later'])
  // a row of another plan is open work
  const other = toPlanOfVps(later, {
    plans: [{ project: 'vps', pruned: 7, rows: [...rows, row('o1', 'waiting', { reason: 'after x' })] }],
    rowPlans,
  })
  expect(other.map((entry) => entry.health)).toEqual(['runsDry'])
})

test("an opened window is one entry and one planning line, for the month's first day and seven after", () => {
  const later = [laterPlan({ window: { from: '2026-12', to: null } })]
  const answer = toPlanOfVps(later, { now: new Date('2026-12-08T23:00:00Z') })
  expect(answer).toEqual([
    {
      product: 'vps',
      health: 'window',
      why: "Return's window opened: promote it, move the window or leave it",
      start: 'factory plan promote vps/return',
    },
  ])
  expect(windowsOf({ toPlan: answer })).toHaveLength(1)
  expect(toPlanOfVps(later, { now: new Date('2026-12-09T00:00:00Z') }).map((entry) => entry.health)).toEqual(['later'])
  // a later plan that is not the named one has an entry beside the product's
  const two = [laterPlan({ plan: 'vps/old', name: 'Old', window: { from: '2026-10', to: null } }), ...later]
  expect(toPlanOfVps(two).map((entry) => entry.health)).toEqual(['later', 'window'])
})

test('a product whose open rows all wait on a date is still dry; its dated rows are counted apart', () => {
  const dated = (key: string) =>
    node(`row:software-factory:${key}`, 'software-factory', { notBefore: '2026-12-11T00:00:00Z' })
  const answer = roadmapOf(
    facts({
      plans: [
        {
          project: 'software-factory',
          pruned: 0,
          rows: [
            row('d1', 'waiting', { reason: 'after x' }),
            row('d2', 'waiting', { reason: 'after x' }),
            row('c1', 'waiting', { reason: 'after d1' }),
          ],
        },
        { project: 'argo', pruned: 0, rows: [row('w1', 'waiting', { reason: 'after x' })] },
      ],
      chain: {
        nodes: [
          dated('d1'),
          dated('d2'),
          node('row:software-factory:c1', 'software-factory'),
          node('row:argo:w1', 'argo'),
        ],
        // c1 waits behind the dated d1: its wait is the same date
        edges: [{ from: 'row:software-factory:c1', to: 'row:software-factory:d1', closed: false }],
      },
      horizon: horizonFor({}),
      drains: new Map(),
    }),
  )
  expect(only(answer, 'software-factory').health).toBe('runsDry')
  expect(only(answer, 'software-factory').dated).toEqual({ rows: 3, next: '2026-12-11T00:00:00Z' })
  expect(only(answer, 'argo').dated).toEqual({ rows: 0, next: null })
  expect(answer.toPlan.map((entry) => entry.product).sort()).toEqual(['argo', 'software-factory'])
})

test('the planning line names runnable days and the dated rows apart, and a product with no open row', () => {
  const dated = (key: string) =>
    node(`row:software-factory:${key}`, 'software-factory', { notBefore: '2026-12-11T00:00:00Z' })
  const plans = [
    {
      project: 'software-factory',
      pruned: 0,
      rows: [row('d1', 'waiting', { reason: 'after x' }), row('d2', 'waiting', { reason: 'after x' })],
    },
    { project: 'basalt-ui', pruned: 105, rows: [] },
  ]
  const chain = { nodes: [dated('d1'), dated('d2')], edges: [] }
  const dry = roadmapOf(facts({ plans, chain, horizon: horizonFor({}), drains: new Map() }))
  expect(planningOf(dry)).toEqual({
    product: 'software-factory',
    words: 'plan software-factory, 0 days runnable; 2 rows wait on their dates, next 11 Dec, /plan software-factory',
  })
  const worked = roadmapOf(
    facts({ plans: plans.slice(1), chain: { nodes: [], edges: [] }, horizon: horizonFor({}), drains: new Map() }),
  )
  expect(planningOf(worked)).toEqual({ product: 'basalt', words: 'plan basalt, no open row, /plan basalt-ui' })
})

test('an Issue stored under the path of its checkout keeps its root', () => {
  const held = behind('argo', 'issue_4439', 2)
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: held.rows }],
        issues: waitingOnDecision,
        chain: { nodes: [{ ...verdict, repo: '/src/argo' }, ...held.nodes], edges: held.edges },
      }),
    ),
    'argo',
  )
  expect(argo.root).toMatchObject({ ref: 'issue_4439', holdsRows: 2 })
})

test('a wait in a work repo is no root and names nothing', () => {
  const held = behind('argo', 'issue_w', 2)
  const answer = roadmapOf(
    facts({
      plans: [{ project: 'argo', pruned: 0, rows: held.rows }],
      issues: new Map([['issue_w', { state: 'waiting', waitReason: 'decision' }]]),
      chain: {
        nodes: [node('issue_w', 'employer-app', { title: 'secret' }), ...held.nodes],
        edges: held.edges,
      },
    }),
  )
  expect(only(answer, 'argo').root).toBeNull()
  expect(JSON.stringify(answer)).not.toContain('secret')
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

test('an opened window reaches the planning lines of Needs you', async () => {
  await db.sql`INSERT INTO factory.plans (id, project, plan, title, later, blob, commit, synced_at) VALUES
    ('shop/next-year', 'shop', 'next-year', 'Next year', '{"window":{"from":"2026-12"}}'::jsonb, 'b', 'c', ${NOW})`
  const needs = await readNeeds(db.sql, NOW, {
    longWaitMs: 3_600_000,
    roadmap: { plans: async () => [], groups, productsFile: {} },
  })
  expect(needs.windows?.map((line) => line.product)).toEqual(['shop'])
  // the plan's row waits for the promote: the product names the plan instead of running dry
  await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, synced_at) VALUES
    ('shop', 'ny-one', 'next-year', 'docs/plan/next-year/ny-one.yaml', true, 'b', 'c', ${NOW})`
  // the drain the suite set on shop would suppress the entry
  await db.sql`DELETE FROM factory.capacity_queue_states`
  const read = await readRoadmap(db.sql, {
    now: new Date('2027-02-01T12:00:00Z'),
    plans: async () => [{ project: 'shop', pruned: 0, rows: [row('ny-one', 'waiting', { reason: 'later' })] }],
    groups,
    productsFile: {},
  })
  expect(read.toPlan.map((entry) => entry.health)).toEqual(['later'])
  const { next } = needsModel(needs, { redact: true })
  expect(next.map((line) => line.words)).toContain(
    "shop: Next year's window opened: promote it, move the window or leave it, factory plan promote shop/next-year",
  )
})

test('unbound, the route answers 503', async () => {
  expect((await get(createApp(base), TOKENS.owner)).status).toBe(503)
})

const gate = { id: 4439, question: 'Give the arena verdict', createdAt: new Date('2026-12-03T09:00:00.000Z') }
const gated = new Map<string, RoadmapIssue>([['issue_4439', { state: 'queued', queueKind: 'gate' }]])
const held = node('issue_4439', 'argo', { title: 'Arena verdict' })

test('an owner gate that holds 17 rows makes its product blocked on you and carries its default and date', () => {
  const rows = behind('argo', 'issue_4439', 17)
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: [open('4439'), ...rows.rows] }],
        issues: gated,
        gates: new Map([
          ['issue_4439', { ...gate, defaultAnswer: 'keep it', due: new Date('2026-12-20T00:00:00.000Z') }],
        ]),
        chain: { nodes: [held, ...rows.nodes], edges: rows.edges },
        drains: new Map(),
      }),
    ),
    'argo',
  )
  expect(argo.root).toMatchObject({
    kind: 'you',
    ref: 'issue_4439',
    holdsRows: 17,
    words: 'Give the arena verdict, gate 4439, 3 days, holds 17 rows, default 20 Dec',
    gate: { id: 'gate_4439', default: 'keep it', defaultAt: '2026-12-20T00:00:00.000Z' },
  })
  expect(argo.health).toBe('blockedOnYou')
  // the gated Issue waits on him itself, with everything behind it
  expect(argo.plan.strip).toMatchObject({ onYou: 18, held: 0, waitingFactory: 0 })
})

test('filed Issues that wait only on the gated one are on him; a question ends without a comma and no default shows none', () => {
  const filed = ['issue_f1', 'issue_f2']
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: [open('4439'), open('f1'), open('f2')] }],
        issues: new Map<string, RoadmapIssue>([
          ...gated,
          ...filed.map((id) => [id, { state: 'queued', queueKind: 'chain' }] as const),
        ]),
        gates: new Map([['issue_4439', { ...gate, question: 'Which arena stays?', defaultAnswer: null, due: null }]]),
        chain: {
          nodes: [held, ...filed.map((id) => node(id, 'argo'))],
          edges: filed.map((from) => ({ from, to: 'issue_4439', closed: false })),
        },
        drains: new Map(),
      }),
    ),
    'argo',
  )
  expect(argo.root?.words).toBe('Which arena stays? gate 4439, 3 days, holds 2 Issues')
  expect(argo.plan.strip).toMatchObject({ onYou: 3, held: 0 })
})

test('a drain comes before the gate on the same Issue: the product is paused by you', () => {
  const rows = behind('argo', 'issue_4439', 3)
  const argo = only(
    roadmapOf(
      facts({
        plans: [{ project: 'argo', pruned: 0, rows: [open('4439'), ...rows.rows] }],
        issues: new Map([['issue_4439', { state: 'queued', queueKind: 'drain' }]]),
        gates: new Map([['issue_4439', { ...gate, defaultAnswer: null, due: null }]]),
        chain: { nodes: [held, ...rows.nodes], edges: rows.edges },
        drains: new Map([['argo', new Date('2026-12-01T00:00:00Z')]]),
      }),
    ),
    'argo',
  )
  expect(argo.health).toBe('pausedByOwner')
  expect(argo.root?.gate).toBeUndefined()
  expect(argo.plan.strip).toMatchObject({ held: 1, onYou: 3 })
})
