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
const bodyOf = async (app: ReturnType<typeof createApp>, path: string) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
  )
  expect(response.status).toBe(200)
  return JSON.stringify(await response.json())
}
/** a write each polled read sees: an Issue filed and queued, and an errand it raised that reached the owner */
const write = async (n: number) => {
  const at = new Date(NOW.getTime() - 60_000)
  const issue = `issue_${n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'app', 'queued', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${n}`}, ${issue}, ${`key_${n}`}, 'filed', ${JSON.stringify({ repo: 'app', title: 'Probe', kind: 'feature', origin: 'you' })}::text::jsonb,
      'factory', ${at}, 'applied', 1, 'queued')`
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
    VALUES (${`errand_${n}`}, ${`k${n}`}, ${issue}, 1, 'Probe errand', ${at}, ${at})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

/** one answer is reused for the polls that follow it on the same app; a new app reads the write */
for (const [index, path] of ['/v1/needs', '/v1/flow', '/v1/pulse', '/v1/friction'].entries()) {
  test(`GET ${path} reuses a finished answer: a write is read by a new app, not by the app that kept it`, async () => {
    const app = newApp()
    const first = await bodyOf(app, path)
    await write(10 + index)
    expect(await bodyOf(app, path)).toBe(first)
    expect(await bodyOf(newApp(), path)).not.toBe(first)
  })
}
