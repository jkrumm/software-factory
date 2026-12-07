import { afterAll, beforeAll, expect, test } from 'bun:test'
import { EndeavoursModel, SinceModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresEndeavourWordsStore } from '../../src/adapters/postgres/endeavour-words-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { createApp } from '../../src/api/app.ts'
import { endeavourWords, WORDS_GAP_MS, WORDS_RETRY_MS } from '../../src/app/endeavour-words.ts'
import type { AgwPort } from '../../src/kernel/agw.ts'
import { endeavourPlans } from '../../src/app/endeavour-plans.ts'
import type { ProjectState } from '../../src/app/planning-views.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import type { WordsRequest } from '@software-factory/contract'
import { type EndeavourPlan, readStoredWords } from '../../src/read/endeavours.ts'

/**
 * `GET /v1/endeavours`: a pinned collection and a plan with open rows each appear once, an endeavour whose figures did
 * not change is not written again, a failed model call leaves the figures and no words, and the night's figures are
 * `GET /v1/since`'s.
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
let pending: Promise<void> = Promise.resolve()
let plans: EndeavourPlan[] = []
/** each agw call: the ids and texts of its items */
const calls: WordsRequest[] = []
let agwFails = false

const agw: AgwPort = {
  async run(_name, request) {
    calls.push(request as WordsRequest)
    if (agwFails) return err(portError('gone', 'agw digest exited 1'))
    return ok({
      model: 'test',
      results: (request as WordsRequest).map((item) => ({
        id: item.id,
        paragraph: `Words for ${item.text.split('\n')[1]}`,
      })),
    }) as never
  },
}

const get = async (path: string, token = TOKENS.owner) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return response.json()
}
/** the read, then the background writing it starts */
const endeavours = async (token = TOKENS.owner) => {
  const model = EndeavoursModel.parse(await get('/v1/endeavours', token))
  await pending
  return model
}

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
  const words = endeavourWords({
    agw,
    uow: postgresUnitOfWork(db.sql, (tx) => ({ endeavourWords: postgresEndeavourWordsStore(tx) })),
    stored: () => readStoredWords(db.sql),
    now: () => clock,
  })
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql: db.sql,
      now: () => clock,
      endeavourPlans: async () => plans,
      onEndeavours: (reading) => {
        pending = words.refresh(reading)
      },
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

test('the night counts are GET /v1/since’s, and its digest is written for this window', async () => {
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
  expect(model.night.digest).toContain('1 shipped and verified')
})

test('an endeavour whose figures did not change is not written again; a changed one only after an hour', async () => {
  clock = T0
  await endeavours()
  const before = calls.length
  expect(before).toBeGreaterThan(0)
  const first = (await endeavours()).endeavours.map((e) => e.summaryAt)
  expect(first.every((at) => at !== null)).toBe(true)

  // two hours on, nothing moved: no call, the same words
  clock = new Date(T0.getTime() + 2 * 3_600_000)
  const later = await endeavours()
  expect(calls.length).toBe(before)
  expect(later.endeavours.map((e) => e.summaryAt)).toEqual(first)

  // the plan moves: only the plan's words are written (the collection's and the night's figures are the same)
  plans = plans.map((plan) =>
    plan.project === 'open-app'
      ? {
          ...plan,
          rows: plan.rows.map((row) =>
            row.key === 'phone' ? { ...row, state: 'waiting' as const, reason: 'after pulse' } : row,
          ),
        }
      : plan,
  )
  clock = new Date(T0.getTime() + 2 * 3_600_000 + 60_000)
  await endeavours()
  expect(calls.length).toBe(before + 1)
  expect(calls.at(-1)?.map((item) => item.text.split('\n')[1])).toEqual(['Endeavour: open-app (a project plan).'])

  // moves again within the hour: not written until the hour is out
  plans = plans.map((plan) => ({
    ...plan,
    rows: plan.rows.map((row) => (row.key === 'phone' ? { ...row, state: 'open' as const, reason: null } : row)),
  }))
  clock = new Date(T0.getTime() + 2 * 3_600_000 + 30 * 60_000)
  await endeavours()
  expect(calls.length).toBe(before + 1)
  clock = new Date(T0.getTime() + 2 * 3_600_000 + 60_000 + WORDS_GAP_MS)
  await endeavours()
  expect(calls.length).toBe(before + 2)
})

test('a failed model call leaves the figures and no words, and is not asked again within ten minutes', async () => {
  await db.sql`DELETE FROM factory.endeavour_words`
  agwFails = true
  clock = new Date(T0.getTime() + 10 * 3_600_000)
  const start = calls.length
  const model = await endeavours()
  expect(calls.length).toBe(start + 1)
  expect(model.endeavours).toHaveLength(2)
  expect(model.endeavours.every((e) => e.summary === null && e.summaryAt === null)).toBe(true)
  expect(model.endeavours[0]?.figures.shipped).toBe(1)
  expect(model.night.digest).toBeNull()
  expect(model.night.figures.shipped).toBe(1)

  clock = new Date(clock.getTime() + WORDS_RETRY_MS - 1)
  await endeavours()
  expect(calls.length).toBe(start + 1)

  agwFails = false
  clock = new Date(clock.getTime() + 2)
  await endeavours()
  expect(calls.length).toBe(start + 2)
  // the words are written after the read that started them: the next read has them
  const recovered = await endeavours()
  expect(recovered.endeavours.every((e) => e.summary !== null)).toBe(true)
})

test('the read token gets figures, and no words or name of a work repo’s endeavour', async () => {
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
