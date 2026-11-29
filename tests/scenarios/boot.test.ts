import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Health } from '@software-factory/contract'
import { loadMigrations } from '../../apps/server/src/adapters/postgres/migrate.ts'
import { factory, type ServerProcess, startServer, startWorld, type World } from './harness.ts'

let world: World
let server: ServerProcess

beforeAll(async () => {
  world = await startWorld()
  server = await startServer(world)
})

afterAll(async () => {
  await server.stop()
  await world.stop()
})

test('the server boots on Postgres and /health answers through the contract', async () => {
  const response = await fetch(`${server.url}/health`)
  expect(response.status).toBe(200)
  expect(Health.parse(await response.json())).toEqual({
    status: 'ok',
    version: 'scenario',
    reason: null,
    heartbeat: expect.objectContaining({ ok: true, reason: null, tickAt: null, queueMovedAt: null }),
    lines: [],
    loops: expect.any(Array),
  })
  const [row] = await world.db.sql`SELECT array_agg(name ORDER BY name) AS names FROM factory.schema_migrations`
  // every migration of the release, applied: a package adding one does not touch this line
  expect(row?.names).toEqual((await loadMigrations()).map((migration) => migration.name))
})

test('factory health get reads it with the generated CLI', async () => {
  const result = await factory(world, ['health', 'get'], { FACTORY_URL: server.url })
  expect(result.code).toBe(0)
  expect(Health.parse(JSON.parse(result.out)).status).toBe('ok')
  expect(result.err).toBe('')
})

test('factory version and factory role get lead keep their contract', async () => {
  expect(await factory(world, ['version'])).toEqual({ code: 0, out: '{"version":"0.0.0"}\n', err: '' })
  expect(await factory(world, ['version', '--format', 'plain'])).toEqual({ code: 0, out: '0.0.0\n', err: '' })
  const lead = await factory(world, ['role', 'get', 'lead', '--format', 'json'])
  expect(lead.code).toBe(0)
  expect(lead.err).toBe('')
  expect(lead.out).toMatch(/^\{"role":"lead","tier":"(haiku|sonnet|opus)","effort":"(low|medium|high|xhigh|max)"\}\n$/)
  expect((await factory(world, ['role', 'get', 'nobody'])).code).toBe(4)
})

test('a second server on the same database waits for the process lock, then exits 1', async () => {
  const started = Date.now()
  const second = await startServer(world, { env: { FACTORY_LOCK_WAIT_MS: '1500' }, ready: false })
  expect(await second.exited()).toBe(1)
  expect(Date.now() - started).toBeGreaterThanOrEqual(1500)
  expect(second.output()).toContain('another server holds the process lock')
  expect((await fetch(`${server.url}/health`)).status).toBe(200)
})

test('a stopped server lets go of the lock: the next copy boots', async () => {
  expect(await server.stop()).toBe(0)
  server = await startServer(world, { env: { FACTORY_LOCK_WAIT_MS: '5000' } })
  expect((await fetch(`${server.url}/health`)).status).toBe(200)
})

test('a server boots on a schema one migration ahead of it, says so, and /health answers', async () => {
  expect(await server.stop()).toBe(0)
  await world.db.sql`INSERT INTO factory.schema_migrations (name, checksum) VALUES ('9999_ahead.sql', 'x')`
  server = await startServer(world, { env: { FACTORY_LOCK_WAIT_MS: '5000' } })
  expect((await fetch(`${server.url}/health`)).status).toBe(200)
  // the process's whole output is there only once it has ended
  expect(await server.stop()).toBe(0)
  expect(server.output()).toContain('the schema is ahead of this release by 9999_ahead.sql')
  await world.db.sql`DELETE FROM factory.schema_migrations WHERE name = '9999_ahead.sql'`
  server = await startServer(world, { env: { FACTORY_LOCK_WAIT_MS: '5000' } })
})

test('booting called neither hc nor agw', async () => {
  expect(await world.calls()).toEqual([])
})
