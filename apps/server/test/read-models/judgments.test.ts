import { afterAll, beforeAll, expect, test } from 'bun:test'
import { JudgmentsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { readCaseFile } from '../../src/read/case-file.ts'
import { readFriction } from '../../src/read/friction.ts'
import { readJudgments } from '../../src/read/judgments.ts'
import { foldAnswers, isFinding, settledLine } from '../../src/kernel/judgments.ts'

/**
 * The judge ledger: each judge has two fixtures, one answer that stood and one that did not, and a third too young to say.
 * What an answer came to is read from the events that followed it, never from a column of its own.
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-21T12:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)
const days = (n: number): Date => ago(n * 24)
let keys = 0

async function issue(id: string, repo = 'app') {
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, 'working', 1)`
  await event(id, 1, 'filed', days(60), null, 'settling', {}, { title: `Title of ${id}`, repo })
}
async function event(
  issueId: string,
  version: number,
  kind: string,
  at: Date,
  from: string | null,
  to: string,
  extra: { wait?: object; actor?: string } | Record<string, never> = {},
  payload: object = {},
) {
  const { wait, actor } = extra as { wait?: object; actor?: string }
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait)
    VALUES (${`event_${++keys}`}, ${issueId}, ${`key_${keys}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, ${actor ?? 'factory'}, ${at},
      'applied', ${version}, ${from}, ${to}, ${wait && Object.keys(wait).length ? JSON.stringify(wait) : null}::text::jsonb)`
}

const decision = (id: string, issueId: string, at: Date) =>
  sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, answer, settled_by, answered_at)
    VALUES (${id}, ${`key_${id}`}, ${issueId}, 'app', 1, ${`Which logger for ${id}?`}, 'Use pino', 'checked', '[]'::jsonb,
      '{"consequence":"x","default":null,"waitMinutes":null}'::jsonb, ${new Date(at.getTime() - HOUR)}, 'Use pino', 'judge', ${at})`

const CHECKED = 'gh run view: green\ngit status in the worktree: clean'

const call = (n: number, issueId: string, at: Date, action = 'wake', subject = 'wait:2') =>
  sql`INSERT INTO factory.loop_calls (key, loop, issue_id, subject, round, claimed_at, lease_until, outcome, answer, finished_at)
    VALUES (${`steward:${n}`}, 'steward', ${issueId}, ${subject}, 1, ${at}, ${at}, 'answered',
      ${JSON.stringify({ action, note: 'n', reason: 'the block cleared', decision: null, ...(n === 3 ? { checked: CHECKED } : {}) })}::text::jsonb, ${at})`

const signal = (
  id: string,
  fingerprint: string,
  at: Date,
  state: string,
  extra: { dismissed?: Date; by?: string; key?: string | null; issue?: string } = {},
) =>
  sql`INSERT INTO factory.intake_signals
    (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id, dismissed_reason, dismissed_by, dismissed_at)
    VALUES (${id}, ${extra.key === undefined ? `k_${id}` : extra.key}, 'outside', 'feedback', 'feedback', 'outside', 'app', ${fingerprint}, ${`Signal ${id}`}, '', ${at}, ${state},
      ${state === 'dismissed' ? null : (extra.issue ?? null)}, ${extra.dismissed ? 'noise' : null}, ${extra.dismissed ? (extra.by ?? 'screen') : null}, ${extra.dismissed ?? null})`

const errand = (id: string, summary: string, raised: Date, extra: { turned?: Date; closed?: Date } = {}) =>
  sql`INSERT INTO factory.errands
    (id, key, issue_id, attempt, summary, raised_at, done_at, done_note, closed_kind, closed_by, turned_away_at, screen_by, screen_note)
    VALUES (${id}, ${`k_${id}`}, 'issue_70', 1, ${summary}, ${raised}, ${extra.turned ?? extra.closed ?? null}, ${extra.turned || extra.closed ? 'why' : null},
      ${extra.turned ? 'turned_away' : extra.closed ? 'not_needed' : null}, ${extra.turned || extra.closed ? 'judge' : null},
      ${extra.turned ?? null}, ${extra.turned ? 'judge' : null}, ${extra.turned ? 'why' : null})`

const hook = (issueId: string, kind: string, at: Date) =>
  sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
    VALUES (${`hook_${++keys}`}, ${`session_${issueId}`}, ${issueId}, 2, ${kind}, ${at}, ${at}, '{}'::jsonb)`

const commits = (issueId: string, paths: string[]) =>
  sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
    VALUES (${`ev_${++keys}`}, ${issueId}, 1, ${`ship_${keys}`}, 'commits', ${days(1)}, ${JSON.stringify({ commits: [], landedAt: null, mergedAt: null, deploys: true, paths })}::text::jsonb)`

const edge = (issueId: string, after: string, by: string) =>
  sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, inferred_by) VALUES (${issueId}, ${after}, ${days(5)}, ${by})`

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (const n of [11, 21, 22, 23, 24, 31, 32, 33, 34, 35, 36, 70]) await issue(`issue_${n}`)

  // a stored answer of the Judge, from when a model answered Decisions first
  await decision('decision_1', 'issue_11', days(10))

  // the steward: moved within 30 minutes, stalled again on the same cause, did not move, too young
  for (const [n, id] of [
    [1, 'issue_21'],
    [2, 'issue_22'],
    [3, 'issue_23'],
    [4, 'issue_24'],
  ] as const) {
    const at = n === 4 ? new Date(NOW.getTime() - 5 * 60_000) : ago(5)
    await event(id, 2, 'stalled', new Date(at.getTime() - HOUR), 'working', 'waiting', { wait: { reason: 'wall' } })
    await call(n, id, at)
  }
  // a call finished before the answer was stored as an object holds its JSON text as a jsonb string
  await sql`UPDATE factory.loop_calls SET answer = to_jsonb(answer::text) WHERE key = 'steward:2'`
  await event('issue_21', 3, 'lead_started', new Date(ago(5).getTime() + 10 * 60_000), 'waiting', 'working')
  await event('issue_22', 3, 'lead_started', new Date(ago(5).getTime() + 10 * 60_000), 'waiting', 'working')
  await event('issue_22', 4, 'stalled', ago(3), 'working', 'waiting', { wait: { reason: 'wall' } })

  // an idle lead (its Issue still working, so no waiting event at the subject's version): the cause is unreported, and it stalled so again
  await issue('issue_25')
  await event('issue_25', 2, 'woken', days(1), 'waiting', 'working')
  await call(5, 'issue_25', ago(5), 'wake', 'wait:2:turn1')
  await event('issue_25', 3, 'stalled', ago(3), 'working', 'waiting', { wait: { reason: 'unreported' } })

  // a blocked stall the steward woke from: its lead started a turn within the horizon (stood); a stall on another gate is not the same stall (overruled);
  // the same first line again is (raised_again)
  for (const id of ['issue_26', 'issue_27', 'issue_28']) await issue(id)
  await event('issue_26', 2, 'stalled', ago(7), 'working', 'waiting', {
    wait: { reason: 'blocked', detail: 'the design gate: needs a second file' },
  })
  await call(6, 'issue_26', ago(6), 'wake', 'wait:2')
  await hook('issue_26', 'turn_started', new Date(ago(6).getTime() + 10 * 60_000))
  await event('issue_27', 2, 'stalled', ago(7), 'working', 'waiting', {
    wait: { reason: 'blocked', detail: 'the design gate: needs a second file' },
  })
  await call(7, 'issue_27', ago(6.5), 'wake', 'wait:2')
  await event('issue_27', 3, 'stalled', ago(4), 'working', 'waiting', {
    wait: { reason: 'blocked', detail: 'the lint gate: 3 errors\nsee the log' },
  })
  await event('issue_28', 2, 'stalled', ago(7), 'working', 'waiting', {
    wait: { reason: 'blocked', detail: 'the design gate: needs a second file' },
  })
  await call(8, 'issue_28', ago(7), 'wake', 'wait:2')
  await event('issue_28', 3, 'stalled', ago(4), 'working', 'waiting', {
    wait: { reason: 'blocked', detail: 'the design gate: needs a second file\nlast tried 9 h ago' },
  })

  // triage amends: stood, and one whose words came back as an Issue of their own
  await signal('signal_t1', 'fp-t1', days(20), 'amended', { key: null, issue: 'issue_31' })
  await signal('signal_t2', 'fp-t2', days(20), 'amended', { key: null, issue: 'issue_32' })
  await signal('signal_t2b', 'fp-t2', days(10), 'filed', { issue: 'issue_33' })
  // triage and queue edges: needed (a file in common), not needed (none)
  await commits('issue_31', ['src/a.ts'])
  await commits('issue_32', ['src/a.ts', 'docs/plan.yaml'])
  await commits('issue_33', ['src/b.ts', 'docs/plan.yaml'])
  await commits('issue_34', ['src/c.ts'])
  await edge('issue_32', 'issue_31', 'triage: same file')
  await edge('issue_33', 'issue_32', 'triage: guess')
  await edge('issue_35', 'issue_34', 'queue: same file')
  await commits('issue_35', ['src/c.ts'])
  await edge('issue_36', 'issue_35', 'queue: guess')
  await commits('issue_36', ['src/z.ts'])
  // an edge the queue loop took back: both Issues shipped a file in common, and it was still wrong
  await sql`INSERT INTO factory.queue_edge_removals (issue_id, after_issue, inferred_by, added_at, removed_at, kind, reason)
    VALUES ('issue_35', 'issue_34', 'queue: again', ${days(5)}, ${days(4)}, 'disjoint', 'no path in common')`
  // the same pair taken back later because the blocker waited on the owner: it says nothing of the edge, which both Issues' files show was needed
  await sql`INSERT INTO factory.queue_edge_removals (issue_id, after_issue, inferred_by, added_at, removed_at, kind, reason)
    VALUES ('issue_35', 'issue_34', 'queue: again', ${days(5)}, ${days(3)}, 'owner_wait', 'waited 9 h')`
  // the calls whose edges those are
  await sql`INSERT INTO factory.loop_calls (key, loop, issue_id, subject, round, claimed_at, lease_until, outcome, answer, finished_at)
    VALUES ('triage:1', 'triage', 'issue_32', 'settle', 1, ${days(5)}, ${days(5)}, 'answered', '{}'::jsonb, ${days(5)}),
      ('triage:2', 'triage', 'issue_33', 'settle', 1, ${days(5)}, ${days(5)}, 'answered', '{}'::jsonb, ${days(5)})`

  // the screen: dismissed and gone, dismissed and filed 5 days later, dismissed 3 days ago
  await signal('signal_s1', 'fp-s1', days(21), 'dismissed', { dismissed: days(20) })
  await signal('signal_s2', 'fp-s2', days(21), 'dismissed', { dismissed: days(20) })
  await signal('signal_s2b', 'fp-s2', days(15), 'filed', { issue: 'issue_34' })
  await signal('signal_s3', 'fp-s3', days(4), 'dismissed', { dismissed: days(3) })
  // dismissed, then the same alert fired again and only noted an open Issue: the dismissal stands
  await signal('signal_s4', 'fp-s4', days(21), 'dismissed', { dismissed: days(20) })
  await signal('signal_s4b', 'fp-s4', days(15), 'amended', { issue: 'issue_34' })
  await sql`UPDATE factory.intake_signals SET screened_at = dismissed_at WHERE dismissed_by = 'screen'`

  // triage found an ask covered: five dismissals of one fingerprint are one answer (it never came back); one covered ask came back as work
  for (const [n, ago] of [
    [1, 25],
    [2, 24],
    [3, 23],
    [4, 22],
    [5, 21],
  ] as const) {
    await signal(`signal_d${n}`, 'fp-d1', days(ago + 1), 'dismissed', { dismissed: days(ago), by: 'triage' })
  }
  await signal('signal_d6', 'fp-d6', days(25), 'dismissed', { dismissed: days(24), by: 'triage' })
  await signal('signal_d6b', 'fp-d6', days(15), 'filed', { issue: 'issue_34' })
  // the same subject amended into an open Issue earlier: with its covered dismissal one answer, the first
  await signal('signal_d6a', 'fp-d6', days(26), 'amended', { key: null, issue: 'issue_31' })
  // an old row, stored before the two were told apart: neither judge's to count
  await signal('signal_old', 'fp-old', days(25), 'dismissed', { dismissed: days(24), by: 'judge' })

  // the Errand screen: turned away and never again, and the same ask raised 4 days later; then the not-needed check
  await errand('errand_1', 'Approve the log retention', days(25), { turned: days(20) })
  await errand('errand_2', 'Sign in to the portal', days(25), { turned: days(20) })
  await errand('errand_2b', 'Sign in to the portal', days(16))
  await errand('errand_3', 'Rotate the deploy key', days(25), { closed: days(20) })
  await errand('errand_4', 'Renew the certificate', days(25), { closed: days(20) })
  await errand('errand_4b', 'Renew the certificate', days(10))

  // a call of the retired plan steward, stored before its loop was removed: the ledger neither reads it nor fails on it
  await sql`INSERT INTO factory.loop_calls (key, loop, repo, subject, round, claimed_at, lease_until, outcome, answer, finished_at, applied)
    VALUES ('plan:1', 'plan-steward', 'app', 'head_waits:issue_31:w1', 1, ${days(20)}, ${days(20)}, 'answered', '{"ops":[]}'::jsonb, ${days(20)},
      '{"freed":["issue_36"],"freedEdges":[{"issue":"issue_36","after":"issue_32"}]}'::jsonb)`
})
afterAll(() => db.stop())

const model = async () => JudgmentsModel.parse(await readJudgments(sql, { now: NOW, days: 60 }))
const ledger = async (judge: string) => {
  const found = (await model()).judges.find((j) => j.judge === judge)
  if (!found) throw new Error(`no ledger for ${judge}`)
  return found
}

test("the ledger lists five judges: the Judge's stored answers to Decisions and the retired plan steward's calls are history it does not check", async () => {
  expect((await model()).judges.map((j) => j.judge)).toEqual(['steward', 'triage', 'screen', 'errand', 'errandNeeded'])
})

test('the steward: moved, or its lead started a turn, within 30 minutes stood; stalled again on the same stall or did not move did not', async () => {
  const steward = await ledger('steward')
  expect(steward).toMatchObject({ answers: 8, stood: 2, didNotStand: 5, unknown: 1 })
  expect(steward.share).toBeCloseTo(5 / 7)
  expect(Object.fromEntries(steward.newest.map((a) => [a.issue, a.outcome]))).toEqual({
    issue_22: 'raised_again',
    issue_23: 'overruled',
    issue_25: 'raised_again',
  })
  expect(Object.fromEntries(steward.newest.map((a) => [a.issue, a.checked ?? null]))).toEqual({
    issue_22: null,
    issue_23: CHECKED,
    issue_25: null,
  })
})

test("the read token's steward ledger of a work repo carries no checked lines", async () => {
  // `app` has no project of its own, so it reads as a work repo (fails closed)
  const redacted = JudgmentsModel.parse(await readJudgments(sql, { now: NOW, days: 60, redact: true }))
  const newest = redacted.judges.find((j) => j.judge === 'steward')?.newest ?? []
  expect(newest).toHaveLength(3)
  for (const answer of newest) {
    expect(answer.answer).toBe('')
    expect(answer).not.toHaveProperty('checked')
  }
})

test('triage: an amend whose words came back as their own Issue, and an edge touching no common file, did not stand', async () => {
  const triage = await ledger('triage')
  // two amends (one came back); two edges (the plan file and the lockfiles do not count as a file in common)
  // plus two covered asks (five repeats of one are one answer): one stood, one came back as work
  expect(triage).toMatchObject({ answers: 6, decided: 6, stood: 3, didNotStand: 3, unknown: 0 })
  expect(triage.newest.map((a) => a.outcome).toSorted()).toEqual(['overruled', 'raised_again', 'raised_again'])
})

test('triage: a settled verdict, filed all the same, is listed with what became of it', async () => {
  const before = await ledger('triage')
  const settled = async (id: string, fingerprint: string, at: Date, reason: string) => {
    await signal(id, fingerprint, at, 'filed', { issue: 'issue_35' })
    const text = `The ask\n\n${settledLine('issue_11', 'closed done', reason)}`
    await sql`UPDATE factory.intake_signals SET text = ${text} WHERE id = ${id}`
  }
  await settled('signal_v1', 'fp-v1', days(20), 'it shipped')
  await settled('signal_v2', 'fp-v2', days(20), 'two\nlines')
  await signal('signal_v2b', 'fp-v2', days(15), 'filed', { issue: 'issue_36' })
  // a text that only quotes the line, and a plain filing, are no verdict
  await signal('signal_v3', 'fp-v3', days(20), 'filed', { issue: 'issue_36' })
  await sql`UPDATE factory.intake_signals SET text = ${`${settledLine('issue_11', 'closed done', undefined)}\n\nmore words`} WHERE id = 'signal_v3'`

  const after = await ledger('triage')
  expect(after).toMatchObject({
    answers: before.answers + 2,
    stood: before.stood + 1,
    didNotStand: before.didNotStand + 1,
  })
  const newest = (await readJudgments(sql, { now: NOW, days: 30, newest: 20 })).judges.find((j) => j.judge === 'triage')
  expect(newest?.newest).toContainEqual(
    expect.objectContaining({
      subject: 'Signal signal_v2',
      answer: 'filed as issue_35, settled by issue_11',
      outcome: 'raised_again',
    }),
  )
  await sql`DELETE FROM factory.intake_signals WHERE id LIKE 'signal_v%'`
})

test('the screen: a dismissed signal that came back as work did not stand', async () => {
  const screen = await ledger('screen')
  // plus the old `judge` row, listed as unknown
  expect(screen).toMatchObject({ answers: 5, decided: 3, stood: 2, didNotStand: 1, unknown: 2 })
  expect(screen.newest[0]?.subject).toBe('Signal signal_s2')
})

test('a repeated alert counts once per window on both lines, and only the answers decided are in decided', async () => {
  await signal('signal_r1', 'fp-r', days(9), 'dismissed', { dismissed: days(8) })
  await signal('signal_r2', 'fp-r', days(8), 'dismissed', { dismissed: days(7) })
  await signal('signal_r3', 'fp-r', days(7), 'dismissed', { dismissed: days(6) })
  const screen = await ledger('screen')
  expect(screen).toMatchObject({ answers: 6, decided: 3, unknown: 3 })
  for (const judge of (await model()).judges) expect(judge.decided).toBe(judge.stood + judge.didNotStand)
  await sql`DELETE FROM factory.intake_signals WHERE id IN ('signal_r1', 'signal_r2', 'signal_r3')`
})

test('the Errand screen and the not-needed check: a need raised again did not stand', async () => {
  const turned = await ledger('errand')
  expect(turned).toMatchObject({ answers: 2, stood: 1, didNotStand: 1 })
  expect(turned.newest[0]).toMatchObject({ subject: 'Sign in to the portal', outcome: 'raised_again' })
  const needed = await ledger('errandNeeded')
  expect(needed).toMatchObject({ answers: 2, stood: 1, didNotStand: 1 })
  expect(needed.newest[0]).toMatchObject({ subject: 'Renew the certificate', outcome: 'raised_again' })
})

test('a judge with no answers has no share, and the window cuts at the counting epoch', async () => {
  const cut = JudgmentsModel.parse(await readJudgments(sql, { now: NOW, days: 60, epoch: days(5) }))
  expect(cut.since).toBe(days(5).toISOString())
  expect(cut.judges.find((j) => j.judge === 'screen')).toMatchObject({ answers: 1, share: null })
  const none = JudgmentsModel.parse(await readJudgments(sql, { now: NOW, days: 1 }))
  expect(none.judges.every((j) => j.share === null || j.answers > 0)).toBe(true)
})

test('a judge is a finding from ten decided answers with a share over 0.2', () => {
  const answer = (outcome: 'stood' | 'overruled') => ({
    at: NOW.toISOString(),
    issue: null,
    subject: 's',
    answer: 'a',
    outcome,
  })
  const many = (stood: number, failed: number) =>
    foldAnswers('screen', [...Array(stood).fill(answer('stood')), ...Array(failed).fill(answer('overruled'))])
  expect(isFinding(many(7, 3))).toBe(true)
  expect(isFinding(many(8, 2))).toBe(false) // 0.2 is not over 0.2
  expect(isFinding(many(4, 3))).toBe(false) // seven decided answers are too few
})

test("the case file's precedents carry what became of each earlier answer", async () => {
  const outcomes = async (judge: 'steward' | 'triage' | 'screen' | 'errand' | 'errandNeeded') =>
    ((await readCaseFile(sql, { judge, repo: 'app' }, 10_000, NOW)).case.precedents ?? []).map((p) => p.outcome)
  expect((await outcomes('triage')).toSorted()).toEqual(['overruled', 'stood'])
  // the newest six (`CUT.precedents`): the calls of ago(6.5) and ago(7) hours fall outside it; issue_26's call of ago(6) is inside, stood by its turn start
  expect((await outcomes('steward')).toSorted()).toEqual([
    'overruled',
    'raised_again',
    'raised_again',
    'stood',
    'stood',
    'unknown',
  ])
  expect((await outcomes('screen')).toSorted()).toEqual(['raised_again', 'stood', 'stood', 'unknown'])
  expect((await outcomes('errand')).toSorted()).toEqual(['raised_again', 'stood'])
  expect((await outcomes('errandNeeded')).toSorted()).toEqual(['raised_again', 'stood'])
})

test('the friction read is untouched by the ledger', async () => {
  expect((await readFriction(sql, { now: NOW, days: 7 })).counts.length).toBeGreaterThan(0)
})
