// scans: apps/server/migrations
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresThreadStore } from '../src/adapters/postgres/thread-store.ts'
import { startMigratedCluster } from './support/migrated-cluster.ts'

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})

// The runner looks every two seconds, over a table that only grows: the look must read the open messages alone.
test('due() reads the open messages by their partial index', async () => {
  await db.sql`INSERT INTO factory.threads (thread, made_id, made_at) OVERRIDING SYSTEM VALUE SELECT g, 'c' || g, now() FROM generate_series(1, 20) g`
  await db.sql`
    INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at, answered_at)
    SELECT 'm' || g, 1 + g % 20, 'owner', 'message', 'words', now(), now() FROM generate_series(1, 20000) g`
  await db.sql`
    INSERT INTO factory.thread_messages (id, thread, author, kind, text, stored_at)
    VALUES ('open', 1, 'owner', 'comment', 'words', now())`
  await db.sql`ANALYZE factory.thread_messages`

  const { due, scans } = await db.sql.begin(async (tx) => {
    const due = await postgresThreadStore(tx).due()
    const [row] = await tx`
      SELECT pg_stat_get_xact_numscans('factory.thread_messages_unanswered'::regclass)::int AS scans`
    return { due, scans: row.scans as number }
  })

  expect(due.map((one) => [one.thread, one.open.length])).toEqual([[1, 1]])
  expect(scans).toBeGreaterThan(0)
})
