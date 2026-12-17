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

const flowOf = async (app: ReturnType<typeof createApp>) => {
  const response = await app.handle(
    new Request('http://localhost/v1/flow', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
  )
  expect(response.status).toBe(200)
  return JSON.stringify(await response.json())
}
const newApp = () =>
  createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW },
  })

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

test('GET /v1/flow reuses a finished answer for the polls that follow it, and a new app reads the write', async () => {
  const app = newApp()
  const before = await flowOf(app)
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9', 'app', 'queued', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('event_9', 'issue_9', 'key_9', 'filed', ${JSON.stringify({ repo: 'app', title: 'Flow probe', kind: 'feature', origin: 'you' })}::text::jsonb, 'factory', now(), 'applied', 1, 'queued')`
  expect(await flowOf(app)).toBe(before)
  expect(await flowOf(newApp())).not.toBe(before)
})
