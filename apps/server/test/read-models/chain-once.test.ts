import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { createApp } from '../../src/api/app.ts'
import type { QueueReasons } from '../../src/read/flow.ts'
import { readIdleFacts } from '../../src/read/health-idle.ts'
import { IDLE_DEAD_MS } from '../../src/read/health.ts'
import { readChain } from '../../src/read/chain.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { readChainRead } from '../../src/read/plan-graph.ts'
import { readPulseModel } from '../../src/read/pulse-headline.ts'
import { readReady } from '../../src/read/ready.ts'
import { loadOpenProjects } from '../../src/read/work.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:00:00Z')
const HOUR = 3_600_000
const OWNER = 'owner-token-0123456789'

let db: TestCluster
let events = 0

/** A statement only `readChain` sends, once a read. */
const CHAIN_STATEMENT = 'FROM factory.edge_events WHERE position('

/** The same database, counting the chain reads sent through it. */
function counting(): { sql: SQL; chains: () => number } {
  let chains = 0
  const sql = new Proxy(db.sql, {
    apply(target, self, args: unknown[]) {
      const [strings] = args
      if (Array.isArray(strings) && strings.join('').includes(CHAIN_STATEMENT)) chains++
      return Reflect.apply(target, self, args)
    },
  })
  return { sql, chains: () => chains }
}

async function event(issue: string, kind: string, version: number, to: string, at: Date, payload: object = {}) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${issue}, ${`k_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
}

async function open(id: string, repo: string, title: string) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, 'queued', 1)`
  // filed long before the dead-man's window
  await event(id, 'filed', 1, 'queued', new Date(NOW.getTime() - 48 * HOUR), {
    repo,
    title,
    kind: 'feature',
    origin: 'you',
  })
}

const reasons: QueueReasons = new Map([
  ['issue_1', { kind: 'gate', message: 'gate', opensAt: null }],
  ['issue_2', { kind: 'chain', message: 'chain', opensAt: null }],
])

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
  // an app Issue behind a work repo's owner gate: its root's words are the work repo's
  await open('issue_1', 'secret', 'the acme rollout')
  await db.sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
    VALUES ('issue_1', 'owner', 'rotate the acme key', 'plan', ${NOW})`
  await open('issue_2', 'app', 'after the gate')
  await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
    VALUES ('issue_2', 'issue_1', 'after', ${NOW})`
  await open('issue_3', 'app', 'free to start')
})
afterAll(() => db.stop())

test('a needs answer with its roadmap reads the chain once', async () => {
  const { sql, chains } = counting()
  const needs = await readNeeds(sql, NOW, {
    queue: reasons,
    roadmap: { plans: async () => [], groups: { order: [], of: () => 'Other' }, productsFile: {} },
  })
  expect(needsModel(needs, { redact: false }).items.find((item) => item.issue === 'issue_1')?.holds.issues).toEqual([
    'issue_2',
  ])
  expect(chains()).toBe(1)
})

const pulse = (sql: SQL, redact: boolean) =>
  readPulseModel({ sql, queueReasons: async () => reasons, productsFile: '/nonexistent' }, { now: NOW, redact })

test('a pulse answer reads the chain once', async () => {
  const { sql, chains } = counting()
  const model = await pulse(sql, false)
  expect(chains()).toBe(1)
  expect(model.runway.dated.find((l) => l.ref === 'issue_2')?.why).toContain('rotate the acme key')
})

test('a redacted pulse adds the redacted chain and names nothing of a work repo', async () => {
  const { sql, chains } = counting()
  const model = await pulse(sql, true)
  expect(chains()).toBe(2)
  expect(model.runway.dated.find((l) => l.ref === 'issue_2')?.why).toStartWith('owner gate')
  expect(JSON.stringify(model)).not.toMatch(/acme|secret/)
  const { horizon } = await pulse(db.sql, false)
  expect(model.horizon).toEqual(horizon)
})

test('a redacted read takes the chain already read and names nothing of a work repo', async () => {
  const { sql, chains } = counting()
  const { redactedFor } = await readChainRead(sql, { now: NOW })
  const options = { now: NOW, redact: true, explain: true, groups: { order: [], of: () => 'Other' }, productsFile: {} }
  const taken = await readReady(sql, { ...options, redactedChain: redactedFor })
  expect(chains()).toBe(1)
  expect(taken).toEqual(await readReady(db.sql, options))
  const chain = redactedFor(await loadOpenProjects(db.sql))
  expect(chain).toEqual(await readChain(db.sql, NOW, { redact: true }))
  expect(JSON.stringify([taken, chain])).not.toMatch(/acme|secret/)
})

test('the kpis answer is kept per days', async () => {
  let reads = 0
  const app = createApp({
    tokens: {
      owner: OWNER,
      agent: 'agent-token-0123456789',
      machine: 'door-token-0123456789',
      read: 'read-token-0123456789',
    },
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql: db.sql,
      now: () => {
        reads++
        return NOW
      },
    },
  })
  const get = async (days: number) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/kpis?days=${days}`, { headers: { authorization: `Bearer ${OWNER}` } }),
    )
    expect(response.status).toBe(200)
    return response.json()
  }
  const [first, beside] = await Promise.all([get(7), get(7)])
  expect(beside).toEqual(first)
  expect(await get(7)).toEqual(first)
  expect(reads).toBe(1)
  expect(await get(3)).toMatchObject({ days: 3 })
  expect(reads).toBe(2)
})

test('the health probe asks for the queue only when nothing moved in the window', async () => {
  let asked = 0
  const queue = async () => {
    asked++
    return reasons
  }
  expect(await readIdleFacts(db.sql, { now: NOW, queue })).toEqual({ ready: 1, lastMoveAt: null })
  expect(asked).toBe(1)
  expect(await readIdleFacts(db.sql, { now: NOW, queue: async () => null })).toBeNull()

  const at = new Date(NOW.getTime() - HOUR)
  await event('issue_3', 'lead_started', 2, 'working', at)
  expect(await readIdleFacts(db.sql, { now: NOW, queue })).toEqual({ ready: null, lastMoveAt: at.toISOString() })
  expect(asked).toBe(1)
  // the same move past the window counts no more
  await readIdleFacts(db.sql, { now: new Date(at.getTime() + IDLE_DEAD_MS), queue })
  expect(asked).toBe(2)
})
