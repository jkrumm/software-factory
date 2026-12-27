import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { lstat, mkdir, symlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { CapacityView, Slot } from '@software-factory/contract'
import { bearer } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { patient } from '../patience.ts'

/** `factory slot run`: a lease on the host's test slots from the real server, with the contract's exits. */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: { app: { project: 'apiVersion: factory/v2\nname: app\nslots: { run: 1m }\n' } },
    env: { FACTORY_SLOTS: '1' },
    slotAim: 1,
  })
  await lab.cli(['project', 'sync'])
})

afterAll(async () => {
  await lab.stop()
})

const slotRows = () => lab.world.db.sql`SELECT id, name, slot FROM factory.capacity_slots ORDER BY requested_at`
const env = { FACTORY_SLOT_POLL_MS: '50', FACTORY_SLOT_ACTIVE: '' }

/**
 * Holds the one slot until `release()`, so a loaded runner cannot end the holder under the assertions; the run limit
 * ends it if a test fails first.
 */
async function holdSlot(name: string) {
  const file = join(lab.root, `release-${name}-${crypto.randomUUID()}`)
  const run = lab.cli(
    ['slot', 'run', '--name', name, '--', 'sh', '-c', `while [ ! -f ${file} ]; do sleep 0.05; done`],
    {
      ...env,
      FACTORY_SLOT_RUN_MS: '20000',
    },
  )
  let rows = await slotRows()
  for (let i = 0; i < 200 && rows.length === 0; i++) {
    await Bun.sleep(50)
    rows = await slotRows()
  }
  return {
    release: async () => {
      await Bun.write(file, '')
      return run
    },
  }
}

test("a command runs in a slot, the slot is leased while it runs and freed when it ends; the exit code is the command's", async () => {
  const marker = join(lab.root, 'ran')
  const release = join(lab.root, 'release')
  const running = lab.cli(
    [
      'slot',
      'run',
      '--name',
      'first',
      '--',
      'sh',
      '-c',
      `touch ${marker}; until [ -e ${release} ]; do sleep 0.05; done; exit 3`,
    ],
    { ...env, FACTORY_SLOT_RUN_MS: '20000' },
  )
  // while it runs, the slot is held until the test releases it
  let held: Awaited<ReturnType<typeof slotRows>> = []
  for (let i = 0; i < 200 && held.length === 0; i++) {
    await Bun.sleep(50)
    held = await slotRows()
  }
  expect(held.map((r: { name: string; slot: number }) => [r.name, r.slot])).toEqual([['first', 1]])
  const capacity = CapacityView.parse((await lab.cli(['capacity', 'get'])).json)
  expect(capacity.slots).toMatchObject({ total: 1, held: [{ slot: 1, name: 'first' }], waiting: [] })

  await Bun.write(release, '')
  const result = await running
  expect(result.code).toBe(3)
  expect(existsSync(marker)).toBe(true)
  expect(await slotRows()).toEqual([])
})

test('a caller that cannot get a slot within its wait exits 75 without running the command', async () => {
  const marker = join(lab.root, 'never')
  const holder = await holdSlot('holder')

  const waited = await lab.cli(['slot', 'run', '--name', 'late', '--', 'touch', marker], {
    ...env,
    FACTORY_SLOT_WAIT_MS: '400',
  })
  expect(waited.code).toBe(75)
  expect(waited.err).toContain('no test slot within 0s; not running')
  expect(existsSync(marker)).toBe(false)
  // the caller that gave up left the line
  expect((await slotRows()).map((r: { name: string }) => r.name)).toEqual(['holder'])

  // with FACTORY_SLOT_OPEN=1 the same wait runs the command anyway
  const open = await lab.cli(['slot', 'run', '--', 'touch', marker], {
    ...env,
    FACTORY_SLOT_WAIT_MS: '300',
    FACTORY_SLOT_OPEN: '1',
  })
  expect(open.code).toBe(0)
  expect(existsSync(marker)).toBe(true)

  expect((await holder.release()).code).toBe(0)
  expect(await slotRows()).toEqual([])
})

test('the second caller takes the slot when the first gives it back', async () => {
  const order = join(lab.root, 'order')
  const first = lab.cli(['slot', 'run', '--name', 'one', '--', 'sh', '-c', `echo one >> ${order}; sleep 1`], env)
  for (let i = 0; i < 40 && (await slotRows()).length === 0; i++) await Bun.sleep(50)
  const second = lab.cli(['slot', 'run', '--name', 'two', '--', 'sh', '-c', `echo two >> ${order}`], env)
  expect([(await first).code, (await second).code]).toEqual([0, 0])
  expect((await Bun.file(order).text()).trim().split('\n')).toEqual(['one', 'two'])
})

test("a command past its run limit is killed and the exit is 124; the limit is the project's slots.run or FACTORY_SLOT_RUN_MS", async () => {
  const started = Date.now()
  const result = await lab.cli(['slot', 'run', '--', 'sleep', '30'], {
    ...env,
    FACTORY_SLOT_RUN_MS: '300',
    FACTORY_SLOT_KILL_GRACE_MS: '200',
  })
  expect(result.code).toBe(124)
  expect(result.err).toContain('ran past the test-slot run limit of 300 ms')
  expect(result.err.trimEnd().split('\n').at(-1)).toContain('slot timeout, not a test failure')
  expect(Date.now() - started).toBeLessThan(10_000)
  expect(await slotRows()).toEqual([])

  // from a directory of a project, the server resolves its slots.run (1m here) at the grant
  const put = async (cwd: string | undefined) => {
    const response = await fetch(`${lab.server.url}/slots/resolve-${cwd ? 'project' : 'none'}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...bearer() },
      body: JSON.stringify({ name: 'probe', ...(cwd ? { cwd } : {}) }),
    })
    const slot = Slot.parse(await response.json())
    await fetch(`${lab.server.url}/slots/resolve-${cwd ? 'project' : 'none'}`, { method: 'DELETE', headers: bearer() })
    return slot
  }
  expect((await put(join(lab.root, 'app'))).runMs).toBe(60_000)
  expect((await put(join(lab.root, 'app', '.claude', 'worktrees', 'x'))).runMs).toBe(60_000)
  expect((await put(undefined)).runMs).toBe(30 * 60_000)
})

test('a quick run does not stand in the line of the full runs; quick runs take turns and are held to the quick limit', async () => {
  const quickEnv = { ...env, FACTORY_LOCAL_SLOT_DIR: join(lab.root, 'quick-lane') }
  // the full run holds the one test slot until its release file exists: the queued check needs it held
  const fullRelease = join(lab.root, 'full-release')
  const holder = lab.cli(
    ['slot', 'run', '--name', 'full', '--', 'sh', '-c', `while [ ! -f ${fullRelease} ]; do sleep 0.05; done`],
    { ...env, FACTORY_SLOT_RUN_MS: '20000' },
  )
  for (let i = 0; i < 40 && (await slotRows()).length === 0; i++) await Bun.sleep(50)

  const marker = join(lab.root, 'quick-ran')
  const quick = await lab.cli(
    ['slot', 'run', '--quick', '--', 'sh', '-c', `echo "$FACTORY_SLOT_ACTIVE" > ${marker}`],
    quickEnv,
  )
  expect(quick.code).toBe(0)
  expect((await Bun.file(marker).text()).trim()).toBe('1')
  // it ran while the one test slot was still held, and never joined its line
  expect((await slotRows()).map((r: { name: string }) => r.name)).toEqual(['full'])

  // a caller that does queue is told the way past the line
  const queued = await lab.cli(['slot', 'run', '--name', 'queued', '--', 'true'], {
    ...env,
    FACTORY_SLOT_WAIT_MS: '300',
  })
  await Bun.write(fullRelease, '')
  expect(queued.code).toBe(75)
  expect(queued.err).toContain('factory slot run --quick')

  // one place: a second quick run waits for the first, and gives up like a waiter of the line
  // the first run holds the lane until the release file exists, so CLI start time cannot decide the second run
  const lane = join(lab.root, 'quick-lane', 'quick-1.lock')
  const release = join(lab.root, 'quick-release')
  const first = lab.cli(
    ['slot', 'run', '--quick', '--', 'sh', '-c', `while [ ! -f ${release} ]; do sleep 0.05; done`],
    { ...quickEnv, FACTORY_SLOT_RUN_MS: '20000' },
  )
  for (let i = 0; i < 400 && !(await lstat(lane).catch(() => null)); i++) await Bun.sleep(25)
  expect(await lstat(lane).catch(() => null)).not.toBeNull()
  const second = await lab.cli(['slot', 'run', '--quick', '--', 'true'], { ...quickEnv, FACTORY_SLOT_WAIT_MS: '100' })
  await Bun.write(release, '')
  expect(second.code).toBe(75)
  expect(second.err).toContain('queued for the quick lane')
  expect((await first).code).toBe(0)

  const long = await lab.cli(['slot', 'run', '--quick', '--name', 'slow', '--', 'sleep', '30'], {
    ...quickEnv,
    FACTORY_SLOT_RUN_MS: '300',
    FACTORY_SLOT_KILL_GRACE_MS: '200',
  })
  expect(long.code).toBe(124)
  expect(long.err).toContain('run it without --quick')
  // the cost is recorded under a name of its own, so it never sizes the full step
  const costs = await lab.world.db.sql`SELECT name FROM factory.step_costs WHERE name LIKE 'slow%'`
  expect(costs.map((r: { name: string }) => r.name)).toEqual(['slow quick'])
  expect(await lstat(lane).catch(() => null)).toBeNull()
  expect((await holder).code).toBe(0)
})

/**
 * A server that is gone: the port nothing listens on. `FACTORY_RESTART_WAIT_MS=0` skips the restart wait (the next tests
 * give it time); the host-local slots are lock files in a directory of the test's own.
 */
const gone = (name: string, extra: Record<string, string> = {}) => ({
  ...env,
  FACTORY_URL: 'http://127.0.0.1:1',
  FACTORY_RESTART_WAIT_MS: '0',
  FACTORY_SLOTS: '2',
  FACTORY_LOCAL_SLOT_DIR: join(lab.root, name),
  ...extra,
})

test('with the server down the command runs, under a host-local slot, with one line on stderr', async () => {
  const marker = join(lab.root, 'open')
  const result = await lab.cli(
    ['slot', 'run', '--', 'sh', '-c', `echo "$FACTORY_SLOT_ACTIVE" > ${marker}`],
    gone('down'),
  )
  expect(result.code).toBe(0)
  expect(result.err).toContain('no test slot')
  expect(result.err).toContain('running under one of the 2 host-local slots')
  // the steps below the command do not queue again
  expect((await Bun.file(marker).text()).trim()).toBe('1')
})

test('with the server down six callers run at most two at a time, and all six finish', async () => {
  const log = join(lab.root, 'concurrency')
  const step = `echo + >> ${log}; sleep 0.4; echo - >> ${log}`
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      lab.cli(['slot', 'run', '--name', `c${i}`, '--', 'sh', '-c', step], gone('six')),
    ),
  )
  expect(results.map((r) => r.code)).toEqual([0, 0, 0, 0, 0, 0])
  let running = 0
  let peak = 0
  const lines = (await Bun.file(log).text()).trim().split('\n')
  for (const line of lines) {
    running += line === '+' ? 1 : -1
    peak = Math.max(peak, running)
  }
  expect(lines.filter((l) => l === '+')).toHaveLength(6)
  expect(peak).toBe(2)
  expect(results.filter((r) => r.err.includes('queued for a host-local slot')).length).toBeGreaterThanOrEqual(1)
  // every slot went back
  expect(await Array.fromAsync(new Bun.Glob('*.lock').scan(join(lab.root, 'six')))).toEqual([])
})

test('a server that comes back inside the wait gives the callers their slots: none runs without one', async () => {
  // a front that answers 503 until it is told the server is back, then passes everything through
  let up = false
  const refused = new Set<string>()
  const front = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      if (!up) refused.add(new URL(request.url).pathname)
      return up
        ? fetch(new URL(new URL(request.url).pathname, lab.server.url), {
            method: request.method,
            headers: request.headers,
            body: request.body,
          })
        : new Response('restarting', { status: 503 })
    },
  })
  try {
    const dir = join(lab.root, 'back')
    const marker = join(lab.root, 'back-active')
    const callers = Array.from({ length: 3 }, (_, i) =>
      lab.cli(
        ['slot', 'run', '--name', `b${i}`, '--', 'sh', '-c', `echo "$FACTORY_SLOT_ACTIVE" >> ${marker}; sleep 0.2`],
        {
          ...gone('back', { FACTORY_URL: `http://127.0.0.1:${front.port}`, FACTORY_RESTART_WAIT_MS: '30000' }),
        },
      ),
    )
    // the server is back once every caller has been refused at least once (a bun start is slow under load)
    for (let i = 0; i < 1200 && refused.size < 3; i++) await Bun.sleep(50)
    expect(refused.size).toBe(3)
    up = true
    const results = await Promise.all(callers)
    expect(results.map((r) => r.code)).toEqual([0, 0, 0])
    for (const result of results) {
      expect(result.err).toContain('waiting for it to come back')
      expect(result.err).not.toContain('running without one')
      expect(result.err).not.toContain('host-local')
    }
    expect((await Bun.file(marker).text()).trim().split('\n')).toEqual(['1', '1', '1'])
    // none of them took a local slot: the directory was never made
    expect(existsSync(dir)).toBe(false)
    expect(await slotRows()).toEqual([])
  } finally {
    await front.stop(true)
  }
})

test('a caller is never blocked for good: slots held by dead pids are reclaimed, slots held by live ones are waited for', async () => {
  const dir = join(lab.root, 'dead')
  await mkdir(dir, { recursive: true })
  const dead = Bun.spawn(['true'])
  await dead.exited
  await symlink(String(dead.pid), join(dir, 'slot-1.lock'))
  await symlink(String(dead.pid), join(dir, 'slot-2.lock'))
  // a reclaimer that was killed mid-way left its directory on the first slot: old enough to be nobody's
  await mkdir(join(dir, 'slot-1.lock.reclaim'))
  const longAgo = new Date(Date.now() - 10 * 60_000)
  await utimes(join(dir, 'slot-1.lock.reclaim'), longAgo, longAgo)
  const marker = join(lab.root, 'reclaimed')
  const reclaimed = await lab.cli(['slot', 'run', '--', 'touch', marker], gone('dead'))
  expect(reclaimed.code).toBe(0)
  expect(existsSync(marker)).toBe(true)

  // the same with both held by a process that lives (this one): the caller waits its time out and does not run
  const busy = join(lab.root, 'busy')
  await mkdir(busy, { recursive: true })
  await symlink(String(process.pid), join(busy, 'slot-1.lock'))
  await symlink(String(process.pid), join(busy, 'slot-2.lock'))
  const never = join(lab.root, 'busy-never')
  const waited = await lab.cli(['slot', 'run', '--', 'touch', never], gone('busy', { FACTORY_SLOT_WAIT_MS: '500' }))
  expect(waited.code).toBe(75)
  expect(existsSync(never)).toBe(false)
  // with the slots made unusable the command runs without one, as before
  const blocked = join(lab.root, 'blocked-file')
  await Bun.write(blocked, '')
  const open = join(lab.root, 'unusable')
  const unusable = await lab.cli(['slot', 'run', '--', 'touch', open], {
    ...gone('blocked'),
    FACTORY_LOCAL_SLOT_DIR: join(blocked, 'x'),
  })
  expect(unusable.code).toBe(0)
  expect(unusable.err).toContain('running without one')
  expect(existsSync(open)).toBe(true)
})

test('a command that does not exist exits 127; a missing command is a usage error', async () => {
  expect((await lab.cli(['slot', 'run', '--', 'definitely-not-a-program-xyz'], env)).code).toBe(127)
  expect((await lab.cli(['slot', 'run'], env)).code).toBe(2)
  expect((await lab.cli(['slot', 'run', '--name'], env)).code).toBe(2)
  expect(await slotRows()).toEqual([])
})

test('a name past the server cap is truncated, the default (the program path) and an explicit one alike', async () => {
  const longName = 'n'.repeat(300)
  const explicit = lab.cli(['slot', 'run', '--name', longName, '--', 'sleep', '1'], env)
  let held: Awaited<ReturnType<typeof slotRows>> = []
  for (let i = 0; i < 40 && held.length === 0; i++) {
    await Bun.sleep(50)
    held = await slotRows()
  }
  expect(held.map((r: { name: string }) => r.name.length)).toEqual([200])
  expect((await explicit).code).toBe(0)

  const dir = join(lab.root, 'd'.repeat(250))
  await Bun.write(join(dir, 'prog.sh'), '#!/bin/sh\nexit 0\n')
  await Bun.$`chmod +x ${join(dir, 'prog.sh')}`
  expect((await lab.cli(['slot', 'run', '--', join(dir, 'prog.sh')], env)).code).toBe(0)
})

test('a huge FACTORY_SLOT_POLL_MS is clamped so a waiter asks again before the server lets it lapse', async () => {
  const holder = lab.cli(['slot', 'run', '--name', 'holder', '--', 'sleep', '1'], env)
  for (let i = 0; i < 40 && (await slotRows()).length === 0; i++) await Bun.sleep(50)
  const started = Date.now()
  const waited = await lab.cli(['slot', 'run', '--name', 'patient', '--', 'true'], {
    FACTORY_SLOT_POLL_MS: '600000',
  })
  expect(waited.code).toBe(0)
  expect(Date.now() - started).toBeLessThan(15_000)
  await holder
}, 20_000)

test('a caller in line says it is queued, and a command inside a held slot runs without queueing', async () => {
  const marker = join(lab.root, 'nested')
  const holder = await holdSlot('holder')

  const queued = await lab.cli(['slot', 'run', '--name', 'late', '--', 'true'], { ...env, FACTORY_SLOT_WAIT_MS: '300' })
  expect(queued.code).toBe(75)
  expect(queued.err).toContain('queued for a test slot (all busy, 0 waiting ahead)')

  // the whole `make check` is one lease: what runs inside it is not queued again, whatever the slots are doing
  const nested = await lab.cli(['slot', 'run', '--name', 'inner', '--', 'touch', marker], {
    ...env,
    FACTORY_SLOT_ACTIVE: '1',
    FACTORY_SLOT_WAIT_MS: '300',
  })
  expect(nested.code).toBe(0)
  expect(existsSync(marker)).toBe(true)
  expect((await slotRows()).map((r: { name: string }) => r.name)).toEqual(['holder'])

  // and the command in a granted slot is told so
  const probe = join(lab.root, 'held')
  expect((await holder.release()).code).toBe(0)
  const granted = await lab.cli(['slot', 'run', '--', 'sh', '-c', `echo "$FACTORY_SLOT_ACTIVE" > ${probe}`], env)
  expect(granted.code).toBe(0)
  expect((await Bun.file(probe).text()).trim()).toBe('1')
})

test(
  'a command whose lease lapsed while it ran takes a slot back on its next renewal, even with the others full',
  async () => {
    // the waits stretch with the load (patient); the command outlasts the renewal wait, so the lease is still held when the test looks
    const running = lab.cli(['slot', 'run', '--name', 'long', '--', 'sleep', String(patient(3000) / 1000)], {
      ...env,
      FACTORY_SLOT_RENEW_MS: '200',
    })
    const started = Date.now() + patient(2000)
    while (Date.now() < started && (await slotRows()).length === 0) await Bun.sleep(50)
    // the lease lapses (the server was out of reach) and another caller takes the one slot meanwhile
    await lab.world.db.sql`DELETE FROM factory.capacity_slots WHERE name = 'long'`
    await lab.world.db
      .sql`INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at, run_ms)
    VALUES ('other', 'other', now(), now(), 1, now() + interval '1 hour', now(), 60000)`
    let rows: Awaited<ReturnType<typeof slotRows>> = []
    const renewed = Date.now() + patient(2000)
    while (Date.now() < renewed && !rows.some((r: { name: string }) => r.name === 'long')) {
      await Bun.sleep(50)
      rows = await slotRows()
    }
    expect(rows.map((r: { name: string; slot: number }) => [r.name, r.slot])).toEqual([
      ['other', 1],
      ['long', 2],
    ])
    const result = await running
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('lapsed')
    await lab.world.db.sql`DELETE FROM factory.capacity_slots WHERE id = 'other'`
  },
  patient(20_000),
)
