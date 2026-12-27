import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { IssueSpans, SPAN_KINDS, type SpanKind } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import type { LoopStore } from '../../src/app/loops/stores.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import { recordWayTimes } from '../../src/app/way-time.ts'
import type { MergeStanding } from '../../src/domains/improve/ports.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { readIssueSpans as readStoredTimes } from '../../src/read/issue-spans.ts'
import { issueSpans as readIssueSpans } from '../../src/app/issue-spans.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let sql: SQL
const t = (hhmm: string): Date => new Date(`2026-11-07T${hhmm}:00Z`)
const iso = (hhmm: string): string => t(hhmm).toISOString()
const MIN = 60_000
const NOW = t('12:00')

const quiet: MergeStanding = { standing: () => Promise.resolve(ok({ askedAt: null, heldSince: null })) }

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await closedChange()
  await runningChange()
})
afterAll(() => db.stop())

let n = 0
const next = () => ++n

/** An Issue with its applied events: `[at, state, wait reason]`. */
async function issue(number: number, state: string, events: [string, string, string?][]) {
  const id = `issue_${number}`
  const last = events.at(-1)
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, outcome, version)
    VALUES (${id}, 'app', ${state}, ${state === 'waiting' ? (last?.[2] ?? null) : null},
            ${state === 'closed' ? 'done' : null}, ${events.length})`
  for (const [i, [at, to, reason]] of events.entries()) {
    const k = next()
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait, outcome)
      VALUES (${`ev_${k}`}, ${id}, ${`key_${k}`}, 'seeded', '{}'::jsonb, 'factory', ${t(at)}, 'applied', ${i + 1},
              ${i === 0 ? null : 'working'}, ${to},
              ${reason ? JSON.stringify({ reason, since: 1, told: 1 }) : null}::text::jsonb, ${to === 'closed' ? 'done' : null})`
  }
}

async function attempt(number: number, no: number, at: string) {
  await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at, started_at)
    VALUES (${`issue_${number}`}, ${no}, ${`factory/${number}-${no}`}, ${`/w/factory-${number}-${no}`}, ${t(at)}, ${t(at)})`
}

async function hook(number: number, no: number, kind: string, at: string) {
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${`hk_${next()}`}, ${`lead-${number}-${no}`}, ${`issue_${number}`}, ${no}, ${kind}, ${t(at)}, ${t(at)})`
}

async function ciRun(run: number, attemptNo: number, branch: string, from: string, to: string, conclusion: string) {
  await sql`INSERT INTO factory.ci_runs (repo, run_id, run_attempt, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at, conclusion, self_hosted)
    VALUES ('app', ${run}, ${attemptNo}, 'CI', 'pull_request', ${branch}, 'abc', ${t(from)}, ${t(from)}, ${t(to)}, ${conclusion}, false)`
}

/** Issue 1: closed, with a span of every kind. */
async function closedChange() {
  await issue(1, 'closed', [
    ['07:50', 'queued'],
    ['08:00', 'working'],
    ['08:20', 'waiting', 'decision'],
    ['08:30', 'working'],
    ['09:05', 'watching'],
    ['09:20', 'closed'],
  ])
  await sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
    VALUES ('issue_1', 'app', 'cap', 'the lead cap is full', ${t('07:50')}, ${t('08:00')})`
  await attempt(1, 1, '08:00')
  await hook(1, 1, 'turn_started', '08:00')
  await hook(1, 1, 'turn_ended', '08:45')
  await sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, cwd)
    VALUES (${t('08:15')}, 'factory-1-1 check-fast', '/src/app', ${5 * MIN}, ${3 * MIN}, 1, '/w/factory-1-1/sub')`
  await ciRun(101, 1, 'factory/1-1', '08:40', '08:44', 'failure')
  await ciRun(101, 2, 'factory/1-1', '08:45', '08:52', 'success')
  await sql`INSERT INTO factory.merge_windows (project, cwd, requested_at, acquired_at, released_at, exit_code)
    VALUES ('app', '/w/factory-1-1', ${t('08:53')}, ${t('08:55')}, ${t('09:00')}, 0)`
  await sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported, live_seen_at, live_seen_by)
    VALUES ('ship_1', 'issue_1', 1, 'ship-1', ${t('09:05')}, 'accepted', '[]'::jsonb, ${t('09:10')}, 'verify')`
  const threads = [{ thread: 'factory-1', job: 'job_1', outcome: 'clean', startedAt: iso('08:32'), wallMs: 4 * MIN }]
  await sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
    VALUES ('ev_review', 'issue_1', 1, 'ship-1', 'review', ${t('09:05')}, ${JSON.stringify({ threads })}::text::jsonb)`
  await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
    VALUES ('watch-1', 'issue_1', 1, 1, ${t('09:05')}, 600000, 'passed', ${t('09:20')})`
}

/** Issue 2: two attempts, the second in work with an open turn and a running step. */
async function runningChange() {
  await issue(2, 'working', [
    ['09:55', 'queued'],
    ['10:00', 'working'],
  ])
  await attempt(2, 1, '10:00')
  await attempt(2, 2, '11:00')
  await hook(2, 1, 'turn_started', '10:00')
  await hook(2, 1, 'turn_ended', '10:20')
  await hook(2, 2, 'turn_started', '11:00')
  await sql`INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, cwd)
    VALUES ('slot_a', 'factory-2-2 check-fast', ${t('11:50')}, ${NOW}, 1, ${t('12:01')}, ${t('11:52')}, '/w/factory-2-2')`
  await sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported)
    VALUES ('ship_2', 'issue_2', 1, 'ship-2', ${t('10:30')}, 'accepted', '[]'::jsonb)`
}

const read = async (number: number, mergeLine: MergeStanding = quiet) =>
  IssueSpans.parse(await readIssueSpans(sql, `issue_${number}`, { now: NOW, mergeLine, mergeTimeoutMs: 100 }))

const kindsOf = (model: IssueSpans, kind: SpanKind) =>
  model.attempts.flatMap((a) => a.spans).filter((s) => s.kind === kind)

describe('a closed change', () => {
  test("a wait on someone else's review is its own kind and station, not a review job's", async () => {
    await issue(90, 'waiting', [
      ['08:00', 'working'],
      ['08:10', 'waiting', 'external'],
    ])
    const model = await read(90)
    expect(kindsOf(model, 'external')).toMatchObject([{ from: iso('08:10'), why: 'external' }])
    expect(kindsOf(model, 'review')).toEqual([])
    expect(model.station).toMatchObject({ kind: 'external' })
  })

  test('has a span of every kind, with its ends and no station', async () => {
    const model = await read(1)
    const spans = model.attempts.flatMap((a) => a.spans)
    expect(model.attempts).toHaveLength(1)
    // every kind bar the wait on someone else's review, which this change never had
    expect([...new Set(spans.map((s) => s.kind))].sort()).toEqual(SPAN_KINDS.filter((k) => k !== 'external').sort())
    expect(spans.filter((s) => s.to === null)).toEqual([])
    expect(model.station).toBeNull()
    expect(model.unknown).toEqual([])
    expect(kindsOf(model, 'owner')).toMatchObject([{ from: iso('08:20'), to: iso('08:30'), why: 'decision' }])
    expect(kindsOf(model, 'wait_start')).toMatchObject([{ why: 'cap', name: 'the lead cap is full' }])
    expect(kindsOf(model, 'check')).toMatchObject([
      { from: iso('08:10'), to: iso('08:15'), name: 'check-fast', machine: 'mini', why: 'failed (exit 1)' },
    ])
    expect(kindsOf(model, 'slot_wait')).toMatchObject([{ from: iso('08:07'), to: iso('08:10') }])
    expect(kindsOf(model, 'review')).toMatchObject([{ from: iso('08:32'), to: iso('08:36') }])
    expect(kindsOf(model, 'live')).toMatchObject([{ from: iso('09:05'), to: iso('09:10') }])
  })

  test('shows a failed run and its repeat', async () => {
    expect(kindsOf(await read(1), 'ci').map((s) => [s.why, s.from, s.machine])).toEqual([
      ['failure', iso('08:40'), 'github'],
      ['success', iso('08:45'), 'github'],
    ])
  })
})

describe('a running change', () => {
  test('keeps two attempts apart and leaves what runs open', async () => {
    const model = await read(2)
    expect(model.attempts.map((a) => a.attempt)).toEqual([1, 2])
    expect(model.attempts[1]?.spans.map((s) => [s.kind, s.to])).toEqual([
      ['agent', null],
      ['slot_wait', iso('11:52')],
      ['check', null],
    ])
    expect(model.station).toMatchObject({ kind: 'check', since: iso('11:52') })
  })

  test('lists a ship never seen live as unknown', async () => {
    const model = await read(2)
    expect(kindsOf(model, 'live')).toEqual([])
    expect(model.unknown.map((u) => u.kind)).toEqual(expect.arrayContaining(['live', 'ci', 'review']))
  })

  test('puts the live merge window before the running step', async () => {
    const model = await read(2, {
      standing: () => Promise.resolve(ok({ askedAt: t('11:55'), heldSince: t('11:57') })),
    })
    expect(model.station).toMatchObject({ kind: 'merge_window', since: iso('11:57') })
    expect(kindsOf(model, 'merge_line')).toMatchObject([{ from: iso('11:55'), to: iso('11:57') }])
  })

  test('says so when the merge line does not answer', async () => {
    const silent: MergeStanding[] = [
      { standing: () => new Promise(() => {}) },
      { standing: () => Promise.resolve(err(portError('timeout', 'ps did not answer in time'))) },
    ]
    for (const mergeLine of silent) {
      const model = await read(2, mergeLine)
      expect(model.station?.on).toContain('did not answer')
      expect(model.unknown.map((u) => u.kind)).toEqual(expect.arrayContaining(['merge_line', 'merge_window']))
    }
  })

  test('says CI or merge where an open change shows nothing running', async () => {
    await issue(3, 'working', [['10:00', 'working']])
    await attempt(3, 1, '10:00')
    await hook(3, 1, 'turn_started', '10:00')
    await hook(3, 1, 'turn_ended', '10:30')
    expect((await read(3)).station).toEqual({
      kind: 'unknown',
      since: iso('10:30'),
      on: 'no open turn, step or merge line: CI or merge, not known which',
    })
  })
})

test('a change older than the CI ledger keeps says its CI is missing', async () => {
  const model = await readIssueSpans(sql, 'issue_1', { now: new Date('2026-12-20T12:00:00Z'), mergeLine: quiet })
  expect(model?.unknown.map((u) => u.kind)).toEqual(['ci'])
})

test('the lost minutes read every red CI conclusion, and no cancelled one', async () => {
  await issue(4, 'working', [['10:00', 'working']])
  await attempt(4, 1, '10:00')
  const conclusions = ['failure', 'timed_out', 'startup_failure', 'cancelled', 'success']
  for (const [i, conclusion] of conclusions.entries())
    await ciRun(400 + i, 1, 'factory/4-1', `10:${10 + i}`, `10:${20 + i}`, conclusion)
  const times = await readStoredTimes(sql, 'issue_4', { now: NOW })
  const red = times?.facts.runs.filter((run) => run.cause === 'ci').sort((a, b) => a.from.getTime() - b.from.getTime())
  expect(red?.map((run) => run.red)).toEqual([true, true, true, false, false])
})

test('an Issue that is not there is null', async () => {
  expect(await readIssueSpans(sql, 'issue_99', { now: NOW })).toBeNull()
})

describe('where the time of a closed change went', () => {
  test('one row per closed Issue with its exclusive seconds and what was lost, written once', async () => {
    const uow = {
      run: <T>(work: (stores: { loops: LoopStore }) => Promise<T>) => work({ loops: postgresLoopStore(sql) }),
      inTransaction: () => false,
    } as UnitOfWork<{ loops: LoopStore }>
    const write = () => recordWayTimes({ uow, sql, clock: { now: () => NOW } })
    expect(await write()).toEqual({ ok: true, value: 1 })
    const [row] = await sql`SELECT issue_id, project, closed_at, seconds, lost FROM factory.way_time`
    expect(row).toMatchObject({ issue_id: 'issue_1', project: 'app', closed_at: t('09:20') })
    expect(row?.seconds).toMatchObject({ wait_start: 600, owner: 600 })
    // up to first live: the watch after it is no part of it, and it takes no seconds anyway
    const [{ seconds_to_live: before }] = await sql`SELECT seconds_to_live FROM factory.way_time`
    expect(before).toMatchObject({ wait_start: 600, owner: 600, live: 300 })
    const spans = IssueSpans.parse(await readIssueSpans(sql, 'issue_1', { now: NOW }))
    expect(Object.keys(row?.lost ?? {})).toEqual([...new Set(spans.lost.map((l) => l.cause))])
    expect(await write()).toEqual({ ok: true, value: 0 })
  })
})
