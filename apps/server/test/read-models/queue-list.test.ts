import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { NowModel, OTHER_WORK, QueueListModel } from '@software-factory/contract'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../../src/api/app.ts'
import { queueReasonMap } from '../../src/api/read-models.ts'
import { admissionPass, queueView } from '../../src/app/capacity-admit.ts'
import { setQueueState } from '../../src/app/capacity-queue.ts'
import { addAfter } from '../../src/app/planning-chain.ts'
import { queueLooks } from '../../src/app/queue-look.ts'
import { queueNext } from '../../src/app/queue-next.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { nowReader } from '../../src/read/now.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const TOKENS = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789', read: 'read-token-0123456789' }
const NOW = new Date('2026-11-22T09:00:00Z')

let world: World
let dir: string
let productsFile: string
let looks = queueLooks()

beforeAll(async () => {
  world = await startWorld()
  dir = await mkdtemp(join(tmpdir(), 'queue-list-'))
  productsFile = join(dir, 'products.json')
  await Bun.write(productsFile, JSON.stringify({ products: [{ name: 'Suite', repos: ['app', 'kit'] }] }))
})
afterAll(async () => {
  await world.stop()
  await rm(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  looks = queueLooks()
  world.deps.looks = looks
  const project = (name: string, extra: object = {}) =>
    world.source.add(name, {
      project: {
        state: 'text' as const,
        sha: `sha-${name}`,
        value: { apiVersion: 'factory/v2', name, leads: 1, ...extra },
      },
    })
  project('app')
  project('kit')
  project('secret', { work: true })
  value(await syncProjects(world.deps, { fetch: false }))
})

const app = () =>
  createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    readModels: { sql: world.db.sql, productsFile, now: () => world.clock.now(), lastLook: looks.get },
  })

async function list(token: keyof typeof TOKENS = 'owner', query = ''): Promise<QueueListModel> {
  const response = await app().handle(
    new Request(`http://localhost/v1/queue${query}`, { headers: { authorization: `Bearer ${TOKENS[token]}` } }),
  )
  expect(response.status).toBe(200)
  return QueueListModel.parse(await response.json())
}

/** No account has an open window: nothing is admitted, so the whole queue stays in the look. */
const look = async () => {
  world.accounts.rows = []
  value(await admissionPass(world.deps))
}

async function seed() {
  const first = await world.queued({ repo: 'app', title: 'the first change' })
  const second = await world.queued({ repo: 'app', title: 'the second change' })
  const waits = await world.queued({ repo: 'kit', title: 'after the second' })
  const later = await world.queued({ repo: 'kit', title: 'not before spring', notBefore: '2027-03-01T00:00:00Z' })
  const hidden = await world.queued({ repo: 'secret', title: 'the work title' })
  value(await addAfter(world.deps, { issue: waits, after: [second] }))
  return { first, second, waits, later, hidden }
}

test('before the first look nothing is known, and no empty list is made of it', async () => {
  await seed()
  expect(await list()).toMatchObject({ look: { state: 'unread', readAt: null }, counts: null, entries: null })
})

test('the entries stand in the order of `queue order`, a next one first, each with its reasons and what ends them', async () => {
  const ids = await seed()
  value(await queueNext(world.deps).add({ issue: ids.second, why: 'the owner waits', by: 'owner' }))
  await look()
  const model = await list()
  const order = value(await queueView(world.deps)).queue.map((entry) => entry.issue as string)
  expect(model.entries?.map((entry) => entry.issue)).toEqual(order)
  expect(model.entries?.[0]).toMatchObject({
    issue: ids.second,
    title: 'the second change',
    product: 'Suite',
    canStart: true,
    next: { why: 'the owner waits', auto: false },
  })
  expect(model.entries?.find((entry) => entry.issue === ids.waits)).toMatchObject({
    canStart: false,
    ends: { by: 'machine', words: 'starts once the other change is live' },
    waitsOn: { issue: ids.second, title: 'the second change' },
  })
  expect(model.entries?.find((entry) => entry.issue === ids.later)?.reasons[0]).toMatchObject({
    kind: 'date',
    opensAt: '2027-03-01T00:00:00.000Z',
  })
  expect(model.groups.map((group) => [group.kind, group.count])).toEqual([
    ['chain', 1],
    ['date', 1],
  ])
  expect(model.counts).toEqual({ queued: 5, canStart: 3, cannotYet: 2 })
})

test('the counts are those of `read now` over the same look', async () => {
  await seed()
  await look()
  const queue = looks.get()?.queue ?? []
  const now = NowModel.parse(
    await nowReader({ sql: world.db.sql, productsFile, queueReasons: async () => queueReasonMap(queue) })({
      now: world.clock.now(),
      window: '24h',
    }),
  )
  const { queued, canStart, cannotYet } = now.counts
  expect((await list()).counts).toEqual({ queued: queued ?? -1, canStart: canStart ?? -1, cannotYet: cannotYet ?? -1 })
})

test('filters narrow the entries and the groups, never the counts; a limit cuts in the look order', async () => {
  const ids = await seed()
  await look()
  const all = await list()
  expect(all.products).toEqual([OTHER_WORK, 'Suite'])
  const suite = await list('owner', '?product=Suite&reason=date')
  expect(suite.entries?.map((entry) => entry.issue)).toEqual([ids.later])
  expect(suite.matched).toBe(1)
  expect(suite.counts).toEqual(all.counts)
  const cut = await list('owner', '?limit=2')
  expect(cut.entries).toHaveLength(2)
  expect(cut.matched).toBe(5)
})

test('a work repo keeps its words from everyone but the owner, his delegate and the Console', async () => {
  const ids = await seed()
  await look()
  const owner = (await list()).entries?.find((entry) => entry.issue === ids.hidden)
  expect(owner?.title).toBe('the work title')
  const agent = (await list('agent')).entries?.find((entry) => entry.issue === ids.hidden)
  expect(agent).toMatchObject({ title: OTHER_WORK, product: OTHER_WORK, plan: null })
  expect(agent?.reasons.every((reason) => reason.message === '')).toBe(true)
})

test('a paused product says who paused it; a filed Issue joins the end; an old look says so', async () => {
  const ids = await seed()
  value(await setQueueState(world.deps, { project: 'app', state: 'drain', by: 'owner', paused: true }))
  await look()
  const paused = (await list()).entries?.find((entry) => entry.issue === ids.first)
  expect(paused).toMatchObject({ canStart: false, pause: { by: 'owner', since: NOW.toISOString() } })
  const late = await world.queued({ repo: 'kit', title: 'filed since' })
  world.clock.set(new Date(NOW.getTime() + 11 * 60_000))
  const model = await list()
  expect(model.entries?.at(-1)).toMatchObject({ issue: late, canStart: true, reasons: [] })
  expect(model.look.state).toBe('old')
})
