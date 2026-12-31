import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { MachinesModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { createApp } from '../../src/api/app.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { readMachines, redactMachines, type StepHostReading } from '../../src/read/machines.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)
const GIB = 1024 ** 3

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
})
afterAll(() => db.stop())
beforeEach(async () => {
  await sql`DELETE FROM factory.host_samples`
  await sql`DELETE FROM factory.capacity_slots`
  await sql`DELETE FROM factory.remote_samples`
})

const sample = (level: number) => sql`
  INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, pressure_level, cpu_user_pct, cpu_sys_pct)
  VALUES (${ago(1)}, 4, ${32 * GIB}, ${24 * GIB}, ${8 * GIB}, ${level}, 30, 12.5)`

const slot = (id: string, name: string, host: string | null, held: number | null) => sql`
  INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, host)
  VALUES (${id}, ${name}, ${ago(2)}, ${NOW}, ${held}, ${held === null ? null : ago(-1)}, ${held === null ? null : ago(2)}, ${host})`

const answer = (at: Date, over: Partial<RemoteProbeAnswer['reading']> = {}): RemoteProbeAnswer => ({
  reading: {
    at,
    cores: 8,
    load1: 2,
    ramMib: 16_000,
    availableMib: 12_000,
    diskSizeBytes: 100,
    diskUsedBytes: 10,
    memoryPressure: 0,
    ioPressure: 0,
    cpuBusyPct: 18,
    swapUsedMib: 160,
    ...over,
  },
  copies: [],
  steps: [],
})

const read = (hosts: readonly StepHostReading[] = [], load = 4) =>
  readMachines(sql, { now: NOW, mini: { load, loadCeiling: 12, slots: 3 }, hosts })

const host = (over: Partial<StepHostReading>): StepHostReading => ({
  name: 'vps',
  kind: 'server',
  answer: answer(ago(0)),
  memoryPressureLine: 5,
  leads: null,
  link: null,
  ...over,
})

test('the mini comes first and carries CPU and memory together', async () => {
  await sample(1)
  await slot('a', 'app unit', null, 1)
  await slot('b', 'app e2e', null, null)
  const model = MachinesModel.parse(await read([host({})]))
  expect(model.machines.map((m) => m.name)).toEqual(['mini', 'vps'])
  expect(model.machines[0]).toMatchObject({
    role: 'factory',
    state: 'available',
    reason: null,
    usage: { cpuBusyPct: 42.5, memoryUsedPct: 75, memoryPressure: 'normal' },
    load: 4,
    loadCeiling: 12,
    swapUsedPct: 25,
    steps: { running: ['app unit'], waiting: ['app e2e'], slots: 3 },
    lastContactAt: NOW.toISOString(),
  })
  expect(model.machines[1]).toMatchObject({
    role: 'step-host',
    state: 'available',
    usage: { cpuBusyPct: 18, memoryUsedPct: 25, memoryPressure: 'normal' },
    load: 2,
    loadCeiling: 16,
    swapUsedPct: 1,
    steps: { running: [], waiting: [], slots: null },
  })
})

test('the slots of the mini are the stored aim, as the grant caps them', async () => {
  await sql`INSERT INTO factory.slot_aim (id, target, changed_at) VALUES (1, 5, ${NOW})`
  expect((await read()).machines[0]?.steps.slots).toBe(5)
  await sql`DELETE FROM factory.slot_aim`
  expect((await read()).machines[0]?.steps.slots).toBe(3)
})

test('load over its ceiling or a pressure warning is constrained, with the reason', async () => {
  await sample(1)
  const loaded = (await read([], 13)).machines[0]
  expect(loaded).toMatchObject({ state: 'constrained', reason: 'load 13 is over its ceiling of 12' })
  await sql`DELETE FROM factory.host_samples`
  await sample(2)
  const model = await read([
    host({ answer: answer(ago(0), { load1: 17 }) }),
    host({ name: 'other', answer: answer(ago(0), { memoryPressure: 6 }) }),
  ])
  expect(model.machines.map((m) => [m.state, m.reason])).toEqual([
    ['constrained', 'memory pressure is warning'],
    ['constrained', 'load 17 is over its ceiling of 16'],
    ['constrained', 'memory pressure is warning'],
  ])
})

test("the MacBook shows its Mac's load against its own ceiling, and says so when it was not read", async () => {
  const seen = answer(ago(0))
  const macbook = (mac: { cores: number; load1: number; cpuBusyPct: number } | null) =>
    host({ name: 'laptop', kind: 'runner-mode', answer: { ...seen, reading: { ...seen.reading, mac } } })
  const [busy, unread] = [{ cores: 12, load1: 40, cpuBusyPct: 67.5 }, null]
  expect((await read([macbook(busy)])).machines[1]).toMatchObject({
    state: 'constrained',
    reason: 'load 40 is over its ceiling of 24',
    usage: { cpuBusyPct: 67.5 },
    load: 40,
    loadCeiling: 24,
  })
  expect((await read([macbook(unread)])).machines[1]).toMatchObject({
    state: 'available',
    reason: "the Mac's own load and busy share could not be read",
    usage: { cpuBusyPct: null, memoryUsedPct: 25 },
    load: null,
    loadCeiling: null,
  })
})

test('a step host with a step running and no idle core is constrained, however far under its load ceiling', async () => {
  await slot('a', 'app unit', 'vps', 1)
  const at = async (cpuBusyMeanPct: number) =>
    (await read([host({ answer: answer(ago(0), { load1: 10, cpuBusyMeanPct }) })])).machines[1]
  expect(await at(95)).toMatchObject({ state: 'constrained', reason: 'under 1 of its 8 cores is idle' })
  expect(await at(60)).toMatchObject({ state: 'available', reason: null })
  // a MacBook names the side that is full
  const onMac = async (cpuBusyMeanPct: number, macBusyPct: number) => {
    const seen = answer(ago(0), { cpuBusyMeanPct, mac: { cores: 12, load1: 4, cpuBusyPct: macBusyPct } })
    return (await read([host({ kind: 'runner-mode', answer: seen })])).machines[1]?.reason
  }
  expect(await onMac(95, 70)).toBe("under 1 of its steps VM's 8 cores is idle")
  expect(await onMac(60, 95)).toBe("under 1 of the Mac's 12 cores is idle")
})

test('a runner-mode host not seen for 10 minutes is off and names what waits for it', async () => {
  await slot('a', 'app native', 'macbook', null)
  const model = await read([host({ name: 'macbook', kind: 'runner-mode', answer: answer(ago(11)) })])
  expect(model.machines[1]).toMatchObject({
    role: 'runner-mode',
    state: 'off',
    reason: 'no answer for 11 min',
    usage: { cpuBusyPct: null, memoryUsedPct: null, memoryPressure: null },
    steps: { running: [], waiting: ['app native'] },
    lastContactAt: ago(11).toISOString(),
  })
  // the mini's line holds nothing of it
  expect(model.machines[0]?.steps.waiting).toEqual([])
})

test('a host that does not serve is off with its own words; one never asked keeps its stored last contact', async () => {
  await sql`INSERT INTO factory.remote_samples (host, at, steps_running) VALUES ('vps', ${ago(3)}, 0)`
  const model = await read([
    host({ answer: null }),
    host({
      name: 'macbook',
      kind: 'runner-mode',
      answer: { ...answer(ago(0)), offer: { serving: false, offered: 0, why: 'off (on battery)' } },
    }),
  ])
  expect(model.machines.slice(1)).toMatchObject([
    { state: 'off', reason: 'no probe has answered since the server started', lastContactAt: ago(3).toISOString() },
    { state: 'off', reason: 'not serving steps: off (on battery)', steps: { waiting: [], slots: 0 } },
  ])
})

test('the MacBook is in use, idle, away or off by its runner status; a server host has no such word', async () => {
  const mac = (offer: { serving: boolean; offered: number; why: string; reasons?: string[] }) =>
    host({ name: 'macbook', kind: 'runner-mode', answer: { ...answer(ago(0)), offer } })
  const word = async (offer: Parameters<typeof mac>[0]) => (await read([mac(offer)])).machines[1]?.presence
  expect(await word({ serving: true, offered: 1, why: 'offers 1, in-use' })).toBe('in_use')
  expect(await word({ serving: true, offered: 4, why: 'offers 4, idle' })).toBe('idle')
  expect(await word({ serving: false, offered: 0, why: 'off (away)', reasons: ['away'] })).toBe('away')
  expect(await word({ serving: false, offered: 0, why: 'off (battery)', reasons: ['battery'] })).toBe('off')
  expect((await read([host({})])).machines[1]?.presence).toBeNull()
})

test('anyone but the owner reads no work step by its name', async () => {
  await slot('a', 'app unit', null, 1)
  await slot('b', 'hidden unit', null, null)
  const redacted = redactMachines(await read(), [{ name: 'app' }] as never)
  expect(redacted.machines[0]?.steps).toMatchObject({ running: ['app unit'], waiting: ['a work step'] })
})

test('GET /v1/machines: the model parses, the read token reads no work step by name, unbound is 503', async () => {
  await slot('a', 'hidden unit', null, 1)
  const tokens = {
    owner: 'owner-token-0123456789',
    agent: 'agent-token-0123456789',
    machine: 'door-token-0123456789',
    read: 'read-token-0123456789',
  }
  const base = { tokens, health: { read: () => Promise.reject(new Error('unused')) }, log: () => {} }
  const app = createApp({ ...base, readModels: { sql, now: () => NOW } })
  const get = (target: typeof app, token: string) =>
    target.handle(new Request('http://localhost/v1/machines', { headers: { authorization: `Bearer ${token}` } }))
  const running = async (token: string) =>
    MachinesModel.parse(await (await get(app, token)).json()).machines[0]?.steps.running
  expect(await running(tokens.owner)).toEqual(['hidden unit'])
  expect(await running(tokens.read)).toEqual(['a work step'])
  expect((await get(createApp(base), tokens.owner)).status).toBe(503)
})
