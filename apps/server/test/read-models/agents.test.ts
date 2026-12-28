import { afterAll, beforeAll, expect, test } from 'bun:test'
import { AgentsModel, FINDER_LOOPS } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { readAgents } from '../../src/read/agents.ts'

/** `readAgents`: each Issue filed in the window counts to the one loop or member that filed it, outside work repos. */
const NOW = new Date('2026-12-20T12:00:00Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

let db: TestCluster
let events = 0

async function event(
  id: string,
  version: number,
  kind: string,
  actor: string,
  at: Date,
  payload: Record<string, unknown>,
  to: string,
  extra: { outcome?: string; key?: string } = {},
) {
  events += 1
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${events}`}, ${id}, ${extra.key ?? `key_${events}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb,
      ${actor}, ${at}, 'applied', ${version}, NULL, ${to}, ${extra.outcome ?? null})`
}

/** An Issue filed by `actor` (`loop`: the finder loop's name in the payload) an hour ago, closed with `outcome` when given. */
async function filed(
  id: string,
  input: { repo?: string; actor?: string; loop?: string; outcome?: string; hoursAgo?: number },
) {
  const { repo = 'app', actor = 'factory', loop, outcome, hoursAgo = 48 } = input
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome)
    VALUES (${id}, ${repo}, ${outcome ? 'closed' : 'queued'}, 1, ${outcome ?? null})`
  await event(id, 1, 'filed', actor, ago(hoursAgo), { repo, title: id, ...(loop ? { loop } : {}) }, 'queued')
  if (outcome) await event(id, 2, 'closed', 'factory', ago(1), {}, 'closed', { outcome })
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb, NULL), ('job', '/src/job', 'defaults', '{}'::jsonb, NULL)`
  const member = 'team:queue-manager'
  await filed('issue_1', { actor: member, outcome: 'done' })
  await filed('issue_2', { actor: member, outcome: 'cancelled' })
  await filed('issue_3', { actor: member })
  await event('issue_1', 3, 'noted', 'owner', ago(2), {}, 'closed', { key: 'noted:issue_1:owner:1' })
  await filed('issue_4', { loop: 'hygiene', outcome: 'done' })
  await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, verdict)
    VALUES ('issue_4', 'hygiene', 'app', 'c', 'k4', ${ago(48)}, 'flat')`
  await filed('issue_5', { loop: 'hygiene', outcome: 'dropped' })
  await filed('issue_6', { actor: 'owner' })
  await filed('issue_7', { actor: member, repo: 'job' })
  await filed('issue_8', { actor: member, hoursAgo: 15 * 24 })
  // one Errand of his that two hygiene Issues wait on: one act
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, done_at, closed_by)
    VALUES ('errand_1', 'k1', 'issue_4', 1, 'Rotate the key', ${ago(3)}, ${ago(2)}, 'owner')`
  await db.sql`INSERT INTO factory.errand_joins (errand_id, issue_id, attempt, key, joined_at)
    VALUES ('errand_1', 'issue_5', 1, 'j1', ${ago(3)})`
})

afterAll(async () => {
  await db.stop()
})

test('each agent has one row with what it filed in the window and what became of it', async () => {
  const model = AgentsModel.parse(await readAgents(db.sql, { now: NOW, days: 14 }))
  const row = (agent: string) => model.agents.find((r) => r.agent === agent)
  expect(row('queue-manager')).toEqual({
    agent: 'queue-manager',
    kind: 'member',
    filed: 3,
    open: 1,
    shipped: 1,
    dropped: 1,
    noise: 1,
    share: 0.5,
    ownerActs: 1,
    dollars: null,
  })
  expect(row('hygiene')).toEqual({
    agent: 'hygiene',
    kind: 'loop',
    filed: 2,
    open: 0,
    shipped: 1,
    dropped: 1,
    noise: 2,
    share: 1,
    ownerActs: 1,
    dollars: null,
  })
  expect(row('friction')).toMatchObject({
    filed: 0,
    open: 0,
    shipped: 0,
    noise: 0,
    share: null,
    ownerActs: 0,
    dollars: 0,
  })
  expect(model.agents.map((r) => r.agent).sort()).toEqual(
    [...FINDER_LOOPS, 'steward', 'queue-manager', 'basalt-maintainer', 'throughput-manager'].sort(),
  )
  expect(model.agents.slice(0, 2).map((r) => r.agent)).toEqual(['queue-manager', 'hygiene'])
})
