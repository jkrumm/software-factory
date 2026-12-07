import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { loopReads } from '../../src/read/loops.ts'

/*
 * The two reads the telemetry review holds an upkeep plan to: the Issues its member filed into the plan since the week began,
 * and the open rows of the repo's other plans (the folder's and `docs/plan.yaml`'s), whose paths a no-go may stand for.
 */
let db: TestCluster
const MONDAY = new Date('2026-12-07T00:00:00Z')
const at = (hours: number) => new Date(MONDAY.getTime() + hours * 3_600_000)
const ACTOR = 'team:production-analyst'

async function filed(issue: string, actor: string, plan: string, when: Date) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${issue}, 'argo', 'queued', null, 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${issue}`}, ${issue}, ${`filed:${issue}`}, 'filed', ${JSON.stringify({ plan })}::text::jsonb, ${actor}, ${when}, 'applied', 1, 'settling')`
}

const folderRow = async (key: string, plan: string, open: boolean, paths: string) => {
  await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, facts, paths, synced_at)
    VALUES ('argo', ${key}, ${plan}, ${key}, ${open}, 'b', 'c', '{"what":"the words"}'::jsonb, ${paths}::text[], ${at(0)})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await filed('issue_1', ACTOR, 'argo/upkeep', at(1))
  await filed('issue_2', ACTOR, 'argo/upkeep', at(-1))
  await filed('issue_3', 'owner', 'argo/upkeep', at(1))
  await filed('issue_4', ACTOR, 'email-gateway/upkeep', at(1))
  await folderRow('v3-page', 'v3', true, '{apps/web/src/pages}')
  await folderRow('v3-old', 'v3', false, '{apps/web/old}')
  await folderRow('own', 'upkeep', true, '{apps/api}')
  const plan = {
    rows: [
      { key: 'not-filed', facts: { what: 'apps/api/src/mail.ts', change: 'Rewrite apps/api/src/send.ts' } },
      { key: 'closed', facts: { what: 'apps/api/src/gone.ts' } },
      { key: 'adopted', issue: 3, facts: { what: 'apps/api/src/adopted.ts' } },
      { key: 'adopted-closed', issue: 9, facts: { what: 'apps/api/src/shipped.ts' } },
    ],
  }
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, plan_warnings, synced_at)
    VALUES ('argo', '/src/argo', 'file', '{}'::jsonb, ${JSON.stringify(plan)}::text::jsonb, '[]'::jsonb, ${at(0)})`
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_9', 'argo', 'closed', 'done', 1)`
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('argo', 'closed', 'issue_9', ${at(0)})`
})
afterAll(() => db.stop())

test("only the member's own filings into the plan since the week began count", async () => {
  expect(await loopReads(db.sql).filedIntoPlan('argo/upkeep', ACTOR, MONDAY)).toBe(1)
})

test("the open rows of the repo's other plans are listed, from the folder and from docs/plan.yaml", async () => {
  expect(await loopReads(db.sql).openRowTexts('argo', 'upkeep')).toEqual([
    { paths: ['apps/web/src/pages'], what: 'the words' },
    { paths: [], what: 'apps/api/src/mail.ts Rewrite apps/api/src/send.ts' },
    { paths: [], what: 'apps/api/src/adopted.ts' },
  ])
})
