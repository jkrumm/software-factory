import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresHygieneStore } from '../../src/adapters/postgres/hygiene-store.ts'
import { postgresImproveStore } from '../../src/adapters/postgres/improve-store.ts'
import { planHygiene, skipped } from '../../src/domains/hygiene/hygiene.ts'
import type { HygienePassRecord } from '../../src/domains/hygiene/ports.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const now = new Date('2026-11-20T12:00:00Z')
const ago = (ms: number) => new Date(now.getTime() - ms)

const pass = (id: string, at: Date, scope: 'full' | 'daily'): HygienePassRecord => ({
  id,
  repo: 'a',
  at,
  ref: 'abcdef1234',
  report: { ref: 'abcdef1234', scope, runs: [], findings: [], stale: [], slop: [] },
  fixes: [],
  judgment: skipped('none'),
  filed: [{ key: 'k', title: 'T' }],
  overBudget: [],
  failed: [],
  lifecycle: [],
})

let db: TestCluster
beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
})

const typesOf = async (table: string, columns: string[]) => {
  const [row] = await db.sql.unsafe(
    `SELECT ${columns.map((c) => `jsonb_typeof(${c}) AS ${c}`).join(', ')} FROM factory.${table}`,
  )
  return row as Record<string, string>
}

test('a pass recorded through the store keeps its columns as objects and arrays, so the newest pass of each scope reads back', async () => {
  const store = postgresHygieneStore(db.sql)
  await store.recordHygienePass(pass('hygiene_full', ago(2 * DAY), 'full'))
  await store.recordHygienePass(pass('hygiene_daily', ago(HOUR), 'daily'))

  expect(
    await typesOf('hygiene_passes', ['report', 'judgment', 'filed', 'over_budget', 'failed', 'lifecycle', 'fixes']),
  ).toEqual({
    report: 'object',
    judgment: 'object',
    filed: 'array',
    over_budget: 'array',
    failed: 'array',
    lifecycle: 'array',
    fixes: 'array',
  })

  const rows = await store.hygienePasses()
  expect(rows.map((r) => r.id).sort()).toEqual(['hygiene_daily', 'hygiene_full'])
  // the full pass is two days old, inside a week: a daily pass after it does not make another full one due
  const work = planHygiene({ projects: ['a'], rows, now, everyMs: 7 * DAY, retryMs: 6 * HOUR, allow: null })
  expect(work.kind).not.toBe('full')
})

test('a judgment update stores objects and arrays too', async () => {
  const store = postgresHygieneStore(db.sql)
  await store.recordHygienePass(pass('hygiene_full', ago(DAY), 'full'))
  const next = { judgment: skipped('again'), filed: [], overBudget: [], failed: [{ key: 'k', reason: 'r' }] }
  await store.updateHygieneJudgment('hygiene_full', next)
  expect(await typesOf('hygiene_passes', ['judgment', 'filed', 'over_budget', 'failed'])).toEqual({
    judgment: 'object',
    filed: 'array',
    over_budget: 'array',
    failed: 'array',
  })
})

test('the left-out keys of the passes up to a date read back with when one first did', async () => {
  const store = postgresHygieneStore(db.sql)
  const leftOut = (id: string, at: Date, key: string) => ({
    ...pass(id, at, 'full'),
    overBudget: [{ key, title: key }],
  })
  await store.recordHygienePass(leftOut('hygiene_old', ago(20 * DAY), 'links:a.md'))
  await store.recordHygienePass(leftOut('hygiene_mid', ago(15 * DAY), 'links:a.md'))
  await store.recordHygienePass(leftOut('hygiene_new', ago(DAY), 'links:b.md'))
  expect(await store.leftOutSince('a', ago(14 * DAY))).toEqual(new Map([['links:a.md', ago(20 * DAY)]]))
})

test('a friction pass keeps its lists as arrays', async () => {
  await postgresImproveStore(db.sql).recordFrictionPass({
    id: 'friction_1',
    at: now,
    windowFrom: ago(DAY),
    windowTo: now,
    issues: 3,
    filed: [{ key: 'k', count: 1, title: 'T' }],
    overBudget: [],
    failed: [],
  })
  expect(await typesOf('friction_passes', ['filed', 'over_budget', 'failed'])).toEqual({
    filed: 'array',
    over_budget: 'array',
    failed: 'array',
  })
})

test('migration 1140 turns stored strings into objects and leaves objects alone', async () => {
  // the old write: a bare `::jsonb` over JSON text stores a jsonb string
  const text = (v: unknown) => JSON.stringify(v)
  await db.sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed, lifecycle, fixes)
    VALUES ('old', 'a', ${ago(DAY)}, 'r', ${text({ ref: 'r', scope: 'daily' })}::jsonb, ${text({ outcome: 'skipped' })}::jsonb,
      ${text([])}::jsonb, ${text([])}::jsonb, ${text([])}::jsonb, ${text([])}::jsonb, ${text([])}::jsonb)`
  const { readFile } = await import('node:fs/promises')
  const sql = await readFile(new URL('../../migrations/1140_jsonb_strings_to_objects.sql', import.meta.url), 'utf8')
  await db.sql.unsafe(sql)
  expect(await typesOf('hygiene_passes', ['report', 'judgment', 'filed', 'lifecycle'])).toEqual({
    report: 'object',
    judgment: 'object',
    filed: 'array',
    lifecycle: 'array',
  })
  const [row] = await db.sql`SELECT report->>'scope' AS scope FROM factory.hygiene_passes`
  expect(row.scope).toBe('daily')
})

test('a scripted fix start is counted in its window by repo, and a start that returned is the one that ended', async () => {
  const store = postgresHygieneStore(db.sql)
  await store.startFix('a', 'pass_1', ago(2 * HOUR))
  await store.startFix('a', 'pass_2', ago(HOUR))
  await store.endFix('pass_2', ago(HOUR - 60_000))
  // the end clears the start before it
  expect(await store.openFixStarts('a', ago(DAY))).toBe(0)
  await store.startFix('a', 'pass_3', ago(30 * 60_000))
  await store.startFix('a', 'pass_4', ago(20 * 60_000))
  await store.startFix('a', 'pass_0', ago(3 * DAY))
  await store.startFix('b', 'pass_b', ago(HOUR))
  expect(await store.openFixStarts('a', ago(DAY))).toBe(2)
  expect(await store.openFixStarts('b', ago(DAY))).toBe(1)
  expect(await store.openFixStarts('c', ago(DAY))).toBe(0)
})
