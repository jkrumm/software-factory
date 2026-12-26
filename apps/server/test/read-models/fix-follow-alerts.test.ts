import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readAlertFixes } from '../../src/read/fix-follow.ts'

/** The verdicts of `read fix-follow`'s alert fixes: did the fault of an Issue an alert filed come back by day 3 and 7. */
const NOW = new Date('2026-03-20T12:00:00Z')
const DAY = 24 * 3_600_000
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY)

let db: TestCluster
let n = 0

async function event(issue: string, version: number, kind: string, at: Date, payload: Record<string, unknown>) {
  n += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`event_${n}`}, ${issue}, ${`key_${n}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, NULL, 'working')`
}

async function signal(subject: string, issue: string | null, at: Date, state: string, status = 'down') {
  n += 1
  await db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, alert, received_at, state, issue_id)
    VALUES (${`signal_${n}`}, 'kuma', 'alert', 'infrastructure', 'machine', 'app', ${subject}, ${subject}, '',
      ${JSON.stringify({ subject, event: `e${n}`, status, facts: {} })}::text::jsonb, ${at}, ${state}, ${issue})`
}

/** An Issue an alert filed, shipped a day before it closed `closed` days ago; its subject bears its own id. */
async function fix(id: string, closed: number | null, operation?: string, repo = 'app') {
  const at = daysAgo(closed ?? 1)
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome, closed_at)
    VALUES (${id}, ${repo}, ${closed === null ? 'watching' : 'closed'}, 2, ${closed === null ? null : 'done'}, ${closed === null ? null : at})`
  await event(id, 1, 'shipped', new Date(at.getTime() - DAY), { attempt: 1, ...(operation ? { operation } : {}) })
  await signal(id, id, new Date(at.getTime() - 2 * DAY), 'filed')
  await db.sql`INSERT INTO factory.intake_subjects (source, subject, issue_id, filed_at, last_seen)
    VALUES ('kuma', ${id}, ${id}, ${at}, ${at})`
}

/** The fault of `of` back `after` days after that fix closed, filed as an Issue of its own that states `operation`. */
async function back(of: string, closed: number, after: number, operation?: string) {
  const id = `${of}0`
  const at = daysAgo(closed - after)
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'app', 'working', 1)`
  if (operation) await event(id, 1, 'closed', at, { outcome: 'dropped', operation })
  await signal(of, id, at, 'filed')
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`

  await fix('issue_1', 10, 'sync') // quiet
  await fix('issue_2', 10, 'sync') // same, within three days
  await back('issue_2', 10, 2, 'Sync')
  await fix('issue_3', 10, 'sync') // another operation, between day three and seven
  await back('issue_3', 10, 5, 'import')
  await fix('issue_4', 10) // the fix names no operation
  await back('issue_4', 10, 2, 'sync')
  await fix('issue_5', 10, 'sync') // the down joined another Issue
  await signal('issue_5', 'issue_1', daysAgo(8), 'incident')
  await signal('issue_5', 'issue_1', daysAgo(9), 'amended', 'up')
  await fix('issue_6', 5, 'sync') // day seven has not come
  await fix('issue_7', null, 'sync') // not closed yet
  await fix('issue_8', 10, 'sync') // back on day eight
  await back('issue_8', 10, 8, 'sync')
  await fix('issue_9', 10, 'sync', 'work-repo-1') // no project file: a work repo
})

afterAll(async () => {
  await db.stop()
})

test('each shipped alert fix reads its verdict for day 3 and day 7', async () => {
  const fixes = await readAlertFixes(db.sql, { from: daysAgo(14), now: NOW })
  expect(Object.fromEntries(fixes.map((f) => [f.issue, [f.day3, f.day7]]))).toEqual({
    issue_1: ['quiet', 'quiet'],
    issue_2: ['same', 'same'],
    issue_3: ['quiet', 'other'],
    issue_4: ['unclear', 'unclear'],
    issue_5: ['unclear', 'unclear'],
    issue_6: ['quiet', 'not due'],
    issue_7: ['not due', 'not due'],
    issue_8: ['quiet', 'quiet'],
  })
})

test('a fix shipped before the window is not listed', async () => {
  expect((await readAlertFixes(db.sql, { from: daysAgo(3), now: NOW })).map((f) => f.issue)).toEqual(['issue_7'])
})
