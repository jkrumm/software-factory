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
    expect(criticalChain(nodes, [{ ...edge('a', 'b'), kind: 'follows' as never }])).toEqual([])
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
        queueReasons: async () => new Map([['issue_5', { kind: 'chain' as const, message: 'chain', opensAt: null }]]),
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

  test('an unknown plan is 404', async () => {
    expect((await get('plan=app%2Fnone')).status).toBe(404)
    expect((await get('plan=none')).status).toBe(422)
  })
})
