import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { healthOf } from '../../src/read/health.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const TOKENS = { owner: 'owner-token', agent: 'agent-token', read: 'read-token' }

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
})

afterAll(async () => {
  await db.stop()
})

describe('GET /v1/errands/:id', () => {
  const app = () => {
    // reading and requesting need the store, the clock and the ids only
    const deps = {
      uow: postgresUnitOfWork(db.sql, (tx) => ({
        work: postgresWorkStore(tx),
        checkpoints: postgresCheckpointStore(tx),
        errands: postgresErrandStore(tx),
        later: postgresLaterStore(tx),
      })),
      clock: fixedClock('2026-03-01T12:00:00Z'),
      ids: sequentialIds(),
    } as unknown as Parameters<typeof checkpointUses>[0]
    return createApp({
      tokens: TOKENS,
      health: {
        read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
      },
      checkpoints: checkpointUses(deps),
      log: () => {},
    })
  }

  test('answers the Errand the list returns, to a lead and never to the read token; an unknown id is 404', async () => {
    const server = app()
    const call = (method: string, path: string, token: string, body?: unknown) =>
      server.handle(
        new Request(`http://localhost${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
    const made = await call('POST', '/v1/errands/requests', TOKENS.agent, {
      source: 'ask-human',
      need: 'hands',
      text: 'Plug the sensor in',
    })
    expect(made.status).toBe(200)
    const { errand } = (await made.json()) as { errand: { id: string } }

    const listed = (await (await call('GET', '/v1/errands', TOKENS.agent)).json()) as { errands: unknown[] }
    const shown = await call('GET', `/v1/errands/${errand.id}`, TOKENS.agent)
    expect(shown.status).toBe(200)
    expect(await shown.json()).toEqual(listed.errands[0])

    expect((await call('GET', `/v1/errands/${errand.id}`, TOKENS.read)).status).toBe(403)
    for (const unknown of ['errand_00000000-0000-7000-8000-000000000000', 'nonsense']) {
      expect((await call('GET', `/v1/errands/${unknown}`, TOKENS.agent)).status).toBe(404)
    }
  })
})
