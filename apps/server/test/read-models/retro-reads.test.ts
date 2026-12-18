import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { RetroWasteSource } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { seedFinding } from '../seed-ledger.ts'
import { readClosedSince, readRetroOutcomes } from '../../src/read/retro-outcomes.ts'
import { WAITS } from '../../src/domains/work/issue.ts'
import { admissionWaits } from '../../src/read/queue-time.ts'
import { OWNER_REASONS, readWaste, STALL_REASONS, wasteOf } from '../../src/read/retro-waste.ts'
import { toolErrorsOf } from '../../src/read/retro.ts'

/** The sources of waste and the retro's outcomes over a real Postgres, restated in plain rows. */
let db: TestCluster
const NOW = new Date('2026-11-17T12:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)

let n = 0
/** An Issue filed `filedAgo` hours ago, closed `closedAfter` hours later (null: open) with an outcome. Returns its id. */
async function issue(filedAgo: number, closedAfter: number | null, outcome?: string): Promise<string> {
  const id = `issue_${++n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
    VALUES (${id}, 'app', ${closedAfter === null ? 'queued' : 'closed'}, ${outcome ?? null}, ${closedAfter === null ? 1 : 2})`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_f_${n}`}, ${id}, ${`k_f_${n}`}, 'filed', '{}'::jsonb, 'factory', ${ago(filedAgo)}, 'applied', 1, 'settling')`
  if (closedAfter !== null)
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_c_${n}`}, ${id}, ${`k_c_${n}`}, 'closed', '{}'::jsonb, 'factory', ${ago(filedAgo - closedAfter)}, 'applied', 2, 'working', 'closed')`
  return id
}

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

test('tool errors of the window: calls, errors, kinds and lanes from the usage side', async () => {
  const w = { from: ago(24), to: NOW }
  expect(await toolErrorsOf(db.sql, w)).toBeNull()
  await db.sql`CREATE SCHEMA usage`
  await db.sql`CREATE TABLE usage.tool_outcomes (session_id bigint, lane text, ts timestamptz, outcome text, error_kind text)`
  await db.sql`INSERT INTO usage.tool_outcomes VALUES
    (1, 'lead', ${ago(5)}, 'ok', NULL),
    (1, 'lead', ${ago(4)}, 'error', 'edit string not found'),
    (2, 'lead', ${ago(3)}, 'error', NULL),
    (3, 'interactive', ${ago(2)}, 'error', 'timeout'),
    (3, 'interactive', ${ago(1)}, 'ok', NULL),
    (3, 'interactive', ${ago(0.5)}, 'error', 'timeout'),
    (5, 'lead', ${ago(2.5)}, NULL, NULL),
    (4, 'lead', ${ago(30)}, 'error', 'timeout')`
  const found = await toolErrorsOf(db.sql, w)
  expect(found?.calls).toBe(6)
  expect(found?.errors).toBe(4)
  expect(found?.kinds[0]).toEqual({ kind: 'timeout', count: 2 })
  expect(found?.kinds.map((k) => k.kind).sort()).toEqual(['edit string not found', 'other', 'timeout'])
  expect(found?.byLane.slice().sort((a, b) => a.lane.localeCompare(b.lane))).toEqual([
    { lane: 'interactive', calls: 3, errors: 2 },
    { lane: 'lead', calls: 3, errors: 2 },
  ])
})

test('the sources of waste in hours, largest first, each restated from its rows', async () => {
  const w = { from: ago(24), to: NOW }
  // queue: 4 h of `slots` and 2 h of `memory`, one still open for 1 h (clipped to the window end)
  const q = await issue(23, null)
  await db.sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at) VALUES
    (${q}, 'app', 'slots', 'm', ${ago(10)}, ${ago(6)}), (${q}, 'app', 'memory', 'm', ${ago(6)}, ${ago(4)}),
    (${q}, 'app', 'slots', 'm', ${ago(1)}, NULL), (${q}, 'app', 'date', 'm', ${ago(23)}, ${ago(10)})`
  // slot wait: one wait of 30 min on load, one of 90 min on slots
  await db.sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split) VALUES
    (${ago(3)}, 'check', 'granted', 1800000, '{"load":1800000}'), (${ago(2)}, 'check', 'granted', 5400000, '{"slots":5400000}')`
  // stalls: the Issue waited 3 h for `blocked`, then 2 h for `decision` (the owner's), the last 1 h open for `wall`
  const s = await issue(23, null)
  const wait = (version: number, at: Date, reason: string) =>
    db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state, wait)
      VALUES (${`ev_w_${s}_${version}`}, ${s}, ${`k_w_${s}_${version}`}, 'waited', '{}'::jsonb, 'factory', ${at}, 'applied', ${version}, 'working', 'waiting', jsonb_build_object('reason', ${reason}::text))`
  await wait(2, ago(20), 'blocked')
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('ev_w_back1', ${s}, 'k_w_back1', 'woken', '{}'::jsonb, 'factory', ${ago(17)}, 'applied', 3, 'waiting', 'working')`
  await wait(4, ago(17), 'decision')
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('ev_w_back2', ${s}, 'k_w_back2', 'woken', '{}'::jsonb, 'factory', ${ago(15)}, 'applied', 5, 'waiting', 'working')`
  await wait(6, ago(1), 'wall')
  // refused ship: 2 h until the lead's next call
  await db.sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, detail, reported) VALUES
    ('sh1', ${s}, 1, 'e1', ${ago(12)}, 'refused', 'no review', '[]'), ('sh2', ${s}, 1, 'e2', ${ago(10)}, 'accepted', NULL, '[]')`

  // drain: 8 h in another repo, held on purpose
  const d = await issue(23, null)
  await db.sql`INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
    VALUES (${d}, 'parked', 'drain', 'm', ${ago(20)}, ${ago(12)})`

  const { waste, drain } = await readWaste(db.sql, w)
  expect(drain).toEqual({ hours: 8, repos: ['parked'] })
  const of = (source: RetroWasteSource['source']) => waste.find((x) => x.source === source)
  expect(waste.map((x) => x.source)).toEqual(['queue', 'stalls', 'owner_waits', 'refused_ships', 'slot_wait'])
  expect(of('queue')).toEqual({ source: 'queue', hours: 7, events: 3, largest: 'slots (5 h)' })
  expect(of('slot_wait')).toEqual({ source: 'slot_wait', hours: 2, events: 2, largest: 'slots (1.5 h)' })
  expect(of('stalls')).toEqual({ source: 'stalls', hours: 4, events: 2, largest: 'blocked (3 h)' })
  expect(of('owner_waits')).toEqual({ source: 'owner_waits', hours: 2, events: 1, largest: 'decision (2 h)' })
  expect(of('refused_ships')).toEqual({ source: 'refused_ships', hours: 2, events: 1, largest: null })
})

test('an admission waits from the last filing or reopening, and no earlier than the filed date', async () => {
  const w = { from: ago(400), to: ago(300) }
  const add = async (id: string, notBefore: Date | null, events: readonly (readonly [string, Date])[]) => {
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${id}, 'working', 9)`
    for (const [version, [kind, at]] of events.entries())
      await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES (${`ev_${id}_${version}`}, ${id}, ${`k_${id}_${version}`}, ${kind},
          ${JSON.stringify(kind === 'filed' && notBefore ? { notBefore: notBefore.toISOString() } : {})}::text::jsonb,
          'factory', ${at}, 'applied', ${version + 1}, 'queued')`
  }
  await add('issue_901', null, [
    ['filed', ago(390)],
    ['admitted', ago(388)],
  ])
  // filed 7 days ahead of its date: only the 3 h after it are a wait
  await add('issue_902', ago(353), [
    ['filed', ago(390 + 7 * 24)],
    ['admitted', ago(350)],
  ])
  // reopened after the date: the reopening is the start
  await add('issue_903', ago(500), [
    ['filed', ago(600)],
    ['reopened', ago(340)],
    ['admitted', ago(339)],
  ])
  const waits = await admissionWaits(db.sql, w)
  expect(Object.fromEntries(waits.map((x) => [x.repo, x.ms / 3_600_000]))).toEqual({
    issue_901: 2,
    issue_902: 3,
    issue_903: 1,
  })
})

test('wasteOf names the part with most hours and rounds to a tenth', () => {
  expect(
    wasteOf('queue', [
      { part: 'a', hours: 1.24, events: 1 },
      { part: 'b', hours: 2.26, events: 2 },
    ]),
  ).toEqual({ source: 'queue', hours: 3.5, events: 3, largest: 'b (2.3 h)' })
  expect(wasteOf('stalls', [])).toEqual({ source: 'stalls', hours: 0, events: 0, largest: null })
})

test('the retro’s outcomes count each finding once; Issues closed since a pass count applied closes only', async () => {
  const retro = (id: string, key: string, filedAgo = 2) =>
    db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, figure, direction, filed_at)
      VALUES (${id}, 'retro', 'app', ${key}, ${key}, 10, 'down', ${ago(filedAgo)})`
  const shipped = await issue(30, 5, 'done')
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_ship', ${shipped}, 'k_ship', 'shipped', '{}'::jsonb, 'factory', ${ago(26)}, 'applied', 3, 'watching')`
  await retro(shipped, 'cycle_p50')
  await retro(await issue(30, 5, 'done'), 'cycle_p50')
  await retro(await issue(30, 5, 'dropped'), 'cycle_p50')
  await retro(await issue(30, null), 'cycle_p50')
  // shipped and still being watched: one finding, counted as shipped only
  const watched = await issue(30, null)
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_ship2', ${watched}, 'k_ship2', 'shipped', '{}'::jsonb, 'factory', ${ago(26)}, 'applied', 3, 'watching')`
  await retro(watched, 'cycle_p50')
  // a throughput improvement is no retro finding, and one filed before the window is not counted
  const improvement = await issue(30, null)
  await seedFinding(db.sql, {
    id: improvement,
    project: 'app',
    kpi: 'queued_minutes',
    before: 10,
    target: 5,
    unit: 'min',
    costMinutes: 60,
    filedAt: ago(30),
    status: 'open',
  })
  await retro(await issue(400, null), 'cycle_p50', 400)
  expect(await readRetroOutcomes(db.sql, { now: NOW, days: 7 })).toEqual({
    days: 7,
    signals: 5,
    shipped: 2,
    done: 1,
    dropped: 1,
    open: 1,
  })
  const closed =
    await db.sql`SELECT count(*) AS n FROM factory.issue_events WHERE to_state = 'closed' AND result = 'applied' AND at > ${ago(26)}`
  expect(await readClosedSince(db.sql, { since: ago(26), now: NOW })).toBe(Number(closed[0].n))
  expect(await readClosedSince(db.sql, { since: NOW, now: NOW })).toBe(0)
})

test('the stall and owner reasons the waste read uses are the work domain’s', () => {
  const entries = Object.entries(WAITS)
  expect(STALL_REASONS).toEqual(entries.filter(([, w]) => w.stall).map(([reason]) => reason))
  // a pause is the owner's choice, not waste: it is the one person wait the retro does not count
  expect(OWNER_REASONS).toEqual(
    entries.filter(([reason, w]) => w.exit === 'person' && reason !== 'paused').map(([reason]) => reason),
  )
})
