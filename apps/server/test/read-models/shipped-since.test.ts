import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { SQL } from 'bun'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { shipped } from '../../src/kernel/digest-scope.ts'
import { loopReads } from '../../src/read/loops.ts'
import { shippedSince } from '../../src/read/ship-split.ts'

/** `shippedSince(from)` over a real Postgres: the ids, repos and closes of `digestIssues(from).filter(shipped)`, read narrowly. */
const HOUR = 3_600_000
const SINCE = new Date('2026-12-13T12:00:00Z')
const after = (hours: number) => new Date(SINCE.getTime() + hours * HOUR)

let db: TestCluster
let keys = 0

type Step = [kind: string, at: Date, from: string | null, to: string]

/** An Issue with the row and the applied events given; `closedAt` null leaves the column as an old row has it. */
async function issue(id: string, outcome: string | null, closedAt: Date | null, steps: Step[]) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, outcome, closed_at)
    VALUES (${id}, 'app', ${steps.at(-1)?.[3] ?? 'queued'}, ${steps.length}, ${outcome}, ${closedAt})`
  for (const [index, [kind, at, from, to]] of steps.entries())
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`event_${++keys}`}, ${id}, ${`key_${keys}`}, ${kind}, ${JSON.stringify({ repo: 'app', title: id, kind: 'chore' })}::text::jsonb,
        'factory', ${at}, 'applied', ${index + 1}, ${from}, ${to})`
}
const filed: Step = ['filed', after(-48), null, 'queued']
const closed = (at: Date): Step => ['closed', at, 'working', 'closed']
const reopened = (at: Date): Step => ['reopened', at, 'closed', 'working']

beforeAll(async () => {
  db = await startMigratedCluster()
  await issue('issue_1', 'done', after(1), [filed, closed(after(1))])
  await issue('issue_2', 'healed', after(30), [filed, closed(after(30))])
  await issue('issue_3', 'dropped', after(2), [filed, closed(after(2))])
  await issue('issue_4', null, null, [filed, closed(after(3)), reopened(after(4))]) // open again
  await issue('issue_5', 'done', after(50), [filed, closed(after(5)), reopened(after(6)), closed(after(50))])
  await issue('issue_6', 'done', after(-1), [filed, closed(after(-1))]) // before the window
  await issue('issue_7', 'done', SINCE, [filed, closed(SINCE)]) // at its first instant
  await issue('issue_8', 'done', null, [filed, closed(after(8)), ['noted', after(20), 'closed', 'closed']]) // no closed_at on the row
  await issue('issue_9', 'done', null, [filed, closed(after(-2))]) // the same, before the window
  await issue('issue_10', 'done', after(9), [closed(after(9))]) // never filed
})
afterAll(() => db.stop())

test('the narrow read returns the ids and closes of the digest read, filtered to what shipped', async () => {
  const narrow = await shippedSince(db.sql, SINCE)
  const digest = (await loopReads(db.sql).digestIssues(SINCE)).filter(shipped)
  expect(narrow).toEqual(digest.map(({ id, repo, at }) => ({ id, repo, at })))
  expect(new Map(narrow.map(({ id, at }) => [String(id), at]))).toEqual(
    new Map([
      ['issue_1', after(1)],
      ['issue_2', after(30)],
      ['issue_5', after(50)],
      ['issue_7', SINCE],
      ['issue_8', after(8)],
    ]),
  )
})

/** One server's handle on the same database, counting the reads of the shipped list sent through it. */
function server(): { sql: SQL; reads: () => number } {
  let reads = 0
  const sql = new Proxy(db.sql, {
    apply(target, self, args: unknown[]) {
      const [strings] = args
      if (Array.isArray(strings) && strings.join('').includes('SELECT i.id, i.repo, c.at')) reads++
      return Reflect.apply(target, self, args)
    },
  })
  return { sql, reads: () => reads }
}

test('the list is kept for a window inside it until an Issue ships or is reopened, per database handle', async () => {
  const { sql, reads } = server()
  const ids = async (from: Date) => (await shippedSince(sql, from)).map((shippedIssue) => String(shippedIssue.id))
  expect(await ids(SINCE)).toHaveLength(5)
  expect(await ids(after(29))).toEqual(['issue_2', 'issue_5'])
  expect(reads()).toBe(1)
  // a wider window is read anew, and then serves the narrower one
  expect(await ids(after(-3))).toHaveLength(7)
  expect(await ids(SINCE)).toHaveLength(5)
  expect(reads()).toBe(2)

  // closed earlier than the newest close
  await issue('issue_11', 'done', after(31), [filed, closed(after(31))])
  expect(await ids(after(29))).toEqual(['issue_11', 'issue_2', 'issue_5'])
  await db.sql`UPDATE factory.issues SET state = 'working', outcome = NULL, closed_at = NULL, version = 3 WHERE id = 'issue_11'`
  expect(await ids(after(29))).toEqual(['issue_2', 'issue_5'])
  expect(reads()).toBe(4)

  const other = server()
  await shippedSince(other.sql, SINCE)
  expect(other.reads()).toBe(1)
})
