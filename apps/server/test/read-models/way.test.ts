import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { WAY_PARTS, WayModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { join } from 'node:path'
import { readWay } from '../../src/read/way.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const productsFile = join(import.meta.dir, 'no-products.json')
const read = async (window: '24h' | '7d' | '30d' = '24h') =>
  WayModel.parse(await readWay(sql, { now: NOW, window, productsFile }))

let n = 0

/** A closed change: filed `filedAgo` minutes ago, live after `toLive` (null: never seen), with its parts in minutes. */
async function ship(input: {
  repo: string
  closedAgo: number
  toLive: number | null
  seconds?: Record<string, number>
  lost?: Record<string, number>
  outcome?: string
  /** minutes per kind up to the first live time, as the pass stores them */
  toLiveSeconds?: Record<string, number>
}) {
  const number = ++n
  const id = `issue_${number}`
  const closed = ago(input.closedAgo)
  const filed = new Date(closed.getTime() - ((input.toLive ?? 60) + 5) * 60_000)
  await sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version, plan)
    VALUES (${id}, ${input.repo}, 'closed', ${input.outcome ?? 'done'}, ${closed}, 1, NULL)`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES (${`ev_${number}`}, ${id}, ${`k_${number}`}, 'filed', ${JSON.stringify({ title: `Title ${number}` })}::text::jsonb,
      'owner', ${filed}, 'applied', 1, NULL, 'queued')`
  if (input.toLive !== null) {
    const live = new Date(filed.getTime() + input.toLive * 60_000)
    await sql`INSERT INTO factory.quality_ships (id, issue_id, attempt, event_key, at, result, reported, live_seen_at, live_seen_by)
      VALUES (${`ship_${number}`}, ${id}, 1, ${`ship_key_${number}`}, ${live}, 'accepted', '[]'::jsonb, ${live}, 'watch')`
  }
  const seconds = Object.fromEntries(Object.entries(input.seconds ?? { agent: 10 }).map(([k, v]) => [k, v * 60]))
  const lost = Object.fromEntries(Object.entries(input.lost ?? {}).map(([k, v]) => [k, v * 60]))
  const before = input.toLiveSeconds
    ? Object.fromEntries(Object.entries(input.toLiveSeconds).map(([k, v]) => [k, v * 60]))
    : null
  await sql`INSERT INTO factory.way_time (issue_id, project, closed_at, seconds, seconds_to_live, lost)
    VALUES (${id}, ${input.repo}, ${closed}, ${seconds}, ${before}, ${lost})`
  return id
}

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  for (const [name, project] of [
    ['pushed', {}],
    ['reviewed', { ship: [{ via: 'pr' }] }],
    ['quiet', {}],
    ['secret', { work: true }],
  ] as const)
    await sql`INSERT INTO factory.planning_projects (name, repo, project, source, synced_at)
      VALUES (${name}, ${`/src/${name}`}, ${project}, 'file', ${NOW})`
  // five of a push repo: filed to live 20, 30, 40, 50 and 100 minutes, the parts different in each
  for (const [i, toLive] of [20, 30, 40, 50, 100].entries())
    await ship({
      repo: 'pushed',
      closedAgo: 60 + i,
      toLive,
      seconds: {
        wait_start: i + 0.33,
        agent: 10,
        check: 2.5,
        slot_wait: 1,
        ci: 3,
        merge_line: 1.1,
        merge_window: 2,
        live: 0.7,
      },
      lost: i < 3 ? { known_red: 20, same_red: i === 0 ? 5 : 0 } : {},
    })
  // five of a pull-request repo, one of them never seen live
  for (let i = 0; i < 5; i++)
    await ship({ repo: 'reviewed', closedAgo: 100 + i, toLive: i === 4 ? null : 200, seconds: { agent: 5, review: 4 } })
  // four of a third one: counts only
  for (let i = 0; i < 4; i++) await ship({ repo: 'quiet', closedAgo: 200 + i, toLive: 10 })
  await ship({ repo: 'secret', closedAgo: 30, toLive: 70, lost: { no_answer: 3 } })
  // dropped is no ship
  await ship({ repo: 'pushed', closedAgo: 40, toLive: 5, outcome: 'dropped' })
  // the window before
  await ship({ repo: 'pushed', closedAgo: 25 * 60, toLive: 80, seconds: { agent: 80 } })
  // the repair of the known red is being built
  await sql`INSERT INTO factory.issues (id, repo, state, version, plan) VALUES ('issue_900', 'pushed', 'working', 1, NULL)`
  await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
    VALUES ('issue_900', 'throughput', 'pushed', 'lost_minutes', 'lost_minutes:known_red', ${NOW})`
})

afterAll(() => db.stop())

describe('the way to live', () => {
  test('the parts of a product add up to its sum, the longest sum first', async () => {
    const model = await read()
    expect(model.products.map((row) => row.product)).toEqual(['pushed', 'reviewed', 'quiet'])
    for (const row of model.products.slice(0, 2)) {
      const parts = row.parts
      if (!parts) throw new Error(`${row.product} has no parts`)
      expect(row.sum).toBeCloseTo(
        WAY_PARTS.reduce((sum, part) => sum + parts[part], 0),
        5,
      )
    }
    const [pushed] = model.products
    expect(pushed).toMatchObject({ ships: 5, live: 5, median: 40 })
    expect(pushed?.parts).toMatchObject({
      start: 2.3,
      agent: 10,
      checks: 4.5,
      slot: 1,
      github: 3,
      merge: 1.1,
      live: 0.7,
    })
    expect(pushed?.list.map((s) => s.toLive)).toEqual([100, 50, 40, 30, 20])
  })

  test('checks at GitHub stand after the merge of a push repo and before it with pull requests', async () => {
    const model = await read()
    expect(model.products.map((row) => [row.product, row.gate])).toEqual([
      ['pushed', 'after'],
      ['reviewed', 'before'],
      ['quiet', 'after'],
    ])
  })

  test('four ships are counts, without a median or parts', async () => {
    const quiet = (await read()).products.find((row) => row.product === 'quiet')
    expect(quiet).toMatchObject({ ships: 4, live: 4, parts: null, sum: null, median: null })
  })

  test('a ship never seen live counts, and is not in the times', async () => {
    const reviewed = (await read()).products.find((row) => row.product === 'reviewed')
    expect(reviewed).toMatchObject({ ships: 5, live: 4, median: 200 })
  })

  test('the head splits the median into waited and worked, beside the window before', async () => {
    const model = await read()
    // 15 ships, one never live: 14 times
    expect(model.head).toMatchObject({ ships: 15, live: 14 })
    const times = model.head.toLive
    if (!times) throw new Error('no times')
    expect(times.waited + times.worked).toBeCloseTo(times.median, 5)
    expect(times.slowest).toBeGreaterThan(times.median)
    expect(model.before).toEqual({
      ships: 1,
      live: 1,
      toLive: { median: 80, waited: 0, worked: 80, slowest: 80 },
      minutes: [80],
      quartiles: { q1: 80, median: 80, q3: 80 },
    })
    expect((await read('7d')).head.ships).toBe(16)
  })

  test('every ship seen live has its minutes, in the head and in its row, with the quartiles', async () => {
    const model = await read()
    expect(model.head.minutes).toHaveLength(model.head.live)
    expect(model.head.minutes).toEqual(model.head.minutes.toSorted((a, b) => a - b))
    expect(model.head.quartiles?.median).toBe(model.head.toLive?.median)
    const rows = [...model.products, ...(model.other ? [model.other] : [])]
    expect(rows.flatMap((row) => row.minutes).toSorted((a, b) => a - b)).toEqual(model.head.minutes)
    expect(model.products[0]).toMatchObject({
      minutes: [20, 30, 40, 50, 100],
      quartiles: { q1: 30, median: 40, q3: 50 },
    })
  })

  test('a row names every ship seen live, the fastest first, and a work repo names none', async () => {
    const model = await read()
    const [pushed] = model.products
    expect(pushed?.points.map((point) => point.toLive)).toEqual([20, 30, 40, 50, 100])
    expect(pushed?.points.every((point) => point.issue.startsWith('issue_') && point.name !== '')).toBe(true)
    expect(pushed?.toLive?.median).toBe(40)
    expect(model.other?.points).toEqual([])
  })

  test('the parts over every change stand the longest first, each with its changes', async () => {
    const { parts } = await read()
    expect(parts.map((one) => one.minutes)).toEqual(parts.map((one) => one.minutes).toSorted((a, b) => b - a))
    expect(parts.find((one) => one.part === 'agent')).toMatchObject({ changes: 15, minutes: 125 })
  })

  test('30 days reach as far as the records do, and say from when', async () => {
    const month = await read('30d')
    expect(month.head.ships).toBe(16)
    expect(month.from).toBe(ago(25 * 60).toISOString())
    expect((await read()).from).toBe(ago(24 * 60).toISOString())
  })

  test('a work repo is in other only, without a name or a title', async () => {
    const model = await read()
    expect(model.other).toMatchObject({ product: null, ships: 1, list: [], gate: null })
    expect(JSON.stringify(model)).not.toContain('secret')
  })

  test('lost time by cause and product, the most minutes first, with the repair', async () => {
    const { lost } = await read()
    expect(lost.lines.map((l) => [l.cause, l.product, l.ships, l.minutes, l.repair?.state ?? null])).toEqual([
      ['known_red', 'pushed', 3, 60, 'building'],
      ['same_red', 'pushed', 1, 5, null],
      ['no_answer', null, 1, 3, null],
    ])
    expect(lost).toMatchObject({ rest: { lines: 0, minutes: 0 }, minutes: 68 })
  })

  test('each product row carries its own largest lost line', async () => {
    const { products } = await read()
    const pushed = products.find((row) => row.product === 'pushed')
    expect([pushed?.topLost?.cause, pushed?.topLost?.minutes]).toEqual(['known_red', 60])
  })

  // last: it empties the seeded ships
  test('work after the change was live is not counted as worked on the way there', async () => {
    await sql`TRUNCATE factory.way_time, factory.quality_ships, factory.issue_events, factory.issues CASCADE`
    await ship({
      repo: 'pushed',
      closedAgo: 60,
      toLive: 30,
      seconds: { agent: 25 },
      toLiveSeconds: { agent: 10 },
    })
    expect((await read()).head.toLive).toMatchObject({ median: 30, worked: 10, waited: 20 })
  })
})
