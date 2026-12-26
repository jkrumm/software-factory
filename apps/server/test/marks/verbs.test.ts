import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  ErrorBody,
  MarkHolderView,
  MarkHoldView,
  MarkList,
  MarkReleaseReply,
  MarkView,
} from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { createApp } from '../../src/api/app.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { marksVerbs } from '../../src/app/marks-verbs.ts'
import { composeUow } from '../../src/compose-store.ts'
import { markKey } from '../../src/domains/marks/mark.ts'
import type { MarkStore } from '../../src/domains/marks/ports.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, issueNumber, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const REPO = 'software-factory'
const ORIGIN = 'https://example.com'
const T0 = new Date('2026-12-20T10:00:00Z')
const VIEWPORT = { width: 1800, height: 1200, dpr: 2 }
const TOKENS = {
  owner: 'owner-token-0000000001',
  orchestrator: 'orchestrator-token-000001',
  agent: 'agent-token-000000000001',
  read: 'read-token-0000000000001',
}
type Who = keyof typeof TOKENS

let db: TestCluster
let store: MarkStore
let clock: FixedClock
let app: ReturnType<typeof createApp>
let ids: ReturnType<typeof sequentialIds>
/** the terminals no note reaches */
let deaf: Set<string>
const hears = async (terminal: string) =>
  deaf.has(terminal)
    ? err(portError('refused', `${terminal} runs /bin/zsh, not the agent; nothing was typed`))
    : ok(undefined)

beforeAll(async () => {
  db = await startMigratedCluster()
  store = postgresMarkStore(db.sql)
})
afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  await postgresPlanningStore(db.sql).saveProject({
    name: REPO,
    repo: `/src/${REPO}`,
    source: 'file',
    project: defaultProject(REPO),
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: T0,
  })
  clock = fixedClock(T0)
  ids = sequentialIds()
  deaf = new Set()
  app = createApp({
    tokens: TOKENS,
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    marks: marksVerbs({
      uow: composeUow(db.sql),
      clock,
      hears,
      fromChat: async () => ok({ issue: 'issue_1' as IssueId, marks: [], filed: false }),
    }),
    log: () => {},
  })
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

/** An Issue whose lead runs attempt 1. */
async function workingIssue(): Promise<IssueId> {
  const deps = { uow: composeUow(db.sql), clock, ids }
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', ids.next('signal')),
      event: { kind: 'filed', payload: { repo: REPO, title: 'marks', kind: 'bug', origin: 'you' }, actor: 'factory' },
    }),
  )
  const id = filed.issue.id
  const record = async (name: string, event: AnyIssueEvent) =>
    value(await recordIssueEvent(deps, { issueId: id, key: key('test', id, name), event }))
  await record('settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record('admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record('lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

let drafted = 0
/** A draft on the page `/`, made a sent mark of `batch` unless `batch` is null. */
async function mark(comment: string, batch: string | null = 'batch_1'): Promise<number> {
  drafted += 1
  const pathname = `/p${drafted}`
  const session = await store.session({
    id: `marksession_${drafted}`,
    repo: REPO,
    origin: ORIGIN,
    pathname,
    url: `${ORIGIN}${pathname}`,
    at: T0,
  })
  const added = await store.add({
    key: markKey({ sessionId: session.id, clientAt: drafted, elementPath: 'main > h1', comment }),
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
    at: T0,
  })
  if (batch !== null) await store.send(session.id, { batch, viewport: VIEWPORT, at: T0 })
  return added.n
}

const call = (who: Who, path: string, body?: unknown): Promise<Response> =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${TOKENS[who]}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )

const listed = async (who: Who, query: string): Promise<string[]> => {
  const response = await call(who, `/v1/marks?${query}`)
  expect(response.status).toBe(200)
  return MarkList.parse(await response.json()).marks.map((found) => found.comment)
}

const reply = (who: Who, n: number, body: Record<string, unknown>) => call(who, `/v1/marks/${n}/reply`, body)

const refusal = async (response: Response, status: number): Promise<string> => {
  expect(response.status).toBe(status)
  return ErrorBody.parse(await response.json()).error
}

const viewOf = async (response: Response) => {
  expect(response.status).toBe(200)
  return MarkView.parse(await response.json())
}

const APPLIED = { disposition: 'applied', note: 'the title is smaller now' }

describe('mark list and show', () => {
  test('a lead lists the marks of its Issue by state; drafts are in all alone', async () => {
    const issue = await workingIssue()
    const open = await mark('open one')
    const applied = await mark('applied one')
    const deferred = await mark('deferred one')
    await mark('a draft', null)
    await store.routeMarks([open, applied, deferred], { issueId: issue })
    await store.dispose(applied, { disposition: 'applied', note: 'done', at: T0 })
    await store.dispose(deferred, { disposition: 'deferred', note: 'later', at: T0 })
    const of = `issue=issue_${issueNumber(issue)}`

    expect(await listed('agent', of)).toEqual(['open one'])
    expect(await listed('agent', `${of}&state=answered`)).toEqual(['applied one'])
    expect(await listed('agent', `${of}&state=deferred`)).toEqual(['deferred one'])
    expect(await listed('agent', `${of}&state=all`)).toEqual(['deferred one', 'applied one', 'open one'])
    expect(await listed('owner', 'state=all')).toEqual(['a draft', 'deferred one', 'applied one', 'open one'])
    expect(await listed('orchestrator', 'batch=batch_1&state=open')).toEqual(['open one'])
  })

  test('a lead names its Issue to list; the read token reads no mark', async () => {
    const n = await mark('private words')
    expect(await refusal(await call('agent', '/v1/marks'), 422)).toContain('--issue')
    expect((await call('read', '/v1/marks')).status).toBe(403)
    expect((await call('read', `/v1/marks/${n}`)).status).toBe(403)
    expect((await viewOf(await call('agent', `/v1/marks/mark_${n}`))).comment).toBe('private words')
    await refusal(await call('agent', '/v1/marks/999'), 404)
    await refusal(await call('agent', '/v1/marks/nonsense'), 404)
  })
})

describe('mark reply', () => {
  test("an Issue's mark is answered by the current attempt alone, stays open, and a later reply replaces", async () => {
    const issue = await workingIssue()
    const n = await mark('smaller')
    await store.routeMarks([n], { issueId: issue })

    expect(await refusal(await reply('agent', n, APPLIED), 422)).toContain('attempt')
    expect(await refusal(await reply('agent', n, { ...APPLIED, attempt: 2 }), 422)).toContain('attempt')

    const first = await viewOf(await reply('agent', n, { ...APPLIED, attempt: 1 }))
    expect([first.disposition, first.state, first.closedAt]).toEqual(['applied', 'answered', null])
    const second = await viewOf(await reply('agent', n, { disposition: 'declined', note: 'no', attempt: 1 }))
    expect([second.disposition, second.note]).toEqual(['declined', 'no'])
  })

  test('every disposition needs a note of 1 to 600 characters', async () => {
    const n = await mark('smaller')
    await store.routeMarks([n], { holder: 't9' })
    for (const note of ['', '   ', 'x'.repeat(601)]) {
      expect((await reply('agent', n, { disposition: 'applied', note })).status).toBe(422)
    }
    expect((await reply('agent', n, { disposition: 'applied' })).status).toBe(422)
  })

  test("a held batch's mark takes any caller and is closed by the reply; then only the same words pass", async () => {
    const n = await mark('smaller')
    await store.routeMarks([n], { holder: 't9' })
    const answered = await viewOf(await reply('orchestrator', n, APPLIED))
    expect([answered.state, answered.closedAt]).toEqual(['closed', T0.toISOString()])

    expect((await viewOf(await reply('agent', n, APPLIED))).note).toBe(APPLIED.note)
    expect(await refusal(await reply('agent', n, { ...APPLIED, note: 'other' }), 409)).toContain('closed')
  })

  test('a sent probe with neither Issue nor holder is answered and closed at once', async () => {
    const n = await mark('[probe] the path')
    const answered = await viewOf(await reply('owner', n, APPLIED))
    expect([answered.state, answered.issue, answered.holder]).toEqual(['closed', null, null])
    expect(await refusal(await reply('owner', await mark('[probe] a draft', null), APPLIED), 409)).toContain(
      'not routed yet',
    )
  })

  test('a draft and a sent mark with neither Issue nor holder are not routed yet', async () => {
    for (const n of [await mark('a draft', null), await mark('sent, not routed')]) {
      expect(await refusal(await reply('owner', n, APPLIED), 409)).toContain('not routed yet')
    }
    await refusal(await reply('owner', 999, APPLIED), 404)
  })
})

describe('mark hold and release', () => {
  test('a planning session holds for 12 hours, a second hold replaces it, release ends it', async () => {
    const held = async (terminal: string) =>
      MarkHoldView.parse(await (await call('orchestrator', '/v1/marks/holds', { repo: REPO, terminal })).json())
    const first = await held('t1')
    expect(Date.parse(first.expiresAt) - Date.parse(first.since)).toBe(12 * 3_600_000)
    await held('t2')
    expect((await store.liveHold(REPO, clock.now()))?.terminal).toBe('t2')

    const release = async () =>
      MarkReleaseReply.parse(await (await call('owner', '/v1/marks/holds/release', { repo: REPO })).json())
    expect((await release()).released).toBe(true)
    expect((await release()).released).toBe(false)
    expect(await store.liveHold(REPO, clock.now())).toBeNull()

    await held('t3')
    clock.set(new Date(T0.getTime() + 13 * 3_600_000))
    expect((await release()).released).toBe(false)
  })

  test('a lead holds nothing, and a repo that is no project is refused', async () => {
    expect((await call('agent', '/v1/marks/holds', { repo: REPO, terminal: 't1' })).status).toBe(403)
    expect((await call('agent', '/v1/marks/holds/release', { repo: REPO })).status).toBe(403)
    const unknown = await call('owner', '/v1/marks/holds', { repo: 'nowhere', terminal: 't1' })
    expect(await refusal(unknown, 422)).toContain('nowhere')
  })

  test('a terminal no note reaches takes no hold, and a held one that stops hearing is told', async () => {
    deaf.add('t9')
    const refused = await call('owner', '/v1/marks/holds', { repo: REPO, terminal: 't9' })
    expect(await refusal(refused, 422)).toContain('no hold: t9 runs /bin/zsh')
    expect(await store.liveHold(REPO, clock.now())).toBeNull()

    const holder = async () =>
      MarkHolderView.parse(await (await call('orchestrator', `/v1/marks/holds?repo=${REPO}`)).json())
    expect(await holder()).toEqual({ hold: null, unreachable: null })
    await call('owner', '/v1/marks/holds', { repo: REPO, terminal: 't1' })
    expect((await holder()).unreachable).toBeNull()
    deaf.add('t1')
    expect(await holder()).toMatchObject({ hold: { terminal: 't1' }, unreachable: expect.stringContaining('t1 runs') })
  })
})
