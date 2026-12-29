import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { ProductPlacesModel } from '@software-factory/contract'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { setPlaces } from '../../src/app/queue-places.ts'
import { readProductPlaces } from '../../src/read/product-places.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/** Every product's places over the real stores: who takes them, who set them and how long they held work back. */
const NOW = new Date('2026-12-25T10:30:00.000Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  for (const name of ['app', 'idle'])
    world.source.add(name, {
      project: { state: 'text' as const, sha: `sha-${name}`, value: { apiVersion: 'factory/v2', name, leads: 3 } },
    })
  value(await syncProjects(world.deps, { fetch: false }))
})

const issue = async (id: string, repo: string, state: string, lent?: boolean): Promise<void> => {
  await world.db.sql`
    INSERT INTO factory.issues (id, repo, state, wait_reason, version)
    VALUES (${id}, ${repo}, ${state}, ${state === 'waiting' ? 'blocked' : null}, 1)`
  if (lent !== undefined)
    await world.db.sql`
      INSERT INTO factory.capacity_claims (issue_id, repo, urgent, account, taken_at, lent)
      VALUES (${id}, ${repo}, false, null, ${ago(5)}, ${lent})`
}

const read = async () => ProductPlacesModel.parse(await readProductPlaces(world.db.sql, NOW, '/nowhere'))

test('nothing at work and nothing set lists no product', async () => {
  expect(await read()).toMatchObject({ inUse: 0, products: [] })
})

test('in use are the agents at work; a stopped one keeps its place and a watched one holds none', async () => {
  await issue('issue_1', 'app', 'working', false)
  await issue('issue_2', 'app', 'working', true)
  await issue('issue_3', 'app', 'waiting', false)
  await issue('issue_4', 'app', 'watching', false)
  await issue('issue_5', 'somewhere-else', 'working', false)
  const model = await read()
  expect(model.inUse).toBe(3)
  expect(model.products.map((product) => [product.product === null, product.inUse])).toEqual([
    [false, 2],
    [true, 1],
  ])
  expect(model.products[0]?.repos).toMatchObject([
    { repo: 'app', places: 3, inUse: 2, lent: 1, stopped: 1, by: 'your project file', until: null },
  ])
  expect(model.products[1]).toMatchObject({ places: null, repos: [] })
})

test('the row without names says how long its repos were held back', async () => {
  for (const minutes of [10, 5])
    await world.db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${ago(minutes)}, 'claim', 'somewhere-else', 1, 1)`
  expect((await read()).products).toMatchObject([{ product: null, inUse: 0, heldHours: 0.2, repos: [] }])
})

test('a set figure says who and until when, and the hours are the looks that found a wait for a place', async () => {
  const until = new Date(NOW.getTime() + 3_600_000).toISOString()
  value(await setPlaces(world.deps, { project: 'idle', places: 1, until, why: null, by: 'orchestrator' }))
  for (const [minutes, project, kind] of [
    [30, 'app', 'claim'],
    [25, 'app', 'lane'],
    [20, 'app', 'memory'],
    [15, '', 'total'],
  ] as const)
    await world.db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${ago(minutes)}, ${kind}, ${project}, 1, 1)`
  const rows = (await read()).products.flatMap((product) => product.repos)
  expect(rows.find((row) => row.repo === 'idle')).toMatchObject({
    places: 1,
    by: 'the orchestrator',
    until,
    heldHours: 0,
  })
  // two looks of five minutes each
  expect(rows.find((row) => row.repo === 'app')?.heldHours).toBe(0.2)
})
