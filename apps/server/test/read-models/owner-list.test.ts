import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NeedsModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { countYours, needsModel, readNeeds } from '../../src/read/needs.ts'

/** The owner's list: what is his is counted, intake is counted apart, what he set himself is never counted. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const json = (value: unknown): string => JSON.stringify(value)

let keys = 0
async function issue(id: string, state: string, wait: Record<string, unknown> | null) {
  const reason = typeof wait?.reason === 'string' ? wait.reason : null
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, 'app', ${state}, ${reason}, 2)`
  const event = async (version: number, kind: string, at: Date, payload: unknown, to: string, w: unknown) => {
    await sql`INSERT INTO factory.issue_events
      (id, issue_id, key, kind, payload, actor, at, result, version, to_state, wait)
      VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, ${kind}, ${json(payload)}::text::jsonb, 'owner', ${at}, 'applied',
        ${version}, ${to}, ${w === null ? null : json(w)}::text::jsonb)`
  }
  await event(
    1,
    'filed',
    ago(50),
    { repo: 'app', title: `Work of ${id}`, kind: 'feature', origin: 'you' },
    'settling',
    null,
  )
  await event(2, wait ? 'paused' : 'admitted', ago(40), {}, state, wait)
}

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  await sql`INSERT INTO factory.planning_projects (name, repo, project, source, updated_at)
    VALUES ('app', '/src/app', '{}'::jsonb, 'file', ${NOW})`.catch(() => undefined)
  await issue('issue_1', 'waiting', { reason: 'paused', detail: 'The owner waits for the release', since: 2 })
  await issue('issue_2', 'working', null)
  await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, detail, raised_at, reached_owner_at, source)
    VALUES ('errand_1', 'key_errand_1', NULL, NULL, 'Rotate the key', 'In the portal', ${ago(30)}, ${ago(30)}, 'ask-human')`
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
    VALUES ('signal_1', 'github', 'request', 'github', 'outside', 'app', 'f1', 'Public report', 'words', ${ago(1)}, 'held')`
  await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('app', 'drain', ${ago(5)}), ('argo', 'run', ${ago(5)})`
})
afterAll(() => db.stop())

test('a quarantined signal is intake, a 30-hour-old Errand is counted, and what he set is shown and not counted', async () => {
  const needs = NeedsModel.parse(needsModel(await readNeeds(sql, NOW), { redact: false }))
  expect(needs.counts).toMatchObject({ yours: 1, intake: 1, errand: 1, held_signal: 1 })
  expect(needs.items.find((item) => item.id === 'errand_1')?.stale).toBe(true)
  expect(needs.setByYou.map((s) => [s.kind, s.id, s.since])).toEqual([
    ['switch', 'switch:app', ago(5).toISOString()],
    ['pause', 'issue_1', ago(40).toISOString()],
  ])
  expect(needs.setByYou[1]).toMatchObject({
    issue: 'issue_1',
    title: 'Work of an Issue',
    summary: 'The owner waits for the release',
    until: null,
  })
  // the overview counts with the same queries
  expect(await countYours(sql)).toBe(needs.counts.yours)
})
