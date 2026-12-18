import { afterAll, beforeAll, expect, test } from 'bun:test'
import { RetroModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import type { FinderIssue } from '../../src/domains/improve/finders.ts'
import { retroText } from '../../src/domains/improve/retro.ts'
import { hygieneWorker } from '../../src/kernel/workers.ts'
import { readRetro } from '../../src/read/retro.ts'

/** The retro's workers: each judge's answers with the five newest that did not stand and the path of its prompt. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-02T12:00:00Z')
const days = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000)

const dismissed = (id: string, fingerprint: string, at: Date) =>
  sql`INSERT INTO factory.intake_signals
    (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, dismissed_reason, dismissed_by, dismissed_at, screened_at)
    VALUES (${id}, ${`k_${id}`}, 'outside', 'feedback', 'feedback', 'outside', 'app', ${fingerprint}, ${`Signal ${id}`}, '', ${new Date(at.getTime() - 3_600_000)}, 'dismissed', 'noise', 'screen', ${at}, ${at})`
const filedAgain = (id: string, fingerprint: string, at: Date) =>
  sql`INSERT INTO factory.intake_signals (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES (${id}, ${`k_${id}`}, 'outside', 'feedback', 'feedback', 'outside', 'app', ${fingerprint}, ${`Signal ${id}`}, '', ${at}, 'filed', 'issue_70')`
const turnedAway = (id: string, at: Date) =>
  sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, done_at, done_note, closed_kind, closed_by, turned_away_at, screen_by, screen_note)
    VALUES (${id}, ${`k_${id}`}, 'issue_70', 1, ${`Need ${id}`}, ${days(25)}, ${at}, 'why', 'turned_away', 'judge', ${at}, 'judge', 'why')`

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_70', 'app', 'working', 1)`
  // the screen: twelve decided dismissals, five of which came back as work within 14 days
  for (let n = 1; n <= 12; n++) {
    await dismissed(`signal_s${n}`, `fp-${n}`, days(29 - n))
    if (n <= 5) await filedAgain(`signal_s${n}b`, `fp-${n}`, days(27 - n))
  }
  // hygiene: a judgment finding dropped, one closed flat, one closed with its figure not read yet, and a probe finding that is no judgment
  const hygieneFinding = async (id: string, cls: string, outcome: string, verdict: string | null) => {
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', ${outcome}, 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_f_${id}`}, ${id}, ${`kf_${id}`}, 'filed', '{}'::jsonb, 'factory', ${days(6)}, 'applied', 1, 'settling')`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_c_${id}`}, ${id}, ${`kc_${id}`}, 'closed', '{}'::jsonb, 'factory', ${days(5)}, 'applied', 2, 'working', 'closed')`
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, verdict)
      VALUES (${id}, 'hygiene', 'app', ${cls}, ${`${cls}:${id}`}, ${days(6)}, ${verdict})`
  }
  await hygieneFinding('issue_81', 'judgment:stale', 'dropped', null)
  await hygieneFinding('issue_82', 'judgment:stale', 'done', 'flat')
  await hygieneFinding('issue_83', 'judgment:stale', 'done', null)
  await hygieneFinding('issue_84', 'links', 'dropped', null)
  // the Errand screen: four turned away, none raised again
  for (let n = 1; n <= 4; n++) await turnedAway(`errand_${n}`, days(20))
})
afterAll(() => db.stop())

test('a worker with twelve decided answers, five of which did not stand, lists its five cases and its prompt', async () => {
  const { workers, workersMinAnswers } = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
  const screen = workers.find((w) => w.worker === 'screen')
  expect(workersMinAnswers).toBe(10)
  expect(screen).toMatchObject({
    workflow: 'factory-screen',
    prompt: 'packages/capabilities/src/capabilities/factory-screen.ts',
    answers: 12,
    decided: 12,
    stood: 7,
    didNotStand: 5,
    tooFew: false,
    verdicts: null,
  })
  expect(screen?.share).toBeCloseTo(5 / 12)
  expect(screen?.cases).toHaveLength(5)
  expect(screen?.cases.every((c) => c.outcome === 'raised_again' && c.subject.startsWith('Signal signal_s'))).toBe(true)
})

test('hygiene reads the document judgments only, and a finding whose figure is not read yet is undecided', async () => {
  const { workers } = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
  const hygiene = workers.find((w) => w.worker === 'hygiene')
  expect(hygiene).toMatchObject({
    answers: 3,
    decided: 2,
    stood: 0,
    didNotStand: 2,
    tooFew: true,
    verdicts: { filed: 3, dropped: 1, flat: 1 },
  })
  expect(hygiene?.cases.map((c) => c.issue).toSorted()).toEqual(['issue_81', 'issue_82'])
})

test('a worker with four decided answers is listed as too few, after the ranked ones', async () => {
  const { workers } = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
  const errand = workers.find((w) => w.worker === 'errand')
  expect(errand).toMatchObject({
    workflow: 'factory-errand',
    prompt: 'agents/factory-errand/AGENTS.md',
    decided: 4,
    tooFew: true,
  })
  expect(workers[0]?.worker).toBe('screen')
  expect(workers.findIndex((w) => w.tooFew)).toBe(1)
  expect(workers.map((w) => w.worker).toSorted()).toEqual([
    'errand',
    'errandNeeded',
    'hygiene',
    'screen',
    'steward',
    'triage',
  ])
})

const finding = (
  issue: string,
  outcome: FinderIssue['outcome'],
  verdict: FinderIssue['verdict'],
  closedDaysAgo: number,
) => ({
  finder: 'judgment:stale',
  issue: {
    issue,
    filedAt: days(closedDaysAgo + 1),
    closedAt: outcome === null ? null : days(closedDaysAgo),
    outcome,
    verdict,
    repo: 'app',
    keys: [`judgment:stale:${issue}`],
  } satisfies FinderIssue,
})

test("hygiene's document judgment gives the finder's verdicts: filed, dropped, flat; a figure not read yet is undecided", () => {
  const hygiene = hygieneWorker([
    finding('issue_1', 'done', 'moved', 5),
    finding('issue_2', 'dropped', null, 4),
    finding('issue_3', 'done', 'flat', 3),
    finding('issue_4', 'done', 'unmeasured', 2),
    finding('issue_5', null, null, 0),
    finding('issue_6', 'done', null, 1),
  ])
  expect(hygiene).toMatchObject({
    worker: 'hygiene',
    prompt: 'agents/factory-hygiene/AGENTS.md',
    answers: 6,
    decided: 4,
    stood: 2,
    didNotStand: 2,
    tooFew: true,
    verdicts: { filed: 6, dropped: 1, flat: 1 },
  })
  expect(hygiene.cases.map((c) => c.issue)).toEqual(['issue_3', 'issue_2'])
})

test('the retro text names the workers part, its one signal on agent-workflows and the too-few case', () => {
  const text = retroText({ to: NOW.toISOString(), days: 7 })
  expect(text).toContain("2f. The workers' prompts")
  expect(text).toContain('--repo agent-workflows')
  expect(text).toContain('If every worker is `tooFew`')
})

test('the retro text sorts a mechanical preference to a check and a judgment one to prose', () => {
  const text = retroText({ to: NOW.toISOString(), days: 7 })
  expect(text).toContain('a MECHANICAL one is a mistake a script can decide')
  expect(text).toContain('shown red on once')
  expect(text).toContain('a JUDGMENT one')
})
