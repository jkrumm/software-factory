import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import {
  giveSlotBack,
  recordStepCost,
  recordStepStart,
  type StepHostDep,
  touchSlot,
} from '../../src/app/capacity-slots.ts'
import { capacityState } from '../../src/app/capacity-view.ts'
import { planningSettings } from '../../src/app/planning-settings.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { rankHosts } from '../../src/domains/capacity/remote.ts'
import { slotCounts } from '../../src/domains/capacity/slots.ts'
import { stayReason, stepRuleOf } from '../../src/kernel/step-hosts.ts'
import type { ProjectFile } from '@software-factory/contract/project'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-11-17T12:00:00Z')
const WORKTREE = '/src/p/.claude/worktrees/factory-1-1'
const GIB = 1024 ** 3

const answer = (at: Date): RemoteProbeAnswer => ({
  reading: {
    at,
    cores: 12,
    load1: 2,
    ramMib: 24_000,
    availableMib: 18_000,
    diskSizeBytes: 177 * GIB,
    diskUsedBytes: 90 * GIB,
    memoryPressure: 0,
    ioPressure: 0,
  },
  copies: [],
  steps: [],
})

const PROJECT = {
  apiVersion: 'factory/v2',
  name: 'p',
  steps: { unit: { make: 'test', remote: true, bun: '1.4.3' }, sim: { make: 'sim', needs: ['apple'] } },
}

describe('a list of step hosts', () => {
  let world: World
  /** what each host's probe answers; null: it never did */
  let probed: Record<string, RemoteProbeAnswer | null>
  let hosts: StepHostDep[]
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
    world.clock.set(AT)
    probed = { alpha: answer(AT), beta: answer(AT) }
    // one object per host for the whole test, as the server holds them
    hosts = ['alpha', 'beta'].map((name) => ({
      name,
      target: `${name}-host`,
      projects: ['p'],
      probe: { latest: () => probed[name] ?? null },
    }))
    await world.db.sql`UPDATE factory.slot_aim SET target = 1 WHERE id = 1`
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', ${JSON.stringify(PROJECT)}::text::jsonb)`
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, 1000, 400, 300, 0, 1)`
  })

  const deps = () => ({ ...world.deps, slots: 1, cores: 12, loadCeiling: 36, remote: hosts })
  const fillMini = async () =>
    expect(value(await touchSlot(deps(), { id: 'held', name: 'q check' })).granted).toBe(true)
  const step = (extra: Partial<Parameters<typeof touchSlot>[1]> = {}) =>
    touchSlot(deps(), { id: 'c', name: 'p unit', cwd: WORKTREE, remote: true, ...extra })
  describe('a host whose runs end before the step starts', () => {
    const start = (started: boolean, cwd = WORKTREE, host = 'alpha', agoMs = 0) =>
      recordStepStart(deps(), { host, cwd, started, agoMs, ...(started ? {} : { error: 'error: DNSResolveFailed' }) })
    const later = (ms: number) => {
      world.clock.set(new Date(AT.getTime() + ms))
      probed = { alpha: answer(world.clock.now()), beta: answer(world.clock.now()) }
    }

    beforeEach(async () => {
      await world.db.sql`
        INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES ('q', '/src/q', 'file', ${JSON.stringify({ ...PROJECT, name: 'q' })}::text::jsonb)`
    })
    const twoEnds = async () => {
      value(await start(false))
      value(await start(false, '/src/q'))
    }

    test('two early ends of two projects hold it, and the placement says why', async () => {
      await twoEnds()
      expect(value(await step()).host).toBe('beta')
      const state = value(await capacityState(deps()))
      expect(state.holds).toMatchObject([{ host: 'alpha', ends: 2 }])
      expect(state.holds[0]?.reason).toContain('DNSResolveFailed')
    })

    test('one project twice holds nothing, and a start clears the count', async () => {
      value(await start(false))
      value(await start(false))
      expect(value(await step()).host).toBe('alpha')
      value(await start(true))
      value(await start(false, '/src/q'))
      expect(value(await step({ id: 'd' })).host).toBe('alpha')
    })

    test('a run that began before the fault does not clear it, and credentials are not kept', async () => {
      later(60_000)
      value(
        await recordStepStart(deps(), {
          host: 'alpha',
          cwd: WORKTREE,
          started: false,
          agoMs: 0,
          error: 'error: https://u:hunter22@example.com/x',
        }),
      )
      value(await start(false, '/src/q'))
      value(await start(true, WORKTREE, 'alpha', 5000))
      expect(value(await step()).host).toBe('beta')
      expect(value(await capacityState(deps())).holds[0]?.ends).toBe(2)
      const rows = await world.db.sql`SELECT error FROM factory.step_host_start_faults`
      expect(JSON.stringify(rows)).not.toContain('hunter22')
    })

    test('the server log names the host and the scrubbed error, and keeps them once a start clears the hold', async () => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        value(
          await recordStepStart(deps(), {
            host: 'alpha',
            cwd: WORKTREE,
            started: false,
            agoMs: 0,
            error: 'error: https://u:hunter22@example.com/x',
          }),
        )
        value(await start(true, WORKTREE, 'alpha', 5000))
        const lines = warn.mock.calls.map((call) => String(call[0]))
        expect(lines.find((line) => line.includes('alpha'))).toBeDefined()
        expect(lines.join('\n')).toContain('ended a run of p before its step started')
        expect(lines.join('\n')).not.toContain('hunter22')
      } finally {
        warn.mockRestore()
      }
    })

    test('after ten minutes one step goes as a trial, the next not until it has started', async () => {
      await twoEnds()
      later(10 * 60_000)
      expect(value(await step()).host).toBe('alpha')
      expect(value(await step({ id: 'd' })).host).toBe('beta')
      value(await start(true))
      expect(value(await step({ id: 'e' })).host).toBe('alpha')
    })
  })

  test("a merge window's step is believed against the lock's project.yaml name, once per project, and stored", async () => {
    // a second checkout: the server stores it under another name than the lock `factory land` takes
    await world.db.sql`UPDATE factory.planning_projects SET name = 'p~2' WHERE name = 'p'`
    const held = { heldProjects: async () => ok(new Set(['p'])) }
    const ask = (id: string, landing?: 'window') =>
      touchSlot(
        { ...deps(), remote: [], mergeWindows: held },
        { id, name: 'p unit', cwd: WORKTREE, ...(landing ? { landing } : {}) },
      )
    await fillMini()
    expect(value(await ask('earlier'))).toMatchObject({ granted: false, ahead: 0 })
    expect(value(await ask('first', 'window'))).toMatchObject({ granted: false, ahead: 0 })
    expect(value(await ask('earlier'))).toMatchObject({ ahead: 1 })
    expect(value(await ask('second', 'window'))).toMatchObject({ granted: false, ahead: 2 })
  })

  const ran = (host: string, ms: number, name = 'p unit') =>
    world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
      VALUES (${new Date(AT.getTime() - 3_600_000)}, ${name}, '/src/p', 900, 1, ${ms}, 0, 0, ${host})`

  const runs = async (host: string, ms: number, count: number) => {
    for (let i = 0; i < count; i++) await ran(host, ms)
  }

  test.each([
    { alpha: 300_000, beta: 150_000, to: 'beta' },
    { alpha: 150_000, beta: 300_000, to: 'alpha' },
  ])('a step goes to the host that ends it sooner ($to)', async ({ alpha, beta, to }) => {
    await ran('mini', 200_000)
    await ran('alpha', alpha)
    await ran('beta', beta)
    await fillMini()
    const granted = value(await step())
    expect(granted).toMatchObject({ granted: true, host: to, remote: { target: `${to}-host` } })
    const [row] = await world.db.sql`SELECT host, reason FROM factory.step_placements WHERE name <> 'q check'`
    expect(row).toEqual({ host: to, reason: to })
  })

  describe('a step declared remote prefers a free step host over a free mini slot', () => {
    test('a free host takes it, with no run learned anywhere', async () => {
      expect(value(await step())).toMatchObject({ granted: true, host: 'alpha' })
    })

    test('a free host takes it with fewer than five runs there, however slow they were', async () => {
      await runs('mini', 100_000, 6)
      await runs('alpha', 400_000, 4)
      await runs('beta', 400_000, 4)
      expect(value(await step()).host).toBe('alpha')
    })

    test('a host within a fifth of the mini takes it', async () => {
      await runs('mini', 100_000, 6)
      await runs('alpha', 119_000, 5)
      await runs('beta', 119_000, 5)
      expect(value(await step()).host).toBe('alpha')
    })

    test('a host measured more than a fifth slower leaves it to the mini', async () => {
      await runs('mini', 100_000, 6)
      await runs('alpha', 125_000, 5)
      await runs('beta', 125_000, 5)
      expect(value(await step())).toMatchObject({ granted: true, host: 'mini', remote: null })
    })

    test('only the slow host is passed over', async () => {
      await runs('mini', 100_000, 6)
      await runs('alpha', 150_000, 5)
      await runs('beta', 110_000, 5)
      expect(value(await step()).host).toBe('beta')
    })

    test('runs older than a week do not count', async () => {
      await runs('mini', 100_000, 6)
      for (const host of ['alpha', 'beta'])
        for (let i = 0; i < 5; i++)
          await world.db.sql`
            INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
            VALUES (${new Date(AT.getTime() - 8 * 86_400_000)}, 'p unit', '/src/p', 900, 1, 400000, 0, 0, ${host})`
      expect(value(await step()).host).toBe('alpha')
    })

    test('with no host free it goes to the mini', async () => {
      probed = { alpha: null, beta: null }
      expect(value(await step())).toMatchObject({ granted: true, host: 'mini', remote: null })
    })

    test('a step not declared remote leaves the free mini too, on trial', async () => {
      expect(value(await step({ name: 'p other' })).host).toBe('alpha')
    })
  })

  describe('a step on both platforms: the arm64 host first, the amd64 one only while the mini makes it wait', () => {
    const both = async (arm: RemoteProbeAnswer | null = answer(AT)) => {
      probed.arm = arm
      probed.vps = answer(AT)
      await world.db.sql`
        UPDATE factory.planning_projects SET project = ${JSON.stringify({
          ...PROJECT,
          steps: {
            unit: {
              make: 'test',
              remote: true,
              bun: '1.4.3',
              dockerfile: 'Dockerfile',
              platforms: ['linux/arm64', 'linux/amd64'],
              sparePlatforms: ['linux/amd64'],
            },
          },
        })}::text::jsonb`
      hosts = [
        {
          name: 'arm',
          target: 'arm',
          projects: ['p'],
          platforms: ['linux/arm64'],
          probe: { latest: () => probed.arm ?? null },
        },
        { name: 'vps', target: 'vps', projects: ['p'], probe: { latest: () => probed.vps ?? null } },
      ]
    }

    // one run each of the holder and the step, so neither is learned as short (a short step takes a place beside the slot)
    const waitFor = async (holderMs: number, arm: RemoteProbeAnswer | null = null) => {
      await both(arm)
      await ran('mini', holderMs, 'q check')
      await ran('mini', 100_000)
      await ran('vps', 200_000)
      await fillMini()
    }

    test('the mini waiting and the arm64 host full: the amd64 host takes it', async () => {
      await waitFor(600_000)
      expect(value(await step()).host).toBe('vps')
    })

    test('the arm64 host with room takes it, never the amd64 one', async () => {
      await both()
      await fillMini()
      expect(value(await step()).host).toBe('arm')
    })

    test('an arm64 host with room that is not worth it still holds the amd64 one back', async () => {
      await runs('arm', 5_000_000, 5)
      await waitFor(600_000, answer(AT))
      expect(value(await step())).toMatchObject({ granted: true, host: 'arm' })
    })

    test('a short mini wait sends it to the amd64 host, with no arm64 one serving', async () => {
      await waitFor(5_000)
      expect(value(await step())).toMatchObject({ granted: true, host: 'vps' })
    })

    test('a free mini slot is not for it while the amd64 host serves', async () => {
      await both(null)
      expect(value(await step())).toMatchObject({ granted: true, host: 'vps' })
    })
  })

  test('a run no host admits is recorded with every host that was asked', async () => {
    hosts = hosts.map((host) => ({ ...host, projects: [] }))
    value(await step())
    const [row] = await world.db.sql`SELECT why FROM factory.step_placements`
    expect(row.why).toContain('not on alpha: p is not admitted to alpha')
    expect(row.why).toContain('not on beta: p is not admitted to beta')
  })

  describe('a host that takes every own project (`*`)', () => {
    const stored = async (source: string, project: object) => {
      await world.db.sql`UPDATE factory.planning_projects SET source = ${source},
        project = ${JSON.stringify(project)}::text::jsonb WHERE name = 'p'`
      hosts = hosts.map((host) => ({ ...host, projects: ['*'] }))
    }

    test('admits a project no list names', async () => {
      await stored('file', PROJECT)
      expect(value(await step())).toMatchObject({ granted: true, host: 'alpha' })
    })

    test.each([
      { source: 'file', work: true },
      { source: 'local', work: false },
      { source: 'defaults', work: false },
    ])('never admits a work project ($source, work: $work)', async ({ source, work }) => {
      await stored(source, { ...PROJECT, work })
      expect(value(await step()).host).toBe('mini')
      const [row] = await world.db.sql`SELECT why FROM factory.step_placements`
      expect(row.why).toContain('p is not admitted to alpha')
    })

    test('keeps a repo that opts out, with its reason in the placement, for a step it does not name too', async () => {
      await stored('file', { ...PROJECT, steps: {}, stepDefaults: { where: 'mini', why: 'it reads the NAS mount' } })
      expect(value(await step({ name: 'p check' })).host).toBe('mini')
      const [row] = await world.db.sql`SELECT why FROM factory.step_placements`
      expect(row.why).toContain('stays on the mini: it reads the NAS mount')
    })
  })

  test('an apple step of a project no host admits says apple, whatever the caller saw: an admission would not move it', async () => {
    hosts = hosts.map((host) => ({ ...host, projects: [] }))
    value(await step({ name: 'p ios-apple' }))
    await giveSlotBack(deps(), 'c')
    value(await step({ name: 'p sim-apple', remote: false, stays: 'the command names /tmp/x, outside the worktree' }))
    const rows = await world.db.sql`SELECT why FROM factory.step_placements`
    expect(rows.map((row: { why: string }) => row.why)).toEqual(Array(2).fill('an apple step runs on the mini only'))
  })

  test('the sooner host without room leaves the step to the other', async () => {
    await ran('mini', 200_000)
    await ran('alpha', 300_000)
    await ran('beta', 100_000)
    probed.beta = null
    await fillMini()
    expect(value(await step()).host).toBe('alpha')
  })

  test('a host never run on a step is taken at the slowdown its other runs show', async () => {
    // three steps run on both: beta is 0.5 times the mini, alpha has none and keeps its prior of 1.7
    for (const name of ['p a', 'p b', 'p c']) {
      await ran('mini', 100_000, name)
      await ran('beta', 50_000, name)
    }
    await ran('mini', 100_000)
    // the mini is free: only a host expected to end it sooner takes it
    expect(value(await step()).host).toBe('beta')
  })

  test('a host lost mid-step puts the step back at its old place, and the other host takes it', async () => {
    await ran('mini', 200_000)
    await ran('alpha', 100_000)
    await ran('beta', 150_000)
    await fillMini()
    expect(value(await step()).host).toBe('alpha')
    world.clock.set(new Date(AT.getTime() + 5000))
    probed = { alpha: answer(world.clock.now()), beta: answer(world.clock.now()) }
    const next = value(await step({ notOn: ['alpha'] }))
    expect(next).toMatchObject({ granted: true, host: 'beta' })
    const [row] = await world.db.sql`SELECT requested_at, host FROM factory.capacity_slots WHERE id = 'c'`
    expect(row.host).toBe('beta')
    expect(row.requested_at.getTime()).toBe(AT.getTime())
    // the lost run is no wait
    const waits = await world.db.sql`SELECT host, wait_ms::int AS ms FROM factory.slot_waits WHERE host = 'beta'`
    expect(waits).toEqual([{ host: 'beta', ms: 0 }])
    // lost there too: it waits for the mini, still at its old place
    world.clock.set(new Date(AT.getTime() + 10_000))
    const back = value(await step({ notOn: ['alpha', 'beta'] }))
    expect(back).toMatchObject({ granted: false, host: 'mini' })
    const [waiting] = await world.db.sql`SELECT requested_at, host, slot FROM factory.capacity_slots WHERE id = 'c'`
    expect(waiting).toMatchObject({ host: null, slot: null })
    expect(waiting.requested_at.getTime()).toBe(AT.getTime())
    await giveSlotBack(world.deps, 'held')
    expect(value(await step({ notOn: ['alpha', 'beta'] }))).toMatchObject({ granted: true, host: 'mini' })
  })

  describe('a host that says what it offers (the MacBook, runner mode)', () => {
    const mac = (offer: { serving: boolean; offered: number; why: string }, at = AT): RemoteProbeAnswer => ({
      ...answer(at),
      offer,
      docker: 'unix:///Users/me/.colima/steps/docker.sock',
    })
    beforeEach(() => {
      hosts = [
        {
          name: 'laptop',
          target: 'laptop',
          projects: ['p'],
          kind: 'runner-mode',
          platforms: ['linux/amd64'],
          slowdown: 1,
          probe: { latest: () => probed.laptop ?? null },
        },
      ]
    })

    test('no step goes to it while it does not serve; the mini keeps the wait', async () => {
      probed = { laptop: mac({ serving: false, offered: 0, why: 'blocked (lid-closed)' }) }
      await fillMini()
      const waiting = value(await step())
      expect(waiting.granted).toBe(false)
      expect(waiting.why).toContain('laptop is not serving steps now')
    })

    test('a serving host takes a step into its own folder, with the socket it named, up to what it offers', async () => {
      probed = { laptop: mac({ serving: true, offered: 1, why: 'offers 1' }) }
      await fillMini()
      const granted = value(await step())
      expect(granted).toMatchObject({
        granted: true,
        host: 'laptop',
        remote: {
          target: 'laptop',
          repo: '.factory-steps/p.git',
          dir: '.factory-steps/p/1',
          root: '.factory-steps',
          volumes: true,
          platform: 'linux/amd64',
          docker: 'unix:///Users/me/.colima/steps/docker.sock',
        },
      })
      // its one offered slot is taken: the next step waits, the first goes on
      const second = value(await step({ id: 'd' }))
      expect(second.granted).toBe(false)
      expect(second.why).toContain('laptop offers no free slot')
      expect(value(await step({ holding: true, runningOn: { host: 'laptop', slot: 1 } })).granted).toBe(true)
    })

    test('a host that stops serving mid-step keeps the step it runs and takes no new one', async () => {
      probed = { laptop: mac({ serving: true, offered: 2, why: 'offers 2' }) }
      await fillMini()
      expect(value(await step()).host).toBe('laptop')
      probed = { laptop: mac({ serving: true, offered: 0, why: 'draining' }) }
      expect(value(await step({ holding: true, runningOn: { host: 'laptop', slot: 1 } })).granted).toBe(true)
      expect(value(await step({ id: 'd' })).granted).toBe(false)
    })
  })

  describe('a step that needs macOS and may run natively', () => {
    const laptop = (serving: boolean, native = 2): RemoteProbeAnswer => ({
      ...answer(AT),
      offer: { serving, offered: serving ? 6 : 0, why: serving ? 'offers 6, idle' : 'blocked (lid-closed)', native },
    })
    beforeEach(async () => {
      hosts = [
        {
          name: 'laptop',
          target: 'laptop',
          projects: ['p'],
          kind: 'runner-mode',
          probe: { latest: () => probed.laptop ?? null },
        },
      ]
      const project = {
        apiVersion: 'factory/v2',
        name: 'p',
        steps: {
          unit: { make: 'test', needs: ['mac'], native: true },
          kept: { make: 'kept', needs: ['mac'] },
        },
      }
      await world.db.sql`UPDATE factory.planning_projects SET project = ${JSON.stringify(project)}::text::jsonb`
    })

    test('goes to a serving MacBook while the mini is busy, with a grant of its own folder and no container', async () => {
      probed = { laptop: laptop(true) }
      await fillMini()
      const granted = value(await step({ native: true }))
      expect(granted).toMatchObject({
        granted: true,
        host: 'laptop',
        remote: {
          repo: '.factory-steps/mac-native/p.git',
          dir: '.factory-steps/mac-native/p/1',
          native: true,
          network: false,
        },
      })
      expect(granted.remote?.docker).toBeUndefined()
      expect(granted.remote?.volumes).toBeUndefined()
      const [row] = await world.db.sql`SELECT host FROM factory.capacity_slots WHERE id = 'c'`
      expect(row.host).toBe('laptop')
    })

    test('without the field it never leaves the mini, and an older CLI gets no native grant', async () => {
      probed = { laptop: laptop(true) }
      await fillMini()
      expect(value(await step({ name: 'p kept', native: true })).granted).toBe(false)
      expect(value(await step({ id: 'd' })).granted).toBe(false)
    })

    test('a tree that declares no native step gets no native grant, and the wait line says why', async () => {
      probed = { laptop: laptop(true) }
      await fillMini()
      const refused = value(await step({ native: false }))
      expect(refused.granted).toBe(false)
      expect(JSON.stringify(refused)).toContain('declares no native step')
    })

    test('an away MacBook gives it back to the mini', async () => {
      probed = { laptop: laptop(false) }
      expect(value(await step({ native: true }))).toMatchObject({ granted: true, host: 'mini' })
    })

    test('a third native step waits', async () => {
      probed = { laptop: laptop(true) }
      await fillMini()
      expect(value(await step({ id: 'a', native: true })).host).toBe('laptop')
      expect(value(await step({ id: 'b', native: true })).host).toBe('laptop')
      const third = value(await step({ id: 'e', native: true }))
      expect(third.granted).toBe(false)
      // six places are offered and two are taken: only the native count refuses it
      expect(third.why).toContain('laptop offers no free slot')
    })
  })

  describe('the platform a step runs as', () => {
    const declare = async (platforms: string[] | undefined, dockerfile: string | undefined = 'Dockerfile') => {
      const step = {
        make: 'test',
        remote: true,
        bun: '1.4.3',
        ...(dockerfile && { dockerfile }),
        ...(platforms && { platforms }),
      }
      await world.db.sql`
        UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, steps: { unit: step } })}::text::jsonb`
    }
    const host = (platforms: StepHostDep['platforms']) => {
      hosts = [
        { name: 'arm', target: 'arm', projects: ['p'], platforms, probe: { latest: () => probed.alpha ?? null } },
      ]
    }

    test.each([
      { declared: ['linux/amd64', 'linux/arm64'], listed: ['linux/arm64', 'linux/amd64'], as: 'linux/arm64' },
      { declared: undefined, listed: ['linux/arm64', 'linux/amd64'], as: 'linux/amd64' },
      { declared: ['linux/amd64', 'linux/arm64'], listed: [], as: undefined },
    ] as const)('$declared on a host listing $listed runs as $as', async ({ declared, listed, as }) => {
      await declare(declared && [...declared])
      host(listed)
      await fillMini()
      const granted = value(await step())
      expect(granted.host).toBe('arm')
      expect(granted.remote?.platform).toBe(as)
    })

    test("a step on the factory's own image runs as the platform its host prefers", async () => {
      await declare(undefined, '')
      host(['linux/arm64', 'linux/amd64'])
      await fillMini()
      const granted = value(await step())
      expect(granted.host).toBe('arm')
      expect(granted.remote).toMatchObject({ dockerfile: null, platform: 'linux/arm64' })
    })

    test.each([
      { declared: undefined, listed: ['linux/arm64'] },
      { declared: ['linux/arm64'], listed: [] },
    ] as const)('$declared stays off a host listing $listed, saying why', async ({ declared, listed }) => {
      await declare(declared && [...declared])
      host(listed)
      await fillMini()
      const waiting = value(await step())
      expect(waiting.granted).toBe(false)
      expect(waiting.why).toContain('only (project.yaml steps.unit.platforms)')
    })
  })

  test("a step host's holders are not the mini's line", async () => {
    await fillMini()
    expect(value(await step()).host).toBe('alpha')
    const rows = await world.deps.uow.run(async ({ capacity }) => ({
      ok: true as const,
      value: await capacity.slots(),
    }))
    expect(slotCounts(value(rows), AT)).toEqual({ holders: 1, waiters: 0, leaving: 0 })
  })

  test('a run lost on a host is no wait on the mini when the hosts are weighed again', async () => {
    await ran('mini', 100_000)
    await ran('alpha', 100_000)
    await runs('beta', 400_000, 5)
    await fillMini()
    expect(value(await step()).host).toBe('alpha')
    // forty minutes there, then lost: beta serves, so it goes there and not into the mini's line
    world.clock.set(new Date(AT.getTime() + 40 * 60_000))
    probed = { alpha: answer(world.clock.now()), beta: answer(world.clock.now()) }
    expect(value(await touchSlot(deps(), { id: 'held', name: 'q check', holding: true })).granted).toBe(true)
    expect(value(await step({ notOn: ['alpha'] }))).toMatchObject({ granted: true, host: 'beta' })
  })

  test('each host numbers its own slots', async () => {
    await fillMini()
    const first = value(await step())
    const second = value(await step({ id: 'd', notOn: [first.host] }))
    expect([first.slot, second.slot]).toEqual([1, 1])
    expect(first.host).not.toBe(second.host)
  })

  test('a benched step stays off only the host it disagreed on', async () => {
    await recordStepCost(world.deps, {
      name: 'p unit',
      cwd: WORKTREE,
      peakRssMib: 900,
      cpuSeconds: 1,
      durationMs: 1000,
      waitMs: 0,
      exitCode: 0,
      disagreed: true,
      disagreedWith: 'alpha',
      disagreement: { tests: [], tail: null },
    })
    await fillMini()
    expect(value(await step()).host).toBe('beta')
    await giveSlotBack(world.deps, 'c')
    const pinned = value(await step({ id: 'd', pin: 'alpha' }))
    expect(pinned.granted).toBe(false)
    expect(pinned.why).toContain('it was red on alpha and green on the mini')
  })

  test('a step pinned to a host waits there alone', async () => {
    probed.beta = null
    const pinned = value(await step({ pin: 'beta' }))
    expect(pinned.granted).toBe(false)
    expect(pinned.why).toContain('not on beta')
    probed.beta = answer(AT)
    expect(value(await step({ pin: 'beta' })).host).toBe('beta')
  })

  test('an apple step stays on the mini whatever the list', async () => {
    await fillMini()
    const apple = value(await touchSlot(deps(), { id: 'a', name: 'p sim', cwd: WORKTREE, remote: true }))
    expect(apple).toMatchObject({ granted: false, host: 'mini' })
  })

  test("each host's pressure is its own sample", async () => {
    probed.beta = answer(new Date(AT.getTime() + 1))
    await step()
    const rows = await world.db.sql`SELECT host FROM factory.remote_samples ORDER BY host`
    expect(rows.map((r: { host: string }) => r.host)).toEqual(['alpha', 'beta'])
  })
})

describe('the ranking', () => {
  test('hosts by expected finish, each worth it or not', () => {
    expect(
      rankHosts({
        miniRunMs: 100_000,
        expectedWaitMs: 100_000,
        miniShort: false,
        hosts: [
          { name: 'slow', runMs: 250_000, slowdown: 1.7 },
          { name: 'unrun', runMs: null, slowdown: 1.7 },
          { name: 'fast', runMs: null, slowdown: 0.8 },
        ],
      }),
    ).toEqual([
      { name: 'fast', worth: true },
      { name: 'unrun', worth: true },
      { name: 'slow', worth: false },
    ])
  })

  test('a second-choice host is worth it only while the wait plus the mini run is longer than its run', () => {
    const hosts = [
      { name: 'vps', runMs: 196_000, slowdown: 1.5, prefer: true, spare: true },
      { name: 'arm', runMs: 105_000, slowdown: 1, prefer: true, slower: false },
    ]
    expect(rankHosts({ miniRunMs: 136_000, hosts, expectedWaitMs: 100_000, miniShort: false })).toEqual([
      { name: 'arm', worth: true },
      { name: 'vps', worth: true },
    ])
    expect(rankHosts({ miniRunMs: 136_000, hosts, expectedWaitMs: 30_000, miniShort: false })).toEqual([
      { name: 'arm', worth: true },
      { name: 'vps', worth: false },
    ])
    // neither the preference nor the short mini's tolerance sends it there
    expect(rankHosts({ miniRunMs: 136_000, hosts, expectedWaitMs: 0, miniShort: true })).toEqual([
      { name: 'arm', worth: true },
      { name: 'vps', worth: false },
    ])
  })
})

describe('the ranking while queued Issues wait for the mini', () => {
  test.each([
    { miniRunMs: 100_000, runMs: null },
    { miniRunMs: null, runMs: 57_000 },
    { miniRunMs: null, runMs: null },
  ])('a run unlearned on one side goes, even on a host learned far slower (%o)', ({ miniRunMs, runMs }) => {
    const hosts = [{ name: 'slow', runMs, slowdown: 3 }]
    expect(rankHosts({ miniRunMs, hosts, expectedWaitMs: 0, miniShort: true })).toEqual([{ name: 'slow', worth: true }])
  })
})

describe('the setting', () => {
  const settings = (env: Record<string, string>) => planningSettings({ HOME: '/home/x', ...env }).stepHosts

  test('unset or empty: no step host', () => {
    expect(settings({})).toEqual([])
    expect(settings({ FACTORY_STEP_HOSTS: ' ' })).toEqual([])
  })

  test('a list makes its hosts, the defaults filled in', () => {
    const list = [
      { name: 'vps', target: 'box', projects: ['a'] },
      {
        name: 'mb',
        target: 'me@mb',
        platform: ['linux/arm64', 'linux/amd64'],
        slowdown: 0.9,
        projects: [],
        docker: 'unix:///d.sock',
      },
      { name: 'one', target: 'one', platform: 'linux/amd64', projects: [] },
    ]
    expect(settings({ FACTORY_STEP_HOSTS: JSON.stringify(list) })).toEqual([
      {
        name: 'vps',
        target: 'box',
        platforms: [],
        slowdown: 1.7,
        projects: ['a'],
        docker: null,
        kind: 'server',
        leads: null,
      },
      {
        name: 'mb',
        target: 'me@mb',
        platforms: ['linux/arm64', 'linux/amd64'],
        slowdown: 0.9,
        projects: [],
        docker: 'unix:///d.sock',
        kind: 'server',
        leads: null,
      },
      {
        name: 'one',
        target: 'one',
        platforms: ['linux/amd64'],
        slowdown: 1.7,
        projects: [],
        docker: null,
        kind: 'server',
        leads: null,
      },
    ])
  })

  const entry = (leads: unknown) =>
    settings({ FACTORY_STEP_HOSTS: JSON.stringify([{ name: 'vps', target: 'box', projects: [], leads }]) })[0]?.leads

  test('an entry that takes leads: silence 20 minutes and every seat unless said', () => {
    expect(entry({ atMost: 2, projects: ['basalt-ui'], accounts: ['iu'] })).toEqual({
      atMost: 2,
      projects: ['basalt-ui'],
      accounts: ['iu'],
      seats: null,
      silenceMinutes: 20,
    })
    expect(entry({ atMost: 1, projects: [], accounts: [], seats: ['lead'], silenceMinutes: 5 })).toMatchObject({
      seats: ['lead'],
      silenceMinutes: 5,
    })
  })

  test('atMost 0 is the off switch and reads back; over 64 refuses the start', () => {
    expect(entry({ atMost: 0, projects: [], accounts: [] })?.atMost).toBe(0)
    expect(() => entry({ atMost: 65, projects: [], accounts: [] })).toThrow('leads.atMost')
  })

  test('an entry of kind runner-mode is the MacBook', () => {
    const list = [
      { name: 'laptop', target: 'laptop', platform: 'linux/amd64', slowdown: 1, projects: ['a'], kind: 'runner-mode' },
    ]
    expect(settings({ FACTORY_STEP_HOSTS: JSON.stringify(list) })[0]).toMatchObject({
      name: 'laptop',
      kind: 'runner-mode',
    })
    expect(() => settings({ FACTORY_STEP_HOSTS: JSON.stringify([{ ...list[0], kind: 'laptop' }]) })).toThrow('kind')
  })

  test.each([
    'not json',
    '[{"name":"mini","target":"a","projects":[]}]',
    '[{"name":"free","target":"a","projects":[]}]',
    '[{"name":"a","target":"-oProxyCommand=x","projects":[]}]',
    '[{"name":"a","target":"a","projects":[],"docker":"unix:///a\'; rm"}]',
    '[{"name":"a","target":"a","projects":[]},{"name":"a","target":"b","projects":[]}]',
    '[{"name":"a","target":"a","projects":[]},{"name":"b","target":"a","projects":[]}]',
  ])('a list the server cannot read refuses the start: %s', (text) => {
    expect(() => settings({ FACTORY_STEP_HOSTS: text })).toThrow('FACTORY_STEP_HOSTS')
  })
})

test('a typed run of several targets needs the largest host any of its steps does', () => {
  const steps = { a: { needs: [], carry: [], minMemory: '900MiB' }, b: { needs: [], carry: [], minMemory: '8GiB' } }
  expect(stepRuleOf('p', steps, 'p make a b')?.minMemory).toBe('8GiB')
})

test('a step the file does not name takes steps.defaults and goes on trial, browser steps beside it or not', () => {
  const steps: ProjectFile['steps'] = { ui: { needs: ['browser'], carry: [], dockerfile: 'tools/ui/Dockerfile' } }
  const defaults: NonNullable<ProjectFile['stepDefaults']> = {
    image: 'tools/step-image/Dockerfile',
    platforms: ['linux/amd64', 'linux/arm64'],
    network: true,
    git: false,
    bun: '1.4.3',
  }
  const rule = stepRuleOf('p', steps, 'p other', false, defaults)
  expect(rule).toMatchObject({ needs: ['network'], dockerfile: 'tools/step-image/Dockerfile', bun: '1.4.3' })
  expect(rule?.remote).toBeUndefined()
  expect(rule && stayReason({ key: 'p other', kind: 'other', step: rule, pinnedHere: false })).toBeNull()
})

test('a step the file does not name stays on the mini beside a browser step when no steps.defaults are stated', () => {
  const steps: ProjectFile['steps'] = { ui: { needs: ['browser'], carry: [], dockerfile: 'tools/ui/Dockerfile' } }
  const rule = stepRuleOf('p', steps, 'p other')
  expect(rule && stayReason({ key: 'p other', kind: 'other', step: rule, pinnedHere: false })).toContain(
    'whose other steps need a browser',
  )
})

test('a step the file does not name stays on the mini beside a mac step when no steps.defaults are stated', () => {
  const steps: ProjectFile['steps'] = {
    measure: { needs: ['mac', 'apple'], carry: [] },
    core: { needs: [], carry: [], remote: true },
  }
  const rule = stepRuleOf('p', steps, 'p make check-fast')
  expect(
    rule && stayReason({ key: 'p make check-fast', kind: 'make check-fast', step: rule, pinnedHere: false }),
  ).toContain('needs mac, which only the mini has')
  // a label of several words that names no step keeps those needs too
  expect(stepRuleOf('p', steps, 'p thread tests')?.needs).toEqual(['mac'])
  const declared = stepRuleOf('p', steps, 'p core')
  expect(declared && stayReason({ key: 'p core', kind: 'core', step: declared, pinnedHere: false })).toBeNull()
})
