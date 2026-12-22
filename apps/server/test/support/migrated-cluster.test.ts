import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from './migrated-cluster.ts'

let db: TestCluster
beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})

const ROW = "INSERT INTO factory.step_costs (at, name, duration_ms, wait_ms) VALUES (now(), 'step', 1, 1)"

/** What holds a row or a moved sequence. */
const left = async (): Promise<string[]> => {
  const rows: { name: string }[] = await db.sql`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'factory' AND tablename <> 'schema_migrations'
      AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text::int > 0
    UNION ALL SELECT sequencename FROM pg_sequences WHERE schemaname = 'factory' AND last_value IS NOT NULL`
  return rows.map((row) => row.name)
}

test('a reset empties every written table and puts every moved sequence back, also one a rolled-back write moved', async () => {
  await db.sql.unsafe(ROW)
  expect(await left()).toEqual(['step_costs', 'step_costs_id_seq'])
  await resetMigrated(db.sql)
  expect(await left()).toEqual([])
  const rolledBack = db.sql.begin(async (tx) => {
    await tx.unsafe(ROW)
    throw new Error('undo')
  })
  await expect(rolledBack).rejects.toThrow('undo')
  expect(await left()).toEqual(['step_costs_id_seq'])
  await resetMigrated(db.sql)
  expect(await left()).toEqual([])
})
