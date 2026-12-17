import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'

const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-17T09:00:00Z')
let db: TestCluster

const newApp = () =>
  createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW },
  })
/** a Console poll sends `x-factory-poll`; a CLI read sends nothing */
const bodyOf = async (app: ReturnType<typeof newApp>, path: string, poll: boolean) => {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKENS.owner}` }
  if (poll) headers['x-factory-poll'] = '1'
  const response = await app.handle(new Request(`http://localhost${path}`, { headers }))
  expect(response.status).toBe(200)
  return JSON.stringify(await response.json())
}
/** a write each polled read sees: an Issue filed and queued, an errand it raised that reached the owner, and a project */
const write = async (n: number) => {
  const at = new Date(NOW.getTime() - 60_000)
  const issue = `issue_${n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'queued', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${n}`}, ${issue}, ${`key_${n}`}, 'filed', ${JSON.stringify({ repo: 'app', title: 'Probe', kind: 'feature', origin: 'you' })}::text::jsonb,
      'factory', ${at}, 'applied', 1, 'queued')`
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
    VALUES (${`errand_${n}`}, ${`k${n}`}, ${issue}, 1, 'Probe errand', ${at}, ${at})`
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES (${`project${n}`}, ${`/w/project${n}`}, 'file', '{}'::jsonb)`
}

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

for (const [index, path] of ['/v1/needs', '/v1/flow', '/v1/pulse', '/v1/friction', '/v1/projects'].entries()) {
  test(`GET ${path}: a poll is served the finished answer; a CLI read on the same app and a new app read the write`, async () => {
    const app = newApp()
    const first = await bodyOf(app, path, true)
    await write(10 + index)
    expect(await bodyOf(app, path, true)).toBe(first)
    expect(await bodyOf(app, path, false)).not.toBe(first)
    expect(await bodyOf(newApp(), path, true)).not.toBe(first)
  })
}

test('a write of a lead answered through the app leaves the kept answer', async () => {
  const app = newApp()
  const path = '/v1/needs'
  const first = await bodyOf(app, path, true)
  await write(30)
  const answered = await app.handle(
    new Request('http://localhost/v1/issues/issue_probe/defer', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKENS.agent}`, 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  expect(answered.status).toBeLessThan(500)
  expect(await bodyOf(app, path, true)).toBe(first)
})

test('a write of the owner answered through the app ends the kept answer, also for a route mounted before the read models', async () => {
  const app = newApp()
  const path = '/v1/needs'
  const first = await bodyOf(app, path, true)
  await write(20)
  expect(await bodyOf(app, path, true)).toBe(first)
  const answered = await app.handle(
    new Request('http://localhost/v1/decisions/decision_probe/take-default', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKENS.owner}`, 'content-type': 'application/json' },
      body: '{}',
    }),
  )
  expect(answered.status).toBeLessThan(500)
  expect(await bodyOf(app, path, true)).not.toBe(first)
})
