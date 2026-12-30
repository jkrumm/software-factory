import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NowModel, type NowWindow } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { join } from 'node:path'
import { nowReader } from '../../src/read/now.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-06T12:20:00Z')
const MINUTE = 60_000
const productsFile = join(import.meta.dir, 'no-products.json')

let db: TestCluster
let events = 0

const at = (time: string): Date => new Date(`2026-12-06T${time}:00Z`)

async function event(id: string, version: number, to: string, when: Date) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, ${version === 1 ? 'filed' : 'moved'},
      ${JSON.stringify({ title: id, origin: 'you' })}::text::jsonb, 'factory', ${when}, 'applied', ${version}, ${to})`
}

/** An Issue queued at `filed`, at work from `from` and shipped at `to`. */
async function change(id: string, filed: string, from: string, to: string) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version)
    VALUES (${id}, 'app', 'closed', 'done', ${at(to)}, 3)`
  await event(id, 1, 'queued', at(filed))
  await event(id, 2, 'working', at(from))
  await event(id, 3, 'closed', at(to))
}

const mini = (time: string, load: number) =>
  db.sql`INSERT INTO factory.host_samples (at, load, load_ceiling) VALUES (${at(time)}, ${load}, 20)`

const vps = (time: string, load: number) =>
  db.sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, load, cores)
    VALUES ('vps', ${at(time)}, true, true, ${load}, 4)`

const hold = (id: string, host: string | null, from: string, to: string | null, lease = to ?? '12:25') =>
  db.sql`INSERT INTO factory.slot_holds (slot_id, granted_at, name, host, leased_until, released_at)
    VALUES (${id}, ${at(from)}, 'app check', ${host}, ${at(lease)}, ${to === null ? null : at(to)})`

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await change('issue_1', '08:00', '09:05', '10:10')
  await change('issue_2', '09:00', '09:20', '09:40')
  await change('issue_3', '10:00', '11:45', '12:15')
  // the mini's first stored minute: before it its load is a gap
  await mini('09:00', 10)
  await mini('09:59', 30)
  await mini('11:30', 5)
  await vps('09:30', 4)
  await hold('a', null, '09:00', '09:30')
  await hold('b', 'mini', '09:15', '09:45')
  // never given back: it ended with its lease
  await hold('c', 'vps', '09:00', null, '10:00')
})

afterAll(() => db.stop())

async function read(window: NowWindow) {
  const reader = nowReader({
    sql: db.sql,
    productsFile,
    seriesHosts: async () => [
      { name: 'vps', kind: 'server' },
      { name: 'mac', kind: 'runner-mode' },
    ],
  })
  return NowModel.parse(await reader({ now: NOW, window }))
}

test('the day is 72 points at :10, :30 and :50, and each :30 equals its hour', async () => {
  const { series, buckets } = await read('24h')
  expect(series?.hours).toBe(1)
  const points = series?.points ?? []
  expect(points).toHaveLength(72)
  expect(points[0]?.at).toBe('2026-12-05T12:30:00.000Z')
  expect(points.at(-1)?.at).toBe('2026-12-06T12:10:00.000Z')
  expect(new Set(points.map((point) => new Date(point.at).getUTCMinutes()))).toEqual(new Set([10, 30, 50]))
  const whole = buckets.filter((bucket) => Date.parse(bucket.to) - Date.parse(bucket.from) === 60 * MINUTE)
  expect(whole.length).toBeGreaterThan(20)
  for (const bucket of whole) {
    const point = points.find((one) => Date.parse(one.at) === Date.parse(bucket.from) + 30 * MINUTE)
    expect([bucket.from, point?.atWork, point?.queued]).toEqual([bucket.from, bucket.atWork, bucket.queued])
  }
  const nine = points.find((point) => point.at === '2026-12-06T09:30:00.000Z')
  expect(nine).toMatchObject({ atWork: 1.25, atWorkMost: 2 })
  // the last point's hour is cut at the reading: 11:40 to 12:20
  expect(points.at(-1)).toMatchObject({ atWork: 0.75 })
})

test('a machine has its mean and most load and checks, and a gap without a reading', async () => {
  const { series } = await read('24h')
  const times = (series?.points ?? []).map((point) => point.at.slice(11, 16))
  const figuresAt = (name: string, time: string) => {
    const machine = series?.machines.find((one) => one.name === name)
    const i = times.lastIndexOf(time)
    return [machine?.load[i], machine?.loadMost[i], machine?.checks[i], machine?.checksMost[i]]
  }
  expect(series?.machines.map((machine) => machine.name)).toEqual(['mini', 'VPS', 'MacBook'])
  expect(figuresAt('mini', '09:30')).toEqual([1, 1.5, 1, 2])
  expect(figuresAt('VPS', '09:30')).toEqual([0.5, 0.5, 1, 1])
  expect(figuresAt('mini', '08:10')).toEqual([null, null, null, null])
  expect(figuresAt('MacBook', '09:30')).toEqual([null, null, null, null])
})

test('a week is in points of three hours, and 30 days has no series', async () => {
  const week = (await read('7d')).series
  expect([week?.hours, week?.points.length]).toEqual([3, 56])
  const nine = week?.points.find((point) => point.at === '2026-12-06T10:30:00.000Z')
  // 09:00 to 12:00: at work 65 + 20 + 15 minutes of 180
  expect(nine?.atWork).toBe(0.56)
  expect((await read('14d')).series?.points).toHaveLength(112)
  expect((await read('30d')).series).toBeUndefined()
})
