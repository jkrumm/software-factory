import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { connect } from '../src/adapters/postgres/connection.ts'
import { postgresUnitOfWork } from '../src/adapters/postgres/unit-of-work.ts'
import { createApp } from '../src/api/app.ts'
import type { CheckpointUses } from '../src/app/checkpoints-uses.ts'
import { databaseFault } from '../src/kernel/database-fault.ts'
import { err, ok, portError } from '../src/kernel/result.ts'
import { boundedRead } from '../src/read/bounded.ts'

let db: TestCluster
let pool: SQL

beforeAll(async () => {
  db = await startTestCluster()
  pool = connect(db.url)
  await db.sql`CREATE TABLE held (id int PRIMARY KEY, n int NOT NULL)`
  await db.sql`INSERT INTO held VALUES (1, 0)`
})

afterAll(async () => {
  await pool.close()
  await db.stop()
})

const unit = () => postgresUnitOfWork(pool, (tx) => ({ tx }))

describe('a transaction of the unit of work', () => {
  test('one that waits past its lock timeout answers a timeout PortError', async () => {
    const holds = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const first = unit().run(async ({ tx }) => {
      await tx`UPDATE held SET n = 1 WHERE id = 1`
      holds.resolve()
      await release.promise
      return ok('held')
    })
    await holds.promise
    const second = await unit().run(async ({ tx }) => {
      await tx`SET LOCAL lock_timeout = '50ms'`
      await tx`UPDATE held SET n = 2 WHERE id = 1`
      return ok('written')
    })
    release.resolve()
    expect(second).toMatchObject({
      ok: false,
      error: { kind: 'timeout', detail: 'the database did not answer in time' },
    })
    expect(await first).toEqual(ok('held'))
  })

  test('a constraint violation stays a thrown bug', async () => {
    const insert = unit().run(async ({ tx }) => {
      await tx`INSERT INTO held VALUES (1, 0)`
      return ok('written')
    })
    const thrown = await insert.then(
      () => null,
      (error: unknown) => error,
    )
    expect(thrown).toMatchObject({ errno: '23505' })
    expect(databaseFault(thrown)).toBeNull()
  })
})

describe('the artifact reads of the read token', () => {
  test('a database that did not answer is a 503, never a missing artifact', async () => {
    const tokens = { owner: 'owner-token', read: 'read-token' }
    const app = createApp({
      tokens,
      health: { read: () => Promise.reject(new Error('unused')) },
      checkpoints: {
        artifact: async () => err(portError('timeout', 'the database did not answer in time')),
      } as unknown as CheckpointUses,
    })
    const id = 'artifact_00000000-0000-7000-8000-000000000000'
    for (const path of [`/v1/artifacts/${id}`, `/v1/artifacts/${id}/view`]) {
      const response = await app.handle(
        new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${tokens.read}` } }),
      )
      expect([path, response.status]).toEqual([path, 503])
    }
  })
})

describe('databaseFault', () => {
  test("a bounded read's cancelled statement is a timeout", async () => {
    const error = await boundedRead(pool, 1, (tx) => tx`SELECT pg_sleep(0.2)`).then(
      () => null,
      (thrown: unknown) => thrown,
    )
    expect(error).toMatchObject({ errno: '57014' })
    expect(databaseFault(error)).toBe('timeout')
  })

  test('the other faults by shape, and everything else null', () => {
    expect(databaseFault({ errno: '55P03' })).toBe('timeout')
    expect(databaseFault({ errno: '40P01' })).toBe('timeout')
    expect(databaseFault({ errno: '57P01' })).toBe('gone')
    expect(databaseFault({ code: 'ERR_POSTGRES_CONNECTION_CLOSED' })).toBe('gone')
    expect(databaseFault({ code: 'ERR_POSTGRES_CONNECTION_TIMEOUT' })).toBe('gone')
    expect(databaseFault({ errno: '23505', code: 'ERR_POSTGRES_SERVER_ERROR' })).toBeNull()
    expect(databaseFault(new RangeError('no'))).toBeNull()
    expect(databaseFault(undefined)).toBeNull()
  })
})
