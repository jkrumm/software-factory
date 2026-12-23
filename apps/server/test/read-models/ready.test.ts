import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChainNode, ReadyModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { readChain } from '../../src/read/chain.ts'
import { type ReadyFacts, readyOf } from '../../src/read/ready.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')

const node = (id: string, state: string, extra: Partial<ChainNode> = {}): ChainNode => ({
  id,
  kind: 'issue',
  repo: 'app',
  title: id,
  state,
  stands: null,
  planned: null,
  issueKind: 'feature',
  since: NOW.toISOString(),
  waitReason: null,
  notBefore: null,
  seat: null,
  ...extra,
})
const row = (key: string): ChainNode =>
  node(`row:app:${key}`, 'waiting', { kind: 'row', planned: 'issue', since: null })
const edge = (from: string, to: string) => ({ from, to, closed: false })
const queued = (kind: 'chain' | 'drain' | 'gate') => ({ kind, message: kind, opensAt: null })

const facts = (extra: Partial<ReadyFacts>): ReadyFacts => ({
  now: NOW,
  chain: { nodes: [], edges: [] },
  queue: new Map(),
  queueOrder: [],
  gates: [],
  closedWaits: [],
  keys: new Map(),
  stoppedPlans: new Map(),
  plans: new Map(),
  hiddenPlan: () => false,
  drained: () => false,
  inScope: () => true,
  ...extra,
})

describe('readyOf', () => {
  test('a cycle is reported, and what runs into it is held', () => {
    const model = readyOf(
      facts({
        chain: {
          nodes: ['issue_1', 'issue_2', 'issue_3'].map((id) => node(id, 'queued')),
          edges: [edge('issue_1', 'issue_2'), edge('issue_2', 'issue_1'), edge('issue_3', 'issue_1')],
        },
        queue: new Map(['issue_1', 'issue_2', 'issue_3'].map((id) => [id, queued('chain')])),
      }),
      true,
    )
    expect(model.cycles).toEqual([['issue_1', 'issue_2']])
    expect(model.counts.classes.held).toBe(3)
    expect(model.roots?.[0]?.why).toBe('cycle: #1 -> #2 -> #1')
  })

  test('an Issue behind two roots counts once, under the more stuck; the critical path is root first', () => {
    const model = readyOf(
      facts({
        chain: {
          nodes: [
            node('issue_1', 'working'),
            node('issue_2', 'waiting', { waitReason: 'decision' }),
            node('issue_3', 'queued'),
            node('issue_4', 'queued'),
            row('later'),
          ],
          edges: [
            edge('issue_3', 'issue_1'),
            edge('issue_3', 'issue_2'),
            edge('issue_4', 'issue_3'),
            edge('row:app:later', 'issue_4'),
          ],
        },
        queue: new Map([
          ['issue_3', queued('chain')],
          ['issue_4', queued('chain')],
        ]),
      }),
      true,
    )
    expect(model.counts).toEqual({
      ready: 0,
      running: 1,
      waiting: 3,
      classes: { work: 0, gate: 0, owner: 3, held: 0, stranded: 0 },
    })
    expect(model.roots).toHaveLength(1)
    expect(model.roots?.[0]).toMatchObject({ ref: 'issue_2', rows: ['app:later'] })
    expect(model.criticalPath?.at(-1)).toBe('row:app:later')
    expect(model.criticalPath).toHaveLength(4)
  })

  test('a wait on the way holds beside the edge: an owner gate behind running work, a drained dependent', () => {
    const model = readyOf(
      facts({
        chain: {
          nodes: [node('issue_1', 'working'), node('issue_2', 'queued'), node('issue_3', 'queued', { repo: 'orb' })],
          edges: [edge('issue_2', 'issue_1'), edge('issue_3', 'issue_1')],
        },
        queue: new Map([
          ['issue_2', queued('chain')],
          ['issue_3', queued('chain')],
        ]),
        gates: [{ issue: 'issue_2', kind: 'owner', ref: 'which one', due: null, createdAt: NOW }],
        drained: (n) => n.repo === 'orb',
      }),
      true,
    )
    expect(model.counts.classes).toEqual({ work: 0, gate: 0, owner: 1, held: 0, stranded: 1 })
    expect(model.roots?.map((r) => r.ref)).toEqual(['issue_2', 'issue_3'])
  })

  test('the ready Issues come in queue order, and without explain no roots', () => {
    const model = readyOf(
      facts({
        chain: { nodes: [node('issue_1', 'queued'), node('issue_2', 'queued')], edges: [] },
        queueOrder: ['issue_2', 'issue_1'],
      }),
      false,
    )
    expect(model.ready.map((r) => r.issue)).toEqual(['issue_2', 'issue_1'])
    expect(model.roots).toBeUndefined()
  })

  test('a row gate and a stopped plan hold beside edges; a broken row stays held', () => {
    const roots = new Map<string, string>()
    const model = readyOf(
      facts({
        chain: {
          nodes: [
            node('issue_1', 'working'),
            node('issue_2', 'queued'),
            node('issue_3', 'queued'),
            node('issue_4', 'queued'),
            { ...row('gated'), gates: [{ kind: 'release', ref: 'ui 4', passed: false }] },
            { ...row('shelved'), rowBlock: 'shelved' },
            { ...row('invalid'), rowBlock: 'invalid' },
          ],
          edges: [
            edge('issue_2', 'row:app:gated'),
            edge('row:app:gated', 'issue_1'),
            edge('issue_3', 'row:app:shelved'),
            edge('issue_4', 'row:app:invalid'),
          ],
        },
        queue: new Map(['issue_2', 'issue_3', 'issue_4'].map((id) => [id, queued('chain')])),
        onRoot: (id, root) => roots.set(id, root.class),
      }),
      true,
    )
    expect(roots.get('issue_2')).toBe('gate')
    expect(roots.get('issue_3')).toBe('stranded')
    expect(roots.get('issue_4')).toBe('held')
    expect(model.counts.classes).toEqual({ work: 0, gate: 1, owner: 0, held: 1, stranded: 1 })
  })
})

describe('GET /v1/ready', () => {
  const TOKENS = {
    owner: 'owner-token-0123456789',
    agent: 'agent-token-0123456789',
    machine: 'door-token-0123456789',
    read: 'read-token-0123456789',
  }
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  let keys = 0
  const reasons = new Map<string, ReturnType<typeof queued>>()

  async function issue(id: string, repo: string, state: string, wait: string | null = null, outcome?: string) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version, outcome) VALUES (${id}, ${repo}, ${state}, ${wait}, 1, ${outcome ?? null})`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${++keys}`}, ${id}, ${`k_${keys}`}, 'filed', ${JSON.stringify({ repo, title: id, kind: 'feature', origin: 'you' })}::text::jsonb,
        'factory', ${NOW}, 'applied', 1, ${state})`
  }

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
      ('app', '/src/app', 'file', '{}'::jsonb), ('orb', '/src/orb', 'file', '{}'::jsonb)`
    // an owner gate holds a chain of two; a cancelled needs blocker holds one; a drained project strands one; one is ready
    await issue('issue_1', 'app', 'queued')
    await issue('issue_2', 'app', 'queued')
    await issue('issue_3', 'app', 'queued')
    await issue('issue_4', 'app', 'closed', null, 'dropped')
    await issue('issue_5', 'app', 'queued')
    await issue('issue_6', 'orb', 'queued')
    await issue('issue_7', 'app', 'queued')
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES ('issue_1', 'owner', 'the arena verdict', 'plan', ${NOW})`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at, held_at) VALUES
      ('issue_2', 'issue_1', 'after', ${NOW}, NULL), ('issue_3', 'issue_2', 'after', ${NOW}, NULL),
      ('issue_5', 'issue_4', 'needs', ${NOW}, ${NOW})`
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan) VALUES ('app', 'table-pick', 'issue_1', ${NOW}, 'app/tables')`
    await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('orb', 'drain', ${NOW})`
    for (const [id, kind] of [
      ['issue_1', 'gate'],
      ['issue_2', 'chain'],
      ['issue_3', 'chain'],
      ['issue_5', 'chain'],
      ['issue_6', 'drain'],
    ] as const)
      reasons.set(id, queued(kind))
    app = createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW, queueReasons: async () => reasons },
    })
  })
  afterAll(() => db.stop())

  const read = async (path: string) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/${path}`, { headers: { authorization: `Bearer ${TOKENS.agent}` } }),
    )
    expect(response.status).toBe(200)
    return ReadyModel.parse(await response.json())
  }

  test('each waiting Issue is under one root and the classes add up to them', async () => {
    const model = await read('ready?explain=true')
    expect(model.ready.map((r) => r.issue)).toEqual(['issue_7'])
    expect(model.counts.classes).toEqual({ work: 0, gate: 0, owner: 3, held: 1, stranded: 1 })
    expect(model.counts.waiting).toBe(5)
    expect(Object.values(model.counts.classes).reduce((a, b) => a + b, 0)).toBe(model.counts.waiting)
    expect(model.roots?.flatMap((r) => r.issues)).toHaveLength(model.counts.waiting)
    const by = new Map(model.roots?.map((r) => [r.ref, r]))
    expect(by.get('issue_1')).toMatchObject({
      class: 'owner',
      key: 'table-pick',
      why: 'owner gate (the arena verdict), asked 6 Dec',
      issues: ['issue_1', 'issue_2', 'issue_3'],
    })
    expect(by.get('issue_4')).toMatchObject({
      class: 'held',
      why: 'broken edge: #4 closed dropped',
      issues: ['issue_5'],
    })
    expect(by.get('issue_6')).toMatchObject({ class: 'stranded', why: 'project orb is drained' })
  })

  test('--plan takes an Issue filed from a row of the plan', async () => {
    const model = await read('ready?plan=app%2Ftables&explain=true')
    expect(model.counts.waiting).toBe(1)
    expect(model.roots?.[0]?.issues).toEqual(['issue_1'])
  })

  test('plan ready answers the same, narrowed to a repo', async () => {
    const model = await read('planning/ready?repo=orb&explain=true')
    expect(model.counts.waiting).toBe(1)
    expect(model.counts.classes.stranded).toBe(1)
  })

  test('folder rows carry their gates and stopped plans into readiness without changing filing eligibility', async () => {
    const { sql } = db
    for (const [key, plan, head] of [
      ['release', 'active', { gates: [{ release: 'ui 4' }] }],
      ['mixed', 'active', { gates: [{ date: '2026-12-20' }, { release: 'ui 4' }] }],
      ['owner', 'active', { gates: [{ owner: 'which one' }] }],
      ['shelved', 'shelved', {}],
      ['next', 'next', {}],
      ['closed', 'closed', {}],
    ] as const) {
      await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
        VALUES ('app', ${key}, ${plan}, ${`docs/plan/${plan}/${key}.yaml`}, true, 'b', 'c',
          ${JSON.stringify({ title: key, ...head })}::text::jsonb, ${NOW})`
    }
    await sql`INSERT INTO factory.plans (id, project, plan, later, blob, commit, synced_at)
      VALUES ('app/next', 'app', 'next', '{}'::jsonb, 'b', 'c', ${NOW})`
    await sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES
      ('app/shelved', 'shelved', 'owner', ${NOW}), ('app/closed', 'closed', 'owner', ${NOW})`
    const chain = await readChain(sql, NOW)
    const rows = new Map(chain.nodes.filter((n) => n.kind === 'row').map((n) => [n.id, n]))
    expect(rows.get('row:app:release')).toMatchObject({
      state: 'filable',
      gates: [{ kind: 'release', ref: 'ui 4', passed: false }],
    })
    expect(rows.get('row:app:shelved')).toMatchObject({ state: 'waiting', rowBlock: 'shelved' })
    expect(rows.get('row:app:next')).toMatchObject({ state: 'waiting', rowBlock: 'later' })
    expect(rows.get('row:app:mixed')).toMatchObject({
      state: 'filable',
      notBefore: null,
      gates: [
        { kind: 'date', ref: '2026-12-20T00:00:00.000Z' },
        { kind: 'release', ref: 'ui 4' },
      ],
    })
    const roots = new Map<string, { class: string; why: string }>()
    readyOf(facts({ chain, onRoot: (id, root) => roots.set(id, root) }), true)
    expect(roots.get('row:app:release')).toMatchObject({ class: 'gate', why: 'release gate ui 4' })
    expect(roots.get('row:app:mixed')).toMatchObject({ class: 'gate' })
    expect(roots.get('row:app:owner')).toMatchObject({ class: 'owner' })
    expect(roots.get('row:app:shelved')).toMatchObject({ class: 'stranded', why: 'its plan is shelved' })
    expect(roots.get('row:app:next')).toMatchObject({ class: 'stranded', why: 'its plan is later' })
    expect(roots.get('row:app:closed')).toMatchObject({ class: 'stranded', why: 'its plan is closed' })

    await issue('issue_8', 'app', 'queued')
    reasons.set('issue_8', queued('chain'))
    await sql`INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
      VALUES ('issue_8', 'app:release', 'needs', 'added', 'row', 'owner', ${NOW})`
    const model = await read('ready?explain=true')
    expect(model.roots?.find((root) => root.ref === 'row:app:release')).toMatchObject({
      class: 'gate',
      issues: ['issue_8'],
      gate: { kind: 'release', ref: 'ui 4' },
    })
  })
})
