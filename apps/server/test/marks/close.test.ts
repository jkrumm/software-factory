import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { marksPass } from '../../src/app/marks-close.ts'
import { marksSend } from '../../src/app/marks-send.ts'
import { composeUow } from '../../src/compose-store.ts'
import { markKey, stateOf } from '../../src/domains/marks/mark.ts'
import type { MarkStore } from '../../src/domains/marks/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const REPO = 'software-factory'
const clock = fixedClock('2026-12-19T10:00:00Z')

let db: TestCluster
let store: MarkStore
let ids = sequentialIds()
let filed: number
let pass: () => Promise<void>

beforeAll(async () => {
  db = await startMigratedCluster()
  store = postgresMarkStore(db.sql)
})
afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  ids = sequentialIds()
  filed = 0
  const keys = new Map<string, IssueId>()
  const uow = composeUow(db.sql)
  const send = marksSend({
    uow,
    clock,
    ids,
    // the recording filer: a repeated key answers its Issue, as the real filing does
    file: async (input) => {
      const before = keys.get(String(input.key))
      if (before) return ok({ issue: { id: before }, filed: false })
      filed += 1
      const id = await issue(`issue_${100 + filed}`, 'queued')
      keys.set(String(input.key), id)
      return ok({ issue: { id }, filed: true })
    },
    type: async () => ok('typed' as const),
  })
  pass = () => marksPass({ uow, clock, send })
})

/** An Issue row as the pass reads it: its state, outcome and how often it shipped. */
async function issue(id: string, state: string, outcome: string | null = null, watch = 0): Promise<IssueId> {
  await db.sql`
    INSERT INTO factory.issues (id, repo, state, version, outcome, watch)
    VALUES (${id}, ${REPO}, ${state}, 1, ${outcome}, ${watch})`
  return id as IssueId
}

const end = (id: IssueId, outcome: string, watch = 0) =>
  db.sql`UPDATE factory.issues SET state = 'closed', outcome = ${outcome}, watch = ${watch} WHERE id = ${id}`

/** A mark sent on a page of its own and routed to the Issue, answered when a disposition is given. */
async function sent(issueId: IssueId, disposition: 'applied' | 'deferred' | 'declined' | null): Promise<number> {
  const session = await store.session({
    id: ids.next('marksession'),
    repo: REPO,
    origin: 'https://example.com',
    pathname: `/${ids.next('page')}`,
    url: 'https://example.com/',
    at: clock.now(),
  })
  const mark = await store.add({
    key: markKey({ sessionId: session.id, clientAt: 1, elementPath: 'main > h1', comment: 'smaller' }),
    sessionId: session.id,
    comment: 'smaller',
    element: 'h1',
    elementPath: 'main > h1',
    fullPath: null,
    reactComponents: [],
    sourceFile: null,
    sourceLoc: null,
    boundingBox: null,
    payload: {},
    reopens: null,
    at: clock.now(),
  })
  await store.send(session.id, {
    batch: ids.next('batch'),
    viewport: { width: 1800, height: 1200, dpr: 2 },
    at: clock.now(),
  })
  await store.routeMarks([mark.n], { issueId })
  if (disposition) await store.dispose(mark.n, { disposition, note: 'note', at: clock.now() })
  return mark.n
}

const read = async (n: number) => {
  const mark = await store.get(n)
  if (!mark) throw new Error(`no mark ${n}`)
  return mark
}

describe('the marks pass', () => {
  test('every answered mark of a shipped Issue closes, and an open Issue keeps its marks', async () => {
    const shipped = await issue('issue_1', 'watching')
    const open = await issue('issue_2', 'watching', null, 1)
    const done = [await sent(shipped, 'applied'), await sent(shipped, 'deferred'), await sent(shipped, 'declined')]
    const waiting = await sent(open, 'applied')
    await end(shipped, 'done', 1)
    await pass()
    for (const n of done) expect(stateOf(await read(n))).toBe('closed')
    expect(stateOf(await read(waiting))).toBe('answered')
    expect(filed).toBe(0)
  })

  test('a deferred mark of a cancelled Issue closes', async () => {
    const id = await issue('issue_1', 'queued')
    const n = await sent(id, 'deferred')
    await end(id, 'cancelled')
    await pass()
    expect(stateOf(await read(n))).toBe('closed')
    expect(filed).toBe(0)
  })

  test('an applied mark of a dropped Issue is filed again once and then lost', async () => {
    const id = await issue('issue_1', 'queued')
    const n = await sent(id, 'applied')
    await end(id, 'dropped')
    await pass()
    await pass()
    const again = await read(n)
    expect(again).toMatchObject({ issueId: 'issue_101', disposition: null, refiled: 1, lostAt: null })
    expect(filed).toBe(1)

    await store.dispose(n, { disposition: 'applied', note: 'note', at: clock.now() })
    await end('issue_101' as IssueId, 'dropped')
    await pass()
    await pass()
    expect((await read(n)).lostAt).toEqual(clock.now())
    expect(filed).toBe(1)
  })

  test('an unanswered mark that reached a shipped Issue after its close is filed again, not left there', async () => {
    const id = await issue('issue_1', 'closed', 'done', 1)
    const n = await sent(id, null)
    await pass()
    expect(await read(n)).toMatchObject({ issueId: 'issue_101', refiled: 1 })
  })
})
