import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NOW_WEEK_ROWS, NowModel, type NowWeek, type NowWindow } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nowReader } from '../../src/read/now.ts'
import { weekOf, type WeekPlan } from '../../src/read/now-week.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const NOW = new Date('2026-12-26T08:30:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(NOW.getTime() - ms)
/** he left five days ago */
const LEFT = ago(5 * DAY)
const CLEANUP = Array.from({ length: 79 }, (_, i) => `sweep-${String(i).padStart(2, '0')}`)

let db: TestCluster
let dir: string
let productsFile: string
let issues = 0
let events = 0

async function ship(repo: string, plan: string | null, closed: number | null, filed = closed ?? HOUR) {
  const id = `issue_${++issues}`
  const at = closed === null ? null : ago(closed)
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, plan, version)
    VALUES (${id}, ${repo}, ${at ? 'closed' : 'queued'}, ${at ? 'done' : null}, ${at}, ${plan}, 2)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, 'filed', '{"title":"t","kind":"feature","origin":"you"}'::jsonb, 'factory', ${ago(filed + HOUR)}, 'applied', 1, 'queued')`
  if (at)
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${++events}`}, ${id}, ${`k_${events}`}, 'closed', '{}'::jsonb, 'factory', ${at}, 'applied', 2, 'closed')`
}

const plan = (name: string, title: string, outcome: string) =>
  db.sql`INSERT INTO factory.plans (id, project, plan, title, name, outcome, blob, commit, synced_at)
    VALUES (${`app/${name}`}, 'app', ${name}, ${title}, ${title}, ${outcome}, 'b', 'c', ${NOW})`

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await mkdtemp(join(tmpdir(), 'now-week-test-'))
  productsFile = join(dir, 'products.json')
  await Bun.write(productsFile, JSON.stringify({ products: [] }))
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`

  // the cleanup: 79 plans, one of them with a row still open
  for (const name of CLEANUP) {
    await plan(name, `Sweep ${name}`, 'Clean.')
    await ship('app', `app/${name}`, 2 * DAY)
  }
  await ship('app', `app/${CLEANUP[0]}`, null)
  const members = CLEANUP.map((name) => `app/${name}`)
  await db.sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at)
    VALUES ('app/cleanup', 'app', 'cleanup', 'The cleanup', 'Every repo is read once.', NULL, ${db.sql.array(members, 'TEXT')}, 'b', 'c', ${NOW})`

  // a plan of no group that began before he left and is finished: three steps, one of them in the stretch
  await plan('mail', 'Mail', 'He reads mail here.')
  await ship('app', 'app/mail', 9 * DAY)
  await ship('app', 'app/mail', 8 * DAY)
  await ship('app', 'app/mail', DAY, 8 * DAY)

  // no plan, a work repo's, and one before he left
  await ship('app', null, DAY)
  await ship('app', null, DAY)
  await ship('secret', null, DAY)
  await ship('app', null, 6 * DAY)
})

afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})

const read = async (window: NowWindow, since: Date) =>
  NowModel.parse(await nowReader({ sql: db.sql, productsFile })({ now: NOW, window, since }))

const sum = (week: NowWeek) =>
  week.undertakings.reduce((total, row) => total + row.shipped, 0) + (week.more?.shipped ?? 0) + week.upkeep + week.work

test('after five days: a group of 79 plans is one row, a plan of no group its own, and the rows add up to the head', async () => {
  const model = await read('24h', LEFT)
  const week = model.undertakings
  if (!week) throw new Error('the week was not read')
  expect(week.undertakings.map((row) => [row.id, row.group, row.built, row.total, row.shipped])).toEqual([
    ['app/cleanup', true, 79, 80, 79],
    ['app/mail', false, 3, 3, 1],
  ])
  expect([week.upkeep, week.work, week.more]).toEqual([2, 1, null])
  expect(sum(week)).toBe(week.shipped)
  expect(model.head.title).toBe(`${week.shipped} shipped, 79 plans done`)
  expect(week.plansDone).toBe(79)
})

test('an undertaking that began before he left starts where the stretch starts and says what he has now', async () => {
  const week = (await read('24h', LEFT)).undertakings
  const mail = week?.undertakings.find((row) => row.id === 'app/mail')
  expect([mail?.from, mail?.closing]).toEqual([LEFT.toISOString(), 'He reads mail here.'])
  expect(mail?.overAt).toBe(ago(DAY).toISOString())
  const cleanup = week?.undertakings.find((row) => row.id === 'app/cleanup')
  expect([cleanup?.overAt, cleanup?.closing]).toEqual([null, null])
})

test('a short absence asks for no week, the 7 days of the clock ask for one over seven days', async () => {
  const short = ago(3 * HOUR)
  expect((await read('24h', short)).undertakings).toBeUndefined()
  const week = (await read('7d', short)).undertakings
  expect(week?.from).toBe(ago(7 * DAY).toISOString())
  expect(week && sum(week)).toBe(week?.shipped ?? -1)
})

const one = (i: number): WeekPlan => ({
  plan: `app/p${i}`,
  name: `Plan ${i}`,
  outcome: null,
  group: null,
  counts: { built: i, total: 20, steps: [], at: null, open: true },
  closed: false,
  filedAt: null,
})

test('past twelve rows the rest is one row, by steps built', () => {
  const plans = Array.from({ length: NOW_WEEK_ROWS + 2 }, (_, i) => one(i))
  const week = weekOf({
    from: LEFT,
    to: NOW,
    groups: [],
    plans,
    shipped: plans.map((plan) => ({ plan: plan.plan, work: false })),
  })
  expect(week.undertakings).toHaveLength(NOW_WEEK_ROWS)
  expect(week.undertakings[0]?.built).toBe(13)
  expect(week.more).toEqual({ count: 2, shipped: 2 })
  expect(sum(week)).toBe(week.shipped)
})
