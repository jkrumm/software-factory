import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { MachineUseModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { createApp } from '../../src/api/app.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
afterAll(() => db.stop())

describe('GET /v1/machine-use', () => {
  const TOKENS = {
    owner: 'owner-token-0123456789',
    orchestrator: 'orchestrator-token-0123456789',
    agent: 'agent-token-0123456789',
    read: 'read-token-0123456789',
  }
  let app: ReturnType<typeof createApp>
  beforeAll(() => {
    app = createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW },
    })
  })
  const get = (path: string, token: string) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))

  test('hours: 1, 24, 168 and 336 are read, the default is 168, anything else is a 422 with an ErrorBody', async () => {
    const day = MachineUseModel.parse(await (await get('/v1/machine-use', TOKENS.owner)).json())
    expect(day.hours).toBe(168)
    for (const hours of ['1', '24', '168', '336']) {
      const model = MachineUseModel.parse(await (await get(`/v1/machine-use?hours=${hours}`, TOKENS.owner)).json())
      expect(model.hours).toBe(Number(hours))
    }
    for (const hours of ['0', '2', '337', 'x', '-1', '2.5']) {
      const response = await get(`/v1/machine-use?hours=${hours}`, TOKENS.owner)
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ code: 'invalid_request' })
    }
  })
})
