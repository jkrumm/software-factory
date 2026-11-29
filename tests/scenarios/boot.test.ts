import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { Health } from '@software-factory/contract'
import { loadMigrations } from '../../apps/server/src/adapters/postgres/migrate.ts'
import { statePathOf, withState } from './fakes/hc-state.ts'
import { tick } from './flow.ts'
import { bearer, factory, type ServerProcess, startServer, startWorld, type World } from './harness.ts'
import { startLeadsWorld } from './leads/support.ts'
import { patient } from './patience.ts'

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

test('an effect claimed by a server that is killed is run by the next boot, which says it released the claim', async () => {
  const w = await startLeadsWorld()
  const state = statePathOf(join(w.world.bin, 'calls.jsonl'))
  const hang = (hangRun: boolean) =>
    withState(state, (hc) => {
      hc.hangRun = hangRun
    })
  let next: ServerProcess | null = null
  try {
    const issue = await w.admitted()
    await hang(true)
    // The pass never answers: its server is killed while the start is in its port call.
    const pass = fetch(`${w.server.url}/v1/loops/leads/run`, { method: 'POST', headers: bearer() }).catch(() => null)
    const asked = async () => (await w.world.calls()).some((call) => call.args[0] === 'terminal.run')
    const deadline = Date.now() + patient(20_000)
    while (!(await asked())) {
      if (Date.now() >= deadline) throw new Error(`no terminal.run:\n${w.server.output()}`)
      await Bun.sleep(50)
    }
    w.server.proc.kill('SIGKILL')
    await w.server.exited()
    await pass
    await hang(false)
    const claimed = () => w.world.db.sql`
      SELECT key FROM factory.issue_effects WHERE claimed_until > now() AND done_at IS NULL`
    expect(await claimed()).toHaveLength(1)

    next = await startServer(w.world, { env: { FACTORY_REPO_ROOTS: w.root, FACTORY_GRACE_MS: '0' } })
    expect(await claimed()).toHaveLength(0)
    const first = await tick({ world: w.world, server: next })
    expect(first.outbox).toEqual({ ran: 1, failed: 0 })
    expect(w.terminals()).toHaveLength(1)
    const [effect] = await w.world.db
      .sql`SELECT done_at FROM factory.issue_effects WHERE key = ${`start_lead:${issue}:1`}`
    expect(effect?.done_at).not.toBeNull()
    expect(await next.stop()).toBe(0)
    expect(next.output()).toContain(
      'boot: released the claims of an earlier process: effects 1, watches 0, steps 0, pages 0',
    )
  } finally {
    await hang(false)
    await next?.stop()
    await w.stop()
  }
}, 120_000)
