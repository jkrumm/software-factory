import { afterAll, beforeAll, expect, test } from 'bun:test'
import { HostHistoryModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from './support/migrated-cluster.ts'
import { postgresCapacityStore } from '../src/adapters/postgres/capacity-store.ts'
import { postgresLoopStore } from '../src/adapters/postgres/loop-store.ts'
import { postgresUnitOfWork } from '../src/adapters/postgres/unit-of-work.ts'
import { hostWatch } from '../src/adapters/planning/host-watch.ts'
import { parsePs, residentBytes, topProcesses } from '../src/adapters/planning/ps.ts'
import { parseTopFootprints } from '../src/adapters/planning/top.ts'
import { memoryUsedBytes } from '../src/adapters/planning/vm-memory.ts'
import { readLeadCosts } from '../src/read/lead-costs.ts'
import { loopReads } from '../src/read/loops.ts'
import { createApp } from '../src/api/app.ts'
import { hostPass } from '../src/app/loops/host.ts'
import { textRunner } from '../src/adapters/planning/process.ts'
import { hostSnapshot } from '../src/adapters/planning/snapshot.ts'
import { err, ok, portError } from '../src/kernel/result.ts'
import { emptySnapshotMemory, type SnapshotProc } from '../src/domains/capacity/classes.ts'

const PS = `    1     0   0.1    12288 /sbin/launchd
  412     1  96.4  2411520 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  733     1  41.2  1843200 /opt/tools/bin/bun
 1204   733  17.3  3145728 claude
garbage line
   55     1   0,5      100 -zsh
`

/** A minute whose amounts the fake host did not read. */
const NO_BYTES = { ramBytes: null, memoryUsedBytes: null, swapUsedBytes: null, swapTotalBytes: null }

test('ps: rows parse, a command is its basename (spaces kept), a bad line is skipped', () => {
  const rows = parsePs(PS)
  expect(rows.map((r) => r.command)).toEqual(['launchd', 'Google Chrome', 'bun', 'claude', '-zsh'])
  expect(rows[1]).toEqual({ pid: 412, ppid: 1, command: 'Google Chrome', cpuPct: 96.4, rssKib: 2411520 })
  expect(rows[4]?.cpuPct).toBe(0.5)
})

test('ps: top lists are cut and ordered, rss becomes MiB', () => {
  const { topByCpu, topByMemory } = topProcesses(parsePs(PS), 2)
  expect(topByCpu.map((p) => p.command)).toEqual(['Google Chrome', 'bun'])
  expect(topByMemory.map((p) => [p.command, p.memoryMb])).toEqual([
    ['claude', 3072],
    ['Google Chrome', 2355],
  ])
  expect(residentBytes(parsePs('1 0 0 1 a\n2 0 0 3 b'))).toBe(4096)
})

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   109766.
Pages wired down:                             139712.
Pages purgeable:                                1624.
Pages stored in compressor:                   853868.
Pages occupied by compressor:                 467083.
`

test('memoryUsedBytes: app + wired + compressed, null when anything is missing or malformed', () => {
  const sysctl = '943379\n1554\n16384\n'
  expect(memoryUsedBytes(sysctl, VM_STAT, 34359738368)).toBe((943379 - 1554 + 139712 + 467083) * 16384)
  expect(memoryUsedBytes(sysctl, 'nothing useful', 34359738368)).toBeNull()
  expect(memoryUsedBytes('x\ny\nz', VM_STAT, 34359738368)).toBeNull()
  expect(memoryUsedBytes('', VM_STAT, 34359738368)).toBeNull()
  expect(memoryUsedBytes(sysctl, VM_STAT, 0)).toBeNull()
})

const script = (body: string) => `#!/bin/sh\n${body}\n`
const fakeBin = async (name: string, body: string) => {
  const path = `${await Bun.$`mktemp -d`.text().then((t) => t.trim())}/${name}`
  await Bun.write(path, script(body))
  await Bun.$`chmod +x ${path}`.quiet()
  return path
}

// `top -l 1 -n 5000 -stats pid,mem` of the mini (2026-11-13, trimmed): a header, then one row per process in K, M or G
const TOP_OUTPUT = `Processes: 843 total, 5 running, 2 stuck, 836 sleeping, 5239 threads
2026/11/13 23:23:03
Load Avg: 6.87, 6.51, 5.50
PhysMem: 30G used (2352M wired, 14G compressor), 923M unused.

PID    MEM
99855  16M
97653  2544K
463    1536M+
645    1.5G
601    81M-
broken line
7      12X
`

test('top: footprints parse to KiB from K, M and G (a decimal too), a header or odd line is skipped', () => {
  expect([...parseTopFootprints(TOP_OUTPUT)]).toEqual([
    [99855, 16 * 1024],
    [97653, 2544],
    [463, 1536 * 1024],
    [645, 1.5 * 1024 * 1024],
    [601, 81 * 1024],
  ])
  expect(parseTopFootprints('').size).toBe(0)
  expect(parseTopFootprints('5 10M\n5 20M\n').get(5)).toBe(10 * 1024)
})

test('hostWatch: one top serves readers within the cache; a failed, empty or absent top is null', async () => {
  const counter = `${await Bun.$`mktemp -d`.text().then((t) => t.trim())}/n`
  const top = await fakeBin('top', `echo x >> ${counter}\nprintf '%s\\n' 'PID    MEM' '7  300M' '8  4096K'`)
  const host = {
    load: async () => ({ ok: true as const, value: 1 }),
    memory: async () => ({ ok: false as const, error: { kind: 'gone' as const, detail: 'x' } }),
    ramMib: async () => ({ ok: true as const, value: 4096 }),
    uptimeMs: async () => ({ ok: true as const, value: 3_600_000 }),
  }
  let t = 0
  const watch = hostWatch({
    host,
    sysctlBin: '/nonexistent/sysctl',
    psBin: '/nonexistent/ps',
    topBin: top,
    now: () => t,
  })
  const [a, b] = await Promise.all([watch.footprints(), watch.footprints()])
  expect(a).toEqual(b)
  expect([...(a ?? [])]).toEqual([
    [7, 300 * 1024],
    [8, 4096],
  ])
  expect((await Bun.file(counter).text()).trim().split('\n')).toHaveLength(1)
  t = 11_000
  await watch.footprints()
  expect((await Bun.file(counter).text()).trim().split('\n')).toHaveLength(2)

  const failing = await fakeBin('top-fails', 'exit 1')
  const empty = await fakeBin('top-empty', `printf '%s\\n' 'PID    MEM'`)
  for (const topBin of [failing, empty, '/nonexistent/top', undefined]) {
    expect(await hostWatch({ host, sysctlBin: '/x', psBin: '/x', topBin }).footprints()).toBeNull()
  }
})

test('hostWatch: one ps serves readers within the cache; a failed ps gives empty lists and a null memory', async () => {
  const counter = `${await Bun.$`mktemp -d`.text().then((t) => t.trim())}/n`
  const ps = await fakeBin('ps', `echo x >> ${counter}\nprintf '%s\\n' '  7  1  50.0  1048576 /bin/thing'`)
  const sysctl = await fakeBin(
    'sysctl',
    `case "$2" in hw.memsize) echo 4294967296;; *) printf '200000\\n0\\n4096\\n';; esac`,
  )
  const vmStat = await fakeBin(
    'vm_stat',
    `printf '%s\\n' 'Mach Virtual Memory Statistics: (page size of 4096 bytes)' 'Pages wired down:   40000.' 'Pages occupied by compressor:   22144.'`,
  )
  const host = {
    load: async () => ({ ok: true as const, value: 1.5 }),
    memory: async () => ({ ok: false as const, error: { kind: 'gone' as const, detail: 'x' } }),
    ramMib: async () => ({ ok: true as const, value: 4096 }),
    uptimeMs: async () => ({ ok: true as const, value: 3_600_000 }),
  }
  let t = 0
  const watch = hostWatch({ host, sysctlBin: sysctl, psBin: ps, vmStatBin: vmStat, now: () => t })
  const [a, b] = await Promise.all([watch.top(), watch.top()])
  expect(a).toEqual(b)
  expect(a.topByCpu).toEqual([{ pid: 7, command: 'thing', cpuPct: 50, memoryMb: 1024 }])
  expect(await watch.sample()).toEqual({
    load: 1.5,
    swapoutMbPer300s: null,
    ramBytes: 4294967296,
    memoryUsedBytes: 1073741824,
    swapUsedBytes: null,
    swapTotalBytes: null,
  })
  expect((await Bun.file(counter).text()).trim().split('\n')).toHaveLength(1)
  t = 11_000
  await watch.top()
  expect((await Bun.file(counter).text()).trim().split('\n')).toHaveLength(2)

  const broken = hostWatch({ host, sysctlBin: '/nonexistent/sysctl', psBin: '/nonexistent/ps' })
  expect(await broken.top()).toEqual({ topByCpu: [], topByMemory: [] })
  expect(await broken.sample()).toMatchObject({ memoryUsedBytes: null })
})

test('hostSnapshot: a full reading joins every helper; a failed ps, launchctl or lsof keeps the signals and no procs', async () => {
  const top = await fakeBin(
    'top',
    `printf '%s\\n' 'Processes: 2 total' 'CPU usage: 1.0% user, 2.0% sys, 97.0% idle' 'PID PPID MEM TIME' '7  1  300M 00:01.00' '8  7  4096K 00:00.50'`,
  )
  const ps = await fakeBin(
    'ps',
    // its own line, as the server's child, with an environment that names an app bundle
    `printf '%s\\n' '7 1 me /opt/bin/worker' '8 7 me /opt/bin/child' "90 1 root $0 -Eww -Ao pid= PATH=/x/A.app/Contents/MacOS"`,
  )
  const launchctl = await fakeBin('launchctl', `printf 'PID\\tStatus\\tLabel\\n7\\t0\\tcom.example.worker\\n'`)
  const sysctl = await fakeBin('sysctl', `printf '2\\n1073741824\\n57\\n'`)
  const failing = await fakeBin('fails', 'exit 1')
  const reader = (overrides: { psBin?: string; launchctlBin?: string; cwds?: Map<number, string> | null }) => {
    const runner = textRunner(5_000)
    const watch = hostWatch({ host: {} as never, sysctlBin: sysctl, psBin: ps, topBin: top, runner })
    return hostSnapshot({
      top: () => watch.topSnapshot(),
      cwds: async () => (overrides.cwds === undefined ? new Map([[7, '/srv']]) : overrides.cwds),
      runner,
      psBin: overrides.psBin ?? ps,
      launchctlBin: overrides.launchctlBin ?? launchctl,
      lsofBin: failing,
      sysctlBin: sysctl,
      vmVolume: '/',
      cpu: { busyMs: () => 5000, childCpuMs: () => new Map([[7, 30]]) },
      selfPid: 1,
    })
  }
  const full = await reader({}).read()
  expect(full?.procs?.map((p) => p.childCpuMs)).toEqual([30, null])
  expect(full).toMatchObject({
    busyMs: 5000,
    newestPid: 90,
    processes: 2,
    cpuIdlePct: 97,
    cpuUserPct: 1,
    cpuSysPct: 2,
    pressureLevel: 2,
    kernelFreePct: 57,
    compressorMib: 1024,
  })
  expect(full?.vmFreeGib).toBeGreaterThan(0)
  expect(full?.procs?.map((p) => [p.pid, p.name, p.label, p.cwd])).toEqual([
    [7, 'worker', 'com.example.worker', '/srv'],
    [8, 'child', null, null],
  ])
  for (const degraded of [{ psBin: failing }, { launchctlBin: failing }, { cwds: null }]) {
    const reading = await reader(degraded).read()
    expect(reading).toMatchObject({ procs: null, processes: 2, pressureLevel: 2 })
  }
})

let db: TestCluster
beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

const noSnapshot = () => ({
  snapshot: { read: async () => null },
  memory: { current: emptySnapshotMemory() },
  self: { pid: 1, dirs: [] },
})

test('a pass stores the amounts the sampler read in their own columns', async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ loops: postgresLoopStore(tx) }))
  const now = new Date(Date.now() + 3_600_000)
  const GIB = 1024 ** 3
  const pass = await hostPass({
    uow,
    clock: { now: () => now },
    sampler: {
      sample: async () => ({
        load: 1,
        swapoutMbPer300s: 0,
        ramBytes: 64 * GIB,
        memoryUsedBytes: 16 * GIB,
        swapUsedBytes: 3 * GIB,
        swapTotalBytes: 8 * GIB,
      }),
    },
    processes: { read: async () => null },
    ...noSnapshot(),
    facts: async () => ({ ok: false, error: { kind: 'gone', detail: 'x' } }),
  })
  expect(pass.ok).toBe(true)
  const [row] =
    await db.sql`SELECT ram_bytes::float8 AS ram, memory_used_bytes::float8 AS mem, swap_used_bytes::float8 AS swap, swap_total_bytes::float8 AS total FROM factory.host_samples WHERE at = ${now}`
  expect(row).toEqual({ ram: 64 * GIB, mem: 16 * GIB, swap: 3 * GIB, total: 8 * GIB })
  await db.sql`DELETE FROM factory.host_samples WHERE at = ${now}`
})

test('a pass writes one row and prunes what is older than 14 days', async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ loops: postgresLoopStore(tx) }))
  const now = new Date()
  const old = new Date(now.getTime() - 15 * 86_400_000)
  await db.sql`INSERT INTO factory.host_samples (at, load) VALUES (${old}, 1), (${new Date(now.getTime() - 86_400_000)}, 1)`
  const pass = await hostPass({
    uow,
    clock: { now: () => now },
    sampler: {
      sample: async () => ({ load: 2, swapoutMbPer300s: 0, ...NO_BYTES }),
    },
    processes: { read: async () => null },
    ...noSnapshot(),
    facts: async () => ({ ok: false, error: { kind: 'gone', detail: 'x' } }),
  })
  expect(pass).toEqual({ ok: true, value: { pruned: 1, leadRows: null, classRows: null } })
  await db.sql`DELETE FROM factory.host_samples WHERE at < ${now}`
  const rows =
    await db.sql`SELECT load, memory_used_bytes, swap_used_bytes, leads, queued, load_ceiling FROM factory.host_samples`
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({
    load: 2,
    memory_used_bytes: null,
    swap_used_bytes: null,
    leads: null,
    queued: null,
    load_ceiling: null,
  })
  expect(await db.sql`SELECT 1 FROM factory.lead_samples`).toHaveLength(0)
})

const snapProc = (pid: number, ppid: number, extra: Partial<SnapshotProc> = {}): SnapshotProc => ({
  pid,
  ppid,
  childCpuMs: null,
  footprintKib: 1024,
  cpuMs: null,
  name: `p${pid}`,
  user: 'me',
  exe: `/opt/bin/p${pid}`,
  label: null,
  session: null,
  slot: null,
  slotActive: false,
  vm: null,
  cwd: null,
  target: null,
  ...extra,
})

test('a pass with a process table stores the facts and one row per lead, and prunes lead samples after 30 days', async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ loops: postgresLoopStore(tx) }))
  const now = new Date()
  const base = '/work/app/.claude/worktrees/factory-7-1'
  await db.sql`
    INSERT INTO factory.lead_attempts (issue_id, attempt, branch, repo_path, worktree_path, first_try_at)
    VALUES ('issue_7', 1, 'factory/7-1', '/work/app', ${base}, ${now}),
      ('issue_8', 1, 'factory/8-1', '/work/app', '/work/app/.claude/worktrees/factory-8-1', ${now})`
  await db.sql`UPDATE factory.lead_attempts SET gone_at = ${new Date(now.getTime() - 3_600_000)} WHERE issue_id = 'issue_8'`
  await db.sql`
    INSERT INTO factory.lead_samples (at, worktree, repo, rss_mib, procs)
    VALUES (${new Date(now.getTime() - 31 * 86_400_000)}, '/old', 'app', 10, 1), (${new Date(now.getTime() - 86_400_000)}, '/recent', 'app', 10, 1)`
  const pass = await hostPass({
    uow,
    clock: { now: () => now },
    sampler: { sample: async () => ({ load: 1, swapoutMbPer300s: 0, ...NO_BYTES }) },
    processes: {
      read: async () => [
        { pid: 10, ppid: 1, rssKib: 2048, footprintKib: 1024, cwd: base },
        { pid: 11, ppid: 10, rssKib: 1024, footprintKib: 512, cwd: '/elsewhere' },
        // a slot run under the lead (3 GiB) and the step it started: left out of the lead's cost
        { pid: 12, ppid: 10, rssKib: 1024, footprintKib: 512, cwd: base },
        { pid: 13, ppid: 12, rssKib: 3 * 1024 * 1024, footprintKib: 3 * 1024 * 1024, cwd: base },
        { pid: 20, ppid: 1, rssKib: 4096, footprintKib: null, cwd: '/work/app/.claude/worktrees/factory-8-1' },
      ],
    },
    snapshot: {
      read: async () => ({
        procs: [
          snapProc(10, 1),
          snapProc(11, 10),
          snapProc(12, 10, { slot: 'factory-7-1 make check-fast' }),
          snapProc(13, 12),
          snapProc(20, 1),
        ],
        busyMs: null,
        newestPid: null,
        processes: 5,
        cpuIdlePct: null,
        cpuUserPct: null,
        cpuSysPct: null,
        pressureLevel: null,
        kernelFreePct: null,
        compressorMib: null,
        vmFreeGib: null,
        collectorCpuMs: 0,
      }),
    },
    memory: { current: emptySnapshotMemory() },
    self: { pid: 1, dirs: [] },
    facts: async () => ({ ok: true, value: { leads: 1, queued: 2, loadCeiling: 6.5 } }),
  })
  expect(pass).toMatchObject({ ok: true, value: { pruned: 0, leadRows: 1 } })
  const [sample] = await db.sql`SELECT leads, queued, load_ceiling FROM factory.host_samples WHERE at = ${now}`
  expect(sample).toEqual({ leads: 1, queued: 2, load_ceiling: 6.5 })
  const rows =
    await db.sql`SELECT worktree, repo, issue, attempt, rss_mib, footprint_mib, procs, outside_slots FROM factory.lead_samples ORDER BY worktree`
  expect(rows).toEqual([
    {
      worktree: '/recent',
      repo: 'app',
      issue: null,
      attempt: null,
      rss_mib: 10,
      footprint_mib: null,
      procs: 1,
      outside_slots: true,
    },
    { worktree: base, repo: 'app', issue: 7, attempt: 1, rss_mib: 3, footprint_mib: 2, procs: 2, outside_slots: true },
  ])
  await db.sql`DELETE FROM factory.lead_samples`
  await db.sql`DELETE FROM factory.lead_attempts`
  await db.sql`DELETE FROM factory.host_samples WHERE at = ${now}`
})

test("a pass measures the attempts' worktrees at most every ten minutes, and the store learns a repo's sizes from them", async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ loops: postgresLoopStore(tx) }))
  // a fixed past instant: passes ten minutes on must not cross the real clock's hour, which would roll up other tests' class samples
  const t0 = new Date('2026-11-17T03:00:00Z')
  const trees = [1, 2, 3, 4].map((n) => `/work/app/.claude/worktrees/factory-${n}-1`)
  for (const [i, path] of trees.entries()) {
    await db.sql`
      INSERT INTO factory.lead_attempts (issue_id, attempt, branch, repo_path, worktree_path, first_try_at)
      VALUES (${`issue_${i + 1}`}, 1, ${`factory/${i + 1}-1`}, '/work/app', ${path}, ${t0})`
  }
  const measured: string[] = []
  const sizer = {
    reader: {
      sizeMib: async (path: string) => {
        measured.push(path)
        // the first tree is gone already: du could not read it
        return path === trees[0] ? err(portError('unreadable', 'du exited 1')) : ok(2000 + trees.indexOf(path))
      },
    },
    measuredAt: new Map<string, number>(),
  }
  const deps = {
    uow,
    sampler: { sample: async () => ({ load: 1, swapoutMbPer300s: 0, ...NO_BYTES }) },
    processes: { read: async () => null },
    snapshot: { read: async () => null },
    memory: { current: emptySnapshotMemory() },
    self: { pid: 1, dirs: [] },
    facts: async () => ({ ok: true as const, value: { leads: 4, queued: 0, loadCeiling: 6.5 } }),
    sizer,
  }
  await hostPass({ ...deps, clock: { now: () => t0 } })
  // three per pass, the unreadable one included; the fourth waits for the next minute
  expect(measured).toEqual(trees.slice(0, 3))
  await hostPass({ ...deps, clock: { now: () => new Date(t0.getTime() + 60_000) } })
  expect(measured).toEqual(trees)
  // ten minutes on, all four are due again, but only three are read in the pass
  await hostPass({ ...deps, clock: { now: () => new Date(t0.getTime() + 11 * 60_000) } })
  expect(measured).toHaveLength(7)

  const rows = await db.sql`SELECT worktree, repo, issue, attempt, mib FROM factory.worktree_sizes ORDER BY worktree`
  expect(rows).toEqual([
    { worktree: trees[1], repo: 'app', issue: 2, attempt: 1, mib: 2001 },
    { worktree: trees[2], repo: 'app', issue: 3, attempt: 1, mib: 2002 },
    { worktree: trees[3], repo: 'app', issue: 4, attempt: 1, mib: 2003 },
  ])
  const learned = await postgresCapacityStore(db.sql).worktreeSizes()
  expect(learned).toEqual([{ repo: 'app', attempts: 3, sizesMibNewestFirst: expect.any(Array) }])
  expect(learned[0]?.sizesMibNewestFirst.toSorted()).toEqual([2001, 2002, 2003])
  await db.sql`DELETE FROM factory.worktree_sizes`
  await db.sql`DELETE FROM factory.lead_attempts`
  await db.sql`DELETE FROM factory.host_samples WHERE at >= ${t0} AND at < ${new Date(t0.getTime() + 3_600_000)}`
})

test('a pass with a snapshot stores the signals, the class rows and the notable processes, rolls hours up and prunes', async () => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ loops: postgresLoopStore(tx) }))
  const t0 = new Date(Date.UTC(2026, 10, 14, 10, 59))
  const worktree = '/work/app/.claude/worktrees/factory-9-1'
  await db.sql`
    INSERT INTO factory.lead_attempts (issue_id, attempt, branch, repo_path, worktree_path, first_try_at)
    VALUES ('issue_9', 1, 'factory/9-1', '/work/app', ${worktree}, ${t0})`
  await db.sql`INSERT INTO factory.host_class_samples (at, class, footprint_mib, procs) VALUES (${new Date(t0.getTime() - 15 * 86_400_000)}, 'other', 1, 1)`
  await db.sql`INSERT INTO factory.host_class_hours (hour, class, mib_minutes, peak_mib, cpu_seconds, minutes) VALUES (${new Date(t0.getTime() - 401 * 86_400_000)}, 'other', 1, 1, 0, 1)`
  const proc = (
    pid: number,
    ppid: number,
    mib: number,
    cpuS: number,
    extra: Partial<SnapshotProc> = {},
  ): SnapshotProc => ({
    pid,
    ppid,
    footprintKib: mib * 1024,
    cpuMs: cpuS * 1000,
    childCpuMs: null,
    name: `p${pid}`,
    user: 'me',
    exe: `/opt/bin/p${pid}`,
    label: null,
    session: null,
    slot: null,
    slotActive: false,
    vm: null,
    cwd: null,
    target: null,
    ...extra,
  })
  // a lead (claude in its worktree) with a slot run under it, a tenant job, the server's job, and a root daemon
  const snapshotAt = (claudeMib: number, cpuS: number) => [
    proc(1, 0, 10, 1, { user: 'root', exe: '/sbin/launchd' }),
    proc(100, 1, claudeMib, cpuS, { cwd: worktree }),
    proc(101, 100, 50, cpuS, { slot: 'factory-9-1 make check-fast' }),
    proc(102, 101, 1500, cpuS, { slotActive: true }),
    proc(200, 1, 300, cpuS, { label: 'com.example.worker' }),
    proc(300, 1, 40, cpuS, { label: 'com.example.factory' }),
    proc(301, 300, 60, cpuS),
  ]
  let next = snapshotAt(200, 10)
  let counters = { busyMs: 1_000_000, newestPid: 500 }
  const deps = {
    uow,
    sampler: { sample: async () => ({ load: 3, swapoutMbPer300s: 0, ...NO_BYTES }) },
    processes: { read: async () => null },
    snapshot: {
      read: async () => ({
        procs: next,
        ...counters,
        processes: 7,
        cpuIdlePct: 40.5,
        cpuUserPct: 35,
        cpuSysPct: 24.5,
        pressureLevel: 2,
        kernelFreePct: 57,
        compressorMib: 900,
        vmFreeGib: 120.5,
        collectorCpuMs: 420,
      }),
    },
    memory: { current: emptySnapshotMemory() },
    self: { pid: 301, dirs: [] },
    facts: async () => ({ ok: false as const, error: { kind: 'gone' as const, detail: 'x' } }),
  }
  const first = await hostPass({ ...deps, clock: { now: () => t0 } })
  expect(first).toEqual({ ok: true, value: { pruned: 2, leadRows: null, classRows: 5 } })
  const [signals] = await db.sql`
    SELECT pressure_level, compressor_mib, processes, cpu_idle_pct, cpu_user_pct, cpu_sys_pct, vm_free_gib, collector_cpu_ms
    FROM factory.host_samples WHERE at = ${t0}`
  expect(signals).toEqual({
    pressure_level: 2,
    compressor_mib: 900,
    processes: 7,
    cpu_idle_pct: 40.5,
    cpu_user_pct: 35,
    cpu_sys_pct: 24.5,
    vm_free_gib: 120.5,
    collector_cpu_ms: 420,
  })
  const classesAt = (at: Date) => db.sql`
    SELECT class, repo, tenant, issue, step, footprint_mib, cpu_ms::int AS cpu_ms, procs
    FROM factory.host_class_samples WHERE at = ${at} ORDER BY footprint_mib DESC`
  // the first snapshot has no CPU figures: nothing to take a difference from
  expect(await classesAt(t0)).toEqual([
    {
      class: 'step',
      repo: 'app',
      tenant: null,
      issue: 9,
      step: 'make check-fast',
      footprint_mib: 1550,
      cpu_ms: null,
      procs: 2,
    },
    {
      class: 'tenant',
      repo: null,
      tenant: 'com.example.worker',
      issue: null,
      step: null,
      footprint_mib: 300,
      cpu_ms: null,
      procs: 1,
    },
    { class: 'lead', repo: 'app', tenant: null, issue: 9, step: 'other', footprint_mib: 200, cpu_ms: null, procs: 1 },
    { class: 'factory', repo: null, tenant: null, issue: null, step: null, footprint_mib: 100, cpu_ms: null, procs: 2 },
    { class: 'system', repo: null, tenant: null, issue: null, step: null, footprint_mib: 10, cpu_ms: null, procs: 1 },
  ])

  // a minute later the lead grew by 250 MiB and every process used 6 s more
  const t1 = new Date(t0.getTime() + 60_000)
  next = snapshotAt(450, 16)
  // 100 busy core seconds and 18000 processes in that minute
  counters = { busyMs: 1_100_000, newestPid: 18_500 }
  expect(await hostPass({ ...deps, clock: { now: () => t1 } })).toMatchObject({ ok: true, value: { classRows: 6 } })
  const [counted] = await db.sql`
    SELECT cpu_busy_seconds, process_starts_per_s FROM factory.host_samples WHERE at = ${t1}`
  expect(counted).toEqual({ cpu_busy_seconds: 100, process_starts_per_s: 300 })
  const classCpu = await classesAt(t1)
  // the classes add up to the busy CPU
  expect(classCpu.reduce((sum: number, row: { cpu_ms: number | null }) => sum + (row.cpu_ms ?? 0), 0)).toBe(100_000)
  const lead = (await classesAt(t1)).find((row: { class: string }) => row.class === 'lead')
  expect(lead).toMatchObject({ footprint_mib: 450, cpu_ms: 6000 })
  const processes = await db.sql`
    SELECT pid, name, class, repo, issue, footprint_mib, why, grown_mib FROM factory.host_process_samples
    WHERE at = ${t1} ORDER BY footprint_mib DESC`
  expect(
    processes.map((row: { pid: number; why: string; grown_mib: number | null }) => [row.pid, row.why, row.grown_mib]),
  ).toEqual([
    [102, 'large', null],
    [100, 'growth', 250],
    [200, 'top', null],
    [301, 'top', null],
    [101, 'top', null],
    [300, 'top', null],
    [1, 'top', null],
  ])
  // t1 opened hour 11: hour 10 (one minute) is rolled up, per class, repo and tenant
  const hours = await db.sql`
    SELECT class, repo, tenant, mib_minutes::int AS mib_minutes, peak_mib, minutes FROM factory.host_class_hours
    WHERE hour = ${new Date(Date.UTC(2026, 10, 14, 10))} ORDER BY class`
  expect(hours).toEqual([
    { class: 'factory', repo: '', tenant: '', mib_minutes: 100, peak_mib: 100, minutes: 1 },
    { class: 'lead', repo: 'app', tenant: '', mib_minutes: 200, peak_mib: 200, minutes: 1 },
    { class: 'step', repo: 'app', tenant: '', mib_minutes: 1550, peak_mib: 1550, minutes: 1 },
    { class: 'system', repo: '', tenant: '', mib_minutes: 10, peak_mib: 10, minutes: 1 },
    { class: 'tenant', repo: '', tenant: 'com.example.worker', mib_minutes: 300, peak_mib: 300, minutes: 1 },
  ])
  await db.sql`DELETE FROM factory.host_class_samples`
  await db.sql`DELETE FROM factory.host_process_samples`
  await db.sql`DELETE FROM factory.host_class_hours`
  await db.sql`DELETE FROM factory.host_samples WHERE at IN (${t0}, ${t1})`
  await db.sql`DELETE FROM factory.lead_attempts`
})

test('classCpu: the CPU of each class and repo over the window, ranked, with the host minutes it spans', async () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 18, 14, min))
  const row = (min: number, cls: string, repo: string | null, cpuMs: number | null) =>
    db.sql`INSERT INTO factory.host_class_samples (at, class, repo, footprint_mib, cpu_ms, procs) VALUES (${at(min)}, ${cls}, ${repo}, 1, ${cpuMs}, 1)`
  await db.sql`DELETE FROM factory.host_class_samples`
  await row(0, 'lead', 'app', 999_000) // before the window
  await row(5, 'lead', 'app', 30_000)
  await row(5, 'step', 'app', 5_000)
  await row(6, 'lead', 'app', 45_000)
  await row(6, 'system', null, 10_000)
  await row(6, 'owner', null, null) // CPU not read: not a group
  await row(9, 'lead', 'app', null) // a minute whose rows carry no CPU (the first snapshot after a restart)
  const hostRow = (min: number, idle: number | null, user: number, sys: number) =>
    db.sql`INSERT INTO factory.host_samples (at, cpu_idle_pct, cpu_user_pct, cpu_sys_pct) VALUES (${at(min)}, ${idle}, ${user}, ${sys})`
  const clearHostRows = () => db.sql`DELETE FROM factory.host_samples WHERE at >= ${at(0)} AND at <= ${at(59)}`
  await clearHostRows()
  await hostRow(0, 0, 50, 50) // before the window
  await hostRow(5, 10, 60, 30)
  await hostRow(6, 0, 70, 30)
  await hostRow(7, null, 1, 1) // no split read: not averaged
  await hostRow(8, 50, 25, 25) // no class rows that minute: the split covers the minutes the groups do
  await hostRow(9, 40, 30, 30) // class rows without CPU that minute: not covered either
  await row(10, 'lead', 'app', 600_000) // class CPU at a minute whose top header was not parsed: not covered
  await hostRow(10, null, 0, 0)
  const window = await loopReads(db.sql).classCpu(at(1))
  expect(window.minutes).toBe(2)
  expect(window.host).toEqual({ samples: 2, idlePct: 5, userPct: 65, sysPct: 30 })
  expect(window.rows).toEqual([
    { class: 'lead', repo: 'app', cpuMs: 75_000 },
    { class: 'system', repo: null, cpuMs: 10_000 },
    { class: 'step', repo: 'app', cpuMs: 5_000 },
  ])
  expect(await loopReads(db.sql).classCpu(at(30))).toEqual({ minutes: 0, rows: [], host: null })
  await db.sql`DELETE FROM factory.host_class_samples`
  await clearHostRows()
})

test('readLeadCosts: per repo, the attempts and the p80 of the newest ten attempt peaks', async () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 10, 12, min))
  const rows: [number, string, string, number][] = [
    // repo a: five attempts, peaks 100..500; the newest (w5) peaks at 500 in its last sample
    [0, 'a', 'w1', 50],
    [1, 'a', 'w1', 100],
    [2, 'a', 'w2', 200],
    [3, 'a', 'w3', 300],
    [4, 'a', 'w4', 400],
    [5, 'a', 'w5', 450],
    [6, 'a', 'w5', 500],
    [7, 'a', 'w5', 120],
    // repo b: two attempts
    [8, 'b', 'x1', 70],
    [9, 'b', 'x2', 90],
  ]
  for (const [min, repo, worktree, mib] of rows) {
    await db.sql`INSERT INTO factory.lead_samples (at, worktree, repo, rss_mib, procs) VALUES (${at(min)}, ${worktree}, ${repo}, ${mib}, 2)`
  }
  expect(await readLeadCosts(db.sql)).toEqual([
    { repo: 'a', attempts: 5, peakMibP80: 400 },
    { repo: 'b', attempts: 2, peakMibP80: 90 },
  ])
  await db.sql`DELETE FROM factory.lead_samples`
})

test('readLeadCosts: rows from before the slots were left out (outside_slots false) are not counted', async () => {
  const at = (min: number) => new Date(Date.UTC(2026, 10, 10, 12, min))
  await db.sql`INSERT INTO factory.lead_samples (at, worktree, repo, rss_mib, procs, outside_slots) VALUES
    (${at(0)}, 'o1', 'z', 9000, 2, false), (${at(1)}, 'o2', 'z', 9000, 2, false),
    (${at(2)}, 'n1', 'z', 500, 2, true), (${at(3)}, 'n2', 'z', 600, 2, true), (${at(4)}, 'o3', 'y', 9000, 2, false)`
  expect(await readLeadCosts(db.sql)).toEqual([{ repo: 'z', attempts: 2, peakMibP80: 600 }])
  await db.sql`DELETE FROM factory.lead_samples`
})

test('GET /v1/host: the model parses; no history gives samples []; unbound is 503', async () => {
  const tokens = {
    owner: 'owner-token-0123456789',
    agent: 'agent-token-0123456789',
    machine: 'door-token-0123456789',
    read: 'read-token-0123456789',
  }
  const base = { tokens, health: { read: () => Promise.reject(new Error('unused')) }, log: () => {} }
  const get = (app: ReturnType<typeof createApp>) =>
    app.handle(new Request('http://localhost/v1/host', { headers: { authorization: `Bearer ${tokens.owner}` } }))
  const startedAt = new Date('2026-11-09T08:00:00Z')
  const host = { version: 'v1', startedAt, top: async () => ({ topByCpu: [], topByMemory: [] }) }
  const bound = createApp({ ...base, readModels: { sql: db.sql, host } })
  const model = HostHistoryModel.parse(await (await get(bound)).json())
  expect(model).toMatchObject({ version: 'v1', startedAt: startedAt.toISOString() })
  expect(model.samples).toHaveLength(1)

  await db.sql`DELETE FROM factory.host_samples`
  expect(HostHistoryModel.parse(await (await get(bound)).json()).samples).toEqual([])
  expect((await get(createApp({ ...base, readModels: { sql: db.sql } }))).status).toBe(503)
  expect((await get(createApp(base))).status).toBe(503)
})
