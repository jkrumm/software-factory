import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { SQL } from 'bun'
import { postgresImproveStore } from '../src/adapters/postgres/improve-store.ts'
import { LOCKS } from '../src/adapters/postgres/locks.ts'
import { verdictOf, judgedIssues, type FinderIssue } from '../src/domains/improve/finders.ts'
import { capacityLockFindings } from '../src/domains/improve/selfwatch.ts'
import type { CapacityMinute } from '../src/domains/improve/selfwatch-model.ts'
import { letterOf } from '../src/domains/team/letter.ts'
import { lockJam, stepHostLineText, type StepHostState } from '../src/kernel/host-lines.ts'
import { readCapacityLockLines, readStepHostLines } from '../src/read/host-lines.ts'
import { startMigratedCluster } from './support/migrated-cluster.ts'

// The MacBook offered nothing from 2026-12-16 23:41 to 2026-12-22 01:36 while the mini's steps waited.
const IDLE_SINCE = new Date('2026-12-16T23:41:00Z')
const NOW = new Date('2026-12-21T12:00:00Z')
const silent = (reasons: string[], answered = true): StepHostState => ({
  host: 'macbook',
  idleSince: IDLE_SINCE,
  reasons,
  answered,
})

test('a host silent with mode-off while steps wait is one line naming it and its reason', () => {
  expect(stepHostLineText(silent(['mode-off']), 95_000, NOW)).toBe(
    `Step host macbook: no slot since ${dayWords('2026-12-16')}, 23:41 (mode-off); the mini's slot wait p50 is 95 s`,
  )
})

test('an away or battery host gives no line, nor does a short spell or a mini that does not wait', () => {
  expect(stepHostLineText(silent(['mode-off', 'away']), 95_000, NOW)).toBeNull()
  expect(stepHostLineText(silent(['battery'], false), 95_000, NOW)).toBeNull()
  expect(stepHostLineText(silent(['mode-off']), 30_000, NOW)).toBeNull()
  expect(stepHostLineText(silent(['mode-off']), null, NOW)).toBeNull()
  expect(stepHostLineText(silent(['mode-off']), 95_000, new Date(IDLE_SINCE.getTime() + 11 * 3_600_000))).toBeNull()
  expect(stepHostLineText(silent(['lid-closed'], false), 95_000, NOW)).toContain('(no answer, last said lid-closed)')
})

test('a full docker disk is a line at once, whatever the mini waits', () => {
  const full = silent(['disk-full'])
  expect(stepHostLineText(full, null, new Date(IDLE_SINCE.getTime() + 60_000))).toContain('over 92 % full')
  expect(stepHostLineText(silent(['disk-full'], false), null, new Date(IDLE_SINCE.getTime() + 60_000))).toBeNull()
})

test('the letter carries the step host line', () => {
  const text = letterOf({
    now: NOW,
    headline: 'h',
    plans: [],
    commentAsks: [],
    events: [],
    queuePauses: [],
    hostLines: ['Step host macbook: no slot'],
  })
  expect(text).toBe('h\nStep host macbook: no slot')
})

const minutes = (waiters: (number | null)[]) =>
  waiters.map((w, i) => ({ at: new Date(NOW.getTime() - (waiters.length - 1 - i) * 60_000), waiters: w }))

test('the lock jam needs 3 or more waiters in 10 fresh samples in a row', () => {
  expect(lockJam(minutes(Array(10).fill(4)), NOW)?.waiters).toBe(4)
  expect(lockJam(minutes(Array(9).fill(4)), NOW)).toBeNull()
  expect(lockJam(minutes([...Array(9).fill(4), 2]), NOW)).toBeNull()
  expect(lockJam(minutes([4, 4, 4, 4, 4, null, 4, 4, 4, 4]), NOW)).toBeNull()
  expect(lockJam(minutes(Array(10).fill(4)), new Date(NOW.getTime() + 10 * 60_000))).toBeNull()
})

test('the jam is one capacity_lock finding', () => {
  const found = capacityLockFindings(
    minutes(Array(10).fill(5)).map(({ at, waiters }) => ({ at, lockWaiters: waiters }) as CapacityMinute),
    NOW,
  )
  expect(found.map((f) => `${f.kind}:${f.subject}`)).toEqual(['capacity_lock:host'])
})

test('load_over_ceiling survives three dropped Issues, another finder does not', () => {
  const dropped: FinderIssue[] = [1, 2, 3].map((n) => ({
    issue: `issue_${n}`,
    filedAt: new Date(NOW.getTime() - n * 86_400_000),
    closedAt: new Date(NOW.getTime() - n * 86_400_000 + 3_600_000),
    outcome: 'dropped',
    verdict: null,
    repo: 'software-factory',
    keys: ['load_over_ceiling:host'],
  }))
  const host = verdictOf(judgedIssues('load_over_ceiling', dropped), NOW)
  expect(host).toMatchObject({ status: 'probation', open: 0, held: [] })
  expect(verdictOf(judgedIssues('health_line', dropped), NOW).status).toBe('muted')
})

let cluster: TestCluster
beforeAll(async () => {
  cluster = await startMigratedCluster()
})
afterAll(async () => {
  await cluster.stop()
})

const SAMPLE = {
  load: null,
  swapoutMbPer300s: null,
  leads: null,
  queued: null,
  loadCeiling: null,
  pressureLevel: null,
  kernelFreePct: null,
  compressorMib: null,
  processes: null,
  cpuIdlePct: null,
  cpuUserPct: null,
  cpuSysPct: null,
  vmFreeGib: null,
  collectorCpuMs: null,
  cpuBusySeconds: null,
  processStartsPerS: null,
  ramBytes: null,
  memoryUsedBytes: null,
  swapUsedBytes: null,
  swapTotalBytes: null,
}

test('the stored host state keeps the start of its spell and the last reasons it gave', async () => {
  const sql = cluster.sql
  const store = postgresImproveStore(sql)
  const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000)
  const host = { host: 'macbook', offering: false }
  await store.recordStepHosts(at(13 * 60), [{ ...host, answered: true, reasons: ['mode-off'] }])
  await store.recordStepHosts(at(1), [{ ...host, answered: false, reasons: [] }])
  await sql`INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split) VALUES (${at(5)}, 's', 'granted', 90000, '{}')`
  const [line] = await readStepHostLines(sql, NOW)
  expect(line).toMatchObject({ id: 'step-host:macbook', since: at(13 * 60).toISOString() })
  expect(line?.text).toContain('last said mode-off')
  await store.recordStepHosts(at(0), [{ host: 'macbook', offering: true, answered: true, reasons: [] }])
  expect(await readStepHostLines(sql, NOW)).toEqual([])
})

test('a minute sample counts the connections waiting on the capacity lock', async () => {
  const sql = cluster.sql
  const store = postgresImproveStore(sql)
  // the cluster's pool has four connections: the holder and the waiters take their own
  const others = new SQL(cluster.url, { max: 4 })
  const holder = await others.reserve()
  await holder`SELECT pg_advisory_lock(${LOCKS.capacity})`
  const waiters = [1, 2, 3].map(() => others.begin((tx) => tx`SELECT pg_advisory_xact_lock(${LOCKS.capacity})`))
  const done = Promise.all(waiters)
  try {
    for (let tries = 0; tries < 100; tries++) {
      const [row] = await holder`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
      if ((row as { n: number }).n === 3) break
      await Bun.sleep(50)
    }
    await store.recordHostSample(NOW, SAMPLE, [])
  } finally {
    await holder`SELECT pg_advisory_unlock(${LOCKS.capacity})`
    await holder.release()
    await done
    await others.close()
  }
  const [row] = await sql`SELECT capacity_lock_waiters AS n FROM factory.host_samples WHERE at = ${NOW}`
  expect((row as { n: number }).n).toBe(3)
  expect(await readCapacityLockLines(sql, NOW)).toEqual([])
})
