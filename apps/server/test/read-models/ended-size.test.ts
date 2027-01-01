import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EndedDaysQuery } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { loadScale } from '../../../../tests/support/load-scale.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { dayIn, readEndedDays } from '../../src/read/ended.ts'

/**
 * The Ended page's read at the live size: 30 days of 5,000 ended changes, 40 sentences each. A page under 300 ms, a
 * search under a second. Both limits stretch with the host's load (tests/support/load-scale.ts), so a busy local run
 * does not stop on wall-clock time; an idle host keeps the limits as written.
 */
const CHANGES = 5_000
const SENTENCES = 40
const NOW = new Date('2026-12-31T12:00:00Z')
const dir = mkdtempSync(join(tmpdir(), 'ended-size-'))
const productsFile = join(dir, 'products.json')

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  writeFileSync(productsFile, JSON.stringify({ products: [{ name: 'platform', repos: ['app'] }] }))
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await sql`
    INSERT INTO factory.issues (id, repo, state, outcome, closed_at, title, version)
    SELECT 'issue_' || n, 'app', 'closed', CASE WHEN n % 20 = 0 THEN 'dropped' ELSE 'done' END,
      ${NOW}::timestamptz - n * interval '8 minutes', 'The reader of page ' || n || ' is told what it waits for', 2
    FROM generate_series(1, ${CHANGES}::int) n`
  await sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    SELECT 'event_' || n, 'issue_' || n, 'filed_' || n, 'filed',
      jsonb_build_object('repo', 'app', 'title', 'Change ' || n, 'kind', 'bug', 'origin', 'you'),
      'factory', ${NOW}::timestamptz - n * interval '8 minutes' - interval '1 hour', 'applied', 1, 'queued'
    FROM generate_series(1, ${CHANGES}::int) n`
  await sql`
    INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at)
    SELECT 'issue_' || n, 1, 'factory/' || n || '-1', ${NOW}::timestamptz - n * interval '8 minutes' - interval '1 hour'
    FROM generate_series(1, ${CHANGES}::int) n`
  await sql`
    INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    SELECT 'lead-' || n || '-1:t', 'lead-' || n || '-1', 'issue_' || n, 1, 'turn_started',
      ${NOW}::timestamptz - n * interval '8 minutes' - interval '1 hour', ${NOW}
    FROM generate_series(1, ${CHANGES}::int) n`
  await sql`
    INSERT INTO factory.session_story (session, issue_id, key, kind, from_at, to_at, text)
    SELECT 'lead-' || n || '-1', 'issue_' || n, 's' || s, 'sentence', ${NOW}, ${NOW},
      'I read the claim of worker ' || n || ' and its lease, then the test for step ' || s || ' went green on the second run.'
    FROM generate_series(1, ${CHANGES}::int) n, generate_series(1, ${SENTENCES}::int) s`
  await sql`ANALYZE`
}, 120_000)

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true })
  await db.stop()
})

async function timed(ask: EndedDaysQuery) {
  const from = performance.now()
  const page = await readEndedDays(db.sql, { now: NOW, productsFile, ask, day: dayIn('Europe/Berlin') })
  return { page, ms: performance.now() - from }
}

test('a page of 30 days at live size is read under 300 ms', async () => {
  const first = await timed({})
  expect(first.page.rows).toHaveLength(50)
  const next = await timed({ cursor: first.page.next ?? '' })
  expect(next.page.rows).toHaveLength(50)
  console.log(`ended page: ${Math.round(first.ms)} ms, next ${Math.round(next.ms)} ms`)
  expect(next.ms).toBeLessThan(300 * loadScale())
})

test('a search, for a rare word or one every agent said, is read under a second', async () => {
  const rare = await timed({ q: 'worker 4321' })
  expect(rare.page.rows.map((row) => row.number)).toContain(4321)
  const common = await timed({ q: 'lease green' })
  expect(common.page.rows).toHaveLength(50)
  console.log(`ended search: rare ${Math.round(rare.ms)} ms, common ${Math.round(common.ms)} ms`)
  expect(Math.max(rare.ms, common.ms)).toBeLessThan(1_000 * loadScale())
})
