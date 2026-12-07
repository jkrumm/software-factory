import { afterAll, beforeAll, expect, test } from 'bun:test'
import { FrictionModel, KpiModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readFriction } from '../../src/read/friction.ts'
import { readFrictionEvidence } from '../../src/read/friction-evidence.ts'
import { readKpis } from '../../src/read/kpis.ts'
import { key } from '../../src/kernel/keys.ts'

/** A member of a team acts on Issues: the owner's counts do not grow, and the friction read shows the work apart. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-12T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const w = { now: NOW, days: 7 }
let seq = 0

const event = async (issueId: string, kind: string, at: Date, options: { actor: string; key?: string }) => {
  seq += 1
  await sql`INSERT INTO factory.issue_events
    (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${seq}`}, ${issueId}, ${options.key ?? `key_${seq}`}, ${kind}, '{}'::jsonb, ${options.actor}, ${at},
      'applied', ${seq}, 'working', 'working', NULL)`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (const [id, closed] of [
    ['issue_1', 10],
    ['issue_2', 11],
  ] as const) {
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', 'done', 9)`
    seq += 1
    await sql`INSERT INTO factory.issue_events
      (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
      VALUES (${`event_${seq}`}, ${id}, ${`key_${seq}`}, 'closed', '{}'::jsonb, 'factory', ${ago(closed)}, 'applied', ${seq}, 'working', 'closed', 'done')`
  }
  await event('issue_1', 'noted', ago(18), { actor: 'owner', key: 'noted:issue_1:owner:call_1' })
})
afterAll(() => db.stop())

const ownerActs = async () => KpiModel.parse(await readKpis(sql, w)).kpis.find((k) => k.key === 'owner_acts')
const friction = async () => FrictionModel.parse(await readFriction(sql, w))

test('a member of a team acting on Issues leaves owner_acts and the owner and orchestrator lines unchanged', async () => {
  const before = await ownerActs()
  const countsBefore = await friction()
  expect(before).toMatchObject({ n: 2, count: 1, measured: true })

  await event('issue_1', 'noted', ago(17), {
    actor: 'team:queue-manager',
    key: key('noted', 'issue_1', 'team:queue-manager', 'c1'),
  })
  await event('issue_2', 'cancelled', ago(16), { actor: 'team:queue-manager' })
  await event('issue_2', 'amended', ago(15), { actor: 'team:basalt-maintainer' })
  await event('issue_2', 'seated', ago(14), { actor: 'team:basalt-maintainer' })
  // the first note of a filing is no note a member sent
  await event('issue_2', 'noted', ago(13), { actor: 'team:queue-manager', key: 'request:issue_2:note' })

  expect(await ownerActs()).toEqual(before)
  const after = await friction()
  const count = (model: typeof after, key: string) => model.counts.find((c) => c.key === key)
  for (const key of ['touch:noted', 'touch:cancelled', 'steer:noted', 'steer:cancelled']) {
    expect(count(after, key)?.count).toBe(count(countsBefore, key)?.count)
  }
  expect(count(after, 'team:noted')).toMatchObject({ group: 'team_act', count: 1 })
  expect(count(after, 'team:cancelled')?.count).toBe(1)
  expect(count(after, 'team:amended')?.count).toBe(1)
  expect(count(after, 'team:seated')?.count).toBe(1)
  expect(await readFrictionEvidence(sql, w, ['team:cancelled'])).toEqual({ 'team:cancelled': ['issue_2'] })
})
