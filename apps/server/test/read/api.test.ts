import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ErrorBody } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { readAccounts } from '../../src/read/accounts.ts'
import { healthOf } from '../../src/read/health.ts'
import { createReader } from '../../src/read/reader.ts'

/**
 * The read API through the real app (auth included) over a real Postgres: one ordinary repo (argo, Issue 1) and one work
 * repo (chat, Issue 2) whose text must never reach the read token.
 */
const OWNER = 'owner-token-0123456789'
const READER = 'read-token-0123456789'
const NOW = '2026-11-07T12:00:00.000Z'
const UPTIME = { up: 67, down: 3, total: 70, downNames: ['a', 'b', 'c'], at: NOW }

let db: TestCluster
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  // its own cluster: the change feed waits for the cluster's commit horizon, which other files' transactions hold back
  db = await startMigratedCluster({ own: true })
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('chat', '/src/chat', 'defaults', '{}')`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('argo', '/src/argo', 'file', '{}')`
  for (const [n, repo, state, title] of [
    [1, 'argo', 'working', 'The login page crashes on submit'],
    [2, 'chat', 'waiting', 'The SECRET export of Issue 7 fails'],
  ] as const) {
    await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${`issue_${n}`}, ${repo}, ${state}, ${state === 'waiting' ? 'decision' : null}, 1)`
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_${n}`}, ${`issue_${n}`}, ${`k${n}`}, 'filed',
        ${{ repo, title, kind: 'bug', origin: 'you' }}, 'factory', ${NOW}, 'applied', 1, 'settling')`
  }
  await sql`
    INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES ('signal_1', 'owner:hermes', 'request', 'you', 'owner', 'argo', 'f1', 't', 'Filed from Hermes. Fix the login page so it stops crashing. More.', ${NOW}, 'filed', 'issue_1')`
  await sql`
    INSERT INTO factory.lead_attempts (issue_id, attempt, branch, account, terminal, tab, space, first_try_at, started_at)
    VALUES ('issue_1', 1, 'factory/1-1', 'max1', 'term-1', 'tab-1', '/src/argo', ${NOW}, ${NOW}),
           ('issue_2', 1, 'factory/2-1', 'max1', 'term-2', 'tab-2', '/src/chat', ${NOW}, ${NOW})`
  for (const [n, kind] of [
    [1, 'session_started'],
    [1, 'turn_started'],
    [2, 'session_started'],
  ] as const) {
    await sql`
      INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
      VALUES (${`lead-${n}-1:${kind}`}, ${`lead-${n}-1`}, ${`issue_${n}`}, 1, ${kind}, ${NOW}, ${NOW})`
  }
  await sql`
    INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    VALUES ('decision_1', 'dk', 'issue_2', 'chat', 1, 'Drop the SECRET table?', 'yes', 'x',
      '[{"label":"yes","reversible":false,"cost":"c"},{"label":"no","reversible":true,"cost":"c"}]', '{"default":"no"}', ${NOW})`
  await sql`
    INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
    VALUES ('errand_1', 'ek', 'issue_1', 1, 'Approve the portal step', ${NOW}, ${NOW})`
  await sql`
    INSERT INTO factory.capacity_readings (account, read_at, sampled_at, enabled, auth_ok, five_hour_used, weekly_used, exhausted_until,
      bulk_open, bulk_position, bulk_reason)
    VALUES ('max1', ${NOW}, ${NOW}, true, true, 40, 50, '2026-11-07T13:00:00.000Z', true, 1, 'home')`

  const read = createReader({
    sql,
    clock: fixedClock(NOW),
    deriveSession,
    doorLines: async () => ['door source kuma: 4 POSTs refused since 2026-11-07T10:00Z'],
    loops: () => [],
    blockedStreak: 3,
    mainCheckouts: () => [],
    macbookProbe: true,
    maxRunTries: 2,
    streamPollMs: 20,
    uptime: () => UPTIME,
  })
  app = createApp({
    tokens: { owner: OWNER, read: READER },
    health: { read: async () => healthOf({ version: 't', databaseFailure: null, tickAt: null, queueMovedAt: null }) },
    read,
    log: (message) => console.error(message),
  })
})

afterAll(async () => {
  await db.stop()
})

const call = (path: string, token: string | null = OWNER, init: RequestInit = {}) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      ...init,
      // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment, typescript/no-misused-spread -- callers pass plain header records; spreading keeps them
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
    }),
  )

const json = async (path: string, token: string | null = OWNER) => {
  const response = await call(path, token)
  // oxlint-disable-next-line typescript/no-explicit-any -- the test reads fields of answers the contract schemas already guarantee
  return { status: response.status, body: (await response.json()) as any }
}

describe('as the owner', () => {
  test('/v1/issues lists the open cards with the fields clients read', async () => {
    const { status, body } = await json('/v1/issues')
    expect(status).toBe(200)
    expect(body.issues).toHaveLength(2)
    const card = body.issues.find((c: { id: number }) => c.id === 1)
    expect(card).toMatchObject({
      id: 1,
      ref: 'issue_1',
      title: 'The login page crashes on submit',
      about: 'Fix the login page so it stops crashing.',
      state: 'working',
      repo: 'argo',
      repoName: 'argo',
      lead: 'lead-1-1',
      kind: 'bug',
      visible: false,
      waitingOnOwner: true,
      account: 'max1',
    })
    expect(card.summary).toBe('Running: a lead is on it.')
    expect(card.stands).toEqual({ count: 'inWork', reason: 'running' })
    expect(body.issues.find((c: { id: number }) => c.id === 2).stands).toEqual({
      count: 'inWork',
      reason: 'waits for you',
    })
    expect(card.insights).toMatchObject({ attempts: 1, partial: true })
    expect(typeof card.updatedAt).toBe('string')
    // titles show no id as display text
    expect(body.issues.find((c: { id: number }) => c.id === 2).title).toBe('The SECRET export of an Issue fails')
  })

  test('state=closed is empty and a limit is honoured', async () => {
    expect((await json('/v1/issues?state=closed')).body.issues).toEqual([])
    expect((await json('/v1/issues?limit=1')).body.issues).toHaveLength(1)
    expect((await json('/v1/issues?state=nope')).status).toBe(422)
  })

  test('repo narrows the list before the limit; an unknown repo is an empty list', async () => {
    const argo = (await json('/v1/issues?repo=argo')).body.issues
    expect(argo.map((c: { repoName: string }) => c.repoName)).toEqual(['argo'])
    expect((await json('/v1/issues?repo=chat&limit=1')).body.issues.map((c: { id: number }) => c.id)).toEqual([2])
    const none = await json('/v1/issues?repo=nope')
    expect(none.status).toBe(200)
    expect(none.body.issues).toEqual([])
  })

  test('an Issue names the open fix of the red branch its lead was noted of', async () => {
    const noteOf = (id: string, fix: string, version: number) => db.sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${id}, 'issue_1', ${`noted:red-branch:${fix}:issue_1`}, 'noted', ${{ text: 'red', silent: true }}, 'factory',
        ${NOW}, 'applied', ${version}, 'working')`
    expect((await json('/v1/issues/1')).body.redBranchFix).toBeNull()
    await noteOf('event_red', 'issue_2', 2)
    expect((await json('/v1/issues/1')).body.redBranchFix).toBe('issue_2')
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', wait_reason = NULL WHERE id = 'issue_2'`
    expect((await json('/v1/issues/1')).body.redBranchFix).toBeNull()
    await db.sql`UPDATE factory.issues SET state = 'waiting', outcome = NULL, wait_reason = 'decision' WHERE id = 'issue_2'`
    await db.sql`DELETE FROM factory.issue_events WHERE id = 'event_red'`
  })

  test('/v1/issues/{id} accepts issue_1 and 1 and has timeline, asks and sessions', async () => {
    const a = await json('/v1/issues/issue_2')
    const b = await json('/v1/issues/2')
    expect(a.status).toBe(200)
    expect(a.body).toEqual(b.body)
    expect(a.body.timeline[0]).toMatchObject({ kind: 'filed', text: 'Filed.', session: null })
    expect(a.body.asks[0]).toMatchObject({
      question: 'Drop the SECRET table?',
      options: ['yes', 'no'],
      default: 'no',
      answer: null,
    })
    expect(a.body.sessions[0]).toMatchObject({ id: 'lead-2-1', issue: 2, state: 'idle' })
  })

  test('an unknown or malformed Issue is 404 or 400 with an ErrorBody', async () => {
    const missing = await json('/v1/issues/99')
    expect(missing.status).toBe(404)
    expect(ErrorBody.parse(missing.body).code).toBe('not_found')
    const banana = await json('/v1/issues/banana')
    expect(banana.status).toBe(400)
    expect(ErrorBody.parse(banana.body).error).toContain('factory plan show <project>')
  })

  test('sessions: by Issue, live only, one by key', async () => {
    const list = await json('/v1/sessions?issue=1&live=1')
    expect(list.body.sessions).toHaveLength(1)
    expect(list.body.sessions[0]).toMatchObject({
      id: 'lead-1-1',
      issue: 1,
      state: 'working',
      status: 'working',
      turn: 1,
      role: 'lead',
      address: 'term-1',
      tab: 'tab-1',
      terminal: { id: 'term-1', name: 'lead-1-1', space: '/src/argo', tab: 'tab-1' },
    })
    expect((await json('/v1/sessions?role=reviewer')).body.sessions).toEqual([])
    expect((await json('/v1/sessions')).body.sessions).toHaveLength(2)
    expect((await json('/v1/sessions/lead-1-1')).body.id).toBe('lead-1-1')
    expect((await json('/v1/sessions/lead-9-1')).status).toBe(404)
  })

  test('asks are Decisions, the human queue is the Errands', async () => {
    const { body } = await json('/v1/overview')
    expect(body.asks).toHaveLength(1)
    expect(body.asks[0]).toMatchObject({
      id: 'decision_1',
      kind: 'decision',
      issue: 2,
      issueRef: 'issue_2',
      stale: false,
      visible: true,
    })
    expect(body.humanQueue).toHaveLength(1)
    expect(body.humanQueue[0]).toMatchObject({
      id: 'errand_1',
      kind: 'errand',
      issue: 1,
      short: 'Approve the portal step',
    })
  })

  test('health holds the door line and the walled account; accounts the reading', async () => {
    const { body } = await json('/v1/health')
    const kinds = body.health.map((line: { kind: string }) => line.kind).sort()
    expect(kinds).toEqual(['account', 'door'])
    expect(await readAccounts(db.sql, new Date(NOW))).toEqual([
      {
        account: 'max1',
        fiveHourUsed: 40,
        weeklyUsed: 50,
        fiveHourResetsAt: null,
        weeklyResetsAt: null,
        exhaustedUntil: '2026-11-07T13:00:00.000Z',
        fresh: true,
        rank: 1,
        rankReason: 'home',
      },
    ])
  })

  test('a stale reading or one the package closed carries no rank', async () => {
    try {
      const sampledAgo = async (minutes: number) => {
        const sampledAt = new Date(new Date(NOW).getTime() - minutes * 60_000)
        await db.sql`UPDATE factory.capacity_readings SET sampled_at = ${sampledAt}`
        return (await readAccounts(db.sql, new Date(NOW)))[0]
      }
      expect(await sampledAgo(29)).toMatchObject({ fresh: true, rank: 1 })
      // the poll just read it: only the sample's age counts
      expect(await sampledAgo(31)).toMatchObject({ fresh: false, rank: null, rankReason: null })
      await db.sql`UPDATE factory.capacity_readings SET sampled_at = ${NOW}, bulk_open = false, bulk_position = NULL`
      expect((await readAccounts(db.sql, new Date(NOW)))[0]).toMatchObject({
        fresh: true,
        rank: null,
        rankReason: null,
      })
    } finally {
      await db.sql`UPDATE factory.capacity_readings SET sampled_at = ${NOW}, bulk_open = true, bulk_position = 1`
    }
  })

  test('/v1/overview carries counts, lists, issues, builtAt, version, now, accounts and queue', async () => {
    const { status, body } = await json('/v1/overview')
    expect(status).toBe(200)
    expect(body).toMatchObject({
      version: 'v1',
      now: NOW,
      builtAt: NOW,
      counts: {
        work: {
          running: 1,
          checking: 0,
          notStarted: 0,
          inWork: 2,
          reasons: { running: 1, 'waits for you': 1 },
        },
        // the Errand, and the Decision whose default runs down its wait
        yours: 2,
        asks: 1,
        humanQueue: 1,
        health: 2,
      },
      queue: { effective: 'run', spawns: [] },
    })
    expect(body.issues).toHaveLength(2)
    expect(body.accounts).toHaveLength(1)
  })

  test('the overview carries uptime, and the read token sees it unredacted', async () => {
    expect((await json('/v1/overview')).body.uptime).toEqual(UPTIME)
    expect((await json('/v1/overview', READER)).body.uptime).toEqual(UPTIME)
  })
})

describe('as the read token', () => {
  test('a work repo loses its words everywhere, the other repo keeps them', async () => {
    for (const path of ['/v1/issues', '/v1/issues/2', '/v1/sessions', '/v1/overview']) {
      const text = JSON.stringify((await json(path, READER)).body)
      expect(text).not.toContain('SECRET')
      expect(text).not.toContain('/src/chat')
    }
    const list = (await json('/v1/issues', READER)).body.issues
    expect(list.find((c: { id: number }) => c.id === 2)).toMatchObject({
      title: 'Issue #2',
      repo: 'visible',
      state: 'waiting',
    })
    expect(list.find((c: { id: number }) => c.id === 1).title).toBe('The login page crashes on submit')
    const asks = (await json('/v1/overview', READER)).body.asks
    expect(asks[0].id).toMatch(/^redacted:/)
    expect(asks[0]).toMatchObject({ issue: 2, kind: 'decision' })
  })

  test('a repo that no project describes is a work repo too: it fails closed, as the needs do', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_9', '/src/unlisted', 'closed', 'done', 2)`
    await sql`
      INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES ('event_9', 'issue_9', 'k9', 'filed',
        ${{ repo: '/src/unlisted', title: 'The SECRET unlisted fix', kind: 'bug', origin: 'you' }}, 'factory', ${NOW}, 'applied', 1, 'settling')`
    try {
      const read = JSON.stringify((await json('/v1/issues?state=closed', READER)).body)
      expect(read).not.toContain('SECRET')
      expect(read).not.toContain('/src/unlisted')
      expect(JSON.stringify((await json('/v1/issues?state=closed', OWNER)).body)).toContain('The SECRET unlisted fix')
    } finally {
      await sql`DELETE FROM factory.issue_events WHERE issue_id = 'issue_9'`
      await sql`DELETE FROM factory.issues WHERE id = 'issue_9'`
    }
  })

  test('the overview lists the queue scope of an ordinary project and not of a work one', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.capacity_queue_states (project, state, set_at) VALUES ('chat', 'drain', now()), ('argo', 'drain', now())`
    try {
      expect((await json('/v1/overview', OWNER)).body.queue.projects).toEqual({ chat: 'drain', argo: 'drain' })
      expect((await json('/v1/overview', READER)).body.queue.projects).toEqual({ argo: 'drain' })
    } finally {
      await sql`DELETE FROM factory.capacity_queue_states WHERE project IN ('chat', 'argo')`
    }
  })

  test('a write is 403, no token is 401', async () => {
    const write = await call('/v1/issues/1/close', READER, {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    })
    expect(write.status).toBe(403)
    expect((await call('/v1/issues', null)).status).toBe(401)
  })
})

describe('the stream', () => {
  test('the stream is SSE: hello first, a change after it, 410 for a bad cursor, hidden from the document', async () => {
    const response = await call('/v1/stream')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    if (!response.body) throw new Error('no body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read()
        if (done) throw new Error(`stream ended before ${needle}: ${text}`)
        text += decoder.decode(value)
      }
    }
    await readUntil('event: hello')
    expect(text).toMatch(/^id: \d+\.\d+\nevent: hello\ndata: \{"version":"v1","cursor":"\d+\.\d+"\}\n\n/)
    await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at) VALUES ('errand_2', 'ek2', 'issue_1', 1, 'x', ${NOW}, ${NOW})`
    await readUntil('event: errand')
    expect(text).toMatch(
      /event: errand\ndata: \{"kind":"errand","issue":1,"ref":"issue_1","subject":"raised","detail":\{"errand":"errand_2"\}/,
    )
    await reader.cancel()

    expect((await call('/v1/stream?since=garbage')).status).toBe(410)
    expect((await call('/v1/stream?since=1.99999')).status).toBe(410)
    expect((await call('/v1/stream?since=0.0', READER)).status).toBe(200)
    // an ask this server does not know yet: a newer page still opens its stream after a rollback
    const newer = await call('/v1/stream?beat=1&later=1')
    expect(newer.status).toBe(200)
    await newer.body?.cancel()
  })
})

describe('the live sessions list', () => {
  test('200 newer dead attempts do not hide an older live one', async () => {
    const { sql } = db
    await sql`
      INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, started_at, gone_at)
      SELECT 'issue_1', n, 'factory/1-' || n, '2026-11-08T12:00:00.000Z'::timestamptz + n * interval '1 second',
        '2026-11-08T12:00:00.000Z', '2026-11-08T13:00:00.000Z'
      FROM generate_series(2, 202) AS n`
    try {
      const live = await json('/v1/sessions?live=1')
      expect(live.body.sessions.map((s: { id: string }) => s.id).sort()).toEqual(['lead-1-1', 'lead-2-1'])
    } finally {
      await sql`DELETE FROM factory.lead_attempts WHERE issue_id = 'issue_1' AND attempt > 1`
    }
  })

  test('only what runs or starts is read: an ended lead and an old one of a closed Issue are left out', async () => {
    const { sql } = db
    const hoursAgo = (hours: number) => new Date(Date.parse(NOW) - hours * 3_600_000)
    const lead = async (
      n: number,
      o: { tried: number; closed?: number; events: [kind: string, hoursAgo: number, payload?: object][] },
    ) => {
      const closed = o.closed === undefined ? null : hoursAgo(o.closed)
      await sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, version)
        VALUES (${`issue_${n}`}, 'argo', ${closed ? 'closed' : 'working'}, ${closed ? 'done' : null}, ${closed}, 1)`
      await sql`
        INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES (${`event_${n}`}, ${`issue_${n}`}, ${`k${n}`}, 'filed',
          ${{ repo: 'argo', title: `Lead ${n}`, kind: 'bug', origin: 'you' }}, 'factory', ${hoursAgo(o.tried)}, 'applied', 1, 'settling')`
      await sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at)
        VALUES (${`issue_${n}`}, 1, ${`factory/${n}-1`}, ${hoursAgo(o.tried)})`
      for (const [i, [kind, at, payload]] of o.events.entries()) {
        await sql`
          INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
          VALUES (${`lead-${n}-1:${i}`}, ${`lead-${n}-1`}, ${`issue_${n}`}, 1, ${kind}, ${hoursAgo(at)}, ${hoursAgo(at)}, ${payload ?? {}})`
      }
    }
    const started = (at: number): [string, number, object] => ['session_started', at, { source: 'startup' }]
    // running, on an Issue open for days
    await lead(301, { tried: 72, events: [started(72)] })
    // ended
    await lead(302, { tried: 3, events: [started(3), ['session_ended', 2]] })
    // ended and started again without a source, at the same instant: the order of arrival decides
    await lead(303, { tried: 3, events: [started(3), ['session_ended', 2], ['session_started', 2]] })
    // closed mid-turn, so no end was reported: a closed change has no agent at work
    await lead(304, { tried: 48, closed: 1, events: [started(48)] })
    // an old one of a closed Issue that never got its end
    await lead(305, { tried: 72, closed: 48, events: [started(72)] })
    // new, no hook event yet
    await lead(306, { tried: 0.1, events: [] })
    // a compaction after the end starts no new life
    await lead(307, {
      tried: 3,
      events: [started(3), ['session_ended', 2], ['session_started', 1, { source: 'compact' }]],
    })

    const live = ['lead-1-1', 'lead-2-1', 'lead-301-1', 'lead-303-1', 'lead-306-1']
    // the limit is exactly their number: what is not live is left out before it, or it would push a live one off the page
    const page = await json(`/v1/sessions?live=1&limit=${live.length}`)
    expect(page.body.sessions.map((s: { id: string }) => s.id).sort()).toEqual(live)
    // without `live` the list still holds them all
    expect((await json('/v1/sessions')).body.sessions).toHaveLength(9)
  })
})
