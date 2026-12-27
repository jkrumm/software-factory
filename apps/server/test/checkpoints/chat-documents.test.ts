import type { SQL } from 'bun'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresThreadStore } from '../../src/adapters/postgres/thread-store.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

let cluster: TestCluster
let sql: SQL

beforeAll(async () => {
  cluster = await startMigratedCluster()
  sql = cluster.sql
})
afterAll(async () => {
  await cluster.stop()
})
beforeEach(async () => {
  await resetMigrated(sql)
})

const NOW = new Date('2026-12-26T12:00:00Z')
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const id = (name: string) => `artifact_${name}` as ArtifactId
const OPEN = [{ name: 'app', repo: '/src/app' }]

const file = async (name: string, minutes: number, repo = 'app', plans: string[] = []) => {
  const store = postgresCheckpointStore(sql)
  await store.insertArtifact({
    id: id(name),
    key: `k-${name}` as Key,
    issueId: null,
    repo,
    kind: 'report',
    title: `Study ${name}`,
    format: 'markdown',
    author: 'lead',
    createdAt: minutesAgo(minutes),
  })
  if (plans.length > 0)
    await store.addArtifactPlans(
      id(name),
      plans.map((plan) => ({ plan, how: 'stated' as const })),
      minutesAgo(minutes),
    )
}

const chat = (name: string) =>
  postgresThreadStore(sql).open({ madeId: name, product: 'app', products: ['app'], at: minutesAgo(900), title: name })

const wrote = (thread: number, name: string, act = 'artifact.new') =>
  postgresThreadStore(sql).act(thread, {
    act,
    target: id(name),
    message: null,
    wrong: null,
    detail: {},
    at: minutesAgo(5),
  })

const hold = (thread: number, plan: string, until: Date | null = null) =>
  sql`INSERT INTO factory.thread_plans (thread, project, plan, since, until)
    VALUES (${thread}, 'app', ${plan}, ${minutesAgo(800)}, ${until})`

const documents = async (thread: number, open = OPEN) =>
  (await postgresCheckpointStore(sql).artifacts({ chat: { thread, open }, limit: 500 })).map((a) => a.id).toSorted()

test('a chat has the documents it wrote, those of its plans and those a message names', async () => {
  const mine = await chat('mine')
  const other = await chat('other')
  if (mine === null || other === null) throw new Error('no chat')
  await file('written', 100)
  await file('revised', 100)
  await file('planned', 100, 'app', ['app/see'])
  await file('linked', 100)
  await file('carded', 100)
  await file('theirs', 100, 'app', ['app/gone'])
  await file('retired', 100)
  await file('work', 100, 'secret-work')
  await wrote(mine, 'written')
  await wrote(mine, 'revised', 'artifact.revise')
  await wrote(mine, 'retired')
  await wrote(mine, 'work')
  await wrote(other, 'theirs')
  await hold(mine, 'see')
  await hold(other, 'gone')
  await postgresThreadStore(sql).add({
    id: 'm1',
    thread: mine,
    plan: null,
    author: 'owner',
    kind: 'message',
    to: null,
    text: `Read /artifacts/${id('linked')}, and then ${id('work')}.`,
    at: minutesAgo(1),
  })
  await postgresThreadStore(sql).add({
    id: 'thread:card:1',
    thread: mine,
    plan: null,
    author: 'thread',
    kind: 'news',
    to: null,
    text: 'Showed a document',
    card: id('carded'),
    at: minutesAgo(1),
  })
  await postgresCheckpointStore(sql).retireArtifact(id('retired'), minutesAgo(1))
  // newer ones elsewhere come first in the list's order and hide none: the chat is in the query before the limit
  for (let n = 0; n < 60; n++) await file(`elsewhere${n}`, 1)

  expect(await documents(mine)).toEqual([id('carded'), id('linked'), id('planned'), id('revised'), id('written')])
  expect(await documents(other)).toEqual([id('theirs')])
  const first = await postgresCheckpointStore(sql).artifacts({ chat: { thread: mine, open: OPEN }, limit: 4 })
  expect(first).toHaveLength(4)
  // no project known to be open: nothing is shown
  expect(await documents(mine, [])).toEqual([])
})

test('an ended chat keeps the documents of a plan it held, until another chat takes the plan', async () => {
  const first = await chat('first')
  const next = await chat('next')
  if (first === null || next === null) throw new Error('no chat')
  await file('planned', 100, 'app', ['app/see'])
  await hold(first, 'see', minutesAgo(60))
  expect(await documents(first)).toEqual([id('planned')])
  await hold(next, 'see')
  expect(await documents(first)).toEqual([])
  expect(await documents(next)).toEqual([id('planned')])
})
