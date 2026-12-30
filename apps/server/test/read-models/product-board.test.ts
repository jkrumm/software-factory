import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProductModel, ProductsModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { productPageRoutes } from '../../src/api/read-product-page.ts'
import { productNamed } from '../../src/read/roadmap.ts'
import { shipped } from '../support/live-ships.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let dir: string
let app: ReturnType<typeof productPageRoutes>
const NOW = new Date('2026-12-20T12:00:00Z')
const FILE = {
  products: [
    { key: 'pair', name: 'The Pair', repos: ['app', 'lib', 'work-app'] },
    { key: 'ghost', name: 'Ghost', repos: ['nowhere'] },
    { name: 'Job', repos: ['work-app-2'] },
    { key: 'also', name: 'Also The Lib', repos: ['lib'] },
  ],
}

beforeAll(async () => {
  db = await startMigratedCluster()
  for (const name of ['app', 'lib', 'lone', 'work-app', 'work-app-2']) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, ${name.startsWith('work') ? 'defaults' : 'file'}, '{}'::jsonb)`
  }
  await shipped(db.sql, 'issue_1', 'app', new Date(NOW.getTime() - 3_600_000), { sha: 'a1' })
  await shipped(db.sql, 'issue_2', 'work-app-2', NOW, { sha: 'b2' })
  await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', closed_at = ${new Date(NOW.getTime() - 3_600_000)}`
  dir = await mkdtemp(join(tmpdir(), 'products-'))
  const productsFile = join(dir, 'products.json')
  await writeFile(productsFile, JSON.stringify(FILE))
  app = productPageRoutes({ sql: db.sql, productsFile, now: () => NOW, queueReasons: async () => new Map() }, undefined)
})

afterAll(async () => {
  await db?.stop()
  await rm(dir, { recursive: true, force: true })
})

const get = async (path: string) => {
  const response = await app.handle(new Request(`http://factory${path}`))
  return { status: response.status, body: await response.json() }
}

test('every product answers by its key with one head; a product of work repos alone is in none', async () => {
  const { status, body } = await get('/v1/products')
  expect(status).toBe(200)
  const { products } = ProductsModel.parse(body)
  const keys = products.map((one) => one.key)
  expect(keys).toEqual(expect.arrayContaining(['pair', 'ghost', 'lone']))
  expect(keys).not.toContain('job')
  const pair = products.find((one) => one.key === 'pair')
  expect(pair).toMatchObject({ name: 'The Pair', repos: ['app', 'lib'], counts: { shippedWeek: 1 } })
  for (const key of keys) {
    const page = await get(`/v1/products/${key}`)
    expect(page.status).toBe(200)
    expect(ProductModel.parse(page.body).key).toBe(key)
  }
  const page = ProductModel.parse((await get('/v1/products/pair')).body)
  expect(page.parts.map((part) => part.repo)).toEqual(['app', 'lib'])
  expect(page.lastShippedAt).not.toBeNull()
  expect(JSON.stringify(body)).not.toContain('work-app')
})

test('a head says when the last agent of its repos stopped working', async () => {
  const at = new Date(NOW.getTime() - 7_200_000)
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_20', 'lib', 'watching', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
    VALUES ('issue_20_1', 'issue_20', 'issue_20_1', 'shipped', '{}'::jsonb, 'owner', ${at}, 'applied', 1, 'working', 'watching')`
  const { products } = ProductsModel.parse((await get('/v1/products')).body)
  const endedAt = (key: string) => products.find((one) => one.key === key)?.lastAgentEndedAt
  expect(endedAt('pair')).toBe(at.toISOString())
  expect(endedAt('ghost')).toBeNull()
})

test('what came out leaves a dependency update out while anything else came out', async () => {
  const came = async (issue: string, title: string) => {
    const at = new Date(NOW.getTime() - 1_800_000)
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, title, version, closed_at)
      VALUES (${issue}, 'lone', 'closed', 'done', ${title}, 2, ${at})`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`${issue}_1`}, ${issue}, ${`${issue}_1`}, 'filed', ${{ repo: 'lone', title }}, 'owner', ${at}, 'applied', 1, 'working')`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`${issue}_2`}, ${issue}, ${`${issue}_2`}, 'shipped', ${{ seenBy: 'him' }}, 'owner', ${at}, 'applied', 2, 'watching')`
  }
  const titles = async () => ProductModel.parse((await get('/v1/products/lone')).body).cameOut.map((line) => line.title)
  await came('issue_31', 'Bump basalt-ui to 9.9.9')
  expect(await titles()).toEqual(['Bump basalt-ui to 9.9.9'])
  await came('issue_32', 'Mail can be snoozed')
  expect(await titles()).toEqual(['Mail can be snoozed'])
})

test('a product filter takes the key of the file, or of a repo no product lists', async () => {
  const listed = async () => [{ name: 'my_tool' }, { name: 'app' }]
  const file = join(dir, 'products.json')
  expect(await productNamed(file, 'pair', listed)).toBe('The Pair')
  expect(await productNamed(file, 'my-tool', listed)).toBe('my_tool')
  expect(await productNamed(file, 'The Pair', listed)).toBe('The Pair')
  expect(await productNamed(file, 'nothing', listed)).toBe('nothing')
})

test('a key, a name and a project name give the same answer, whatever their case', async () => {
  const byKey = await get('/v1/products/pair')
  for (const word of ['PAIR', 'the%20pair', 'app', 'APP']) expect(await get(`/v1/products/${word}`)).toEqual(byKey)
})

test('a project of two products answers the first of the products file, not the first by name', async () => {
  expect(ProductModel.parse((await get('/v1/products/lib')).body).key).toBe('pair')
})

test("a product's name stands before another product's project of that name", async () => {
  const productsFile = join(dir, 'namesake.json')
  const products = [
    { key: 'pond', name: 'Pond', repos: ['app'] },
    { key: 'other', name: 'App', repos: ['lib'] },
  ]
  await writeFile(productsFile, JSON.stringify({ products }))
  const namesake = productPageRoutes(
    { sql: db.sql, productsFile, now: () => NOW, queueReasons: async () => new Map() },
    undefined,
  )
  const response = await namesake.handle(new Request('http://factory/v1/products/app'))
  expect(ProductModel.parse(await response.json()).key).toBe('other')
})

test("an unknown word is a 404 with the nearest keys, and says a project's name works", async () => {
  const { status, body } = await get('/v1/products/pairs')
  expect(status).toBe(404)
  expect(body).toMatchObject({ code: 'unknown_product', error: expect.stringContaining("a project's name works") })
  expect((body as { details: { nearest: string[] } }).details.nearest[0]).toBe('pair')
  expect((await get('/v1/products/work-app-2')).status).toBe(404)
})

test('a pin of a product is one row of his, and unpin takes it back', async () => {
  const post = async (path: string) =>
    (await app.handle(new Request(`http://factory${path}`, { method: 'POST' }))).status
  const pinned = async () => ProductModel.parse((await get('/v1/products/pair')).body).pinned
  expect(await pinned()).toBe(false)
  expect(await post('/v1/products/pair/pin')).toBe(200)
  expect(await post('/v1/products/pair/pin')).toBe(200)
  expect(await pinned()).toBe(true)
  expect(await post('/v1/products/pair/unpin')).toBe(200)
  expect(await pinned()).toBe(false)
  expect(await post('/v1/products/pairs/pin')).toBe(404)
})
