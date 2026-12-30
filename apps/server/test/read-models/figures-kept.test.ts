import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { noteChange, noteWrite } from '../../src/kernel/fresh-for.ts'

/**
 * The figures over days are sums of a window: they follow a person's write alone, as the stored readings do. A change the
 * stream heard keeps them; a write of a person ends the kept answer. Each read is counted on the clock every run reads.
 */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-17T09:00:00Z')
let db: TestCluster
let clock = 0

const newApp = () =>
  createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql: db.sql,
      now: () => {
        clock += 1
        return NOW
      },
      capacityConstants: {
        loadCeiling: 8,
        slots: 2,
        reaperGraceMs: 300_000,
        swapoutCeilingMb: 2048,
        swapCeilingPct: 80,
        loadPerCore: 3,
        cores: 12,
      },
    },
  })

/** one ask of a route as the owner's client makes it; `poll` is the Console's poll header */
const ask = async (app: ReturnType<typeof newApp>, path: string, poll: boolean): Promise<void> => {
  const headers: Record<string, string> = { authorization: `Bearer ${TOKENS.owner}` }
  if (poll) headers['x-factory-poll'] = '1'
  const response = await app.handle(new Request(`http://localhost${path}`, { headers }))
  expect(response.status).toBe(200)
  await response.text()
}

const figures: Array<{ path: string; poll: boolean }> = [
  { path: '/v1/kpis', poll: false },
  { path: '/v1/seats', poll: false },
  { path: '/v1/agents', poll: false },
  { path: '/v1/capacity-loop', poll: false },
  { path: '/v1/friction', poll: true },
]

beforeAll(async () => {
  db = await startMigratedCluster()
}, 60_000)
afterAll(() => db.stop())

for (const { path, poll } of figures) {
  test(`GET ${path}: a heard change keeps the answer; a write of a person reads it anew`, async () => {
    const app = newApp()
    const before = clock
    await ask(app, path, poll)
    const firstReads = clock - before
    expect(firstReads).toBeGreaterThan(0)

    const second = clock
    noteChange(Date.now() + 1000)
    await ask(app, path, poll)
    expect(clock - second).toBe(0)

    const third = clock
    noteWrite()
    await ask(app, path, poll)
    expect(clock - third).toBeGreaterThan(0)
  })
}
