import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import { loadMigrations, type Migration, migrate } from '../src/adapters/postgres/migrate.ts'
import { acquireProcessLock, PROCESS_LOCK_WAIT_MS } from '../src/adapters/postgres/process-lock.ts'
import { connect } from '../src/adapters/postgres/connection.ts'
import { LOCKS } from '../src/adapters/postgres/locks.ts'

let db: TestCluster

beforeAll(async () => {
  db = await startTestCluster()
})

afterAll(async () => {
  await db.stop()
})

const m = (name: string, text: string): Migration => ({ name, text })

/** The error a promise rejects with; fails the test when it resolves. */
async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('expected a rejection')
}

describe('migrate', () => {
  beforeEach(async () => {
    await db.sql`DROP SCHEMA IF EXISTS factory CASCADE`
  })

  test("the release's migrations apply once into schema factory", async () => {
    const migrations = await loadMigrations()
    expect(migrations[0]?.name).toBe('0001_schema.sql')
    expect(await migrate(db.sql, migrations)).toEqual(migrations.map((x) => x.name))
    expect(await migrate(db.sql, migrations)).toEqual([])
    const [schema] = await db.sql`SELECT obj_description('factory'::regnamespace) AS comment`
    expect(String(schema?.comment)).toContain('software-factory')
  })

  test('the tables the cycle stopped using are dropped and the ledgers that took their rows stay', async () => {
    await migrate(db.sql, await loadMigrations())
    const names = [
      'import_issues',
      'import_events',
      'admission_shadow',
      'selfwatch_findings',
      'throughput_findings',
      'queue_asks',
    ]
    const present: { table_name: string }[] =
      await db.sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'factory' AND table_name IN ${db.sql([...names, 'loop_findings', 'loop_calls'])}`
    expect(present.map((r) => r.table_name).sort()).toEqual(['loop_calls', 'loop_findings'])
  })

  test('a queue state stored as pace runs after the migration, and the table takes run and drain only', async () => {
    const migrations = await loadMigrations()
    await migrate(
      db.sql,
      migrations.filter((x) => x.name < '1087_queue_pace_leaves.sql'),
    )
    await db.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('app', 'pace', now()), ('lab', 'drain', now())`
    await migrate(db.sql, migrations)
    const rows: unknown[] = await db.sql`SELECT project, state FROM factory.capacity_queue_states ORDER BY project`
    expect([...rows]).toEqual([
      { project: 'app', state: 'run' },
      { project: 'lab', state: 'drain' },
    ])
    expect(
      await rejection(db.sql`UPDATE factory.capacity_queue_states SET state = 'pace' WHERE project = 'lab'`.execute()),
    ).toContain('capacity_queue_states_state_check')
  })

  test('two copies at once: the advisory lock serializes them, each migration applies once', async () => {
    const migrations = [m('0001_a.sql', 'CREATE TABLE factory.a (id int)')]
    const [first, second] = await Promise.all([migrate(db.sql, migrations), migrate(db.sql, migrations)])
    expect([...(first ?? []), ...(second ?? [])]).toEqual(['0001_a.sql'])
  })

  test('an unqualified name fails: migrations run with an empty search_path', async () => {
    expect(await rejection(migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE a (id int)')]))).toContain(
      'no schema has been selected',
    )
    const [row] = await db.sql`SELECT to_regclass('public.a') IS NULL AS absent`
    expect(row?.absent).toBe(true)
  })

  test('an applied migration that was edited refuses the start', async () => {
    await migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE factory.a (id int)')])
    expect(await rejection(migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE factory.a (id bigint)')]))).toContain(
      'edited after it was applied',
    )
  })

  test('an applied migration missing from the release refuses the start', async () => {
    await migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE factory.a (id int)')])
    expect(await rejection(migrate(db.sql, []))).toContain('missing from this release')
  })

  test('a schema ahead of the release (names past its newest file) applies nothing and says which', async () => {
    const a = m('0001_a.sql', 'CREATE TABLE factory.a (id int)')
    const b = m('0002_b.sql', 'CREATE TABLE factory.b (id int)')
    await migrate(db.sql, [a, b])
    for (const dryRun of [false, true]) {
      const ahead: string[][] = []
      expect(await migrate(db.sql, [a], { dryRun, onAhead: (names) => ahead.push(names) })).toEqual([])
      expect(ahead).toEqual([['0002_b.sql']])
    }
    // the same ledger still refuses an edited migration and a missing one before the release's newest
    const edited = m('0001_a.sql', 'CREATE TABLE factory.a (id bigint)')
    expect(await rejection(migrate(db.sql, [edited]))).toContain('edited after it was applied')
    expect(await rejection(migrate(db.sql, [b]))).toContain('0001_a.sql is applied but missing from this release')
  })

  test('a pending migration behind a schema that is ahead is refused', async () => {
    const a = m('0001_a.sql', 'CREATE TABLE factory.a (id int)')
    await migrate(db.sql, [a, m('0003_c.sql', 'CREATE TABLE factory.c (id int)')])
    expect(await rejection(migrate(db.sql, [a, m('0002_b.sql', 'SELECT 1')]))).toContain('sorts before the applied')
  })

  test('a new migration that sorts before an applied one refuses the start', async () => {
    await migrate(db.sql, [m('0002_b.sql', 'CREATE TABLE factory.b (id int)')])
    expect(
      await rejection(
        migrate(db.sql, [
          m('0001_a.sql', 'CREATE TABLE factory.a (id int)'),
          m('0002_b.sql', 'CREATE TABLE factory.b (id int)'),
        ]),
      ),
    ).toContain('sorts before the applied')
  })

  test("the old core's ledger (no checksum column) refuses the start", async () => {
    await db.sql`CREATE SCHEMA factory`
    await db.sql`CREATE TABLE factory.schema_migrations (name text PRIMARY KEY)`
    expect(await rejection(migrate(db.sql, await loadMigrations()))).toContain('old core schema')
  })

  test('a dry run names what would apply and leaves nothing, and a refused migration fails it as the start would', async () => {
    await migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE factory.a (id int)')])
    const next = [
      m('0001_a.sql', 'CREATE TABLE factory.a (id int)'),
      m('0002_b.sql', 'CREATE TABLE factory.b (id int)'),
    ]
    expect(await migrate(db.sql, next, { dryRun: true })).toEqual(['0002_b.sql'])
    const [row] = await db.sql`SELECT to_regclass('factory.b') IS NULL AS absent`
    expect(row?.absent).toBe(true)
    expect(await migrate(db.sql, next)).toEqual(['0002_b.sql'])
    const broken = [...next, m('0003_c.sql', 'SELECT nope')]
    expect(await rejection(migrate(db.sql, broken, { dryRun: true }))).toContain('nope')
  })

  test('a dry run that cannot get a lock the live server holds gives up (55P03) instead of queueing behind it', async () => {
    await migrate(db.sql, [m('0001_a.sql', 'CREATE TABLE factory.a (id int)')])
    const next = [
      m('0001_a.sql', 'CREATE TABLE factory.a (id int)'),
      m('0002_b.sql', 'ALTER TABLE factory.a ADD COLUMN x int'),
    ]
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked: () => void = () => {}
    const taken = new Promise<void>((resolve) => {
      locked = resolve
    })
    const holder = db.sql.begin(async (tx) => {
      await tx`LOCK TABLE factory.a IN ACCESS SHARE MODE`
      await tx`LOCK TABLE factory.a IN ACCESS EXCLUSIVE MODE`
      locked()
      await held
    })
    await taken
    const started = Date.now()
    let state: unknown
    try {
      await migrate(db.sql, next, { dryRun: true })
    } catch (error) {
      state = (error as { errno?: unknown }).errno
    }
    release()
    await holder
    expect(state).toBe('55P03')
    expect(Date.now() - started).toBeLessThan(15_000)
  })

  test('a failing migration applies nothing', async () => {
    const migrations = [m('0001_a.sql', 'CREATE TABLE factory.a (id int)'), m('0002_b.sql', 'SELECT nope')]
    expect(await rejection(migrate(db.sql, migrations))).toContain('nope')
    const [row] = await db.sql`SELECT to_regclass('factory.a') IS NULL AS absent`
    expect(row?.absent).toBe(true)
  })
})

describe('acquireProcessLock', () => {
  test('a second copy waits as long as it is told, then gets nothing', async () => {
    const first = await acquireProcessLock(db.sql, { waitMs: 0 })
    expect(first).toBeDefined()
    const started = Date.now()
    const second = await acquireProcessLock(db.sql, { waitMs: 400, retryMs: 50 })
    expect(second).toBeUndefined()
    expect(Date.now() - started).toBeGreaterThanOrEqual(400)
    await first?.release()
  })

  test('a copy that waits gets the lock once the holder lets go', async () => {
    const first = await acquireProcessLock(db.sql, { waitMs: 0 })
    setTimeout(() => void first?.release(), 200)
    const second = await acquireProcessLock(db.sql, { waitMs: 5_000, retryMs: 50 })
    expect(second).toBeDefined()
    await second?.release()
  })

  test('the watchdog reports a lock lost with its connection', async () => {
    const lost: string[] = []
    const lock = await acquireProcessLock(db.sql, { waitMs: 0, checkMs: 50, onLost: (reason) => lost.push(reason) })
    await db.sql`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND objid = ${LOCKS.process} AND granted`
    for (let i = 0; i < 40 && !lost.length; i++) await Bun.sleep(50)
    expect(lost).toHaveLength(1)
    await lock?.release().catch(() => {})
  })

  test('the default wait is 45 s', () => {
    expect(PROCESS_LOCK_WAIT_MS).toBe(45_000)
  })
})

test('a migration that reuses another one’s number is refused, and the shipped files load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'migrations-'))
  try {
    await writeFile(join(dir, '0001_a.sql'), 'SELECT 1')
    await writeFile(join(dir, '0001_b.sql'), 'SELECT 1')
    expect(await rejection(loadMigrations(dir))).toContain('0001_b.sql reuses the number of 0001_a.sql')
  } finally {
    await rm(dir, { recursive: true })
  }
  expect((await loadMigrations()).length).toBeGreaterThan(0)
})

describe('connect session timeouts', () => {
  test('a statement past statement_timeout fails', async () => {
    const sql = connect(db.url, { statementMs: 300 })
    try {
      expect(await rejection(sql`SELECT pg_sleep(3)`)).toContain('statement timeout')
    } finally {
      await sql.close()
    }
  })

  test('a lock wait past lock_timeout fails', async () => {
    const sql = connect(db.url, { statementMs: 10_000, lockMs: 300 })
    const holder = await db.sql.reserve()
    try {
      await holder`SELECT pg_advisory_lock(7093999)`
      expect(await rejection(sql`SELECT pg_advisory_lock(7093999)`)).toContain('lock timeout')
    } finally {
      await holder`SELECT pg_advisory_unlock(7093999)`
      await holder.release()
      await sql.close()
    }
  })

  test('migrate is exempt from the statement timeout', async () => {
    await db.sql`DROP SCHEMA IF EXISTS factory CASCADE`
    const sql = connect(db.url, { statementMs: 200 })
    try {
      await migrate(sql, [m('0001_slow.sql', 'SELECT pg_sleep(0.6); CREATE TABLE factory.slow (id int)')])
    } finally {
      await sql.close()
    }
  })
})
