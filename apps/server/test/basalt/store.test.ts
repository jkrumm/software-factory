import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { postgresDriftStore } from '../../src/adapters/postgres/basalt-store.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { diffOf, type DriftParts, hashOf } from '../../src/domains/basalt/drift.ts'

/** The drift table on a real Postgres: the newest run comes back as it was written. */
let db: TestCluster

beforeAll(async () => {
  db = await startTestCluster()
  await migrate(db.sql, await loadMigrations())
})
afterAll(() => db.stop())

const parts: DriftParts = {
  npm: { 'basalt-ui': '3.13.0' },
  pins: { argo: { 'basalt-ui': '3.12.0' } },
  basaltHead: { argo: 'a'.repeat(40) },
  waivers: { argo: { total: 3, withUpstream: 1 } },
  libraries: { 'basalt-ui': { tag: 'v3.13.0', commitsPast: 0, fragments: 0 } },
  issues: [{ id: 'issue_1', project: 'basalt-ui', state: 'queued', waiting: false, adoption: false }],
  handoffs: [],
}

test('a stored run is read back with its parts and diff; the newest one wins', async () => {
  const store = postgresDriftStore(db.sql)
  expect(await store.checkedDay()).toBeNull()
  await store.markDay('2026-12-06')
  await store.markDay('2026-12-07')
  expect(await store.checkedDay()).toBe('2026-12-07')
  expect(await store.latest()).toBeNull()
  const first = { at: new Date('2026-12-06T07:00:00Z'), hash: hashOf(parts), parts, diff: diffOf(null, parts) }
  await store.record(first)
  expect(await store.latest()).toEqual(first)
  const next = { ...parts, npm: { 'basalt-ui': '3.14.0' } }
  const second = { at: new Date('2026-12-07T07:00:00Z'), hash: hashOf(next), parts: next, diff: diffOf(parts, next) }
  await store.record(second)
  expect(await store.latest()).toEqual(second)
})
