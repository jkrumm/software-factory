import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import type { SQL } from 'bun'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { ciCostOf, readMovableWork } from '../../src/read/movable-work.ts'
import { readThroughputManagerPacket } from '../../src/read/packet-throughput-manager.ts'

let db: TestCluster
let sql: SQL
const NOW = new Date('2026-12-30T08:00:00Z')
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000)

beforeAll(async () => {
  db = await startTestCluster()
  sql = db.sql
  await migrate(sql, await loadMigrations())
  for (const [name, work] of [
    ['app', false],
    ['client', true],
  ] as const) {
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/w/${name}`}, 'file', ${JSON.stringify({ work })}::text::jsonb)`
  }
  const run = async (
    name: string,
    repo: string,
    endedAgo: number,
    cpu: number,
    why: string,
    host: string | null = null,
  ) => {
    await sql`INSERT INTO factory.step_placements (at, name, host, reason, why)
      VALUES (${ago(endedAgo + 1)}, ${name}, 'mini', 'stays', ${why})`
    await sql`INSERT INTO factory.step_costs (at, name, repo, cpu_seconds, duration_ms, wait_ms, exit_code, host)
      VALUES (${ago(endedAgo)}, ${name}, ${repo}, ${cpu}, 60000, 0, 0, ${host})`
  }
  const notAdmitted = 'app is not admitted to the VPS (FACTORY_STEP_HOSTS)'
  await run('factory-12-1 app unit', 'app', 100, 3600, notAdmitted)
  await run('app unit', 'app', 200, 3600, notAdmitted)
  await run('client secret-suite', 'client', 300, 1800, 'the command names /bin/zsh, outside the worktree')
  // needs the mini, older than a day, and off the mini: none of these is movable
  await run('app apple', 'app', 400, 7200, 'the step "apple" needs secrets, which only the mini has')
  await run('app old', 'app', 25 * 60, 7200, notAdmitted)
  await run('app away', 'app', 500, 7200, notAdmitted, 'vps')
  for (const [host, minutes, offering, busy] of [
    ['vps', 120, true, 20],
    ['mac', 120, false, 1],
  ] as const) {
    await sql`INSERT INTO factory.step_host_samples (host, at, answered, offering, busy_pct)
      SELECT ${host}, ${NOW}::timestamptz - make_interval(mins => m), true, ${offering}, ${busy}::float8
      FROM generate_series(0, ${minutes - 1}::integer) m`
  }
})
afterAll(() => db.stop())

test('the movable hours, their steps and how busy each serving host was', async () => {
  const work = await readMovableWork(sql, NOW)
  expect(work.hours).toBe(2.5)
  expect(work.steps).toEqual([
    { repo: 'app', step: 'unit', cpuHours: 2 },
    { repo: 'client', step: 'secret-suite', cpuHours: 0.5 },
  ])
  // a host that did not serve a minute is not listed, so it counts as no idle one
  expect(work.hosts).toEqual([{ host: 'vps', busyPct: 20, servingMinutes: 120 }])
})

test('the packet line names no work repo', async () => {
  const packet = await readThroughputManagerPacket(sql, {
    now: NOW,
    team: {
      shift: '1',
      since: ago(60),
      wakes: [],
      shiftsToday: 0,
      cap: 12,
      wakesToday: { queued: 0, folded: 0, capped: 0 },
      budget: null,
      day: null,
      park: null,
      own: [],
      referrals: [],
      others: [],
      acts: [],
      notes: [],
    },
    cures: async () => () => '',
    muted: async () => [],
  })
  const lines = packet.flatMap((section) => section.entries)
  expect(lines).toContain(
    '- movable off the mini, 24 h: 2.5 CPU h (work repos 0.5); largest: app unit 2; busy share while serving: vps 20% (2 h)',
  )
  expect(lines.join('\n')).not.toContain('secret-suite')
})

test('the CI figure of the day against the median of the days with a ship', () => {
  const window = (shipped: number, minutesPerShipped: number | null) =>
    ({ shipped, minutesPerShipped }) as Parameters<typeof ciCostOf>[0][number]['windows'][number]
  const of = (...days: (number | null)[]) =>
    ciCostOf([{ repo: 'app', storedThrough: '', windows: [window(6, 180), ...days.map((d) => window(d ? 1 : 0, d))] }])
  expect(of(90, null, 99, 120, null, null, null)).toEqual([{ repo: 'app', ships: 6, perShip: 180, median: 99 }])
  expect(of(90, 99, null, null, null, null, null)[0]?.median).toBeNull()
})
