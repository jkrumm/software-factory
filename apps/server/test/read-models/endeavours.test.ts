import { afterAll, beforeAll, expect, test } from 'bun:test'
import { EndeavoursModel, SinceModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { endeavourPlans } from '../../src/app/endeavour-plans.ts'
import type { ProjectState } from '../../src/app/planning-views.ts'
import { type EndeavourPlan } from '../../src/read/endeavours.ts'

/**
 * `GET /v1/endeavours`: a pinned collection and a plan with open rows each appear once, no words are answered, and the
 * night's figures are `GET /v1/since`'s.
 */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const T0 = new Date('2026-11-09T12:00:00Z')
const ago = (hours: number) => new Date(T0.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>
let clock = T0
let keys = 0
let plans: EndeavourPlan[] = []
const get = async (path: string, token = TOKENS.owner) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return response.json()
}
const endeavours = async (token = TOKENS.owner) => EndeavoursModel.parse(await get('/v1/endeavours', token))

async function issue(id: string, repo: string, title: string, state = 'queued', waitReason: string | null = null) {
  const outcome = state === 'closed' ? 'done' : null
  await db.sql`INSERT INTO factory.issues (id, repo, state, wait_reason, outcome, version) VALUES (${id}, ${repo}, ${state}, ${waitReason}, ${outcome}, 1)`
  await event(id, 1, 'filed', ago(30), { repo, title, kind: 'feature', origin: 'you' })
}
async function event(issueId: string, version: number, kind: string, at: Date, payload: unknown = {}) {
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${++keys}`}, ${issueId}, ${`key_${keys}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'factory', ${at}, 'applied', ${version}, 'queued')`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql: db.sql,
      now: () => clock,
      endeavourPlans: async () => plans,
    },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan)
    VALUES ('open-app', '/src/open-app', 'file', '{}'::jsonb, '{"version":1,"rows":[]}'::jsonb)`
  // the visit marker: the night begins 24 hours before T0 and stays there
  await db.sql`INSERT INTO factory.console_visit (id, seen_at, since_at) VALUES (true, ${ago(24)}, ${ago(24)})`

  await issue('issue_1', 'open-app', 'Ship the pulse page', 'closed')
  await event('issue_1', 2, 'watch_passed', ago(5), { watch: 1 })
  await issue('issue_2', 'open-app', 'Build the phone layout', 'working')
  await issue('issue_3', 'open-app', 'Review the reading page', 'waiting', 'decision')
  await issue('issue_4', 'open-app', 'Old news', 'closed')
  await event('issue_4', 2, 'watch_passed', ago(40), { watch: 1 })

  // a pinned collection whose pages concern issue_1 and (by a link) issue_3, and one that is not pinned
  await db.sql`INSERT INTO factory.artifact_collections (id, key, title, repo, pinned_at, created_at) VALUES
    ('collection_a', 'ka', 'Console redesign', 'open-app', ${ago(20)}, ${ago(30)}),
    ('collection_b', 'kb', 'Not pinned', 'open-app', NULL, ${ago(30)})`
  await db.sql`INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at, collection_id) VALUES
    ('artifact_a', 'aa', 'issue_1', 'report', 'Concept', 'markdown', 'lead', ${ago(25)}, 'collection_a'),
    ('artifact_b', 'ab', 'issue_2', 'report', 'Unpinned page', 'markdown', 'lead', ${ago(25)}, 'collection_b')`
  await db.sql`INSERT INTO factory.artifact_links (artifact_id, issue_id, linked_at) VALUES ('artifact_a', 'issue_3', ${ago(24)})`
  await db.sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
    VALUES ('artifact_a', 1, 'ra', 'blob', 'sha', 1, ${ago(3)})`

  plans = [
    {
      project: 'open-app',
      rows: [
        { key: 'pulse', title: 'Pulse page', state: 'done', issue: 'issue_1', reason: null, releaseAt: null },
        { key: 'phone', title: 'Phone layout', state: 'open', issue: 'issue_2', reason: null, releaseAt: null },
        { key: 'later', title: 'Later row', state: 'waiting', issue: null, reason: 'after phone', releaseAt: null },
        {
          key: 'timed',
          title: 'Timed row',
          state: 'waiting',
          issue: null,
          reason: 'not before 2026-11-12',
          releaseAt: new Date('2026-11-12T00:00:00Z'),
        },
      ],
    },
    {
      project: 'finished-app',
      rows: [{ key: 'only', title: 'Only row', state: 'done', issue: 'issue_4', reason: null, releaseAt: null }],
    },
  ]
})
afterAll(() => db.stop())

test('a pinned collection and a plan with open rows each appear once; an unpinned collection and a finished plan do not', async () => {
  clock = T0
  const model = await endeavours()
  expect(model.endeavours.map((e) => [e.id, e.kind, e.title])).toEqual([
    ['collection:collection_a', 'collection', 'Console redesign'],
    ['plan:open-app', 'plan', 'open-app'],
  ])
  const [collection, plan] = model.endeavours
  expect(collection?.figures).toEqual({
    shipped: 1,
    open: 0,
    waiting: 1,
    waitingWhy: 'mostly decision',
    nextRelease: null,
    lastChange: ago(3).toISOString(),
  })
  expect(plan?.figures).toEqual({
    shipped: 1,
    open: 1,
    waiting: 2,
    waitingWhy: 'not before 2026-11-12',
    nextRelease: '2026-11-12T00:00:00.000Z',
    lastChange: null,
  })
})

test('the night counts are GET /v1/since’s, and no words are answered', async () => {
  clock = T0
  const model = await endeavours()
  const band = SinceModel.parse(await get('/v1/since'))
  const c = band.categories
  expect(model.since).toBe(band.since)
  expect(model.night.figures).toEqual({
    shipped: c.shipped.count,
    failed: c.failed.count,
    dropped: c.dropped.count,
    filed: c.filed.count,
    incidents: c.incidents.count,
  })
  expect(c.shipped.count).toBe(1)
  expect(model.night.digest).toBeNull()
  expect(model.endeavours.map((e) => [e.summary, e.summaryAt])).toEqual([
    [null, null],
    [null, null],
  ])
})

test('the read token gets figures, and no name of a work repo’s endeavour', async () => {
  await db.sql`UPDATE factory.artifact_collections SET repo = 'work-app' WHERE id = 'collection_a'`
  plans = [
    ...plans,
    {
      project: 'work-secret',
      rows: [{ key: 'x', title: 'Secret row', state: 'open', issue: null, reason: null, releaseAt: null }],
    },
  ]
  const model = await endeavours(TOKENS.read)
  expect(JSON.stringify(model)).not.toContain('work-secret')
  expect(model.endeavours.map((e) => e.title)).toEqual([
    'Work in a private repository',
    'open-app',
    'Work in a private repository',
  ])
  const collection = model.endeavours.find((e) => e.kind === 'collection')
  expect(collection?.title).toBe('Work in a private repository')
  expect(collection?.summary).toBeNull()
  expect(collection?.figures.shipped).toBe(1)
  expect(model.night.digest).toBeNull()
})

test('the planning states become the plans the view reads: the row title, its Issue and the time that releases it', () => {
  const releaseAt = new Date('2026-11-12T00:00:00Z')
  const states = [
    {
      project: {},
      plan: {
        project: 'open-app',
        written: [{ row: { key: 'timed', title: 'Timed row' } }, { row: { key: 'adopted' } }],
        rows: [
          { key: 'timed', state: 'waiting', issue: null, reason: 'not before 2026-11-12', releaseAt },
          { key: 'adopted', state: 'open', issue: 'issue_7', reason: null },
        ],
      },
    },
    { project: {}, plan: null },
  ] as unknown as ProjectState[]
  expect(endeavourPlans(states)).toEqual([
    {
      project: 'open-app',
      rows: [
        { key: 'timed', title: 'Timed row', state: 'waiting', issue: null, reason: 'not before 2026-11-12', releaseAt },
        { key: 'adopted', title: 'adopted', state: 'open', issue: 'issue_7', reason: null, releaseAt: null },
      ],
    },
  ])
})
