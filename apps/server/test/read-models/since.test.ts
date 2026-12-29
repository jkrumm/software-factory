import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NeedsModel, SinceModel, SinceVisit } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresVisitStore } from '../../src/adapters/postgres/visit-store.ts'
import { createApp } from '../../src/api/app.ts'
import { apiForward, consoleHandler } from '../../src/api/console.ts'
import { PROXIED } from '../../../../tests/tailnet-proxy.ts'

/** `GET /v1/since`: every count equals the stored facts and no read moves the visit marker; `POST /v1/since/visit` moves it by the 24 h / 30 min rule, for the owner only. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
  console: 'console-token-0123456789',
}
const T0 = new Date('2026-11-09T12:00:00Z')
const min = (n: number) => new Date(T0.getTime() + n * 60_000)
const ago = (hours: number) => new Date(T0.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>
let clock = T0
let keys = 0
let returns = 0

const get = async (path: string, token: string) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return response.json()
}
const since = async (token = TOKENS.owner) => SinceModel.parse(await get('/v1/since', token))

async function issue(id: string, repo: string, title: string, origin: string, filedAt: Date) {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, 'queued', 1)`
  await event(id, 1, 'filed', filedAt, { payload: { repo, title, kind: 'feature', origin }, to: 'settling' })
}

async function event(
  issueId: string,
  version: number,
  kind: string,
  at: Date,
  o: { payload?: unknown; outcome?: string; to?: string } = {},
) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES (${`event_${++keys}`}, ${issueId}, ${`key_${keys}`}, ${kind}, ${JSON.stringify(o.payload ?? {})}::text::jsonb, 'factory', ${at},
      'applied', ${version}, ${o.to ?? 'queued'}, ${o.outcome ?? null})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const visits = postgresUnitOfWork(db.sql, (tx) => ({ visits: postgresVisitStore(tx) }))
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, visits, now: () => clock, onReturn: () => returns++ },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan)
    VALUES ('open-app', '/src/open-app', 'file', '{}'::jsonb, '{"version":1,"rows":[]}'::jsonb)`

  // before the window: not counted
  await issue('issue_1', 'open-app', 'Old news', 'you', ago(48))
  await event('issue_1', 2, 'watch_passed', ago(30), { payload: { watch: 1 } })
  // inside the window (T0 - 24 h)
  await issue('issue_2', 'open-app', 'Ship the thing', 'github', ago(10))
  await event('issue_2', 2, 'watch_passed', ago(5), { payload: { watch: 1 } })
  await issue('issue_3', 'work-app', 'SECRET payroll export', 'application', ago(9))
  await event('issue_3', 2, 'watch_passed', ago(4), { payload: { watch: 1 } })
  await event('issue_3', 3, 'regressed', ago(3), { payload: { watch: 1, detail: 'broke' } })
  await event('issue_3', 4, 'regressed', ago(2), { payload: { watch: 1, detail: 'broke again' } })
  await issue('issue_4', 'open-app', 'Drop me', 'you', ago(8))
  await event('issue_4', 2, 'closed', ago(6), {
    payload: { attempt: null, outcome: 'dropped', reason: 'x' },
    outcome: 'dropped',
    to: 'closed',
  })
  await issue('issue_5', 'open-app', 'Done one', 'feedback', ago(7))
  await event('issue_5', 2, 'closed', ago(6), {
    payload: { attempt: null, outcome: 'done', reason: 'x' },
    outcome: 'done',
    to: 'closed',
  })
  // more shipped Issues than the cap
  for (let n = 10; n < 20; n++) {
    await issue(`issue_${n}`, 'open-app', `Batch ${n}`, 'infrastructure', ago(20))
    await event(`issue_${n}`, 2, 'watch_passed', ago(20 - (n - 9) / 2), { payload: { watch: 1 } })
  }
  await db.sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at) VALUES ('issue_2', 'host', ${ago(2)}, ${ago(1)})`
  // stored Decisions, two of them the Judge's of old: history the band no longer lists
  const decision = (id: string, issueId: string, by: string, answeredAt: Date) =>
    db.sql`INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at, answer, settled_by, answered_at)
      VALUES (${id}, ${id}, ${issueId}, 'open-app', 1, ${`Question of ${id.slice(-1)}`}, 'r', 'c', '[]'::jsonb, '{}'::jsonb, ${ago(30)}, 'yes', ${by}, ${answeredAt})`
  await decision('decision_a', 'issue_2', 'judge', ago(5))
  await decision('decision_b', 'issue_2', 'judge', ago(4))
  await decision('decision_c', 'issue_4', 'owner', ago(4))
  await decision('decision_d', 'issue_1', 'judge', ago(40))
  // screen: a judge-dismissed signal (no Issue), an owner-dismissed one, a turned-away Errand
  const signal = (id: string, by: string, at: Date, state = 'dismissed') =>
    db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, dismissed_reason, dismissed_by, dismissed_at)
      VALUES (${id}, 'kuma', 'alert', 'infrastructure', 'machine', 'open-app', ${id}, ${'Judged signal'}, 't', ${ago(30)}, ${state}, 'noise', ${by}, ${at})`
  await signal('signal_a', 'judge', ago(3))
  await signal('signal_t', 'triage', ago(3))
  await signal('signal_s', 'screen', ago(3))
  await signal('signal_b', 'owner', ago(3))
  await db.sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, turned_away_at)
    VALUES ('errand_a', 'ea', 'issue_2', 1, 'Screened errand', ${ago(5)}, ${ago(2)})`
  // a quarantined signal for the needs additions
  await db.sql`INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, link, received_at, state)
    VALUES ('signal_h', 'hyperdx', 'alert', 'application', 'machine', 'open-app', 'h', 'Held', 't', 'https://example.com/a', ${ago(1)}, 'held'),
      ('signal_w', 'hyperdx', 'alert', 'application', 'machine', 'work-app', 'w', 'Held work', 't', 'https://example.com/w', ${ago(1)}, 'held')`
})
afterAll(() => db.stop())

test('counts equal the stored facts, items are newest first and capped at 8', async () => {
  clock = T0
  const band = await since()
  expect(band.since).toBe(ago(24).toISOString())
  const c = band.categories
  const [{ n: shipped }] =
    await db.sql`SELECT count(DISTINCT issue_id)::int AS n FROM factory.issue_events WHERE kind = 'watch_passed' AND result = 'applied' AND at > ${ago(24)}`
  const [{ n: failed }] =
    await db.sql`SELECT count(DISTINCT issue_id)::int AS n FROM factory.issue_events WHERE kind = 'regressed' AND result = 'applied' AND at > ${ago(24)}`
  const [{ n: dropped }] =
    await db.sql`SELECT count(DISTINCT issue_id)::int AS n FROM factory.issue_events WHERE kind = 'closed' AND outcome = 'dropped' AND result = 'applied' AND at > ${ago(24)}`
  const [{ n: signals }] =
    await db.sql`SELECT count(*)::int AS n FROM factory.intake_signals WHERE dismissed_by IN ('judge', 'triage', 'screen') AND dismissed_at > ${ago(24)}`
  const [{ n: errands }] =
    await db.sql`SELECT count(*)::int AS n FROM factory.errands WHERE turned_away_at > ${ago(24)}`
  const [{ n: filed }] =
    await db.sql`SELECT count(DISTINCT issue_id)::int AS n FROM factory.issue_events WHERE kind = 'filed' AND result = 'applied' AND at > ${ago(24)}`
  const [{ n: incidents }] =
    await db.sql`SELECT count(*)::int AS n FROM factory.intake_incidents WHERE opened_at > ${ago(24)}`
  expect(c.shipped.count).toBe(shipped)
  expect(c.shipped.count).toBe(12)
  expect(c.shipped.items).toHaveLength(8)
  expect(c.shipped.items[0]).toMatchObject({ issue: 'issue_3', title: 'SECRET payroll export', repo: 'work-app' })
  const redacted = await since(TOKENS.read)
  expect(redacted.categories.shipped.items[0]?.title).toBe('Work in a private repository')
  expect(redacted.categories.shipped.items[1]?.title).toBe('Ship the thing')
  expect(redacted.categories.shipped.count).toBe(12)
  expect(c.shipped.items.map((i) => i.at)).toEqual(
    c.shipped.items
      .map((i) => i.at)
      .sort()
      .reverse(),
  )
  expect(c.failed.count).toBe(failed)
  expect(c.failed.count).toBe(1)
  expect(c.dropped).toMatchObject({ count: dropped, items: [{ issue: 'issue_4' }] })
  expect(c.dropped.count).toBe(1)
  expect(c).not.toHaveProperty('judge')
  expect(c.screen.count).toBe(signals + errands)
  expect(c.screen.count).toBe(4)
  expect(c.screen.items.find((i) => i.issue === null)?.title).toBe('Judged signal')
  // a turned-away request is named by its own words, not by the change it was raised on
  expect(c.screen.items.find((i) => i.issue === 'issue_2')).toMatchObject({
    title: 'Screened errand',
    short: 'Screened errand',
  })
  expect(c.filed.count).toBe(filed)
  expect(c.filed.byOrigin.reduce((sum, o) => sum + o.count, 0)).toBe(filed)
  expect(c.filed.byOrigin).toContainEqual({ origin: 'infrastructure', count: 10 })
  expect(c.incidents).toMatchObject({ count: incidents, items: [{ issue: 'issue_2', title: 'Ship the thing' }] })
})

const post = (path: string, token: string | null, headers: Record<string, string> = {}) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: '{}',
    }),
  )
const visit = async () => {
  const response = await post('/v1/since/visit', TOKENS.owner)
  expect(response.status).toBe(200)
  return SinceVisit.parse(await response.json())
}
const markerRows = async () => {
  const rows = await db.sql`SELECT seen_at, since_at, returned_at FROM factory.console_visit`
  return rows.map((row: { seen_at: Date; since_at: Date; returned_at: Date | null }) => [
    row.seen_at.toISOString(),
    row.since_at.toISOString(),
    row.returned_at?.toISOString() ?? null,
  ])
}

test('a read moves nothing for any caller; the owner mark alone moves the visit marker', async () => {
  returns = 0
  clock = T0
  // no mark yet: every caller reads the first window and no row appears
  for (const token of [TOKENS.owner, TOKENS.agent, TOKENS.read]) {
    expect((await since(token)).since).toBe(ago(24).toISOString())
  }
  expect(await markerRows()).toEqual([])

  // the first mark: a return, the desk pass starts, the band is the first window
  const first = await visit()
  expect(first.since).toBe(ago(24).toISOString())
  expect(first.returned).toBe(true)
  expect(first.categories.shipped.items[0]?.title).toBe('SECRET payroll export')
  expect(returns).toBe(1)

  // a mark within the half hour only moves seen_at
  clock = min(20)
  const inside = await visit()
  expect(inside).toMatchObject({ since: ago(24).toISOString(), returned: false })
  expect(returns).toBe(1)
  const held = await markerRows()
  expect(held).toEqual([[min(20).toISOString(), ago(24).toISOString(), T0.toISOString()]])

  // a read never moves it: the owner with or without a tailnet peer, a lead, the read token, and `from`
  clock = min(80)
  for (const headers of [{}, PROXIED]) {
    const response = await app.handle(
      new Request('http://localhost/v1/since', { headers: { authorization: `Bearer ${TOKENS.owner}`, ...headers } }),
    )
    expect(response.status).toBe(200)
    expect(SinceModel.parse(await response.json()).since).toBe(ago(24).toISOString())
  }
  for (const token of [TOKENS.agent, TOKENS.read]) expect((await since(token)).since).toBe(ago(24).toISOString())
  const fixed = await app.handle(
    new Request(`http://localhost/v1/since?from=${encodeURIComponent(ago(6).toISOString())}`, {
      headers: { authorization: `Bearer ${TOKENS.owner}` },
    }),
  )
  expect(fixed.status).toBe(200)
  expect(SinceModel.parse(await fixed.json()).since).toBe(ago(6).toISOString())
  expect(await markerRows()).toEqual(held)
  expect(returns).toBe(1)

  // 31 minutes after his last mark (T0+20): a new visit begins at the old seen_at, not a return
  clock = min(51)
  expect(await visit()).toMatchObject({ since: min(20).toISOString(), returned: false })
  clock = min(60)
  expect(await visit()).toMatchObject({ since: min(20).toISOString(), returned: false })
  expect(returns).toBe(1)

  // two hours or more away is a return: onReturn runs once more
  clock = min(60 + 121)
  expect(await visit()).toMatchObject({ since: min(60).toISOString(), returned: true })
  expect(returns).toBe(2)

  // no one else may mark
  const marker = await markerRows()
  for (const token of [TOKENS.agent, TOKENS.read, TOKENS.machine]) {
    expect((await post('/v1/since/visit', token)).status, token).toBe(403)
  }
  expect((await post('/v1/since/visit', null)).status).toBe(401)
  expect(await markerRows()).toEqual(marker)
})

test("a mark naming a letter's day logs its first open once; no day or an unknown day logs nothing", async () => {
  await db.sql`INSERT INTO factory.letters (day, text, at, sent_at) VALUES ('2026-11-09', 'text', ${T0}, ${T0}), ('2026-11-08', 'old', ${T0}, ${T0})`
  const mark = (body: string, token = TOKENS.owner) =>
    app.handle(
      new Request('http://localhost/v1/since/visit', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body,
      }),
    )
  const opened = async () => {
    const rows = await db.sql`SELECT day, opened_at FROM factory.letters ORDER BY day`
    return rows.map((row: { day: string; opened_at: Date | null }) => [row.day, row.opened_at?.toISOString() ?? null])
  }
  clock = min(400)
  expect((await mark('{}')).status).toBe(200)
  expect((await mark('{"letter":"2026-12-31"}')).status).toBe(200)
  expect(await opened()).toEqual([
    ['2026-11-08', null],
    ['2026-11-09', null],
  ])
  expect((await mark('{"letter":"2026-11-09"}')).status).toBe(200)
  expect(await opened()).toEqual([
    ['2026-11-08', null],
    ['2026-11-09', min(400).toISOString()],
  ])
  // the first open stands
  clock = min(500)
  expect((await mark('{"letter":"2026-11-09"}')).status).toBe(200)
  expect(await opened()).toContainEqual(['2026-11-09', min(400).toISOString()])
  // a malformed day is refused, and nobody but the owner marks
  expect([400, 422]).toContain((await mark('{"letter":"yesterday"}')).status)
  expect((await mark('{"letter":"2026-11-08"}', TOKENS.agent)).status).toBe(403)
  expect(await opened()).toContainEqual(['2026-11-08', null])
})

test('`from` is a fixed window: an instant no later than now and at most 31 days back', async () => {
  clock = min(300)
  const read = (from: string) =>
    app.handle(
      new Request(`http://localhost/v1/since?from=${encodeURIComponent(from)}`, {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
  const edge = new Date(clock.getTime() - 31 * 86_400_000)
  expect((await read(edge.toISOString())).status).toBe(200)
  expect((await read(new Date(edge.getTime() - 1000).toISOString())).status).toBe(422)
  expect((await read(new Date(clock.getTime() + 60_000).toISOString())).status).toBe(422)
  expect([400, 422]).toContain((await read('yesterday-ish')).status)
})

test('the needs carry origin, source and link', async () => {
  clock = min(61)
  const needs = NeedsModel.parse(await get('/v1/needs', TOKENS.owner))
  expect(needs.items.find((i) => i.id === 'signal_h')).toMatchObject({
    origin: 'application',
    source: 'the application',
    sourceLink: 'https://example.com/a',
  })
  const hidden = NeedsModel.parse(await get('/v1/needs', TOKENS.read))
  expect(hidden.items.find((i) => i.id === 'signal_w')).toMatchObject({
    origin: 'application',
    redacted: true,
    sourceLink: null,
  })
  expect(hidden.items.find((i) => i.id === 'signal_h')?.sourceLink).toBe('https://example.com/a')
})

test('through the Console listener a read never counts as a visit, and the mark is the owner POST', async () => {
  await db.sql`UPDATE factory.console_visit SET seen_at = ${T0}, since_at = ${ago(24)}, returned_at = ${T0}`
  returns = 0
  const handle = consoleHandler({
    dir: '/unused',
    marks: async () => new Response(),
    forward: apiForward({
      handle: (request) => app.handle(request),
      origin: 'http://localhost',
      consoleToken: TOKENS.console,
      ownAddresses: () => ['127.0.0.1'],
    }),
  })
  const consoleSince = async (headers: Record<string, string> = {}) => {
    const response = await handle(new Request('http://127.0.0.1:7795/v1/since', { headers }))
    expect(response.status).toBe(200)
    return SinceModel.parse(await response.json())
  }
  const consoleVisit = (headers: Record<string, string> = {}) =>
    handle(
      new Request('http://127.0.0.1:7795/v1/since/visit', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: '{}',
      }),
    )
  const before = await markerRows()

  clock = min(180)
  const local = await consoleSince()
  expect(local.since).toBe(ago(24).toISOString())
  expect(local.categories.shipped.items[0]?.title).toBe('SECRET payroll export')
  await consoleSince(PROXIED)
  await consoleSince({ ...PROXIED, 'x-factory-no-visit': '1' })
  expect(await markerRows()).toEqual(before)
  expect(returns).toBe(0)

  // a local process's POST carries no owner token; the tailnet's proxy brings one
  expect((await consoleVisit()).status).toBe(401)
  expect(await markerRows()).toEqual(before)
  const marked = await consoleVisit(PROXIED)
  expect(marked.status).toBe(200)
  expect(SinceVisit.parse(await marked.json())).toMatchObject({ since: T0.toISOString(), returned: true })
  expect(await markerRows()).toEqual([[min(180).toISOString(), T0.toISOString(), min(180).toISOString()]])
  expect(returns).toBe(1)
})
