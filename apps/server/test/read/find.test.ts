import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { inOrder } from '../../src/api/find.ts'
import { readFind } from '../../src/read/find.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const T = new Date('2026-12-07T12:00:00Z')
let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, branch, synced_at)
    VALUES ('poker', '/tmp/poker', 'file', '{}', 'master', ${T})`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, title, attempt, updated_at) VALUES
    ('issue_1', 'poker', 'working', 1, 'Faster votes in the room', 1, ${T})`
  await db.sql`INSERT INTO factory.issues (id, repo, state, version, title, updated_at, closed_at, outcome) VALUES
    ('issue_2', 'poker', 'closed', 1, 'A bottleneck page', ${T}, ${T}, 'done')`
  await db.sql`INSERT INTO factory.plans (id, project, plan, name, outcome, blob, commit, synced_at)
    VALUES ('poker/talk', 'poker', 'talk', 'Talk', 'Votes are heard', 'b', 'c', ${T})`
  await db.sql`INSERT INTO factory.artifacts (id, key, repo, kind, title, format, author, created_at)
    VALUES ('artifact_a1', 'k1', 'poker', 'report', 'Ledger', 'markdown', 'lead', ${T})`
  await db.sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv)
    VALUES ('artifact_a1', 1, 'Ledger', 'the votes are counted twice',
      setweight(to_tsvector('simple', 'Ledger'), 'A') || setweight(to_tsvector('simple', 'the votes are counted twice'), 'D'))`
})
afterAll(() => db.stop())

const find = (q: string) => readFind(db.sql, q, { productsFile: { products: [] } })
const of = async (q: string) => (await find(q)).map((hit) => [hit.kind, hit.ref, hit.where])

test('a word still being typed finds changes, plans, documents and agents at work', async () => {
  expect(await of('vot')).toEqual([
    ['change', '1', 'title'],
    ['plan', 'poker/talk', 'text'],
    ['document', 'artifact_a1', 'text'],
    ['agent', 'lead-1-1', 'title'],
  ])
})

test('a hit names where the words stand, with the text around them', async () => {
  const [hit] = (await find('counted')).filter((one) => one.kind === 'document')
  expect(hit).toMatchObject({ passage: 'the votes are counted twice', state: 'report' })
})

test('a change says its state in the words of the screens, a number or an artifact id names one thing', async () => {
  expect(await find('bottleneck')).toMatchObject([{ kind: 'change', ref: '2', state: 'shipped' }])
  expect(await of('#2')).toEqual([['change', '2', 'title']])
  expect(await of('issue_2')).toEqual([['change', '2', 'title']])
  expect(await of('artifact_a1')).toEqual([['document', 'artifact_a1', 'title']])
})

test('a product is found by its name, with what is open in it', async () => {
  expect(await find('pok')).toMatchObject([{ kind: 'product', ref: 'poker', state: '1 open' }])
  expect(await find('')).toEqual([])
})

test('the kind that holds the very thing named comes first', async () => {
  expect(inOrder(await find('talk'), 'talk')[0]?.kind).toBe('plan')
})
