import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { readProjectTierMinutes, readTierMinutes } from '../../src/read/tier-minutes.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** The seven days of facts behind the tier weights: one statement per ten minutes and database handle. */
const NOW = new Date('2026-12-06T12:00:00Z')
const MIN = 60_000
const later = (minutes: number) => new Date(NOW.getTime() + minutes * MIN)
const PROJECTS = [{ name: 'app', repo: '/src/app' }]

let db: TestCluster

/** One server's handle on the same database, counting the facts statements sent through it; `failing` breaks the next one. */
function server(): { sql: SQL; reads: () => number; failNext: () => void } {
  let reads = 0
  let failing = false
  const sql = new Proxy(db.sql, {
    apply(target, self, args: unknown[]) {
      const [strings] = args
      if (Array.isArray(strings) && strings.join('').includes('AS lead_move_up')) {
        reads++
        if (failing) {
          failing = false
          return Promise.reject(new Error('the database is away'))
        }
      }
      return Reflect.apply(target, self, args)
    },
  })
  return { sql, reads: () => reads, failNext: () => void (failing = true) }
}

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome) VALUES ('issue_1', 'app', 'closed', 3, 'done')`
  const steps = [
    ['filed', later(-120), {}, null, 'queued'],
    ['lead_started', later(-100), { attempt: 1, seat: { tier: 'sonnet', role: 'lead' } }, 'queued', 'working'],
    ['closed', later(-60), {}, 'working', 'closed'],
  ] as const
  for (const [index, [kind, at, payload, from, to]] of steps.entries())
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`event_${index}`}, 'issue_1', ${`key_${index}`}, ${kind}, ${payload}, 'factory', ${at}, 'applied', ${index + 1}, ${from}, ${to})`
})
afterAll(() => db.stop())

test('two calls inside ten minutes run the statement once, for both reads, side by side or after each other', async () => {
  const { sql, reads } = server()
  const [all, byProject] = await Promise.all([
    readTierMinutes(sql, NOW),
    readProjectTierMinutes(sql, NOW, null, PROJECTS),
  ])
  expect(all('sonnet')).toBe(40)
  expect(byProject('app', 'sonnet')).toBe(40)
  expect((await readTierMinutes(sql, later(10), 'sonnet'))(null)).toBe(40)
  expect(reads()).toBe(1)
})

test('a clock moved by an hour, either way, reads anew', async () => {
  const { sql, reads } = server()
  await readTierMinutes(sql, NOW)
  await readTierMinutes(sql, later(60))
  expect(reads()).toBe(2)
  await readTierMinutes(sql, NOW)
  expect(reads()).toBe(3)
})

test('two servers in one process do not share', async () => {
  const [one, two] = [server(), server()]
  await readTierMinutes(one.sql, NOW)
  await readTierMinutes(two.sql, NOW)
  expect([one.reads(), two.reads()]).toEqual([1, 1])
})

test('a failed run is not kept', async () => {
  const { sql, reads, failNext } = server()
  failNext()
  expect(await readTierMinutes(sql, NOW).catch((error: unknown) => error)).toBeInstanceOf(Error)
  expect((await readTierMinutes(sql, NOW))('sonnet')).toBe(40)
  expect(reads()).toBe(2)
})
