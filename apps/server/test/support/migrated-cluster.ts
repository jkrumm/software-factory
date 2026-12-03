import { startTestCluster, type TestCluster, type TestClusterOptions } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'

/** A test database with every migration of this tree applied. A test of the migrations themselves starts an empty `startTestCluster()`. */
export async function startMigratedCluster(options: Pick<TestClusterOptions, 'own'> = {}): Promise<TestCluster> {
  const migrations = await loadMigrations()
  return startTestCluster({
    ...options,
    prepare: async (sql) => {
      await migrate(sql, migrations)
      const seeded = await sql`
        SELECT tablename FROM pg_tables
        WHERE schemaname = 'factory' AND tablename <> 'schema_migrations'
          AND (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text::int > 0`
      if (seeded.length > 0)
        throw new Error(
          `a migration seeds rows into ${seeded.map((r: { tablename: string }) => r.tablename).join(', ')}: resetMigrated empties every table, so it must put them back`,
        )
    },
  })
}

/**
 * The migrated schema with no rows, as a test's `beforeEach` wants it: every table emptied (`schema_migrations` keeps its
 * record; `startMigratedCluster` refuses a migration that seeds a row, which this would remove) and
 * every sequence back at its start, in the 10 ms that dropping the schema and applying the migrations again took 0.7 s.
 */
export async function resetMigrated(sql: SQL): Promise<void> {
  await sql`DO $$
    DECLARE tables text; seq record;
    BEGIN
      SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO tables
        FROM pg_tables WHERE schemaname = 'factory' AND tablename <> 'schema_migrations';
      EXECUTE 'TRUNCATE ' || tables || ' RESTART IDENTITY CASCADE';
      FOR seq IN SELECT schemaname, sequencename FROM pg_sequences WHERE schemaname = 'factory' LOOP
        EXECUTE format('ALTER SEQUENCE %I.%I RESTART', seq.schemaname, seq.sequencename);
      END LOOP;
    END $$`.simple()
}
