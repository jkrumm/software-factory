import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { giveSlotBack, recordStepCost, touchSlot } from '../../src/app/capacity-slots.ts'
import {
  DEFAULT_PRIOR_MIB,
  declaredMakeStep,
  looseStepName,
  namedProjectOf,
  stepKindOf,
  stepNameOf,
  stepPrior,
} from '../../src/domains/capacity/costs.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-11-14T12:00:00Z')
const WORKTREE = '/src/p/.claude/worktrees/factory-1-1'

describe('the name a step is learned under', () => {
  test('a worktree word becomes the project, any other label keeps its words behind it', () => {
    expect(stepNameOf('factory-1-1 unit', WORKTREE, 'p')).toBe('p unit')
    expect(stepNameOf('make check', '/src/p', 'p')).toBe('p make check')
    expect(stepNameOf('make check', '/src/p', undefined)).toBe('make check')
    expect(stepNameOf('factory-1-1 unit', `${WORKTREE}/apps/server`, 'p')).toBe('p unit')
    expect(stepNameOf('factory-1-1', WORKTREE, 'p')).toBe('p p')
    expect(stepNameOf('p unit', WORKTREE, 'p')).toBe('p unit')
    expect(stepNameOf('factory-2-1 unit', WORKTREE, 'p')).toBe('p factory-2-1 unit')
    expect(stepNameOf('factory-1-1 unit', '/src/p', 'p')).toBe('p factory-1-1 unit')
    expect(stepNameOf('factory-1-1 unit', WORKTREE, undefined)).toBe('factory-1-1 unit')
    expect(stepNameOf('factory-1-1 unit', undefined, 'p')).toBe('factory-1-1 unit')
  })

  test('a make call under a label naming a step of another target is named by its own target; a declared step of the target still names it', () => {
    const declared = { e2e: { make: 'e2e' }, unit: { make: 'test' } }
    const make = (target: string, vars: string[] = []) => ({ target, vars })
    expect(declaredMakeStep('e2e beta', WORKTREE, 'p', declared, make('e2e-beta'))).toBe('p make e2e-beta')
    expect(declaredMakeStep('e2e beta quick', WORKTREE, 'p', declared, make('e2e-beta'))).toBe('p make e2e-beta quick')
    expect(
      declaredMakeStep('e2e beta', WORKTREE, 'p', { ...declared, beta: { make: 'e2e-beta' } }, make('e2e-beta')),
    ).toBe('p beta')
    expect(declaredMakeStep('fpp e2e', WORKTREE, 'p', declared, make('e2e'))).toBe('p e2e')
    expect(declaredMakeStep('red', WORKTREE, 'p', declared, make('e2e-beta'))).toBeUndefined()
  })

  test('a bare name the project declares becomes <project> <step>, its quick run too; an undeclared one too', () => {
    const declared = { 'check-fast': {} }
    expect(stepNameOf('check-fast', WORKTREE, 'p', declared)).toBe('p check-fast')
    expect(stepNameOf('check-fast quick', WORKTREE, 'p', declared)).toBe('p check-fast quick')
    expect(stepNameOf('red', WORKTREE, 'p', declared)).toBe('p red')
    expect(stepNameOf('check-fast', '/src/p', 'p')).toBe('p check-fast')
  })

  test('the one declared step named among the words of a label is the step, whatever the other words say', () => {
    const declared = { site: {}, 'check-fast': {}, unit: { make: 'test' }, check: {} }
    const name = (label: string) => stepNameOf(label, WORKTREE, 'p', declared)
    for (const [label, step] of [
      ['fpp site', 'p site'],
      ['fpp check-fast', 'p check-fast'],
      ['sf unit', 'p unit'],
      ['agw check-fast 9273', 'p check-fast'],
      ['argo check-fast rerun', 'p check-fast'],
      ['weatherorb check-fast 3280', 'p check-fast'],
      ['free-planning-poker make check-fast', 'p check-fast'],
      ['p make test', 'p unit'],
      ['fpp check-fast quick', 'p check-fast quick'],
    ] as const) {
      expect(name(label)).toBe(step)
      expect(looseStepName(label, WORKTREE, 'p', declared)).toBe(true)
    }
    // two names, none, or several typed targets: as before
    for (const label of ['fpp unit check', 'fpp red']) expect(name(label)).toBe(`p ${label}`)
    expect(name('p make lint+test')).toBe('p make lint+test')
    expect(name('make lint+test')).toBe('p make lint+test')
    // no label of the caller's project is left without its name in front, or no rule would be found for it
    expect(name('bun make lint+test now')).toBe('p bun make lint+test now')
    for (const label of ['p unit', 'check-fast']) expect(looseStepName(label, WORKTREE, 'p', declared)).toBe(false)
  })

  test('a hook name of a run made in another directory names its project; any other name does not', () => {
    const projects = [{ repo: '/src/app' }, { repo: '/src/tools' }]
    const [app] = projects
    const named = (name: string, cwd = '/src/app') => namedProjectOf(projects, name, cwd, app)?.repo
    expect(named('tools make check')).toBe('/src/tools')
    expect(named('tools make check-fast quick')).toBe('/src/tools')
    expect(named('tools static')).toBe('/src/tools')
    // the caller's own: it stays where it is held
    expect(named('app make check')).toBeUndefined()
    // a lead's own step that happens to start with a project's name, and a directory that is no project
    expect(named('tools tests')).toBeUndefined()
    expect(named('tools check')).toBeUndefined()
    expect(named('other make check')).toBeUndefined()
    // a subdirectory of the caller's own project that shares a project's name
    expect(named('tools make check', '/src/app/packages/tools')).toBeUndefined()
    expect(namedProjectOf(projects, 'tools make check', '/tmp/x', undefined)?.repo).toBe('/src/tools')
    // a second directory of a name: its own steps stay with it, and from elsewhere the name says neither
    const twins = [...projects, { repo: '/work/app' }]
    expect(namedProjectOf(twins, 'app make check', '/work/app', twins[2])).toBeUndefined()
    expect(namedProjectOf(twins, 'app make check', '/src/tools', twins[1])).toBeUndefined()
  })

  test('a step with nothing learned is sized by its kind, then its project, then the default', () => {
    const steps = new Map<string, number | null>([
      ['p unit', 6000],
      ['p layout', 2400],
      ['p lint', null],
    ])
    expect(stepKindOf('p make check-fast')).toBe('check-fast')
    expect(stepPrior('p other unit', steps)).toEqual({ mib: 6000, from: 'kind' })
    expect(stepPrior('p e2e', steps)).toEqual({ mib: 6000, from: 'project' })
    expect(stepPrior('p e2e', new Map())).toEqual({ mib: DEFAULT_PRIOR_MIB, from: 'default' })
    expect(stepPrior('p lint', new Map([['p lint', null]]))).toEqual({ mib: DEFAULT_PRIOR_MIB, from: 'default' })
  })
})

describe('a step is sized from its project', () => {
  let world: World
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
    world.clock.set(AT)
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', '{"apiVersion":"factory/v2","name":"p"}'::jsonb)`
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, 1000, 400, 300, 0, 1)`
  })

  const deps = () => ({
    ...world.deps,
    slots: 2,
    cores: 12,
    loadCeiling: 36,
  })
  const learn = (name: string, peak: number, repo = '/src/p') =>
    world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
      VALUES (${new Date(AT.getTime() - 60_000)}, ${name}, ${repo}, ${peak}, 1, 1000, 0, 0)`
  const hold = async () => {
    for (const id of ['a', 'b']) expect(value(await touchSlot(deps(), { id, name: id })).granted).toBe(true)
  }
  const countReads = <T extends { recentRuns: (name: string, limit: number, ceiling: number) => Promise<unknown> }>(
    capacity: T,
    reads: string[],
  ): T =>
    new Proxy(capacity, {
      get: (target, prop) => {
        if (prop !== 'recentRuns') return Reflect.get(target, prop)
        return (name: string, limit: number, ceiling: number) => {
          reads.push(name)
          return target.recentRuns(name, limit, ceiling)
        }
      },
    })
  test('a step learned as short from its runs on the mini passes a high load; one with 4 runs waits', async () => {
    for (let n = 0; n < 5; n++) await learn('p lint', 300)
    for (let n = 0; n < 4; n++) await learn('p types', 300)
    const host: typeof world.deps.host = Object.create(world.deps.host, {
      load: { value: async () => ({ ok: true, value: 40 }) },
    })
    const ask = async (id: string, name: string) =>
      value(await touchSlot({ ...deps(), host }, { id, name, cwd: '/src/p' }))
    await hold()
    expect((await ask('types', 'p types')).granted).toBe(false)
    expect((await ask('lint', 'p lint')).granted).toBe(true)
    // the mark is stored with the row: the second takes the last short place, the third queues
    expect((await ask('lint2', 'p lint')).granted).toBe(true)
    expect((await ask('lint3', 'p lint')).granted).toBe(false)
  })

  const worktreeStep = (id = 'c') => touchSlot(deps(), { id, name: 'factory-1-1 unit', cwd: WORKTREE })

  test("the project's peaks come newest first, green and failed runs together", async () => {
    const run = (minutesAgo: number, peak: number, exitCode: number) => world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
      VALUES (${new Date(AT.getTime() - minutesAgo * 60_000)}, 'p unit', '/src/p', ${peak}, 1, 1000, 0, ${exitCode})`
    await run(30, 100, 2)
    await run(20, 200, 0)
    await run(10, 300, 2)
    const peaks = value(
      await world.deps.uow.run(async ({ capacity }) =>
        ok(await capacity.projectPeaks('/src/p', 'p', new Date(0), 8, 2048)),
      ),
    )
    expect(peaks.get('p unit')?.map((r) => r.peakRssMib)).toEqual([300, 200, 100])
  })

  test('a part ended for another’s red is no run of the step, green or failed', async () => {
    await learn('p unit', 100)
    await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, call_id)
      VALUES (${AT}, 'p unit', '/src/p', 900, 1, 1000, 0, NULL, 'c')`
    const [peaks, runs] = value(
      await world.deps.uow.run(async ({ capacity }) =>
        ok([
          await capacity.projectPeaks('/src/p', 'p', new Date(0), 8, 2048),
          await capacity.recentRuns('p unit', 8, 2048),
        ] as const),
      ),
    )
    expect(peaks.get('p unit')?.map((r) => r.peakRssMib)).toEqual([100])
    expect(runs.map((r) => r.peakRssMib)).toEqual([100])
    const sizes = value(
      await world.deps.uow.run(async ({ capacity }) => ok(await capacity.miniRunSizes('p unit', new Date(0)))),
    )
    expect(sizes.map((r) => r.peakRssMib)).toEqual([100])
  })

  test("a worktree's step is granted beyond the base on its project's learned peak", async () => {
    await learn('p unit', 1000)
    await hold()
    expect(value(await worktreeStep()).granted).toBe(true)
  })

  test("and waits on that peak when it does not fit, whatever the worktree's own name never ran", async () => {
    await learn('p unit', 30_000)
    await hold()
    const waits = value(await worktreeStep())
    expect(waits.granted).toBe(false)
    expect(waits.why).toContain('needs 29.3 GiB (learned from the last runs)')
  })

  test('steps parked on a lock leave their cores to the step that holds it; working ones do not', async () => {
    await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
      VALUES (${AT}, 'p a', '/src/p', 100, 6, 1000, 0, 0), (${AT}, 'p b', '/src/p', 100, 6, 1000, 0, 0),
             (${AT}, 'p lock', '/src/p', 100, 2, 1000, 0, 0)`
    const ask = async (id: string, rssMib?: number) =>
      value(await touchSlot(deps(), { id, name: `p ${id}`, cwd: '/src/p', rssMib, holding: rssMib !== undefined }))
    for (const id of ['a', 'b']) expect((await ask(id)).granted).toBe(true)
    for (const seconds of [20, 40, 61]) {
      world.clock.set(new Date(AT.getTime() + seconds * 1000))
      for (const id of ['a', 'b']) await ask(id, 500)
    }
    expect((await ask('lock')).why).toContain('waiting for cores')
    for (const id of ['a', 'b']) await ask(id, 1)
    expect((await ask('lock')).granted).toBe(true)
  })

  test('steps parked on a lock take one base slot together, so the lock holder starts under a high load', async () => {
    const host: typeof world.deps.host = Object.create(world.deps.host, {
      load: { value: async () => ({ ok: true, value: 40 }) },
    })
    const ask = async (id: string, rssMib?: number) =>
      value(await touchSlot({ ...deps(), host }, { id, name: id, rssMib, holding: rssMib !== undefined }))
    for (const id of ['a', 'b']) expect((await ask(id)).granted).toBe(true)
    for (const seconds of [20, 40, 61]) {
      world.clock.set(new Date(AT.getTime() + seconds * 1000))
      for (const id of ['a', 'b']) await ask(id, 500)
    }
    expect((await ask('lock')).why).toContain('for a slot beyond the first 2')
    for (const id of ['a', 'b']) await ask(id, 1)
    expect((await ask('lock')).granted).toBe(true)
    expect((await ask('next')).why).toContain('for a slot beyond the first 3')
  })

  test('a size is read from the ledger once a minute, however often the line asks', async () => {
    const server = deps()
    const ask = async () => value(await touchSlot(server, { id: 'c', name: 'factory-1-1 unit', cwd: WORKTREE }))
    await learn('p unit', 30_000)
    await hold()
    expect((await ask()).granted).toBe(false)
    await world.db.sql`UPDATE factory.step_costs SET peak_rss_mib = 1000`
    world.clock.set(new Date(AT.getTime() + 20_000))
    expect((await ask()).why).toContain('needs 29.3 GiB')
    world.clock.set(new Date(AT.getTime() + 61_000))
    expect((await ask()).why ?? '').not.toContain('needs 29.3 GiB')
  })

  test('a waiter reads a step from the ledger once a minute, and a run recorded for it reads it again', async () => {
    await learn('p unit', 30_000)
    const reads: string[] = []
    const uow = world.deps.uow
    const counting = {
      run: (fn: Parameters<typeof uow.run>[0]) =>
        uow.run((ctx) => fn({ ...ctx, capacity: countReads(ctx.capacity, reads) })),
    } as unknown as typeof uow
    const server = { ...deps(), uow: counting }
    const ask = async () => value(await touchSlot(server, { id: 'c', name: 'factory-1-1 unit', cwd: WORKTREE }))
    await hold()
    for (let n = 0; n < 3; n++) await ask()
    expect(reads).toContain('p unit')
    expect(new Set(reads).size).toBe(reads.length)
    reads.length = 0
    value(
      await recordStepCost(server, {
        cwd: '/src/p',
        commit: 'e5d497b',
        branch: 'master',
        dirty: false,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        name: 'p unit',
        peakRssMib: 1000,
      }),
    )
    await ask()
    expect(reads).toEqual(['p unit'])
    reads.length = 0
    world.clock.set(new Date(AT.getTime() + 20_000))
    await ask()
    expect(reads).toEqual([])
    world.clock.set(new Date(AT.getTime() + 61_000))
    await ask()
    expect(reads).toContain('p unit')
  })

  test('a step nobody has run is granted beyond the base when its prior fits, and waits when it does not', async () => {
    await hold()
    expect(value(await touchSlot(deps(), { id: 'c', name: 'p lint', cwd: '/src/p' })).granted).toBe(true)
  })

  test("the prior is the project's largest step, and says it is a guess", async () => {
    await learn('p unit', 30_000)
    await hold()
    const guess = value(await touchSlot(deps(), { id: 'c', name: 'p lint', cwd: '/src/p' }))
    expect(guess.granted).toBe(false)
    expect(guess.why).toContain("a guess: the project's largest step")
    const kind = value(await touchSlot(deps(), { id: 'd', name: 'p more unit', cwd: '/src/p' }))
    expect(kind.why).toContain('a guess: the largest step of this kind')
  })

  test("a `make -C` run of another project is that project's cost, without the caller's commit", async () => {
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('tools', '/src/tools', 'file', '{"apiVersion":"factory/v2","name":"tools"}'::jsonb)`
    const cost = { cwd: '/src/p', commit: 'e5d497b', branch: 'master', dirty: false, cpuSeconds: 1, durationMs: 1000 }
    const rest = { waitMs: 0, exitCode: 0 }
    value(await recordStepCost(deps(), { ...cost, ...rest, name: 'tools make check', peakRssMib: 1002 }))
    value(await recordStepCost(deps(), { ...cost, ...rest, name: 'p test', peakRssMib: 600 }))
    value(await recordStepCost(deps(), { ...cost, ...rest, cwd: '/tmp/x', name: 'tools static', peakRssMib: 1 }))
    const rows = await world.db.sql`
      SELECT name, repo, vcs_ref_head_revision AS commit, branch FROM factory.step_costs ORDER BY name`
    expect([...rows]).toEqual([
      { name: 'p test', repo: '/src/p', commit: 'e5d497b', branch: 'master' },
      { name: 'tools make check', repo: '/src/tools', commit: null, branch: null },
      { name: 'tools static', repo: '/src/tools', commit: null, branch: null },
    ])
  })

  test('waiters of one step name in two repos keep one line order, so a free slot is taken (issue 5678)', async () => {
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('q', '/src/q', 'file', '{"apiVersion":"factory/v2","name":"q"}'::jsonb)`
    const ran = (name: string, repo: string, ms: number) => world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
      VALUES (${new Date(AT.getTime() - 60_000)}, ${name}, ${repo}, 30000, 1, ${ms}, 0, 0)`
    await ran('p make check-fast', '/src/p', 600_000)
    await ran('q make check-fast', '/src/q', 1000)
    await ran('p unit', '/src/p', 300_000)
    const ask = async (id: string, name: string, cwd: string) =>
      value(await touchSlot(deps(), { id, name, cwd })).granted
    const waiters = [
      () => ask('long', 'make check-fast', '/src/p'),
      () => ask('short', 'make check-fast', '/src/q'),
      () => ask('middle', 'p unit', '/src/p'),
    ]
    await hold()
    for (const [i, waiter] of waiters.entries()) {
      world.clock.set(new Date(AT.getTime() + i * 1000))
      expect(await waiter()).toBe(false)
    }
    for (const id of ['a', 'b']) value(await giveSlotBack(deps(), id))
    // the CLI polls in a steady turn, and each save puts its caller last in the store
    const granted: boolean[] = []
    for (const waiter of [...waiters, ...waiters]) granted.push(await waiter())
    expect(granted).toContain(true)
  })

  test("a finished worktree step is stored under the project's name", async () => {
    value(
      await recordStepCost(world.deps, {
        name: 'factory-1-1 unit',
        cwd: WORKTREE,
        peakRssMib: 500,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
      }),
    )
    const rows = await world.db.sql`SELECT name, repo FROM factory.step_costs`
    expect(rows.map((r: { name: string; repo: string }) => [r.name, r.repo])).toEqual([['p unit', '/src/p']])
  })

  test("a granted waiter's split is stored with its project, and a waiter that leaves is stored as gave_up", async () => {
    await learn('p unit', 30_000)
    await hold()
    expect(value(await worktreeStep('c')).granted).toBe(false)
    expect(value(await worktreeStep('d')).granted).toBe(false)
    world.clock.set(new Date(AT.getTime() + 4000))
    expect(value(await worktreeStep('c')).granted).toBe(false)
    expect(value(await worktreeStep('d')).granted).toBe(false)
    world.clock.set(new Date(AT.getTime() + 8000))
    value(await giveSlotBack(world.deps, 'd'))
    value(await giveSlotBack(world.deps, 'a'))
    // the holders end and memory frees: c is granted and its split lands in the ledger
    value(await giveSlotBack(world.deps, 'b'))
    world.clock.set(new Date(AT.getTime() + 9000))
    expect(value(await worktreeStep('c')).granted).toBe(true)
    const rows = await world.db
      .sql`SELECT name, repo, outcome, wait_ms, split FROM factory.slot_waits ORDER BY outcome DESC`
    expect(rows.map((r: { outcome: string; repo: string }) => [r.outcome, r.repo])).toEqual([
      ['granted', '/src/p'],
      ['gave_up', '/src/p'],
    ])
    const granted = rows[0] as { wait_ms: string | number; split: string | Record<string, number> }
    const split = typeof granted.split === 'string' ? JSON.parse(granted.split) : granted.split
    expect(Number(granted.wait_ms)).toBe(9000)
    expect(split).toEqual({ memory: 9000 })
  })
})
