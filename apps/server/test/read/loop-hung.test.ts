import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import type { LoopView } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg-shared'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { healthLoops, loopHung } from '../../src/read/health.ts'
import { readHealthLines } from '../../src/read/lines.ts'

const NOW = new Date('2026-11-15T09:00:00.000Z')
const MIN = 60_000
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const pass = (counted: number | null, intervalMs = 10_000, hangMs: number | null = null) => ({
  intervalMs,
  passCountedMs: counted,
  hangMs,
})

const view = (
  passSince: Date | null,
  passCountedMs: number | null = passSince ? NOW.getTime() - passSince.getTime() : null,
): LoopView => ({
  name: 'queue',
  intervalMs: 10_000,
  onChange: true,
  running: passSince !== null,
  passSince: passSince?.toISOString() ?? null,
  passCountedMs,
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
    expect(loopHung(pass(5 * MIN - 1))).toBe(false)
    expect(loopHung(pass(5 * MIN))).toBe(true)
    expect(loopHung(pass(44 * MIN, 15 * MIN))).toBe(false)
    expect(loopHung(pass(45 * MIN, 15 * MIN))).toBe(true)
    expect(loopHung(pass(null))).toBe(false)
  })

  test('a loop that states its own limit is hung at that limit, not at three intervals', () => {
    expect(loopHung(pass(74 * MIN, 15 * MIN, 75 * MIN))).toBe(false)
    expect(loopHung(pass(75 * MIN, 15 * MIN, 75 * MIN))).toBe(true)
  })
})

describe('the loops of GET /health', () => {
  test('a hung loop reads not ok, by the time the watchdog counts', () => {
    const ok = (counted: number) => healthLoops([view(ago(60 * MIN), counted)])[0]?.ok
    expect(ok(4 * MIN)).toBe(true)
    expect(ok(20 * MIN)).toBe(false)
  })

  test('a pass that began long ago but spent its time in agw calls is not hung', () => {
    expect(healthLoops([view(ago(60 * MIN), 2 * MIN)])[0]?.ok).toBe(true)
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

  const lines = async (passSince: Date | null, counted?: number) =>
    (
      await readHealthLines(db.sql, {
        now: NOW,
        accounts: [],
        sources: {
          doorLines: async () => [],
          loops: () => [view(passSince, counted)],
          blockedStreak: 3,
          mainCheckouts: () => [],
          macbookProbe: true,
          maxRunTries: 2,
        },
      })
    ).filter((line) => line.kind === 'loop')

  test('names the loop and the time, and stays away while the counted time is short', async () => {
    expect(await lines(null)).toEqual([])
    expect((await lines(ago(20 * MIN))).map((line) => line.text)).toEqual([
      'The queue loop has not finished a pass since 2026-11-15T08:40Z',
    ])
    expect(await lines(ago(20 * MIN), MIN)).toEqual([])
  })
})
