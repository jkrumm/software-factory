import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { LoopView } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { healthLoops, loopHung } from '../../src/read/health.ts'
import { readHealthLines } from '../../src/read/lines.ts'

const NOW = new Date('2026-11-15T09:00:00.000Z')
const MIN = 60_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const pass = (age: number, intervalMs = 10_000) => ({ name: 'triage', intervalMs, passSince: ago(age).toISOString() })

const view = (passSince: Date | null): LoopView => ({
  name: 'queue',
  intervalMs: 10_000,
  onChange: true,
  running: passSince !== null,
  passSince: passSince?.toISOString() ?? null,
  hangMs: null,
  runs: 1,
  kicks: 0,
  droppedKicks: 0,
  lastStartedAt: passSince?.toISOString() ?? null,
  lastPassAt: null,
  lastOkAt: null,
  lastError: null,
  lastSummary: null,
})

describe('a loop that has not finished a pass', () => {
  test('is hung after three intervals and at least five minutes, and not before', () => {
    expect(loopHung(pass(5 * MIN - 1), [], NOW)).toBe(false)
    expect(loopHung(pass(5 * MIN), [], NOW)).toBe(true)
    expect(loopHung(pass(44 * MIN, 15 * MIN), [], NOW)).toBe(false)
    expect(loopHung(pass(45 * MIN, 15 * MIN), [], NOW)).toBe(true)
    expect(loopHung({ name: 'triage', intervalMs: 10_000, passSince: null }, [], NOW)).toBe(false)
  })

  test('a loop that states its own limit is hung at that limit', () => {
    const hygiene = { ...pass(50 * MIN, 15 * MIN), hangMs: 75 * MIN }
    expect(loopHung(hygiene, [], NOW)).toBe(false)
    expect(loopHung({ ...hygiene, passSince: ago(75 * MIN).toISOString() }, [], NOW)).toBe(true)
  })

  test('does not count time inside an agw call of its own pass, open or finished', () => {
    const open = { loop: 'triage', claimedAt: ago(19 * MIN), finishedAt: null }
    expect(loopHung(pass(20 * MIN), [open], NOW)).toBe(false)
    const done = { loop: 'triage', claimedAt: ago(19 * MIN), finishedAt: ago(10 * MIN) }
    expect(loopHung(pass(20 * MIN), [done], NOW)).toBe(true)
    expect(loopHung(pass(13 * MIN), [{ ...done, claimedAt: ago(12 * MIN), finishedAt: ago(3 * MIN) }], NOW)).toBe(false)
  })

  test('is excused by no call of another loop, nor by one left open from before the pass', () => {
    const other = { loop: 'queue', claimedAt: ago(19 * MIN), finishedAt: null }
    const left = { loop: 'triage', claimedAt: ago(60 * MIN), finishedAt: null }
    expect(loopHung(pass(20 * MIN), [other, left], NOW)).toBe(true)
  })
})

describe('the loops of GET /health', () => {
  test('a hung loop reads not ok, and ok while its time is in a call or before the limit', () => {
    const ok = (since: Date, calls: Parameters<typeof healthLoops>[1] = []) =>
      healthLoops([view(since)], calls, NOW)[0]?.ok
    expect(ok(ago(4 * MIN))).toBe(true)
    expect(ok(ago(20 * MIN))).toBe(false)
    expect(ok(ago(20 * MIN), [{ loop: 'queue', claimedAt: ago(19 * MIN), finishedAt: null }])).toBe(true)
  })

  test('reads a loop past its own stated limit as not ok, not at three intervals', () => {
    const hygiene = { ...view(ago(50 * MIN)), intervalMs: 15 * MIN, hangMs: 75 * MIN }
    expect(healthLoops([hygiene], [], NOW)[0]?.ok).toBe(true)
    expect(healthLoops([{ ...hygiene, passSince: ago(80 * MIN).toISOString() }], [], NOW)[0]?.ok).toBe(false)
  })
})

describe('the loop line of read health', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startTestCluster()
    await db.sql`DROP SCHEMA IF EXISTS factory CASCADE`
    await migrate(db.sql, await loadMigrations())
  })
  afterAll(() => db.stop())

  const lines = async (passSince: Date | null) =>
    (
      await readHealthLines(db.sql, {
        now: NOW,
        accounts: [],
        sources: {
          doorLines: async () => [],
          loops: () => [view(passSince)],
          blockedStreak: 3,
          mainCheckouts: () => [],
          macbookProbe: true,
          maxRunTries: 2,
        },
      })
    ).filter((line) => line.kind === 'loop')

  test('names the loop and the time, and stays away while the time is in an open call', async () => {
    expect(await lines(null)).toEqual([])
    expect((await lines(ago(20 * MIN))).map((line) => line.text)).toEqual([
      'The queue loop has not finished a pass since 2026-11-15T08:40Z',
    ])
    await db.sql`
      INSERT INTO factory.loop_calls (key, loop, repo, subject, round, claimed_at, lease_until)
      VALUES ('k-hung', 'queue', 'repo', 's', 1, ${ago(19 * MIN)}, ${NOW})`
    expect(await lines(ago(20 * MIN))).toEqual([])
  })
})
