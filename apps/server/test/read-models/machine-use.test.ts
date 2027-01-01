import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { MachineUseModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { machineUseReader, miniCause } from '../../src/read/machine-use.ts'
import { stayReason } from '../../src/kernel/step-hosts.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-11-07T12:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
})
afterAll(() => db.stop())
beforeEach(async () => {
  await sql`DELETE FROM factory.step_costs`
  await sql`DELETE FROM factory.step_placements`
  await sql`DELETE FROM factory.slot_shadow`
  await sql`DELETE FROM factory.step_host_samples`
  await sql`DELETE FROM factory.remote_samples`
})

/** A run that ended `endedAgo` minutes ago after `minutes` of running. */
const run = (
  name: string,
  host: string | null,
  endedAgo: number,
  minutes: number,
  cpu: number | null,
  exit: number | null = 0,
  stepMinutes: number | null = null,
) =>
  sql`INSERT INTO factory.step_costs (at, name, repo, cpu_seconds, duration_ms, wait_ms, exit_code, host, phases)
    VALUES (${ago(endedAgo)}, ${name}, 'app', ${cpu}, ${minutes * 60_000}, 0, ${exit}, ${host},
      ${stepMinutes === null ? null : JSON.stringify({ stepMs: stepMinutes * 60_000 })}::text::jsonb)`

const placed = (name: string, at: number, reason: string, why: string | null) =>
  sql`INSERT INTO factory.step_placements (at, name, host, reason, why) VALUES (${ago(at)}, ${name}, 'mini', ${reason}, ${why})`

/** One sample a minute for the minutes ago `(to, from]`. */
const hostMinutes = (host: string, from: number, to: number, offering: boolean, offered: number | null) =>
  sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, offered)
    SELECT ${host}, ${NOW}::timestamptz - make_interval(mins => m), true, ${offering}, ${offered}::integer
    FROM generate_series(${to}::integer, ${from - 1}::integer) m`

const miniMinutes = (slots: number) =>
  sql`INSERT INTO factory.slot_shadow (at, live_slots, aim_slots, holders, waiters, swap_growing, reason)
    SELECT ${NOW}::timestamptz - make_interval(mins => m), ${slots}, ${slots}, 0, 0, false, 'x'
    FROM generate_series(0, 1439) m`

async function seed() {
  await miniMinutes(2)
  await hostMinutes('vps', 1440, 0, true, null)
  // away for the first half of the day, offering four slots since
  await hostMinutes('mac', 1440, 720, false, 0)
  await hostMinutes('mac', 720, 0, true, 4)

  // mini: two overlapping runs of one hour each, then a quick one and one with no CPU figure
  await placed('app unit', 161, 'free', 'the mini had a slot free and no host would finish it sooner')
  await run('app unit', null, 100, 60, 3600)
  await placed('app e2e', 150, 'stays', 'the step "e2e" needs secrets, which only the mini has')
  await run('app e2e', null, 90, 60, 7200, 1)
  await placed('bun quick', 80, 'stays', 'a quick run takes the quick lane, which is the mini only')
  await run('bun quick', null, 80, 1, 360)
  // killed, with no exit code: a run, neither red nor a baseline; and a newer off-mini grant of a mini step's name
  await run('app lint', null, 70, 2, null, null)
  await sql`INSERT INTO factory.step_placements (at, name, host, reason) VALUES (${ago(160)}, 'app unit', 'vps', 'vps')`
  // vps: one run, a minute slower than the mini's green median of the same step
  await run('app unit', 'vps', 200, 61, 3600)
  // mac: two hours of one slot, inside its offering half
  await run('app unit', 'mac', 300, 120, 1800)
  // outside the window
  await run('app unit', null, 2000, 60, 99_999)
}

const read = (open: { name: string; repo: string }[] | null = null) =>
  machineUseReader()(sql, { now: NOW, hours: 24, hosts: ['vps', 'mac'], open })

test('three machines, one away for half the window, as counted by hand', async () => {
  await seed()
  const model = MachineUseModel.parse(await read())
  const [mini, vps, mac] = model.machines
  // CPU: mini 3600 + 7200 + 360 = 11160 s, vps 3600 s, mac 1800 s: 16560 s in all
  expect(mini).toMatchObject({
    name: 'mini',
    runs: 4,
    unmeasuredRuns: 1,
    cpuHours: 3.1,
    runHours: 2.05,
    cpuSharePct: 67.4,
    redRuns: 1,
    medianStartMs: null,
    medianSlowerThanMiniMs: null,
    maxStepsAtOnce: 2,
    hoursOffered: 24,
    hoursAway: 0,
    hoursUnrecorded: 0,
  })
  // slot use: both runs hold a slot for 60 min, overlapping 50, the lint for 2: 122 of 2880 slot minutes; quick holds none
  expect(mini?.offeredSlotUsePct).toBe(4.2)
  expect(vps).toMatchObject({
    name: 'vps',
    cpuHours: 1,
    cpuSharePct: 21.7,
    medianStartMs: null,
    medianSlowerThanMiniMs: 60_000,
    hoursOffered: 24,
    offeredSlotUsePct: null,
  })
  expect(mac).toMatchObject({
    name: 'mac',
    cpuHours: 0.5,
    cpuSharePct: 10.9,
    hoursOffered: 12,
    hoursAway: 12,
    hoursOff: 0,
    // 120 minutes of one of four slots over 720 offered minutes
    offeredSlotUsePct: 4.2,
  })
  const [plain] = await sql`SELECT sum(cpu_seconds) / 3600 AS h FROM factory.step_costs WHERE at >= ${ago(1440)}`
  expect(model.machines.reduce((sum, m) => sum + m.cpuHours, 0)).toBeCloseTo(plain.h, 1)
  expect(model.series.bucket).toBe('hour')
  // the MacBook offered nothing for the first half of the day
  const macStates = model.series.points.map((point) => point.states.mac)
  expect([macStates[1], macStates.at(-2)]).toEqual(['away', 'there'])
  expect(model.series.points.reduce((sum, point) => sum + (point.cpuHours.mini ?? 0), 0)).toBeCloseTo(3.1, 2)
  expect(model.miniCauses.map((c) => [c.cause, c.runs, c.cpuHours])).toEqual([
    ['needs_mini', 1, 2],
    ['mini_free', 1, 1],
    ['quick_lane', 1, 0.1],
    ['other', 1, 0],
  ])
  expect(model.miniCauses.at(-1)).toMatchObject({ unmeasuredRuns: 1, topSteps: [{ name: 'app lint', runs: 1 }] })
})

test('a slow host with a small start: the start alone, and how much slower than the mini', async () => {
  await run('app unit', null, 100, 10, null)
  // the VPS takes 20 minutes where the mini takes 10, one of them to start; a red run and one with no step time count for neither start
  await run('app unit', 'vps', 200, 20, null, 0, 19)
  await run('app unit', 'vps', 300, 20, null, 1, 1)
  await run('only there', 'vps', 400, 3, null, 0, 2)
  const [, vps] = MachineUseModel.parse(await read()).machines
  expect(vps).toMatchObject({ name: 'vps', medianStartMs: 60_000, medianSlowerThanMiniMs: 600_000 })
})

test('one hour: a run that ended 30 minutes ago counts, one that ended 90 minutes ago does not, the series is by the hour', async () => {
  await run('app unit', null, 30, 5, 600)
  await run('app unit', null, 90, 5, 600)
  const model = MachineUseModel.parse(await machineUseReader()(sql, { now: NOW, hours: 1, hosts: [], open: null }))
  expect(model.hours).toBe(1)
  expect(model.series.bucket).toBe('hour')
  expect(model.machines.find((m) => m.name === 'mini')).toMatchObject({ runs: 1 })
  expect(model.series.points.reduce((sum, point) => sum + (point.cpuHours.mini ?? 0), 0)).toBeCloseTo(600 / 3600, 2)
})

test('a work repo’s steps are named only as one, and a new run is read', async () => {
  await seed()
  const reader = machineUseReader()
  const ask = () => reader(sql, { now: NOW, hours: 24, hosts: [], open: [] })
  const first = await ask()
  expect(first.miniCauses.flatMap((c) => c.topSteps.map((s) => s.name))).toEqual(Array(4).fill('a work step'))
  await run('app unit', null, 10, 1, 3600)
  expect((await ask()).machines.find((m) => m.name === 'mini')?.runs).toBe(5)
})

test('a named step is counted by machine and cause, whatever its rank', async () => {
  await seed()
  // five heavier steps push `app lint` out of its cause's top five
  for (const n of [1, 2, 3, 4, 5]) await run(`app heavy${n}`, null, 20, 1, 3600)
  await run('app lint', null, 20, 1, 36)
  const ask = async (step: string, open: { name: string; repo: string }[] | null = null) =>
    MachineUseModel.parse(await machineUseReader()(sql, { now: NOW, hours: 24, hosts: ['vps', 'mac'], open, step }))
      .step
  expect(await ask('app lint')).toEqual({
    name: 'app lint',
    machines: [{ name: 'mini', runs: 2, unmeasuredRuns: 1, cpuHours: 0.01 }],
    miniCauses: [{ cause: 'other', runs: 2, unmeasuredRuns: 1, cpuHours: 0.01 }],
  })
  expect((await ask('app unit'))?.machines.map((m) => [m.name, m.runs])).toEqual([
    ['mini', 1],
    ['vps', 1],
    ['mac', 1],
  ])
  expect(await ask('app none')).toEqual({ name: 'app none', machines: [], miniCauses: [] })
  // a caller without work names cannot ask for a work step by its own name
  expect(await ask('app lint', [])).toEqual({ name: 'app lint', machines: [], miniCauses: [] })
  expect((await read()).step).toBeUndefined()
})

test('the words a stay is stored with give their cause', () => {
  const stay = (key: string, step: { needs: string[]; remote?: boolean }) =>
    stayReason({ key, kind: key.split(' ')[1] ?? key, step, pinnedHere: false })
  expect(miniCause('stays', stay('app apple', { needs: [] }))).toBe('needs_mini')
  expect(miniCause('stays', stay('app unit', { needs: ['secrets'] }))).toBe('needs_mini')
  expect(miniCause('stays', stay('app unit', { needs: [], remote: false }))).toBe('needs_mini')
  expect(miniCause('stays', 'argo\'s step "test" is not named `<project> <step>`')).toBe('not_recognised')
  expect(miniCause('stays', 'the command names /bin/zsh, outside the worktree')).toBe('not_recognised')
  expect(miniCause('stays', 'home is not admitted to the VPS (FACTORY_STEP_HOSTS)')).toBe('not_admitted')
  expect(miniCause('no_room', 'not on the VPS: it was red on the VPS')).toBe('no_room_or_away')
  expect(miniCause('back', 'back on the mini after a red on the VPS')).toBe('held_after_red')
  expect(miniCause('back', 'back on the mini after a placement fault on the VPS')).toBe('other')
  expect(miniCause('back', 'back on the mini after the VPS could not take the step')).toBe('other')
  expect(miniCause('back', 'back on the mini after a run off it')).toBe('other')
  expect(miniCause(null, null)).toBe('other')
})

test('box runs are counted per machine and project', async () => {
  await run('app unit', 'vps', 30, 5, 60)
  await run('app e2e', 'vps', 20, 5, 60, 1)
  await run('lib unit', 'vps', 10, 5, 60)
  await run('app unit', 'vps', 5, 1, 60)
  await sql`UPDATE factory.step_costs SET phases = '{"box":"reused"}' WHERE at < ${ago(5)}`
  const model = MachineUseModel.parse(await read())
  expect(model.machines.map((m) => [m.name, m.boxRuns])).toEqual([
    ['mini', []],
    [
      'vps',
      [
        { project: 'app', runs: 2, redRuns: 1 },
        { project: 'lib', runs: 1, redRuns: 0 },
      ],
    ],
    ['mac', []],
  ])
})

test('the leads’ work outside slots: the ten largest names over 24 hours and the rest; no target of a work repo', async () => {
  const lead = (step: string | null, repo: string | null, seconds: number, minutesAgo = 10) =>
    sql`INSERT INTO factory.host_class_samples (at, class, repo, step, footprint_mib, cpu_ms, procs)
      VALUES (${ago(minutesAgo)}, 'lead', ${repo}, ${step}, 1, ${seconds * 1000}, 1)`
  for (let n = 1; n <= 11; n += 1) await lead(`make t${n}`, 'app', n * 360)
  await lead('make secret-client', 'work-repo-1', 36_000)
  await lead('git', null, 3600)
  await lead('make old', 'app', 999_999, 25 * 60)
  const ask = async (open: { name: string; repo: string }[] | null) =>
    MachineUseModel.parse(await machineUseReader()(sql, { now: NOW, hours: 168, hosts: [], open })).leadWork
  const all = await ask(null)
  expect(all).toHaveLength(11)
  expect(all?.[0]).toEqual({ name: 'make secret-client', cpuHours: 10 })
  expect(all?.at(-1)).toEqual({ name: 'the rest', cpuHours: 0.6 })
  const redacted = await ask([{ name: 'app', repo: '/src/app' }])
  expect(redacted?.[0]).toEqual({ name: 'a work step', cpuHours: 11 })
  expect(JSON.stringify(redacted)).not.toContain('secret-client')
})
