import { afterAll, beforeAll, expect, test } from 'bun:test'
import { KpiModel, NeedsModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { errandClass } from '../../src/read/errand-class.ts'
import { readKpis } from '../../src/read/kpis.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'

/** The owner's load over a fixed window: his acts per 100 shipped Issues, and the Errands that took him per day. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-12T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
let seq = 0

const issue = async (id: string, outcome: string, closedAt: Date) => {
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', ${outcome}, 9)`
  await event(id, 'closed', closedAt, { to: 'closed', outcome, actor: 'factory' })
}
const event = async (
  issueId: string,
  kind: string,
  at: Date,
  options: { actor?: string; to?: string; outcome?: string; key?: string } = {},
) => {
  seq += 1
  await sql`INSERT INTO factory.issue_events
    (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, outcome)
    VALUES (${`event_${seq}`}, ${issueId}, ${options.key ?? `key_${seq}`}, ${kind}, '{}'::jsonb, ${options.actor ?? 'owner'}, ${at},
      'applied', ${seq}, 'working', ${options.to ?? 'working'}, ${options.outcome ?? null})`
}
const errand = (
  id: string,
  row: {
    issue?: string | null
    source?: string | null
    need?: string | null
    command?: string | null
    reached?: Date | null
    done?: Date | null
    by?: string | null
  },
) => sql`INSERT INTO factory.errands
    (id, key, issue_id, attempt, source, summary, need, command, raised_at, reached_owner_at, done_at, closed_kind, closed_by)
    VALUES (${id}, ${`key_${id}`}, ${row.issue ?? null}, ${row.issue ? 1 : null}, ${row.source ?? null}, ${id}, ${row.need ?? null},
      ${row.command ?? null}, ${ago(30)}, ${row.reached ?? null}, ${row.done ?? null}, ${row.done ? 'done' : null}, ${row.by ?? null})`

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  // four shipped in the window (three done, one healed), one dropped and one shipped before it
  await issue('issue_1', 'done', ago(10))
  await issue('issue_2', 'done', ago(11))
  await issue('issue_3', 'healed', ago(12))
  await issue('issue_4', 'done', ago(13))
  await issue('issue_5', 'dropped', ago(14))
  await issue('issue_6', 'done', ago(400))
  // his acts: a Decision and a verdict on issue_1, a note on issue_2, a cancel on issue_5
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, answer, settled_by, answered_at)
    VALUES ('decision_1', 'key_decision_1', 'issue_1', 'app', 1, 'Which?', 'A', 'checked', '[]'::jsonb,
      '{"consequence":"x","default":null,"waitMinutes":null}'::jsonb, ${ago(21)}, 'A', 'owner', ${ago(20)})`
  await sql`INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
    VALUES ('s1', 'key_s1', 'issue_1', 'spec', 's1', 'markdown', 'lead', ${ago(30)})`
  await sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
    VALUES ('s1', 1, 'rev_s1', 'blob', 'sha', 1, ${ago(30)})`
  await sql`INSERT INTO factory.verdicts (artifact_id, revision, key, verdict, note, at, by)
    VALUES ('s1', 1, 'verdict_s1', 'looks_good', NULL, ${ago(19)}, 'owner')`
  await event('issue_2', 'noted', ago(18), { key: 'noted:issue_2:owner:call_1' })
  await event('issue_5', 'cancelled', ago(17))
  // not his: the orchestrator's note
  await event('issue_4', 'noted', ago(16), { actor: 'orchestrator', key: 'noted:issue_4:orchestrator:call_2' })
  // Errands: one of an Issue he closed (an act), a request he closed on its dialog that never reached the screen, a command
  // and a ruleset write that reached him, one the MacBook closed by itself without reaching him, and one before the window
  await errand('errand_1', { issue: 'issue_3', need: 'secret', reached: ago(9), done: ago(8), by: 'owner' })
  await errand('errand_2', { source: 'ask-human', need: 'place', command: 'rsync -a x y', done: ago(7), by: 'owner' })
  await errand('errand_3', { issue: 'issue_4', need: 'approval', command: 'make deploy', reached: ago(6) })
  await errand('errand_4', { source: 'deploy', need: 'hands', reached: ago(5) })
  await errand('errand_5', { source: 'ask-human', need: 'place', command: 'make y', done: ago(4), by: 'orchestrator' })
  await errand('errand_6', { source: 'ask-human', need: 'secret', done: ago(300), by: 'owner' })
})
afterAll(() => db.stop())

const kpi = async (key: string) =>
  KpiModel.parse(await readKpis(sql, { now: NOW, days: 7 })).kpis.find((k) => k.key === key)
const parts = (found: Awaited<ReturnType<typeof kpi>>) =>
  Object.fromEntries((found?.parts ?? []).map((part) => [part.key, part.value]))

test('owner_acts: his acts per 100 shipped Issues by kind, and the share of those Issues that needed him', async () => {
  const found = await kpi('owner_acts')
  // a Decision, a verdict, an Errand, a note and a cancel over issue_1 to issue_4
  expect(found).toMatchObject({ unit: 'per_100_issues', n: 4, count: 5, value: 125, measured: true })
  expect(parts(found)).toEqual({
    'act:decision': 25,
    'act:verdict': 25,
    'act:errand': 25,
    'act:noted': 25,
    'act:cancelled': 25,
    // issue_1, issue_2 and issue_3; issue_4 only had the orchestrator's note and an Errand still open
    needed_him: 3 / 4,
  })
})

test('errands_reached: per day by class and source, one he closed that never reached the screen included', async () => {
  const found = await kpi('errands_reached')
  expect(found).toMatchObject({ unit: 'per_day', n: 7, count: 4, value: 4 / 7, measured: true })
  expect(parts(found)).toEqual({
    'class:secret': 1 / 7,
    'class:file': 1 / 7,
    'class:withheld': 1 / 7,
    'class:hands': 1 / 7,
    'source:lead': 2 / 7,
    'source:ask-human': 1 / 7,
    'source:other': 1 / 7,
  })
})

test('read needs carries the same two figures', async () => {
  const model = NeedsModel.parse(needsModel(await readNeeds(sql, NOW), { redact: true }))
  expect(model.load).toEqual({
    days: 7,
    ownerActs: { per100: 125, acts: 5, shipped: 4, neededHim: 3 / 4 },
    errandsReached: { perDay: 4 / 7, errands: 4 },
  })
})

test('the class of an Errand is read from its need and command, in order', () => {
  const classOf = (need: string | null, command: string | null) => errandClass({ need, command })
  expect(classOf('secret', 'rsync a b')).toBe('secret')
  expect(classOf('place', 'cd ~/x && /usr/bin/find . -name y')).toBe('file')
  expect(classOf('approval', 'make deploy')).toBe('withheld')
  expect(classOf(null, 'sudo make x')).toBe('withheld')
  expect(classOf('place', 'gh api -X PATCH repos/o/r/rulesets/1')).toBe('withheld')
  expect(classOf('place', 'make x')).toBe('command')
  expect(classOf('hands', null)).toBe('hands')
})
