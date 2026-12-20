import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  CAPACITY_FIGURE_KEYS,
  type FrictionModel,
  KPI_KEYS,
  KpiModel,
  RetroModel,
  type RetroCapacityFigure,
} from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import type { SQL } from 'bun'
import { avoidableTouches, readKpis } from '../../src/read/kpis.ts'
import { regressionCause } from '../../src/read/kpis-flow.ts'
import { figureOf, FRICTION_MARKER_KEYS, movedOf, readRetro } from '../../src/read/retro.ts'

/**
 * The flow figures (the parts of the KPIs and the figures beside them) and the retro model over a real Postgres. One fixture, every expectation worked out by hand from it, and
 * each figure also read back with SQL written separately here (the figures "match SQL over the window").
 */
let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)
const H = 3_600_000
const json = (value: unknown): string => JSON.stringify(value)

let seq = 0
interface EventOptions {
  actor?: string
  to?: string
  from?: string | null
  wait?: unknown
  outcome?: string
  key?: string
  payload?: unknown
}

async function issue(id: string, state: string, version: number, outcome?: string) {
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', ${state}, ${outcome ?? null}, ${version})`
}

async function event(issueId: string, version: number, kind: string, at: Date, o: EventOptions = {}) {
  await sql`INSERT INTO factory.issue_events
    (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait, outcome)
    VALUES (${`event_${++seq}`}, ${issueId}, ${o.key ?? `key_${seq}`}, ${kind}, ${json(o.payload ?? {})}::text::jsonb,
      ${o.actor ?? 'factory'}, ${at}, 'applied', ${version}, ${o.from ?? null}, ${o.to ?? 'working'},
      ${o.wait === undefined ? null : json(o.wait)}::text::jsonb, ${o.outcome ?? null})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql

  for (const [id, state, version, outcome] of [
    ['issue_10', 'closed', 2, 'done'],
    ['issue_1', 'closed', 7, 'done'],
    ['issue_2', 'closed', 6, 'dropped'],
    ['issue_3', 'closed', 5, 'cancelled'],
    ['issue_9', 'watching', 3, undefined],
    ['issue_40', 'working', 4, undefined],
  ] as const)
    await issue(id, state, version, outcome)

  // issue_1: queued 99 h to 90 h ago (an after edge held it from 100 h to 94 h ago), works 90 to 70 h ago with a steward
  // nudge at 85 h (answered by a lead's ask at 84.9 h) and a Decision wait from 84.9 to 82.9 h, then closes done.
  await event('issue_1', 1, 'filed', ago(100), { to: 'settling', payload: { repo: 'app', title: 't' } })
  await event('issue_1', 2, 'settled', ago(99), { to: 'queued' })
  await event('issue_1', 3, 'admitted', ago(90))
  await event('issue_1', 4, 'noted', ago(85), { actor: 'steward', key: 'noted:issue_1:steward:c1' })
  await event('issue_1', 5, 'asked', ago(84.9), {
    actor: 'lead',
    to: 'waiting',
    wait: { reason: 'decision', holds: { id: 'd', summary: 's' }, since: 5, told: 5 },
  })
  await event('issue_1', 6, 'answered', ago(82.9), { to: 'working' })
  await event('issue_1', 7, 'closed', ago(70), { actor: 'lead', to: 'closed', outcome: 'done' })
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('event_edge10', 'issue_10', 'k0', 'filed', '{}'::jsonb, 'factory', ${ago(110)}, 'applied', 1, NULL, 'settling'),
      ('event_edge1', 'issue_10', 'k1', 'closed', '{}'::jsonb, 'factory', ${ago(94)}, 'applied', 2, 'working', 'closed')`
  await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, satisfied_at)
    VALUES ('issue_1', 'issue_10', ${ago(100)}, ${ago(94)})`

  // issue_2: queued 69.9 to 65 h ago (no edge), works until 40 h ago with a nudge nothing followed, closes dropped.
  await event('issue_2', 1, 'filed', ago(70), { to: 'settling' })
  await event('issue_2', 2, 'settled', ago(69.9), { to: 'queued' })
  await event('issue_2', 3, 'admitted', ago(65))
  await event('issue_2', 4, 'noted', ago(60), { actor: 'steward', key: 'noted:issue_2:steward:c2' })
  await event('issue_2', 5, 'asked', ago(59), { actor: 'lead', to: 'working', key: 'late' }) // an hour later: not an answer
  await event('issue_2', 6, 'closed', ago(40), { actor: 'lead', to: 'closed', outcome: 'dropped' })

  // issue_3: queued 49.9 to 45 h ago, works 1 h, the owner cancels it.
  await event('issue_3', 1, 'filed', ago(50), { to: 'settling' })
  await event('issue_3', 2, 'settled', ago(49.9), { to: 'queued' })
  await event('issue_3', 3, 'admitted', ago(45))
  await event('issue_3', 4, 'noted', ago(44.5), { actor: 'owner', key: 'noted:issue_3:owner:c1' })
  await event('issue_3', 5, 'cancelled', ago(44), {
    actor: 'owner',
    to: 'closed',
    outcome: 'cancelled',
    key: 'cancelled:issue_3:c1',
  })

  // issue_9: shipped 200 h ago, before the window (7 days = 168 h)
  await event('issue_9', 1, 'filed', ago(210), { to: 'settling' })
  await event('issue_9', 2, 'admitted', ago(209))
  await event('issue_9', 3, 'shipped', ago(200), { to: 'watching' })

  // issue_40: a lead works, the steward nudges it, and the lead answers with `issue block` (a stalled event) ten minutes later
  await event('issue_40', 1, 'filed', ago(30), { to: 'settling' })
  await event('issue_40', 2, 'admitted', ago(30))
  await event('issue_40', 3, 'noted', ago(30), { actor: 'steward', key: 'noted:issue_40:steward:c3' })
  await event('issue_40', 4, 'stalled', new Date(ago(30).getTime() + 600_000), {
    actor: 'lead',
    to: 'waiting',
    wait: { reason: 'blocked', holds: null, since: 4, told: 4 },
  })

  // capacity: room at 93 h ago, none at 91 h ago
  await sql`INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok, five_hour_used, weekly_used)
    VALUES ('me', ${new Date(ago(93).getTime() + 30 * 60_000)}, true, true, 10, 20),
      ('me', ${new Date(ago(91).getTime() + 10 * 60_000)}, true, true, 80, 20)`

  // signals: one filed, two amended
  await sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES ('signal_a', 'agent:x', 'request', 'factory', 'agent', 'app', 'fa', 'a', 'a', ${ago(30)}, 'filed', 'issue_1'),
      ('signal_b', 'agent:x', 'request', 'factory', 'agent', 'app', 'fb', 'b', 'b', ${ago(29)}, 'amended', 'issue_1'),
      ('signal_c', 'agent:x', 'request', 'factory', 'agent', 'app', 'fc', 'c', 'c', ${ago(28)}, 'amended', 'issue_1')`

  // first watches: a pass in 60 s, a regression in 20 min whose last run failed the verify (the first run failed the CI),
  // and a regression in 10 min that is a deployed version lacking the landed commit
  await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at) VALUES
    ('w1', 'issue_1', 1, 1, ${ago(80)}, 0, 'passed', ${new Date(ago(80).getTime() + 60_000)}),
    ('w2', 'issue_2', 1, 1, ${ago(38)}, 0, 'regressed', ${new Date(ago(38).getTime() + 20 * 60_000)}),
    ('w3', 'issue_3', 1, 1, ${ago(36)}, 0, 'regressed', ${new Date(ago(36).getTime() + 10 * 60_000)})`
  await sql`INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks) VALUES
    ('w2', 1, ${ago(38)}, 'red', ${json([{ name: 'ci', ok: false, detail: 'red' }])}::text::jsonb),
    ('w2', 2, ${ago(37.9)}, 'red', ${json([{ name: 'make verify', ok: false, detail: 'exit 2' }])}::text::jsonb),
    ('w3', 1, ${ago(36)}, 'red', ${json([
      { name: 'make verify', ok: true, detail: '' },
      { name: 'deployed version', ok: false, detail: 'deployed a does not hold b, where the work landed' },
    ])}::text::jsonb)`

  // forced notes delivered after 60 s, 120 s and 600 s; one not forced
  await sql`INSERT INTO factory.lead_deliveries (key, issue_id, attempt, kind, text, claimed_at, typed_at, forced) VALUES
    ('d1', 'issue_1', 1, 'note', 'n', ${ago(50)}, ${new Date(ago(50).getTime() + 60_000)}, true),
    ('d2', 'issue_1', 1, 'note', 'n', ${ago(49)}, ${new Date(ago(49).getTime() + 120_000)}, true),
    ('d3', 'issue_1', 1, 'note', 'n', ${ago(48)}, ${new Date(ago(48).getTime() + 600_000)}, true),
    ('d4', 'issue_1', 1, 'note', 'n', ${ago(47)}, ${new Date(ago(47).getTime() + 1_000)}, false)`

  // Errands: one turned away by a rule, one by the Judge, one that reached the owner
  await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, turned_away_at, screen_by, reached_owner_at) VALUES
    ('errand_1', 'e1', 'issue_1', 1, 's', ${ago(20)}, ${ago(20)}, 'rule', NULL),
    ('errand_2', 'e2', 'issue_1', 1, 's', ${ago(19)}, ${ago(19)}, 'judge', NULL),
    ('errand_3', 'e3', 'issue_1', 1, 's', ${ago(18)}, NULL, NULL, ${ago(18)})`

  // a lead session of issue_1
  await sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
    VALUES ('h1', 's1', 'issue_1', 1, 'session_started', ${ago(90)}, ${ago(90)},
      ${json({ model: 'claude-sonnet-5-5', account: 'me', transcriptPath: '/x/t.jsonl' })}::text::jsonb)`
}, 60_000)
afterAll(() => db.stop())

const flow = async (days = 7) => {
  const model = KpiModel.parse(await readKpis(sql, { now: NOW, days }))
  const byKey = (key: string) => {
    const found = model.kpis.find((k) => k.key === key)
    if (!found) throw new Error(`no KPI ${key}`)
    return found
  }
  return byKey
}

const from = ago(7 * 24)
const num = async (rows: Promise<unknown[]>) => Number(((await rows)[0] as { v: unknown }).v)

describe('idle capacity and the lead’s time', () => {
  test('idle capacity counts the hours an unblocked Issue was queued and an account had room, beside the queue wait', async () => {
    const k = (await flow())('queue_wait_p90')
    // free hours: issue_1 94..91 h ago, issue_2 69..66, issue_3 49..46; only 93 h ago and 91 h ago have a reading, and only
    // the first shows room. An hour with no reading is not counted: the readings are kept a week. Two hours are under the
    // floor: the share is not a reading, so it is not beside the queue wait
    expect(k.beside.find((p) => p.key === 'idle_capacity')).toBeUndefined()
  })

  test('the hours that waited for room are also beside the queue wait per repo, in time, not under the share floor', async () => {
    const k = (await flow())('queue_wait_p90')
    // the one hour with room (93 h ago) had issue_1 of the repo app queued with no after edge: one hour, once
    const rooms = k.beside.filter((p) => p.key.startsWith('room_wait:'))
    expect(rooms).toEqual([{ key: 'room_wait:app', label: 'Waited for room, not started: app', value: H, unit: 'ms' }])
  })

  test('the cycle’s parts divide an Issue’s time into working and each wait reason, with the working share beside it', async () => {
    const k = (await flow())('cycle_p50')
    // working: issue_1 18 h, issue_2 25 h, issue_3 1 h; waiting for a decision 2 h; issue_9 watched 0 h ended before the window
    const working = k.parts.find((p) => p.key === 'working')?.value ?? 0
    expect(working).toBeCloseTo((44 + 1 / 6) * H, -3)
    expect(k.parts.find((p) => p.key === 'waiting:decision')?.value).toBeCloseTo(2 * H, -3)
    expect(k.beside.find((p) => p.key === 'working_share')?.value).toBeCloseTo((44 + 1 / 6) / (46 + 1 / 6), 6)
    const sqlWorking = await num(sql`
      WITH ev AS (SELECT to_state, at, lead(at) OVER (PARTITION BY issue_id ORDER BY version) AS nxt
        FROM factory.issue_events WHERE result = 'applied')
      SELECT sum(extract(epoch FROM nxt - at) * 1000) AS v FROM ev
      WHERE to_state = 'working' AND nxt >= ${from} AND nxt < ${NOW}`)
    expect(working).toBeCloseTo(sqlWorking, -3)
  })
})

describe('what leads and the loops cost', () => {
  test('dropped and cancelled after a lead started: only an Issue a lead was admitted to', async () => {
    const k = (await flow())('cycle_p50')
    // closed in the window after a lead was admitted: issue_1 done, issue_2 dropped, issue_3 cancelled (issue_10 had no lead)
    expect(k.beside.find((p) => p.key === 'dropped_after_lead')).toMatchObject({ value: 2 / 3, unit: 'share' })
  })

  test('Errands the screen turned away are beside the ones that reached the owner', async () => {
    const k = await flow()
    // three raised: one turned away by a rule, one by the Judge, one reached him
    expect(k('errands_reached')).toMatchObject({ count: 1 })
    expect(k('errands_reached').beside.find((p) => p.key === 'errands_turned_away')?.value).toBeCloseTo(2 / 3, 6)
  })

  test('first watches: the dwell, and each regression by the checks of its last run', async () => {
    const k = await flow()
    // the first-pass KPI is 1 of 3, its dwell is beside it, and its parts name why the other two regressed
    const passes = k('first_verification_passes')
    expect(passes.beside.map((p) => [p.key, p.value])).toEqual([
      ['first_watch_dwell_p50', 600_000],
      ['later_regressions', 0],
      ['regressed_after_first_pass', 0],
    ])
    expect(passes).toMatchObject({ n: 3, count: 1 })
    expect(passes.parts.map((p) => [p.key, Math.round(p.value * 100), p.count, p.n])).toEqual([
      ['verify', 33, 1, 3],
      ['not_deployed', 33, 1, 3],
      // the one pass has no checks stored
      ['proof:verify', 0, 0, 1],
      ['proof:version', 0, 0, 1],
      ['proof:ci_green', 0, 0, 1],
      ['proof:ci_unread', 0, 0, 1],
      ['proof:none', 100, 1, 1],
    ])
  })

  test('each pass counts once under its strongest proof, and later regressions stand beside', async () => {
    // a window of its own: one pass of each proof, a full one among them, and two later watches that regressed
    const then = ago(3000)
    const at = (hours: number) => new Date(then.getTime() - hours * H)
    const ids = [91, 92, 93, 94, 95, 96].map((n) => `issue_${n}`)
    for (const id of ids) await issue(id, 'watching', 1)
    await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at) VALUES
      ('p1', 'issue_91', 1, 1, ${at(9)}, 0, 'passed', ${at(9)}),
      ('p2', 'issue_92', 1, 1, ${at(8)}, 0, 'passed', ${at(8)}),
      ('p3', 'issue_93', 1, 1, ${at(7)}, 0, 'passed', ${at(7)}),
      ('p4', 'issue_94', 1, 1, ${at(6)}, 0, 'passed', ${at(6)}),
      ('p5', 'issue_95', 1, 1, ${at(5)}, 0, 'passed', ${at(5)}),
      ('p6', 'issue_96', 1, 1, ${at(4)}, 0, 'regressed', ${at(4)}),
      ('l1', 'issue_91', 1, 2, ${at(3)}, 0, 'regressed', ${at(3)}),
      ('l2', 'issue_96', 1, 2, ${at(2)}, 0, 'regressed', ${at(2)})`
    const green = { ok: true, detail: '' }
    const verify = { name: 'make verify', ...green }
    const version = { name: 'deployed version', ...green }
    const ci = { name: 'ci', ok: true, detail: 'CI green for abc' }
    const unread = { name: 'ci', ok: true, unread: true, detail: 'CI was not read: no token' }
    for (const [key, checks] of [
      // verify and unread CI: counted under verify, and no full proof
      ['p1', [verify, version, unread]],
      ['p2', [version, ci]],
      ['p3', [ci]],
      ['p4', [unread]],
      // no proof of these: a verify that never finished and a CI red as on the commit before, both inherited
      [
        'p5',
        [
          { name: 'make verify', ok: false, inherited: true, detail: 'did not finish in 600 s' },
          {
            name: 'ci',
            ok: false,
            inherited: true,
            detail: 'test failure for abc, already red on the commit before it',
          },
        ],
      ],
    ] as const)
      await sql`INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${key}, 1, ${at(1)}, 'green', ${json(checks)}::text::jsonb)`
    const model = KpiModel.parse(await readKpis(sql, { now: then, days: 7 }))
    const passes = model.kpis.find((k) => k.key === 'first_verification_passes')
    const proofs = passes?.parts.filter((p) => p.key.startsWith('proof:')) ?? []
    expect(proofs.map((p) => [p.key, p.count, p.n])).toEqual([
      ['proof:verify', 1, 5],
      ['proof:version', 1, 5],
      ['proof:ci_green', 1, 5],
      ['proof:ci_unread', 1, 5],
      ['proof:none', 1, 5],
    ])
    // the headline is as it was: passed with CI read, over ended
    expect(passes).toMatchObject({ n: 6, count: 3 })
    expect(passes?.beside.map((p) => [p.key, p.value])).toEqual([
      ['first_watch_dwell_p50', 0],
      ['full_proof', 1 / 5],
      ['later_regressions', 2],
      ['regressed_after_first_pass', 1],
    ])
    await sql`DELETE FROM factory.quality_checks WHERE watch_key IN ('p1', 'p2', 'p3', 'p4', 'p5')`
    await sql`DELETE FROM factory.quality_watches WHERE issue_id IN ('issue_91', 'issue_92', 'issue_93', 'issue_94', 'issue_95', 'issue_96')`
    await sql`DELETE FROM factory.issues WHERE id IN ('issue_91', 'issue_92', 'issue_93', 'issue_94', 'issue_95', 'issue_96')`
  })

  test('a pass whose last run saw no CI counts apart, marked or stored before the mark', async () => {
    // a window of its own, long before the shared fixture: green, CI unread, regressed
    const then = ago(2000)
    const at = (hours: number) => new Date(then.getTime() - hours * H)
    const ci = (detail: string, extra: object = {}) => json([{ name: 'ci', ok: true, detail, ...extra }])
    for (const id of ['issue_81', 'issue_82', 'issue_83']) await issue(id, 'watching', 1)
    await sql`INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at) VALUES
      ('u1', 'issue_81', 1, 1, ${at(3)}, 0, 'passed', ${at(3)}),
      ('u2', 'issue_82', 1, 1, ${at(2)}, 0, 'passed', ${at(2)}),
      ('u3', 'issue_83', 1, 1, ${at(1)}, 0, 'regressed', ${at(1)})`
    // u1's first look saw no CI and its last one did: the last run counts
    await sql`INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks) VALUES
      ('u1', 1, ${at(3)}, 'blocked', ${ci('CI was not read: no token', { unread: true })}::text::jsonb),
      ('u1', 2, ${at(3)}, 'green', ${ci('CI green for abc')}::text::jsonb),
      ('u2', 1, ${at(2)}, 'green', ${ci('CI was not read: no token', { unread: true })}::text::jsonb),
      ('u3', 1, ${at(1)}, 'red', ${json([{ name: 'make verify', ok: false, detail: 'exit 2' }])}::text::jsonb)`
    const read = async () => {
      const model = KpiModel.parse(await readKpis(sql, { now: then, days: 7 }))
      return model.kpis.find((k) => k.key === 'first_verification_passes')
    }
    const expected = { n: 3, count: 1, value: 1 / 3 }
    const unreadPart = {
      key: 'passed_ci_unread:no_token',
      label: 'Passed, CI unread: no token',
      value: 1 / 3,
      unit: 'share' as const,
      count: 1,
      n: 3,
    }
    expect(await read()).toMatchObject(expected)
    expect((await read())?.parts).toContainEqual(unreadPart)
    const stored = [
      ['CI was not read: no token', {}, 'no_token', 'no token'],
      ['no CI run found for abc', {}, 'no_run', 'no run found for the commit'],
      ['CI was not read: github 502', {}, 'read_error', 'the read failed'],
      // a code stored with the check wins over what its detail says
      [
        'CI not read: no CI run found for abc',
        { unread: true, unreadCode: 'read_error' },
        'read_error',
        'the read failed',
      ],
    ] as const
    for (const [detail, extra, code, label] of stored) {
      await sql`UPDATE factory.quality_checks SET checks = ${ci(detail, extra)}::text::jsonb WHERE watch_key = 'u2'`
      expect(await read()).toMatchObject(expected)
      expect((await read())?.parts).toContainEqual({
        ...unreadPart,
        key: `passed_ci_unread:${code}`,
        label: `Passed, CI unread: ${label}`,
      })
    }
    await sql`DELETE FROM factory.quality_checks WHERE watch_key IN ('u1', 'u2', 'u3')`
    await sql`DELETE FROM factory.quality_watches WHERE key IN ('u1', 'u2', 'u3')`
    await sql`DELETE FROM factory.issues WHERE id IN ('issue_81', 'issue_82', 'issue_83')`
  })

  test('the cause of a regression names the first failing check in the documented order', () => {
    expect(regressionCause(['deployed version|deployed a does not hold b', 'make verify|exit 2'])).toBe('verify')
    expect(regressionCause(['ci|red', 'make verify|x'])).toBe('ci')
    expect(regressionCause(['deployed version|no `make version` target: it is a probe'])).toBe('no_version_probe')
    expect(regressionCause(['checkout|dirty'])).toBe('checkout')
    expect(regressionCause(['probe http://x|500'])).toBe('other')
    expect(regressionCause([])).toBe('other')
  })
})

describe('owner touches', () => {
  test('a burst of one kind within a minute is one action; the orchestrator’s own actor never counts', async () => {
    const at = (offsetSeconds: number) => new Date(ago(30).getTime() + offsetSeconds * 1000)
    for (let i = 0; i < 5; i++) {
      const id = `issue_2${i}`
      await issue(id, 'closed', 2, 'cancelled')
      await event(id, 1, 'filed', ago(31), { to: 'settling' })
      await event(id, 2, 'cancelled', at(i * 5), {
        actor: 'owner',
        to: 'closed',
        outcome: 'cancelled',
        key: `cancelled:${id}:c`,
      })
    }
    await issue('issue_30', 'closed', 2, 'cancelled')
    await event('issue_30', 1, 'filed', ago(31), { to: 'settling' })
    await event('issue_30', 2, 'cancelled', ago(20), {
      actor: 'owner',
      to: 'closed',
      outcome: 'cancelled',
      key: 'cancelled:issue_30:c',
    })
    await issue('issue_31', 'closed', 2, 'cancelled')
    await event('issue_31', 1, 'filed', ago(31), { to: 'settling' })
    await event('issue_31', 2, 'cancelled', ago(25), {
      actor: 'orchestrator',
      to: 'closed',
      outcome: 'cancelled',
      key: 'cancelled:issue_31:c',
    })

    const touches = await avoidableTouches(sql, { from, to: NOW })
    // issue_3's cancel at 44 h, the burst of five at 30 h, the late one at 20 h
    expect(touches.cancelled).toBe(3)
    const raw = await num(sql`
      SELECT count(*) AS v FROM factory.issue_events WHERE kind = 'cancelled' AND actor = 'owner' AND at >= ${from} AND at < ${NOW}`)
    expect(raw).toBe(7)
  })
})

describe('the retro model', () => {
  test('moved: better, worse or flat in the direction the signal wanted', () => {
    expect(movedOf(10, 7, 'down')).toBe('better')
    expect(movedOf(10, 13, 'down')).toBe('worse')
    expect(movedOf(10, 10.4, 'down')).toBe('flat')
    expect(movedOf(0.5, 0.8, 'up')).toBe('better')
    expect(movedOf(0, 0, 'up')).toBe('flat')
  })

  test('the bundle holds the sessions, the samples and the ledger of the earlier retro findings', async () => {
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, signal_id, figure, direction) VALUES
      ('issue_9', 'retro', 'app', 'dropped_after_lead', 'dropped_after_lead', ${ago(301)}, 'signal_r1', 0.2, 'down'),
      ('issue_2', 'retro', 'app', 'queue_capacity_share', 'queue_capacity_share', ${ago(300)}, 'signal_r2', NULL, 'down')`
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
    expect(model.sessions).toEqual([
      { issue: 'issue_1', attempt: 1, model: 'claude-sonnet-5-5', account: 'me', transcriptPath: '/x/t.jsonl' },
    ])
    expect(model.kpis.kpis.map((k) => k.key)).toEqual([...KPI_KEYS])
    expect(model.samples.regressed.map((s) => s.issue).toSorted()).toEqual(['issue_2', 'issue_3'])
    expect(model.samples.slowest[0]).toMatchObject({ issue: 'issue_1', why: 'cycle' })
    expect(model.samples.dropped.map((s) => s.issue).toSorted()).toEqual(['issue_2', 'issue_3'])

    // issue_9 shipped 200 h ago, before the window: the whole window is after the ship; the dropped share went from 0.2 to 0.667
    const shipped = model.ledger.find((e) => e.signal === 'signal_r1')
    expect(shipped).toMatchObject({
      issue: 'issue_9',
      kpi: 'dropped_after_lead',
      before: 0.2,
      direction: 'down',
      measured: 'after',
      moved: 'worse',
    })
    expect(model.ledger.find((e) => e.signal === 'signal_r2')).toMatchObject({
      measured: 'not_shipped',
      moved: null,
      before: null,
    })
    expect(model.ledger.map((e) => e.signal)).toEqual(['signal_r1', 'signal_r2'])
  })

  test('a friction-count key reads its rate per closed Issue, so no shipped entry stays unreadable', async () => {
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, signal_id, figure, direction) VALUES
      ('issue_9', 'retro', 'app', 'unreviewed_ship', 'unreviewed_ship', ${ago(300)}, 'signal_f1', 360, 'down'),
      ('issue_9', 'retro', 'app', 'regression_cause', 'regression_cause', ${ago(300)}, 'signal_f2', 66, 'down')`
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
    for (const id of ['signal_f1', 'signal_f2']) {
      const entry = model.ledger.find((e) => e.signal === id)
      expect(entry?.now).not.toBeNull()
      expect(entry?.measured).toBe('after')
    }
    const rate = (key: string) => model.friction.counts.find((c) => c.key === key)?.perIssue
    expect(model.ledger.find((e) => e.signal === 'signal_f1')?.now).toBe(rate('unreviewed_ship') ?? Number.NaN)
    expect(model.ledger.find((e) => e.signal === 'signal_f2')?.now).toBe(rate('regression') ?? Number.NaN)
  })

  test("a finding on a refusal count's key, with or without its status, reads its now from the friction counts", async () => {
    await sql`INSERT INTO factory.api_refusals (at, operation, status, caller, fields) VALUES
      (${ago(60)}, 'issue.new', 403, 'lead', '[]'), (${ago(50)}, 'issue.new', 403, 'lead', '[]'),
      (${ago(40)}, 'issue.new', 422, 'lead', '[]')`
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, signal_id, figure, direction) VALUES
      ('issue_9', 'retro', 'app', 'api_refused', 'api_refused:issue.new:403', ${ago(300)}, 'signal_a1', 5, 'down'),
      ('issue_9', 'retro', 'app', 'api_refused', 'api_refused:issue.new', ${ago(300)}, 'signal_a2', 5, 'down'),
      ('issue_9', 'retro', 'app', 'api_refused', 'api_refused:plan.show', ${ago(300)}, 'signal_a3', 5, 'down')`
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7 }))
    const rate = (key: string) => model.friction.counts.find((c) => c.key === key)?.perIssue ?? Number.NaN
    const read = (signal: string) => model.ledger.find((e) => e.signal === signal)?.now
    expect(read('signal_a1')).toBe(rate('api_refused:issue.new:403'))
    expect(read('signal_a2')).toBe(rate('api_refused:issue.new:403') + rate('api_refused:issue.new:422'))
    // no refusal of plan.show in the window: the count is gone, and the rate is 0
    expect(read('signal_a3')).toBe(0)
  })

  test('every key a retro signal can carry resolves to a figure, or is listed as unreadable', () => {
    const kpi = (key: string) => ({ key, value: 1, parts: [], beside: [] })
    const kpis = { kpis: KPI_KEYS.map(kpi) } as unknown as KpiModel
    const capacity = CAPACITY_FIGURE_KEYS.map((key) => ({ key, value: 2 })) as unknown as RetroCapacityFigure[]
    const friction = {
      counts: Object.values(FRICTION_MARKER_KEYS).map((key) => ({ key, perIssue: 0.5 })),
    } as unknown as FrictionModel
    const unreadable: string[] = []
    const keys = [...KPI_KEYS, ...CAPACITY_FIGURE_KEYS, ...Object.keys(FRICTION_MARKER_KEYS)]
    for (const key of keys) if (figureOf(key, { kpis, capacity, friction }) === null) unreadable.push(key)
    expect(unreadable).toEqual([])
    expect(figureOf('no_such_key', { kpis, capacity, friction })).toBeNull()
    for (const key of ['constructor', '__proto__']) expect(figureOf(key, { kpis, capacity, friction })).toBeNull()
  })

  test('a key that was a KPI of its own reads the figure that now stands beside a KPI', () => {
    const kpis = {
      kpis: [{ key: 'cycle_p50', value: 1, parts: [], beside: [{ key: 'dropped_after_lead', value: 0.25 }] }],
    } as unknown as KpiModel
    expect(figureOf('dropped_after_lead', { kpis })).toBe(0.25)
  })

  test('the read token gets no transcript path and no words of the Issues', async () => {
    const model = RetroModel.parse(await readRetro(sql, { now: NOW, days: 7, redact: true }))
    expect(model.sessions.map((s) => s.transcriptPath)).toEqual([null])
    for (const list of Object.values(model.samples)) for (const s of list) expect(s.why).toBe('')
    expect(model.ledger.every((e) => e.title === '')).toBe(true)
  })
})
