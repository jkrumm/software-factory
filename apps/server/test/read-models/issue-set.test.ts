import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { createApp } from '../../src/api/app.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { healthOf } from '../../src/read/health.ts'
import { createReader } from '../../src/read/reader.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * `GET /v1/issue-set` through the real app: eleven alike Issues of an ordinary repo, each with a running lead that said a
 * sentence, a signal, a note, an open Decision and an Errand, and one of a work repo (Issue 12).
 */
const OWNER = 'owner-token-0123456789'
const READER = 'read-token-0123456789'
const NOW = '2026-11-07T12:00:00.000Z'

let db: TestCluster
let app: ReturnType<typeof createApp>
let queries = 0

/** The same connection with every statement and fragment counted, in a transaction too; a helper call is none. */
function counting(sql: SQL): SQL {
  return new Proxy(sql, {
    apply(target, self, args: unknown[]) {
      if (Array.isArray(args[0]) && 'raw' in args[0]) queries += 1
      return Reflect.apply(target, self, args) as unknown
    },
    get(target, name) {
      const value = Reflect.get(target, name) as unknown
      if (typeof value !== 'function') return value
      if (name === 'begin')
        return (...args: unknown[]) => {
          const run = args.pop() as (tx: SQL) => unknown
          return Reflect.apply(value, target, [...args, (tx: SQL) => run(counting(tx))]) as unknown
        }
      return (value as (...args: unknown[]) => unknown).bind(target)
    },
  })
}

async function issue(n: number, repo: string): Promise<void> {
  const { sql } = db
  const id = `issue_${n}`
  await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, 'working', 2)`
  await sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`event_${n}_1`}, ${id}, ${`k${n}-1`}, 'filed', ${{ repo, title: `Change ${n}`, kind: 'bug', origin: 'you' }},
        'factory', ${NOW}, 'applied', 1, 'settling'),
      (${`event_${n}_2`}, ${id}, ${`k${n}-2`}, 'noted', ${{ text: `Note of ${n}` }}, 'owner', ${NOW}, 'applied', 2, 'working')`
  await sql`
    INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
    VALUES (${`signal_${n}`}, 'owner:hermes', 'request', 'you', 'owner', ${repo}, ${`f${n}`}, 't', ${`Words of ${n}.`}, ${NOW}, 'filed', ${id})`
  await sql`
    INSERT INTO factory.lead_attempts (issue_id, attempt, branch, account, terminal, tab, space, first_try_at, started_at)
    VALUES (${id}, 1, ${`factory/${n}-1`}, 'max1', ${`term-${n}`}, ${`tab-${n}`}, ${`/src/${repo}`}, ${NOW}, ${NOW})`
  await sql`
    INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${`lead-${n}-1:session_started`}, ${`lead-${n}-1`}, ${id}, 1, 'session_started', ${NOW}, ${NOW})`
  await sql`
    INSERT INTO factory.session_story (session, issue_id, key, kind, from_at, to_at, text)
    VALUES (${`lead-${n}-1`}, ${id}, ${`s${n}`}, 'sentence', ${NOW}, ${NOW}, ${`Reading the code of ${n}. Then more.`})`
  await sql`
    INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    VALUES (${`decision_${n}`}, ${`dk${n}`}, ${id}, ${repo}, 1, ${`Question ${n}?`}, 'yes', 'x',
      '[{"label":"yes","reversible":false,"cost":"c"},{"label":"no","reversible":true,"cost":"c"}]', '{"default":"no"}', ${NOW})`
  await sql`
    INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
    VALUES (${`errand_${n}`}, ${`ek${n}`}, ${id}, 1, ${`Errand ${n}`}, ${NOW}, ${NOW})`
}

beforeAll(async () => {
  db = await startMigratedCluster()
  const { sql } = db
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('chat', '/src/chat', 'defaults', '{}')`
  await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('argo', '/src/argo', 'file', '{}')`
  for (let n = 1; n <= 11; n++) await issue(n, 'argo')
  await issue(12, 'chat')
  await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES ('issue_2', 'issue_1', 'after', ${NOW})`
  const read = createReader({
    sql: counting(sql),
    clock: fixedClock(NOW),
    deriveSession,
    doorLines: async () => [],
    loops: () => [],
    blockedStreak: 3,
    mainCheckouts: () => [],
    macbookProbe: true,
    maxRunTries: 2,
    streamPollMs: 20,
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

const json = async (path: string, token: string = OWNER) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }),
  )
  // oxlint-disable-next-line typescript/no-explicit-any -- the test reads fields of answers the contract schemas already guarantee
  return { status: response.status, body: (await response.json()) as any }
}

const queriesOf = async (path: string): Promise<number> => {
  queries = 0
  expect((await json(path)).status).toBe(200)
  return queries
}

describe('GET /v1/issue-set', () => {
  test('ten ids run as many queries as one id', async () => {
    const one = await queriesOf('/v1/issue-set?ids=2')
    const ten = await queriesOf('/v1/issue-set?ids=2,3,4,5,6,7,8,9,10,11')
    expect(one).toBeGreaterThan(0)
    expect(ten).toBe(one)
  })

  test('an entry is the single read answer, in the order asked, with the running lead sentence', async () => {
    const { body } = await json('/v1/issue-set?ids=issue_2,12,1,99')
    expect(body.issues.map((e: { id: string }) => e.id)).toEqual(['issue_2', 'issue_12', 'issue_1', 'issue_99'])
    for (const entry of body.issues.slice(0, 3)) {
      expect(entry.issue).toEqual((await json(`/v1/issues/${entry.id}`)).body)
    }
    expect(body.issues[0].said).toEqual({ words: 'Reading the code of 2.', at: NOW })
    expect(body.issues[1].said.words).toBe('Reading the code of 12.')
    expect(body.issues[3]).toEqual({ id: 'issue_99', issue: null, said: null })
  })

  test('the read token gets the redacted entry and no words of a work repo', async () => {
    const { body } = await json('/v1/issue-set?ids=12,1', READER)
    expect(body.issues[0].issue).toEqual((await json('/v1/issues/12', READER)).body)
    expect(body.issues[0].issue.lead).toBe('lead-12-1')
    expect(body.issues[0].said).toBeNull()
    expect(body.issues[1].issue).toEqual((await json('/v1/issues/1', READER)).body)
    expect(body.issues[1].said.words).toBe('Reading the code of 1.')
    expect(JSON.stringify(body.issues[0])).not.toContain('Question 12')
  })

  test('no id, a plan row key and 31 ids are refused', async () => {
    expect((await json('/v1/issue-set?ids=')).status).toBe(422)
    expect((await json('/v1/issue-set?ids=ren-abc')).status).toBe(422)
    const many = Array.from({ length: 31 }, (_, i) => i + 1).join(',')
    expect((await json(`/v1/issue-set?ids=${many}`)).status).toBe(422)
  })
})
