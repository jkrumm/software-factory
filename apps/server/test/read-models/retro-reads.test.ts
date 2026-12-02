import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { RetroWasteSource } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { seedFinding } from '../seed-ledger.ts'
import { readClosedSince, readRetroOutcomes } from '../../src/read/retro-outcomes.ts'
import { WAITS } from '../../src/domains/work/issue.ts'
import { admissionWaits } from '../../src/read/queue-time.ts'
import { OWNER_REASONS, readWaste, STALL_REASONS, wasteOf } from '../../src/read/retro-waste.ts'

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

const signal = (id: string, issueId: string, text = 'words') =>
  db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES (${id}, 'agent:app', 'request', 'factory', 'agent', 'app', ${`fp-${id}`}, 'T', ${text}, ${ago(2)}, 'filed', ${issueId})`

beforeAll(async () => {
  db = await startTestCluster()
  await migrate(db.sql, await loadMigrations())
})
afterAll(() => db.stop())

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

  const waste = await readWaste(db.sql, w)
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

test('the retro’s outcomes count each signal once; Issues closed since a pass count applied closes only', async () => {
  const mark = 'Retro: 2026-11-16 kpi=cycle_p50 before=10 direction=down'
  const shipped = await issue(30, 5, 'done')
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_ship', ${shipped}, 'k_ship', 'shipped', '{}'::jsonb, 'factory', ${ago(26)}, 'applied', 3, 'watching')`
  await signal('signal_r1', shipped, mark)
  await signal('signal_r2', await issue(30, 5, 'done'), mark)
  await signal('signal_r3', await issue(30, 5, 'dropped'), mark)
  await signal('signal_r4', await issue(30, null), mark)
  // shipped and still being watched: one signal, counted as shipped only
  const watched = await issue(30, null)
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_ship2', ${watched}, 'k_ship2', 'shipped', '{}'::jsonb, 'factory', ${ago(26)}, 'applied', 3, 'watching')`
  await signal('signal_r6', watched, mark)
  // a throughput improvement ends in the same marker and is not a retro signal
  const improvement = await issue(30, null)
  await signal('signal_t1', improvement, mark)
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
    signalId: 'signal_t1',
  })
  await db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state)
    VALUES ('signal_r5', 'agent:app', 'request', 'factory', 'agent', 'app', 'fp-r5', 'T', ${mark}, ${ago(2)}, 'held')`
  expect(await readRetroOutcomes(db.sql, { now: NOW, days: 7 })).toEqual({
    days: 7,
    signals: 6,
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
