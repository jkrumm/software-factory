import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EndedModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'

/** `GET /v1/ended`: the changes closed in the last 24 hours that had a lead, with what the lead worked on them. */
const TOKENS = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)
const dir = mkdtempSync(join(tmpdir(), 'ended-'))

let db: TestCluster
let app: ReturnType<typeof createApp>

/** An Issue of repo `app` (or `repo`) closed `closed` hours ago, with a lead unless `lead` is false, whose one turn opened `turn` hours ago and never ended. */
async function issue(
  n: number,
  o: { closed: number; outcome?: string; reason?: string; plan?: string; lead?: boolean; turn?: number; repo?: string },
) {
  const { sql } = db
  const id = `issue_${n}`
  const outcome = o.outcome ?? 'done'
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, plan, version)
    VALUES (${id}, ${o.repo ?? 'app'}, 'closed', ${outcome}, ${ago(o.closed)}, ${o.plan ?? null}, 2)`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_f${n}`}, ${id}, ${`key_f${n}`}, 'filed', ${{ repo: 'app', title: `Change ${n}`, kind: 'bug', origin: 'you' }},
      'factory', ${ago(100)}, 'applied', 1, 'queued')`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES (${`event_c${n}`}, ${id}, ${`key_c${n}`}, 'closed', ${o.reason ? { reason: o.reason } : {}}, 'factory',
      ${ago(o.closed)}, 'applied', 2, 'closed', ${outcome})`
  if (o.lead === false) return
  await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at)
    VALUES (${id}, 1, ${`factory/${n}-1`}, ${ago(90)})`
  if (o.turn === undefined) return
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${`lead-${n}-1:t`}, ${`lead-${n}-1`}, ${id}, 1, 'turn_started', ${ago(o.turn)}, ${ago(o.turn)})`
}

const get = (token: string) =>
  app.handle(new Request('http://localhost/v1/ended', { headers: { authorization: `Bearer ${token}` } }))

beforeAll(async () => {
  db = await startMigratedCluster()
  const productsFile = join(dir, 'products.json')
  writeFileSync(productsFile, JSON.stringify({ products: [{ name: 'platform', repos: ['app'] }] }))
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    ended: { sql: db.sql, productsFile, now: () => NOW },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('secret', '/src/secret', 'file', '{"work":true}'::jsonb)`
  await issue(1, { closed: 2, turn: 3, plan: 'app/tidy-up' })
  await issue(2, { closed: 1, outcome: 'dropped', reason: 'already fixed' })
  await issue(3, { closed: 1, lead: false })
  await issue(4, { closed: 30, turn: 31 })
  await issue(6, { closed: 5, repo: 'secret', outcome: 'dropped', reason: 'a private word' })
  // its lead was replaced while it was open: the terminal closed half an hour into a turn, which no event ended
  await issue(7, { closed: 6, turn: 20 })
  await db.sql`INSERT INTO factory.lead_finalizations (issue_id, attempt, terminals_at) VALUES ('issue_7', 1, ${ago(19.5)})`
  // its first lead's terminal was lost 10 minutes into a turn
  await issue(5, { closed: 4, turn: 24 })
  await db.sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES ('lead-5-1:g', 'lead-5-1', 'issue_5', 1, 'pane_gone', ${ago(24 - 1 / 6)}, ${ago(24 - 1 / 6)})`
})

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true })
  await db.stop()
})

test('what closed in the last 24 hours with a lead, newest first, worked to the close', async () => {
  const response = await get(TOKENS.owner)
  expect(response.status).toBe(200)
  const { rows } = EndedModel.parse(await response.json())
  expect(rows.map((row) => row.number)).toEqual([2, 1, 5, 6, 7])
  expect(rows[2]?.workedMs).toBe(600_000)
  expect(rows[3]).toMatchObject({ title: 'Work in a private repository', from: null, reason: null })
  expect(JSON.stringify(rows)).not.toContain('private word')
  expect(rows[4]?.workedMs).toBe(1_800_000)
  expect(rows[0]).toMatchObject({ outcome: 'dropped', reason: 'already fixed', workedMs: 0, from: null })
  expect(rows[1]).toMatchObject({
    product: 'platform',
    from: 'app/tidy-up',
    outcome: 'shipped',
    reason: null,
    workedMs: 3_600_000,
    endedAt: ago(2).toISOString(),
  })
})

test('the read token is refused', async () => {
  expect((await get(TOKENS.read)).status).toBe(403)
})
