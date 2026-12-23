import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { loopReads } from '../../src/read/loops.ts'

/**
 * `digestIssues(since)` over a real Postgres. A closed Issue is in the digest when it closed at or after `since` (its
 * `closed_at`, the applied event that closed it), an open one always: one closed before `since`, one closed at it and one
 * closed after it hold the cut; the answer's `at` is the close.
 */
const NOW = new Date('2026-12-20T12:00:00Z')
const SINCE = new Date(NOW.getTime() - 7 * 24 * 3_600_000)
const HOUR = 3_600_000

let db: TestCluster
let keys = 0

async function issue(id: string, state: 'queued' | 'closed', filedAt: Date, closedAt: Date | null) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome, kind, filed_at, closed_at)
    VALUES (${id}, 'app', ${state}, ${closedAt ? 2 : 1}, ${closedAt ? 'done' : null}, 'feature', ${filedAt}, ${closedAt})`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, 'filed', ${JSON.stringify({ repo: 'app', title: `Title of ${id}`, kind: 'feature' })}::text::jsonb,
      'factory', ${filedAt}, 'applied', 1, null, 'queued')`
  if (closedAt === null) return
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, 'closed', '{}'::jsonb, 'factory', ${closedAt}, 'applied', 2, 'working', 'closed')`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const filed = new Date(SINCE.getTime() - 24 * HOUR)
  await issue('issue_101', 'closed', filed, new Date(SINCE.getTime() - HOUR))
  await issue('issue_102', 'closed', filed, SINCE)
  await issue('issue_103', 'closed', filed, new Date(SINCE.getTime() + HOUR))
  await issue('issue_104', 'queued', filed, null)
  // a row the projection wrote no columns for (kind, closed_at unset) answers the same from its events
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES ('issue_105', 'app', 'closed', 2, 'done')`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('event_105f', 'issue_105', 'key_105f', 'filed', '{"repo":"app","title":"Title of issue_105","kind":"feature"}'::jsonb, 'factory', ${filed}, 'applied', 1, NULL, 'queued')`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('event_105c', 'issue_105', 'key_105c', 'closed', '{}'::jsonb, 'factory', ${new Date(SINCE.getTime() + 2 * HOUR)}, 'applied', 2, 'working', 'closed')`
})
afterAll(() => db.stop())

test('a closed Issue is in the digest when it closed at or after since, an open one always', async () => {
  const digest = await loopReads(db.sql).digestIssues(SINCE)
  expect(digest.map((i) => String(i.id))).toEqual(['issue_102', 'issue_103', 'issue_104', 'issue_105'])
  expect(digest.find((i) => i.id === 'issue_102')?.at).toEqual(SINCE)
  expect(digest.find((i) => i.id === 'issue_103')?.at).toEqual(new Date(SINCE.getTime() + HOUR))
  expect(digest.find((i) => i.id === 'issue_105')?.at).toEqual(new Date(SINCE.getTime() + 2 * HOUR))
  expect(digest.find((i) => i.id === 'issue_104')?.at).toEqual(new Date(SINCE.getTime() - 24 * HOUR))
})

test('one millisecond later since drops the Issue that closed at the old since', async () => {
  const digest = await loopReads(db.sql).digestIssues(new Date(SINCE.getTime() + 1))
  expect(digest.map((i) => String(i.id))).toEqual(['issue_103', 'issue_104', 'issue_105'])
})

test('the row carries the kind, the filed title and the state of the Issue', async () => {
  const digest = await loopReads(db.sql).digestIssues(SINCE)
  const open = digest.find((i) => i.id === 'issue_104')
  expect(open).toMatchObject({ repo: 'app', state: 'queued', title: 'Title of issue_104', kind: 'feature' })
})
