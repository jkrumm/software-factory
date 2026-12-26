import { afterAll, beforeAll, expect, test } from 'bun:test'
import { RetroModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { readRetro } from '../../src/read/retro.ts'
import { answersOf, readAnswerFacts } from '../../src/read/throughput-answers.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** A window is read whole, however many rows it has, and a sample of it takes the newest first. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T00:00:00Z')
const window = { from: new Date('2026-11-05T00:00:00Z'), to: NOW }

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})

afterAll(() => db.stop())

test('25,000 intervals over two days give both days’ hours', async () => {
  await sql`INSERT INTO factory.issues (id, repo, state, version)
    SELECT 'issue_' || n, 'app', 'queued', 1 FROM generate_series(100, 149) AS n`
  // 12,500 intervals of one minute on each of the two days, half of them under the second kind of the memory wait
  await sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
    SELECT 'issue_' || (100 + n % 50), 'app', CASE WHEN n % 4 < 2 THEN 'memory' ELSE 'memory_fit' END, 'waits', s.at, s.at + interval '1 minute'
    FROM generate_series(0, 24999) AS n
    CROSS JOIN LATERAL (SELECT ${window.from}::timestamptz + (n / 12500) * interval '1 day' + (n % 1440) * interval '1 minute' AS at) s`
  const facts = await readAnswerFacts(sql, window)
  const { queue } = answersOf({
    ...facts,
    window,
    pressure: { normal: 0, warning: 0, critical: 0, unread: 0 },
    tenant: { budgetMib: 1, footprintMib: 0, over: false },
    findings: [],
    queue: null,
  })
  expect(queue.byReason).toEqual([{ kind: 'memory', hours: 416.67, issues: 50 }])
  expect(queue.perDay).toEqual([
    { day: '2026-11-05', hours: 208.33 },
    { day: '2026-11-06', hours: 208.33 },
    { day: '2026-11-07', hours: 0 },
  ])
})

test('the sample of stalled Issues takes the newest stalls, whatever the length of their ids', async () => {
  const ids = [...Array.from({ length: 12 }, (_, n) => `issue_${n + 1}`), 'issue_9000']
  for (const [n, id] of ids.entries()) {
    await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, 'app', 'waiting', 'wall', 1)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait)
      VALUES (${`e-${id}`}, ${id}, ${`k-${id}`}, 'stalled', '{}'::jsonb, 'factory', ${new Date(window.from.getTime() + n * 60_000)},
        'applied', 1, 'working', 'waiting', ${{ reason: 'wall' }})`
  }
  const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
  const stalled = model.samples.stalled.map((s) => s.issue)
  expect(stalled.slice(0, 3)).toEqual(['issue_9000', 'issue_12', 'issue_11'])
  expect(stalled).not.toContain('issue_1')
})
