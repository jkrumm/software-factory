import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { SettledModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { readSettled } from '../../src/read/settled.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** What ended without his answer: each kind that counts, and each that does not. */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-25T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

const read = async (days = 7) => SettledModel.parse(await readSettled(sql, { now: NOW, days, productsFile: null }))
const entries = async () => (await read()).entries

async function errand(
  id: string,
  by: string | null,
  o: {
    summary?: string
    kind?: string
    thing?: string
    done?: number
    reached?: boolean
    note?: string
    expires?: Date
    returns?: string
  } = {},
) {
  const done = o.done ?? 60
  await sql`INSERT INTO factory.errands
    (id, key, summary, raised_at, reached_owner_at, source, thing, done_at, closed_by, closed_kind, done_note, expires_at, returns)
    VALUES (${id}, ${`key_${id}`}, ${o.summary ?? 'Change the battery'}, ${ago(done + 60)}, ${o.reached === false ? null : ago(done + 60)},
      'ask-human', ${o.thing ?? null}, ${ago(done)}, ${by}, ${o.kind ?? 'not_needed'}, ${o.note ?? null}, ${o.expires ?? null}, ${o.returns ?? null})`
}

let serial = 0
async function issue(id: string, o: { state?: string; plan?: string; title?: string } = {}) {
  const state = o.state ?? 'queued'
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, outcome, version, plan)
    VALUES (${id}, 'app', ${state}, ${state === 'waiting' ? 'paused' : null}, ${state === 'closed' ? 'done' : null}, 1, ${o.plan ?? null})`
  await event(id, 'filed', 'owner', 1, {
    repo: 'app',
    title: o.title ?? 'Faster votes',
    kind: 'feature',
    origin: 'you',
  })
}
async function event(
  issueId: string,
  kind: string,
  actor: string,
  version: number,
  payload: object,
  wait: object | null = null,
) {
  serial += 1
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, wait)
    VALUES (${`event_${serial}`}, ${issueId}, ${`key_${serial}`}, ${kind}, ${payload}, ${actor}, ${ago(30)}, 'applied', ${version},
      ${kind === 'paused' ? 'waiting' : 'queued'}, ${wait})`
}

async function decision(id: string, by: string, o: { changedTo?: string; answered?: number } = {}) {
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, answer, settled_by, answered_at, changed_to)
    VALUES (${id}, ${`key_${id}`}, 'issue_1', 'app', 1, 'Which logger?', 'pino', 'Both were measured.',
      ${[{ label: 'pino' }, { label: 'winston' }]}, ${{ consequence: 'x', default: null, waitMinutes: null }}, ${ago(500)},
      'pino', ${by}, ${ago(o.answered ?? 90)}, ${o.changedTo ?? null})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
})
beforeEach(async () => {
  await sql`TRUNCATE factory.errands, factory.decisions, factory.issue_events, factory.issues, factory.plan_events,
    factory.queue_next, factory.machine_changes, factory.planning_gates, factory.thread_acts, factory.threads, factory.limit_now RESTART IDENTITY CASCADE`
  await issue('issue_1')
})
afterAll(() => db.stop())

test('a matter its check, its lead or the Queue Manager ended counts, with the closer and the way back', async () => {
  await errand('errand_1', 'check', { note: 'The battery reads 100 %.' })
  await errand('errand_2', 'lead', { done: 61 })
  await errand('errand_3', 'team:queue-manager', { done: 62, kind: 'done' })
  const found = await entries()
  expect(found.map((one) => [one.id, one.by, one.proof, one.back])).toEqual([
    ['errand_1', 'its check', 'The battery reads 100 %.', { kind: 'reopen', errands: ['errand_1'] }],
    ['errand_2', 'its lead', null, { kind: 'reopen', errands: ['errand_2'] }],
    ['errand_3', 'the Queue Manager', null, { kind: 'reopen', errands: ['errand_3'] }],
  ])
})

test('a note that still said needed is no proof of a matter that has ended', async () => {
  await errand('errand_1', 'check', { note: 'No longer needed: its check exited 0' })
  await sql`UPDATE factory.errands SET check_note = 'the check exited 3: still needed' WHERE id = 'errand_1'`
  expect((await entries())[0]?.proof).toBe('No longer needed: its check exited 0')
})

test('what he answered, what never reached him and what ran out count nowhere', async () => {
  await errand('errand_1', 'owner', { kind: 'done' })
  await errand('errand_2', 'loop', { kind: 'expired' })
  await errand('errand_3', 'request', { kind: 'superseded' })
  await errand('errand_4', 'check', { reached: false })
  await errand('errand_5', 'orchestrator', { kind: 'done' })
  await errand('errand_6', 'check', { done: 8 * 24 * 60 })
  await errand('errand_7', 'thread:1', { kind: 'done', note: 'confirmed by message 4: done · swapped' })
  await decision('decision_1', 'owner')
  await decision('decision_2', 'owner:hermes')
  expect(await entries()).toEqual([])
})

test('three Errands of one thing that ended together are one entry', async () => {
  for (const n of [1, 2, 3]) await errand(`errand_${n}`, 'check', { thing: 'button', done: 60 + n })
  const [one, ...more] = await entries()
  expect(more).toEqual([])
  expect(one?.words).toBe('Change the battery. Three requests closed.')
  expect(one?.back).toEqual({ kind: 'reopen', errands: ['errand_1', 'errand_2', 'errand_3'] })
})

test('a matter brought back, or past its time, has no way back', async () => {
  await errand('errand_1', 'check')
  await errand('errand_2', 'owner', { returns: 'errand_1' })
  await errand('errand_3', 'check', { done: 70, expires: ago(5) })
  expect((await entries()).map((one) => one.back)).toEqual([null, null])
})

test('a Decision settled without him offers the other options until it is changed', async () => {
  await decision('decision_1', 'default')
  await decision('decision_2', 'orchestrator', { changedTo: 'winston', answered: 100 })
  const [first, second] = await entries()
  expect(first?.back).toEqual({ kind: 'change', id: 'decision_1', options: ['winston'], files: false })
  expect(first?.proof).toBe('Both were measured.')
  expect([second?.words, second?.taken]).toEqual(['Which logger?', 'Changed to: winston.'])
  expect(second?.back).toBeNull()
})

test('a default of a gate counts until he answers it', async () => {
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at, default_answer, answers, outcome, defaulted_at, passed_at, answered_at, answered_by)
    VALUES ('issue_1', 'owner', 'Ship behind a flag?', 'row', ${ago(900)}, 'flag it',
      ${[
        { answer: 'flag it', does: 'a flag' },
        { answer: 'no flag', does: 'none' },
      ]}, 'flag it', ${ago(80)}, ${ago(80)}, ${ago(80)}, 'factory')`
  const [gate] = await entries()
  expect(gate?.kind).toBe('gate')
  expect(gate?.back).toMatchObject({ kind: 'change', options: ['no flag'] })
  await sql`UPDATE factory.planning_gates SET answered_by = 'owner'`
  expect(await entries()).toEqual([])
})

test("a chat agent's own pause has the command that lifts it; one on his message is his", async () => {
  await sql`INSERT INTO factory.threads (made_id, title, made_at) VALUES ('m1', 'Voting', ${ago(900)})`
  await sql`INSERT INTO factory.plan_events (plan_id, kind, actor, reason, at) VALUES
    ('app/speed', 'paused', 'thread:1', 'waits for the new table', ${ago(20)}),
    ('app/his', 'paused', 'thread:1', 'message 4: not now', ${ago(21)})`
  const [pause, ...more] = await entries()
  expect(more).toEqual([])
  expect(pause?.back).toEqual({ kind: 'resume', command: 'factory plan resume app/speed --reason "go on"' })
  await sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('app/speed', 'resumed', 'owner', ${ago(5)})`
  expect((await entries())[0]?.back).toBeNull()
})

test('a cure the factory put first can be taken back until it started', async () => {
  await sql`INSERT INTO factory.limit_now (kind, project, since, figures, seen_at)
    VALUES ('merge', 'app', ${ago(120)}, ${{ proof: [], places: null, second: null }}, ${ago(1)})`
  await sql`INSERT INTO factory.queue_next (issue_id, at, by, why, auto) VALUES ('issue_1', ${ago(10)}, 'factory', 'cures merge:app', true)`
  const [open] = await entries()
  expect(open?.words).toBe('The cure of waiting to land in app is built next: Faster votes.')
  expect(open?.since).toBe(ago(120).toISOString())
  expect(open?.back).toEqual({ kind: 'undo_next', issues: ['issue_1'] })
  await sql`UPDATE factory.queue_next SET ended_at = ${ago(1)}, ended_how = 'started'`
  expect((await entries())[0]?.back).toBeNull()
})

test('the cures of one stretch of a limit are one line, taking back those still waiting', async () => {
  await issue('issue_2', { title: 'Old export' })
  await issue('issue_3', { title: 'Slow boot' })
  await sql`INSERT INTO factory.limit_now (kind, project, since, figures, seen_at)
    VALUES ('merge', 'app', ${ago(120)}, ${{ proof: [], places: null, second: null }}, ${ago(1)})`
  await sql`INSERT INTO factory.queue_next (issue_id, at, by, why, auto, ended_at, ended_how) VALUES
    ('issue_1', ${ago(10)}, 'factory', 'cures merge:app', true, NULL, NULL),
    ('issue_2', ${ago(30)}, 'factory', 'cures merge:app', true, NULL, NULL),
    ('issue_3', ${ago(50)}, 'factory', 'cures merge:app', true, ${ago(40)}, 'started')`
  const [line, ...more] = await entries()
  expect(more).toEqual([])
  expect(line?.words).toBe('The cure of waiting to land in app is built next: Faster votes, and 2 more cures.')
  expect(line?.back).toEqual({ kind: 'undo_next', issues: ['issue_1', 'issue_2'] })
})

test("acts of a chat's own idea are one line a minute; one on his message and a filing never count", async () => {
  await sql`INSERT INTO factory.threads (made_id, title, made_at) VALUES ('m1', 'Voting', ${ago(900)})`
  await issue('issue_2', { title: 'Old export' })
  await sql`INSERT INTO factory.thread_acts (thread, act, target, message, at) VALUES
    (1, 'issue.cancel', 'issue_2', NULL, ${ago(15)}),
    (1, 'issue.cancel', 'issue_1', NULL, ${ago(15)}),
    (1, 'issue.new', 'issue_1', NULL, ${ago(14)})`
  const [line, ...more] = await entries()
  expect(more).toEqual([])
  expect(line?.words).toContain('Cancelled: ')
  expect(line?.words).toContain('and 1 more.')
  expect(line?.back).toEqual({ kind: 'say', thread: 1 })
})

test('a plan a chat landed on its own that still builds offers Stop', async () => {
  await sql`INSERT INTO factory.threads (made_id, title, made_at) VALUES ('m1', 'Voting', ${ago(900)})`
  await issue('issue_2', { plan: 'app/faster' })
  await sql`INSERT INTO factory.thread_acts (thread, act, target, message, at) VALUES
    (1, 'plan.landed', 'app/faster@abc123', NULL, ${ago(15)})`
  const [line] = await entries()
  expect(line?.back).toEqual({ kind: 'stop', plan: 'app/faster' })
})

test('150 entries are cut to the newest 100 and the rest is counted', async () => {
  for (let n = 1; n <= 150; n += 1) await errand(`errand_${n}`, 'check', { done: n })
  const model = await read()
  expect(model.entries).toHaveLength(100)
  expect(model.omitted).toBe(50)
  // the figures count every one, also those past the cap
  expect(model.tally).toHaveLength(150)
  expect(model.tally[0]?.by).toBe('check')
  expect(model.entries[0]?.id).toBe('errand_1')
})

test('technical: a lent place, or every change shipped for agents or nobody; unsaid may be seen differently', async () => {
  const shipped = (id: string, seenBy: string | null) => event(id, 'shipped', 'lead', 2, seenBy ? { seenBy } : {})
  for (const [name, seenBy] of [
    [2, 'agents'],
    [3, 'nobody'],
    [4, 'him'],
    [5, null],
  ] as const) {
    await issue(`issue_${name}`)
    await shipped(`issue_${name}`, seenBy)
    await errand(`errand_${name}`, 'check')
    await sql`UPDATE factory.errands SET issue_id = ${`issue_${name}`} WHERE id = ${`errand_${name}`}`
  }
  await errand('errand_6', 'check')
  await sql`INSERT INTO factory.machine_changes (key, at, what, by, figure, source, project, issue_id)
    VALUES ('lend_1', ${ago(5)}, 'lent a place', 'factory', 'places', 'queue lend', 'app', 'issue_4')`
  const found = Object.fromEntries(
    (await entries()).map((one) => [one.kind === 'lent' ? 'lent' : one.id, one.technical]),
  )
  expect(found).toEqual({
    errand_2: true,
    errand_3: true,
    errand_4: false,
    errand_5: false,
    errand_6: false,
    lent: true,
  })
})

test('a Decision on a watched change says that turning it files a new one', async () => {
  await sql`UPDATE factory.issues SET state = 'watching' WHERE id = 'issue_1'`
  await decision('decision_1', 'default')
  expect((await entries())[0]?.back).toMatchObject({ kind: 'change', files: true })
})

test('a Decision on a closed change says that turning it files a new one', async () => {
  await sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = 'issue_1'`
  await decision('decision_1', 'default')
  expect((await entries())[0]?.back).toMatchObject({ kind: 'change', files: true })
})

test('each Decision is counted by who settled it, the Judge as a check', async () => {
  for (const [n, by] of ['default', 'judge', 'policy', 'permission', 'orchestrator'].entries())
    await decision(`decision_${n}`, by, { answered: 10 + n })
  expect((await read()).tally.map((one) => one.by)).toEqual(['answer', 'check', 'factory', 'word', 'agent'])
})
