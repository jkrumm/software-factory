// scans: apps/server/migrations
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { postgresStoryStore } from '../../src/adapters/postgres/story-store.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.session_story (session, key, kind, from_at, to_at, text)
    SELECT 'thread-' || (g % 50), 'filler:' || g, 'sentence', now(), now(), 'filler ' || g
    FROM generate_series(1, 20000) g`
  await db.sql`INSERT INTO factory.session_story (session, key, kind, from_at, to_at, text) VALUES
    ('thread-7', 'said:1', 'sentence', now() - interval '5 minutes', now() - interval '5 minutes', 'The old one.'),
    ('thread-7', 'said:2', 'sentence', now(), now(), 'The last one.')`
  await db.sql`ANALYZE factory.session_story`
})

afterAll(() => db.stop())

/** The tagged-template calls a store makes on `sql`, as their text and values: a plan is read of the statement that runs. */
function recording(sql: SQL) {
  const statements: { text: string; values: unknown[] }[] = []
  const tx = new Proxy(sql, {
    apply(target, self, args: unknown[]) {
      const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]]
      const text = strings.reduce((acc, part, i) => (i === 0 ? part : `${acc}$${i}${part}`), '')
      statements.push({ text, values })
      return Reflect.apply(target, self, args)
    },
  })
  return { tx, statements }
}

describe('the last sentence of a session', () => {
  test('is the newest sentence that session stored', async () => {
    expect((await postgresStoryStore(db.sql).lastSentence('thread-7'))?.text).toBe('The last one.')
  })

  test('is found without a walk over the whole table by its key', async () => {
    const { tx, statements } = recording(db.sql)
    await postgresStoryStore(tx).lastSentence('thread-7')
    const statement = statements[0]
    if (!statement) throw new Error('lastSentence issued no statement')
    const plan: { 'QUERY PLAN': string }[] = await db.sql.unsafe(
      `EXPLAIN (COSTS OFF) ${statement.text}`,
      statement.values as never[],
    )
    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).not.toContain('session_story_pkey')
  })
})
