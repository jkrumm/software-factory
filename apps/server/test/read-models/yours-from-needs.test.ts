import { afterAll, beforeAll, expect, test } from 'bun:test'
import { NeedsModel, YoursModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { createApp } from '../../src/api/app.ts'
import { noteStreamed } from '../../src/kernel/fresh-for.ts'
import { storedReadings } from '../../src/kernel/stored-readings.ts'
import { readNeeds } from '../../src/read/needs.ts'
import { readYours } from '../../src/read/yours.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `needs` and `yours` answer from one reading of what waits on him. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-25T12:00:00Z')
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000)
let db: TestCluster
let sql: SQL

async function issue(id: string, state: string, wait: Record<string, unknown> | null) {
  const reason = typeof wait?.reason === 'string' ? wait.reason : null
  await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, version) VALUES (${id}, 'app', ${state}, ${reason}, 1)`
  await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, wait)
    VALUES (${`event_${id}`}, ${id}, ${`key_${id}`}, 'filed',
      ${JSON.stringify({ repo: 'app', title: `Work of ${id}`, kind: 'feature', origin: 'you' })}::text::jsonb,
      'owner', ${at(-600)}, 'applied', 1, ${state}, ${wait === null ? null : JSON.stringify(wait)}::text::jsonb)`
}

const errand = (
  id: string,
  summary: string,
) => sql`INSERT INTO factory.errands (id, key, summary, raised_at, reached_owner_at, source)
  VALUES (${id}, ${`key_${id}`}, ${summary}, ${at(-60)}, ${at(-60)}, 'ask-human')`

beforeAll(async () => {
  db = await startMigratedCluster()
  sql = db.sql
  await issue('issue_1', 'working', null)
  await issue('issue_2', 'queued', null)
  await issue('issue_3', 'waiting', {
    reason: 'review',
    holds: { type: 'artifact', id: 'artifact_1', summary: 'A concept for caching' },
    since: 1,
    told: 1,
  })
  await sql`INSERT INTO factory.artifacts (id, key, kind, format, author, repo, title, created_at)
    VALUES ('artifact_1', 'key_a1', 'concept', 'markdown', 'lead', 'app', 'Caching', ${at(-60)})`
  await sql`INSERT INTO factory.decisions
    (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
    VALUES ('decision_1', 'key_decision_1', 'issue_1', 'app', 1, 'Which logger?', 'Use pino', 'checked', '[]'::jsonb,
      '{"consequence":"x","default":"pino","waitMinutes":2880}'::jsonb, ${at(-30)})`
  await sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, default_answer, due, source, created_at)
    VALUES ('issue_2', 'owner', 'Give the arena verdict', 'keep it', ${at(6000)}, 'plan', ${at(-300)})`
  await errand('errand_1', 'Rotate the key')
  await errand('errand_2', 'Change the battery')
  await sql`INSERT INTO factory.matters_later (matter_id, until, by, at) VALUES ('errand_2', ${at(60)}, 'owner', ${at(-1)})`
})
afterAll(() => db.stop())

/** `reads()`: how often the shared reading was made, which asks for the queue once */
function newApp(options: { stored?: boolean } = {}) {
  let reads = 0
  const saved = new Map<string, string>()
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: {
      sql,
      now: () => NOW,
      queueReasons: async () => {
        reads += 1
        return new Map()
      },
      ...(options.stored
        ? {
            readings: storedReadings({
              store: {
                load: async (name) => saved.get(name) ?? null,
                save: async (name, text) => void saved.set(name, text),
              },
            }),
          }
        : {}),
    },
  })
  const ask = async (path: string, as: { token?: string; poll?: boolean } = {}): Promise<unknown> => {
    const headers: Record<string, string> = { authorization: `Bearer ${as.token ?? TOKENS.owner}` }
    if (as.poll !== false) headers['x-factory-poll'] = '1'
    const response = await app.handle(new Request(`http://localhost${path}`, { headers }))
    expect(response.status).toBe(200)
    return response.json()
  }
  return { ask, reads: () => reads }
}

test('yours from the shared reading is yours from a reading of its own', async () => {
  const yours = YoursModel.parse(await newApp().ask('/v1/yours'))
  expect(yours.matters.flatMap((matter) => matter.ids).toSorted()).toEqual(
    expect.arrayContaining(['artifact_1', 'decision_1', 'errand_1']),
  )
  expect(yours.matters.map((matter) => matter.kind)).toContain('gate')
  expect(yours.later.map((matter) => matter.id)).toEqual(['errand_2'])
  expect(yours).toEqual(YoursModel.parse(await readYours(sql, await readNeeds(sql, NOW), undefined)))
})

test('asked together as polls, needs and yours read once; a changed Errand makes both read anew, once', async () => {
  const app = newApp()
  const both = () => Promise.all([app.ask('/v1/needs'), app.ask('/v1/yours')])
  await both()
  expect(app.reads()).toBe(1)
  await both()
  expect(app.reads()).toBe(1)
  noteStreamed({ cursor: 'yours-from-needs.1', kind: 'errand', subject: 'raised', at: new Date().toISOString() })
  await both()
  expect(app.reads()).toBe(2)
})

test('two asks without the poll header, one after the other, read twice', async () => {
  const app = newApp()
  await app.ask('/v1/needs', { poll: false })
  await app.ask('/v1/yours', { poll: false })
  expect(app.reads()).toBe(2)
})

test("the read token's needs is redacted while the owner's, asked in the same moment, is not", async () => {
  const app = newApp()
  const [owner, read] = await Promise.all([app.ask('/v1/needs'), app.ask('/v1/needs', { token: TOKENS.read })])
  expect(app.reads()).toBe(1)
  expect(JSON.stringify(NeedsModel.parse(owner))).toContain('Rotate the key')
  expect(JSON.stringify(NeedsModel.parse(read))).not.toContain('Rotate the key')
})

test('a thing just written is on both stored lists at the next poll, also when no stream told of it', async () => {
  const app = newApp({ stored: true })
  await app.ask('/v1/needs')
  await app.ask('/v1/yours')
  await errand('errand_3', 'Plug in the disk')
  expect(JSON.stringify(await app.ask('/v1/needs'))).toContain('Plug in the disk')
  expect(JSON.stringify(await app.ask('/v1/yours'))).toContain('Plug in the disk')
})
