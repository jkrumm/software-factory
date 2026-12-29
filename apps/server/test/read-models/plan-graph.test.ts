import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { PlanGraphModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { criticalChain } from '../../src/read/plan-graph.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }

describe('criticalChain', () => {
  const node = (id: string, minutes: number, closed = false) => ({ id, minutes, closed })
  const edge = (from: string, to: string) => ({ from, to, kind: 'needs' as const, satisfied: false })

  test('weighs by minutes, not by length, and leaves closed nodes out', () => {
    const nodes = [node('a', 10), node('b', 10), node('c', 10), node('d', 100), node('e', 5), node('x', 900, true)]
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('d', 'e'), edge('x', 'a')]
    expect(criticalChain(nodes, edges)).toEqual(['d', 'e'])
    expect(criticalChain(nodes, [{ ...edge('a', 'b'), kind: 'follows' }])).toEqual([])
  })
})

describe('GET /v1/plan-graph', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  let keys = 0

  const issue = async (id: string, state: string, outcome: string | null = null) => {
    await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES (${id}, 'app', ${state}, 1, ${outcome})`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${++keys}`}, ${id}, ${`k_${keys}`}, 'filed', ${JSON.stringify({ repo: 'app', title: id, kind: 'feature', origin: 'you' })}::text::jsonb,
        'owner', ${NOW}, 'applied', 1, ${state})`
  }
  const row = async (key: string, head: Record<string, unknown>) => {
    await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', ${key}, 'tables', ${`docs/plan/tables/${key}.yaml`}, true, 'b', 'c', ${JSON.stringify({ title: key, ...head })}::text::jsonb, '{}'::jsonb, ${NOW})`
  }
  const get = (query: string, token: string = TOKENS.owner) =>
    app.handle(
      new Request(`http://localhost/v1/plan-graph?${query}`, { headers: { authorization: `Bearer ${token}` } }),
    )

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    await issue('issue_4', 'closed', 'dropped')
    await issue('issue_5', 'queued')
    await issue('issue_6', 'queued')
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9', 'secret', 'queued', 1)`
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES ('issue_9', 'owner', 'the private question', 'row', ${NOW})`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('ev_secret', 'issue_9', 'k_secret', 'filed', '{"repo":"secret","title":"private title","kind":"feature","origin":"you"}'::jsonb, 'owner', ${NOW}, 'applied', 1, 'queued')`
    await row('waits-hidden', { needs: ['#9'] })
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan) VALUES ('app', 'waits-hidden', 'issue_6', ${NOW}, 'app/tables')`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES ('issue_6', 'issue_9', 'needs', ${NOW})`
    await row('first', {})
    await row('second', { needs: ['first'] })
    await row('third', {
      needs: ['second'],
      seat: { tier: 'opus', effort: 'high', why: 'hard' },
      gates: [{ release: 'ui 4' }],
    })
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan) VALUES
      ('app', 'first', 'issue_4', ${NOW}, 'app/tables'), ('app', 'second', 'issue_5', ${NOW}, 'app/tables')`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at, held_at)
      VALUES ('issue_5', 'issue_4', 'needs', ${NOW}, ${NOW})`
    app = createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: {
        sql,
        now: () => NOW,
        queueReasons: async () =>
          new Map(
            ['issue_5', 'issue_6', 'issue_9'].map((id) => [
              id,
              { kind: 'chain' as const, message: 'chain', opensAt: null },
            ]),
          ),
      },
    })
  }, 120_000)

  afterAll(async () => {
    await db?.stop()
  })

  test('rows and Issues, the broken edge, the held root class and the remaining chain', async () => {
    const response = await get('plan=app%2Ftables')
    expect(response.status).toBe(200)
    const model = PlanGraphModel.parse(await response.json())
    const by = new Map(model.nodes.map((node) => [node.key, node]))
    expect(by.get('first')).toMatchObject({ id: 'issue_4', closed: true, outcome: 'dropped', root: null })
    expect(by.get('second')).toMatchObject({ id: 'issue_5', root: { class: 'held' } })
    expect(by.get('third')).toMatchObject({
      id: 'row:app:third',
      state: 'row',
      gates: ['release'],
      seat: { tier: 'opus', effort: 'high' },
    })
    expect(model.edges).toContainEqual({
      from: 'issue_4',
      to: 'issue_5',
      kind: 'needs',
      days: null,
      held: true,
      satisfied: false,
    })
    expect(model.critical).toEqual(['issue_5', 'row:app:third'])
  })

  test('a plan with each gate kind answers 200, and a stored kind the contract does not list is left out', async () => {
    const { sql } = db
    await issue('issue_21', 'queued')
    await sql`UPDATE factory.issues SET plan = 'app/gates' WHERE id = 'issue_21'`
    await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at) VALUES
      ('issue_21', 'date', 'the day', 'row', ${NOW}), ('issue_21', 'release', 'ui 5', 'row', ${NOW}),
      ('issue_21', 'owner', 'which one', 'row', ${NOW}), ('issue_21', 'pr', '#12', 'row', ${NOW}),
      ('issue_21', 'timer', 'a kind no contract lists', 'row', ${NOW})`
    const response = await get('plan=app%2Fgates')
    expect(response.status).toBe(200)
    const model = PlanGraphModel.parse(await response.json())
    const node = model.nodes.find((one) => one.id === 'issue_21')
    expect(node?.gates.slice().sort()).toEqual(['date', 'owner', 'pr', 'release'])
  })

  test('the read token gets no word of a work repo a node waits on', async () => {
    expect(await (await get('plan=app%2Ftables')).text()).toContain('the private question')
    const response = await get('plan=app%2Ftables', TOKENS.read)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toMatch(/private|secret|issue_9/)
    expect((await get('plan=secret%2Fany', TOKENS.read)).status).toBe(404)
  })

  test('a role seat, a days wait and another plan’s adopted row read as the chain does', async () => {
    await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at) VALUES
      ('app', 'old', 'other', 'docs/plan/other/done/old.yaml', false, 'b', 'c', '{"title":"old","issue":4}'::jsonb, '{}'::jsonb, ${NOW})`
    await row('fourth', { needs: ['old', { row: 'first', days: 1, closed: true }], seat: { role: 'strong' } })
    const model = PlanGraphModel.parse(await (await get('plan=app%2Ftables')).json())
    const fourth = model.nodes.find((node) => node.key === 'fourth')
    expect(fourth?.gates).toEqual(['date'])
    expect(model.edges.filter((edge) => edge.to === 'row:app:fourth')).toContainEqual(
      expect.objectContaining({ from: 'issue_4', kind: 'needs', held: true }),
    )
  })

  test('a legacy plan’s adopted row resolves to its Issue; a work repo’s unfiled row is not the read token’s', async () => {
    await db.sql`UPDATE factory.planning_projects SET plan = '{"rows":[{"key":"legacy-a","issue":4}]}'::jsonb WHERE name = 'app'`
    await row('after-legacy', { after: ['legacy-a'] })
    await row('hidden-row', { repo: 'secret', needs: ['first'] })
    const owner = PlanGraphModel.parse(await (await get('plan=app%2Ftables')).json())
    expect(owner.edges).toContainEqual(expect.objectContaining({ from: 'issue_4', to: 'row:app:after-legacy' }))
    expect(owner.nodes.map((node) => node.key)).toContain('hidden-row')
    // a folder row whose key the legacy file holds is that file's: not a second node of this plan
    await row('legacy-a', { after: ['first'] })
    const shadowed = PlanGraphModel.parse(await (await get('plan=app%2Ftables')).json())
    expect(shadowed.nodes.map((node) => node.key)).not.toContain('legacy-a')
    expect(await (await get('plan=app%2Ftables', TOKENS.read)).text()).not.toContain('hidden-row')
  })

  test('a row the planning pass filed keeps the waits its file writes: the pass stores none', async () => {
    await issue('issue_7', 'closed', 'done')
    await issue('issue_8', 'queued')
    await row('built', {})
    await row('next', { needs: ['built'] })
    await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan) VALUES
      ('app', 'built', 'issue_7', ${NOW}, 'app/tables'), ('app', 'next', 'issue_8', ${NOW}, 'app/tables')`
    const model = PlanGraphModel.parse(await (await get('plan=app%2Ftables')).json())
    expect(model.edges).toContainEqual(
      expect.objectContaining({ from: 'issue_7', to: 'issue_8', kind: 'needs', held: false, satisfied: true }),
    )
  })

  test('a wait the owner removed stays removed, whatever the row file writes', async () => {
    await db.sql`INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
      VALUES ('issue_8', 'issue_7', 'needs', 'removed', 'verb', 'owner', ${NOW})`
    const model = PlanGraphModel.parse(await (await get('plan=app%2Ftables')).json())
    expect(model.edges.filter((edge) => edge.to === 'issue_8')).toEqual([])
  })

  // jsonb gives an object's keys back shortest first, so a stored owner gate starts with `by`
  test('a stored owner gate with a date to decide by is an owner gate', async () => {
    await row('asks', { gates: [{ owner: 'Join it?', by: '2027-02-01' }] })
    const response = await get('plan=app%2Ftables')
    expect(response.status).toBe(200)
    const model = PlanGraphModel.parse(await response.json())
    expect(model.nodes.find((node) => node.key === 'asks')?.gates).toEqual(['owner'])
  })

  test('an unknown plan is 404', async () => {
    expect((await get('plan=app%2Fnone')).status).toBe(404)
    expect((await get('plan=none')).status).toBe(422)
  })
})
