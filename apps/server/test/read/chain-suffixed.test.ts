import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { readChain } from '../../src/read/chain.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** A project stored under a collision suffix names its own rows by its yaml name: a row after `x:b` keeps its edge in the chain. */
const NOW = new Date('2026-12-07T12:00:00Z')
let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

test('a suffixed project reads its own after refs by its yaml name: a row shows its edge to the row it waits for', async () => {
  const { sql } = db
  const plan = { version: 1, rows: [{ key: 'a', after: ['x:b'] }, { key: 'b' }] }
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
    VALUES ('x~1a2b3c4d', '/src/x-second', 'file', ${JSON.stringify({ name: 'x' })}::text::jsonb,
      ${JSON.stringify(plan)}::text::jsonb, 'master', ${NOW})`

  const chain = await readChain(sql, NOW)

  expect(chain.edges.map((e) => [e.from, e.to])).toEqual([['row:x~1a2b3c4d:a', 'row:x~1a2b3c4d:b']])
})
