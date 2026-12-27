import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { postgresDriftStore } from '../../src/adapters/postgres/basalt-store.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { diffOf, type DriftParts, hashOf } from '../../src/domains/basalt/drift.ts'
import { key } from '../../src/kernel/keys.ts'
import { basaltTrialsReader } from '../../src/read/basalt-issues.ts'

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

test('the closed-done page trials come newest week first, each with its newest Report', async () => {
  const trial = async (n: number, week: number, state: 'closed' | 'queued', outcome: string | null) => {
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
      VALUES (${`issue_${n}`}, 'basalt-ui', ${state}, ${outcome}, 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_${n}`}, ${`issue_${n}`}, ${key('request', `page-trial:${week}`)}, 'filed', '{}', 'factory', now(), 'applied', 1, 'settling')`
  }
  const report = async (n: number, title: string) => {
    await db.sql`INSERT INTO factory.artifacts (id, key, repo, kind, title, format, author, created_at)
      VALUES (${`artifact_${n}`}, ${`artifact-${n}`}, 'basalt-ui', 'report', ${title}, 'markdown', 'lead', now())`
    await db.sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
      VALUES (${`artifact_${n}`}, 1, ${`revision-${n}`}, ${`blob-${n}`}, 'x', 1, now())`
  }
  await trial(1, 1, 'closed', 'done')
  await trial(2, 2, 'closed', 'done')
  await trial(3, 3, 'closed', 'dropped')
  await trial(4, 4, 'queued', null)
  await trial(5, 10, 'closed', 'done')
  await report(1, 'Page trial 1: overview')
  await report(5, 'Page trial 10: chart-answers')

  expect(await basaltTrialsReader(db.sql)(8)).toEqual([
    { week: 10, blob: 'blob-5' },
    { week: 2, blob: null },
    { week: 1, blob: 'blob-1' },
  ])
})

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
