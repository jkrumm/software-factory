import type { FindHit } from '@software-factory/contract'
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
    VALUES ('artifact_01a2-7b3c', 'k1', 'poker', 'report', 'Ledger', 'markdown', 'lead', ${T})`
  await db.sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv)
    VALUES ('artifact_01a2-7b3c', 1, 'Ledger', 'the votes are counted twice',
      setweight(to_tsvector('simple', 'Ledger'), 'A') || setweight(to_tsvector('simple', 'the votes are counted twice'), 'D'))`
  await db.sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
    VALUES ('artifact_01a2-7b3c', 1, 'rev:1', 'b', 's', 1, ${T})`
  await db.sql`INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, comment, author, at)
    VALUES ('note_1', 'note:1', 'artifact_01a2-7b3c', 1, 'counted twice', 'Too slow here', 'owner', ${T})`
})
afterAll(() => db.stop())

const find = (q: string) => readFind(db.sql, q, { productsFile: { products: [] } })
const of = async (q: string) => (await find(q)).map((hit) => [hit.kind, hit.ref, hit.where])

test('a word still being typed finds changes, plans, documents and agents at work', async () => {
  expect(await of('vot')).toEqual([
    ['change', '1', 'title'],
    ['plan', 'poker/talk', 'text'],
    ['document', 'artifact_01a2-7b3c', 'text'],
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
  expect(await of('artifact_01a2-7b3c')).toEqual([['document', 'artifact_01a2-7b3c', 'title']])
})

test('a product is found by its name, with what is open in it', async () => {
  expect(await find('pok')).toMatchObject([{ kind: 'product', ref: 'poker', state: '1 open' }])
  expect(await find('')).toEqual([])
})

test('a product is found by a former name that shares no word with its new one', async () => {
  const productsFile = { products: [{ key: 'cards', name: 'poker', formerNames: ['Treadmill'], repos: ['poker'] }] }
  expect(await readFind(db.sql, 'tread', { productsFile })).toMatchObject([
    { kind: 'product', ref: 'cards', title: 'poker' },
  ])
})

test('the kind that holds the very thing named comes first', async () => {
  expect(inOrder(await find('talk'), 'talk')[0]?.kind).toBe('plan')
})

test('a change named by its number comes before a chat stored under the same number', async () => {
  const chat: FindHit = {
    kind: 'chat',
    ref: '2',
    title: 'Zoo talk',
    state: 'ended',
    at: T.toISOString(),
    product: null,
    where: 'text',
    passage: 'Line 2',
    message: 1,
    quote: null,
  }
  expect(inOrder([chat, ...(await find('#2'))], '#2').map((hit) => hit.kind)).toEqual(['change', 'chat'])
})

test('his comment finds its document, with the words to open it at; a change set aside has no agent at work', async () => {
  expect(await find('slow')).toMatchObject([{ kind: 'document', where: 'comment', quote: 'counted twice' }])
  await db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'timer' WHERE id = 'issue_1'`
  expect((await find('faster')).map((hit) => hit.kind)).toEqual(['change'])
})
