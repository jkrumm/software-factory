import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { HOLD_HOURS, markKey, REOPEN_DAYS, stateOf } from '../../src/domains/marks/mark.ts'
import type { MarkStore, NewMark } from '../../src/domains/marks/ports.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const T0 = new Date('2026-12-19T10:00:00Z')
const at = (hours: number): Date => new Date(T0.getTime() + hours * HOUR)
const REPO = 'software-factory'

/** the value a step returned; a test fails here when it returned nothing */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value')
  return value
}
const URL_A = 'https://example.com/issues?tab=log'

let db: TestCluster
let store: MarkStore

beforeAll(async () => {
  db = await startMigratedCluster()
  store = postgresMarkStore(db.sql)
})

afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
})

const openSession = (id = 'marksession_1', pathname = '/issues', repo = REPO) =>
  store.session({ id, repo, origin: 'https://example.com', pathname, url: URL_A, at: T0 })

function draft(sessionId: string, comment: string, over: Partial<NewMark> = {}): NewMark {
  const elementPath = over.elementPath ?? 'main > h1'
  return {
    key: markKey({ sessionId, clientAt: 1, elementPath, comment }),
    sessionId,
    comment,
    element: 'h1',
    elementPath,
    fullPath: `html > body > ${elementPath}`,
    reactComponents: ['IssuePage'],
    sourceFile: 'src/pages/issues.tsx',
    sourceLoc: '12:4',
    boundingBox: { x: 0, y: 10, width: 320, height: 48 },
    payload: { comment, elementPath, intent: 'fix' },
    reopens: null,
    at: T0,
    ...over,
  }
}

async function anIssue(n: number): Promise<IssueId> {
  const id = `issue_${n}` as IssueId
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${REPO}, 'queued', 1)`
  return id
}

describe('sessions', () => {
  test('one repo, origin and pathname has one session id', async () => {
    const first = await openSession('marksession_1')
    const again = await openSession('marksession_2')
    expect(again.id).toBe(first.id)
    expect(first).toMatchObject({ repo: REPO, origin: 'https://example.com', pathname: '/issues', url: URL_A })
    expect((await openSession('marksession_3', '/needs')).id).toBe('marksession_3')
    expect((await openSession('marksession_4', '/issues', 'basalt-ui')).id).toBe('marksession_4')
    expect(await store.page(first.id)).toEqual(first)
    expect(await store.page('marksession_9')).toBeNull()
  })
})

describe('a mark through its states', () => {
  test('a repeated add stores one mark, and the mark goes draft, sent, answered, closed, then back to sent', async () => {
    const session = await openSession()
    const added = await store.add(draft(session.id, 'Too loud'))
    const repeated = await store.add(draft(session.id, 'Too loud'))
    expect(repeated.n).toBe(added.n)
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.marks`)[0].n).toBe(1)
    expect(added).toMatchObject({
      repo: REPO,
      url: URL_A,
      pathname: '/issues',
      comment: 'Too loud',
      reactComponents: ['IssuePage'],
      boundingBox: { x: 0, y: 10, width: 320, height: 48 },
      payload: { comment: 'Too loud', elementPath: 'main > h1', intent: 'fix' },
      viewport: null,
      refiled: 0,
    })
    expect(stateOf(added)).toBe('draft')

    const [sent] = await store.send(session.id, {
      batch: 'batch_1',
      viewport: { width: 1800, height: 1200, dpr: 2 },
      at: at(1),
    })
    expect(sent).toMatchObject({ n: added.n, batch: 'batch_1', viewport: { width: 1800, height: 1200, dpr: 2 } })
    expect(stateOf(must(sent))).toBe('sent')
    expect(
      await store.send(session.id, { batch: 'batch_2', viewport: { width: 1, height: 1, dpr: 1 }, at: at(2) }),
    ).toEqual([])

    const issueId = await anIssue(42)
    const [routed] = await store.route('batch_1', { issueId })
    expect(routed).toMatchObject({ issueId, holder: null })

    const answered = await store.dispose(added.n, { disposition: 'applied', note: 'Smaller now', at: at(3) })
    expect(answered).toMatchObject({ disposition: 'applied', note: 'Smaller now', answeredAt: at(3) })
    expect(stateOf(must(answered))).toBe('answered')

    const closed = await store.close(added.n, at(4))
    expect(stateOf(must(closed))).toBe('closed')
    expect(await store.close(added.n, at(5))).toBeNull()
    expect(await store.ofSession(session.id)).toEqual([])

    const back = await store.returnToSent(added.n)
    expect(back).toMatchObject({ refiled: 1, disposition: null, note: null, answeredAt: null, closedAt: null })
    expect(stateOf(must(back))).toBe('sent')
    // a sent mark nobody answered is refiled too: that is what counts it lost after the second time
    expect(await store.returnToSent(added.n)).toMatchObject({ refiled: 2, disposition: null })
    const unsent = await store.add(draft(session.id, 'still a draft', { elementPath: 'main > p' }))
    expect(await store.returnToSent(unsent.n)).toBeNull()
  })

  test('a draft can be edited and deleted; a sent mark cannot be deleted', async () => {
    const session = await openSession()
    const one = await store.add(draft(session.id, 'one'))
    const two = await store.add(draft(session.id, 'two', { elementPath: 'main > p' }))
    expect(await store.editComment(one.n, 'one, in other words', at(1))).toMatchObject({
      comment: 'one, in other words',
      editedAt: at(1),
    })
    expect(await store.editComment(one.n, 'one, in other words', at(2))).toBeNull()
    expect(await store.deleteDraft(two.n)).toBe(true)
    expect(await store.deleteDraft(two.n)).toBe(false)
    await store.send(session.id, { batch: 'batch_1', viewport: { width: 1, height: 1, dpr: 1 }, at: at(1) })
    expect(await store.deleteDraft(one.n)).toBe(false)
    expect((await store.ofSession(session.id)).map((m) => m.n)).toEqual([one.n])
  })

  test('lost and crops', async () => {
    const session = await openSession()
    const mark = await store.add(draft(session.id, 'Gone?'))
    expect(await store.markLost(mark.n, at(1))).toMatchObject({ lostAt: at(1) })
    expect(await store.markLost(mark.n, at(2))).toBeNull()
    expect(await store.setCrop(mark.n, { before: 'crops/1-before.png' })).toMatchObject({
      cropBefore: 'crops/1-before.png',
      cropAfter: null,
    })
    expect(await store.setCrop(mark.n, { after: 'crops/1-after.png' })).toMatchObject({
      cropBefore: 'crops/1-before.png',
      cropAfter: 'crops/1-after.png',
    })
  })
})

describe('reads', () => {
  test('list filters by repo, issue, batch and state', async () => {
    const a = await openSession()
    const b = await openSession('marksession_2', '/issues', 'basalt-ui')
    const m1 = await store.add(draft(a.id, 'one'))
    await store.send(a.id, { batch: 'batch_1', viewport: { width: 1, height: 1, dpr: 1 }, at: at(1) })
    const m2 = await store.add(draft(a.id, 'two'))
    const m3 = await store.add(draft(b.id, 'three'))
    const issueId = await anIssue(7)
    await store.route('batch_1', { issueId })

    const ns = async (filter: Parameters<MarkStore['list']>[0]) => (await store.list(filter)).map((m) => m.n)
    expect(await ns({ limit: 10 })).toEqual([m3.n, m2.n, m1.n])
    expect(await ns({ repo: REPO, limit: 10 })).toEqual([m2.n, m1.n])
    expect(await ns({ issueId, limit: 10 })).toEqual([m1.n])
    expect(await ns({ batch: 'batch_1', limit: 10 })).toEqual([m1.n])
    expect(await ns({ state: 'draft', limit: 10 })).toEqual([m3.n, m2.n])
    expect(await ns({ state: 'sent', limit: 10 })).toEqual([m1.n])
    expect(await ns({ limit: 1 })).toEqual([m3.n])
  })

  test('unrouted: sent, batched, no Issue, no holder, no probe, older than the time', async () => {
    const s = await openSession()
    const plain = await store.add(draft(s.id, 'route me'))
    await store.add(draft(s.id, '[probe] path test', { elementPath: 'main > p' }))
    await store.add(draft(s.id, '\n\t[probe] after white space', { elementPath: 'main > aside' }))
    await store.send(s.id, { batch: 'batch_1', viewport: { width: 1, height: 1, dpr: 1 }, at: at(1) })
    const held = await store.add(draft(s.id, 'held', { elementPath: 'main > nav' }))
    await store.send(s.id, { batch: 'batch_2', viewport: { width: 1, height: 1, dpr: 1 }, at: at(1) })
    await store.route('batch_2', { holder: 'terminal-1' })
    await store.add(draft(s.id, 'still a draft', { elementPath: 'footer' }))

    expect((await store.unrouted(at(2))).map((m) => m.n)).toEqual([plain.n])
    expect(await store.unrouted(at(1))).toEqual([])
    expect((await store.get(held.n))?.holder).toBe('terminal-1')
  })

  test('answers and the reopen candidate are the closed marks of the page within 14 days', async () => {
    const s = await openSession()
    const old = await store.add(draft(s.id, 'old'))
    const recent = await store.add(draft(s.id, 'recent'))
    const other = await store.add(draft(s.id, 'other element', { elementPath: 'main > p' }))
    await store.send(s.id, { batch: 'batch_1', viewport: { width: 1, height: 1, dpr: 1 }, at: at(0) })
    await store.close(old.n, at(1))
    await store.close(recent.n, at(2))
    await store.close(other.n, at(3))

    const now = new Date(at(1).getTime() + REOPEN_DAYS * DAY + HOUR)
    expect((await store.answersFor({ repo: REPO, pathname: '/issues', now })).map((m) => m.n)).toEqual([
      other.n,
      recent.n,
    ])
    expect(await store.answersFor({ repo: REPO, pathname: '/needs', now })).toEqual([])
    expect((await store.reopenCandidate({ repo: REPO, pathname: '/issues', elementPath: 'main > h1', now }))?.n).toBe(
      recent.n,
    )
    const later = new Date(at(3).getTime() + REOPEN_DAYS * DAY + HOUR)
    expect(
      await store.reopenCandidate({ repo: REPO, pathname: '/issues', elementPath: 'main > h1', now: later }),
    ).toBeNull()

    const reopening = await store.add(draft(s.id, 'still loud', { reopens: recent.n }))
    expect(reopening.reopens).toBe(recent.n)
  })
})

describe('rev', () => {
  test('every write to a mark raises its rev, and changesAfter reads a session above a rev', async () => {
    const s = await openSession()
    const revs: number[] = []
    const mark = await store.add(draft(s.id, 'one'))
    revs.push(mark.rev)
    revs.push(must(await store.editComment(mark.n, 'one more', at(1))).rev)
    revs.push(must(await store.markLost(mark.n, at(1))).rev)
    revs.push(must(await store.setCrop(mark.n, { before: 'b.png' })).rev)
    revs.push(
      must((await store.send(s.id, { batch: 'batch_1', viewport: { width: 1, height: 1, dpr: 1 }, at: at(1) }))[0]).rev,
    )
    revs.push(must((await store.route('batch_1', { holder: 'terminal-1' }))[0]).rev)
    revs.push(must(await store.dispose(mark.n, { disposition: 'declined', note: 'no', at: at(2) })).rev)
    revs.push(must(await store.close(mark.n, at(3))).rev)
    revs.push(must(await store.returnToSent(mark.n)).rev)
    expect(revs).toEqual([...revs].sort((a, b) => a - b))
    expect(new Set(revs).size).toBe(revs.length)

    const second = await store.add(draft(s.id, 'two', { elementPath: 'main > p' }))
    const other = await openSession('marksession_2', '/needs')
    await store.add(draft(other.id, 'elsewhere'))
    expect((await store.changesAfter(s.id, must(revs.at(-1)))).map((m) => m.n)).toEqual([second.n])
    expect((await store.changesAfter(s.id, 0)).map((m) => m.n)).toEqual([mark.n, second.n])
  })
})

describe('holds', () => {
  test('a second hold replaces the first; no live hold after release or after it expires', async () => {
    const first = await store.hold({ repo: REPO, terminal: 'terminal-1', at: at(0) })
    expect(first.expiresAt).toEqual(at(HOLD_HOURS))
    const second = await store.hold({ repo: REPO, terminal: 'terminal-2', at: at(1) })
    expect(await store.liveHold(REPO, at(2))).toMatchObject({ id: second.id, terminal: 'terminal-2' })
    const [replaced] = await db.sql`SELECT released_at FROM factory.mark_holds WHERE id = ${first.id}`
    expect(replaced.released_at).toEqual(at(1))

    expect(await store.liveHold(REPO, at(1 + HOLD_HOURS))).toBeNull()
    expect(await store.liveHold('basalt-ui', at(2))).toBeNull()

    expect(await store.release(REPO, at(3))).toBe(true)
    expect(await store.liveHold(REPO, at(4))).toBeNull()
    expect(await store.release(REPO, at(5))).toBe(false)
  })
})
