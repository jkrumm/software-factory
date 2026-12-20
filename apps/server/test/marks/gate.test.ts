import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { closeIssue } from '../../src/app/leads-verbs.ts'
import { type ShipDeps, shipIssue } from '../../src/app/quality-ship.ts'
import { composeUow, type ServerUow } from '../../src/compose-store.ts'
import { markKey } from '../../src/domains/marks/mark.ts'
import type { MarkStore } from '../../src/domains/marks/ports.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const REPO = 'software-factory'
const clock = fixedClock('2026-12-19T10:00:00Z')
const VIEWPORT = { width: 1800, height: 1200, dpr: 2 }

let db: TestCluster
let uow: ServerUow
let store: MarkStore
let ids = sequentialIds()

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
  uow = composeUow(db.sql)
})

/** An Issue with a lead on attempt 1. */
async function working(): Promise<IssueId> {
  const event: AnyIssueEvent = {
    kind: 'filed',
    payload: { repo: REPO, title: 't', kind: 'bug', origin: 'you' },
    actor: 'factory',
  }
  if (event.kind !== 'filed') throw new Error('unreachable')
  const filed = await fileIssue({ uow, clock, ids }, { key: key('filed', ids.next('signal')), event })
  if (!filed.ok) throw new Error(JSON.stringify(filed.error))
  const id = filed.value.issue.id
  const steps: AnyIssueEvent[] = [
    { kind: 'settled', payload: {}, actor: 'factory' },
    { kind: 'admitted', payload: {}, actor: 'factory' },
    { kind: 'lead_started', payload: { attempt: 1, terminal: 'lead-1' }, actor: 'factory' },
  ]
  for (const step of steps) {
    const result = await recordIssueEvent({ uow, clock, ids }, { issueId: id, key: key(id, step.kind), event: step })
    if (!result.ok) throw new Error(`${step.kind}: ${JSON.stringify(result.error)}`)
  }
  return id
}

/** A mark sent on a page of its own and routed to the Issue. */
async function sent(issueId: IssueId, comment: string): Promise<number> {
  const session = await store.session({
    id: ids.next('marksession'),
    repo: REPO,
    origin: 'https://example.com',
    pathname: `/${ids.next('page')}`,
    url: 'https://example.com/',
    at: clock.now(),
  })
  const mark = await store.add({
    key: markKey({ sessionId: session.id, clientAt: 1, elementPath: 'main > h1', comment }),
    sessionId: session.id,
    comment,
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
  await store.send(session.id, { batch: ids.next('batch'), viewport: VIEWPORT, at: clock.now() })
  await store.routeMarks([mark.n], { issueId })
  return mark.n
}

const answer = (n: number) => store.dispose(n, { disposition: 'applied', note: 'done', at: clock.now() })

const close = (issueId: IssueId, outcome: 'done' | 'dropped') =>
  closeIssue({ uow, clock, ids }, issueId, { attempt: 1, outcome, reason: 'why', call: ids.next('call') })

/** The ship never reaches its ports while a mark is owed, so it has none. */
const ship = (issueId: IssueId) =>
  shipIssue({ uow, clock, ids } as unknown as ShipDeps, {
    issueId,
    attempt: 1,
    call: 'ship-1',
    commits: [],
    acceptance: { statements: [] },
  })

describe('the gate on the owner marks of an Issue', () => {
  test('a ship is refused while a mark has no answer, naming it and the verb', async () => {
    const id = await working()
    await sent(id, `make the heading much smaller ${'x'.repeat(80)}`)
    const result = await ship(id)
    if (!result.ok) throw new Error(JSON.stringify(result.error))
    expect(result.value.result).toBe('refused')
    expect(result.value.detail).toContain('ship refused: 1 mark(s) of the owner')
    expect(result.value.detail).toContain('mark_1 ("make the heading much smaller x')
    expect(result.value.detail).not.toContain('x'.repeat(80))
    expect(result.value.detail).toContain('factory mark reply')
  })

  test('a close as done is refused until every mark is answered', async () => {
    const id = await working()
    const one = await sent(id, 'first')
    const two = await sent(id, 'second')
    expect(JSON.stringify(await close(id, 'done'))).toContain('close refused: 2 mark(s)')
    await answer(one)
    const refused = JSON.stringify(await close(id, 'done'))
    expect(refused).toContain('factory mark reply')
    expect(refused).toContain('mark_2')
    expect(refused).not.toContain('mark_1')
    await answer(two)
    expect(await close(id, 'done')).toMatchObject({ ok: true, value: { issue: { state: 'closed' } } })
  })

  test('a mark of another Issue and a probe do not block', async () => {
    const id = await working()
    const other = await working()
    await sent(other, 'theirs')
    await sent(id, '[probe] is the bar alive')
    expect(await close(id, 'done')).toMatchObject({ ok: true, value: { issue: { state: 'closed' } } })
  })

  test('a close as dropped goes through with a mark unanswered', async () => {
    const id = await working()
    await sent(id, 'never mind')
    expect(await close(id, 'dropped')).toMatchObject({ ok: true, value: { issue: { state: 'closed' } } })
  })
})
