import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { STEP_IMAGE_REVISION } from '@software-factory/contract'
import { giveSlotBack, recordStepCost, type SignalFiler, touchSlot } from '../../src/app/capacity-slots.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { hostBenchOf, ledgerFor, miniOnlyOf, provenOf, standingOf } from '../../src/kernel/remote-bench.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/** Issue 4653: a step its project did not declare remote may try a step host, on trial until it has shown two green runs. */

const AT = new Date('2026-12-03T12:00:00Z')
const WORKTREE = '/src/p/.claude/worktrees/factory-1-1'
const GIB = 1024 ** 3
const DAY = 86_400_000

const answer = (at: Date): RemoteProbeAnswer => ({
  reading: {
    at,
    cores: 12,
    load1: 2,
    ramMib: 24_000,
    availableMib: 18_000,
    diskSizeBytes: 177 * GIB,
    diskUsedBytes: 124 * GIB,
    memoryPressure: 0,
    ioPressure: 0,
  },
  copies: [],
  steps: [],
})

const PROJECT = {
  apiVersion: 'factory/v2',
  name: 'p',
  steps: {
    unit: { make: 'test', remote: true },
    lint: { make: 'lint' },
    types: { make: 'types' },
    sim: { make: 'sim', needs: ['apple'] },
    keys: { make: 'keys', needs: ['secrets'] },
    stay: { make: 'stay', remote: false },
  },
}

const event = (ms: number, host: string, kind: 'disagreed' | 'green') => ({
  at: new Date(AT.getTime() + ms),
  host,
  kind,
})

describe('what a step has shown off the mini', () => {
  test('two green runs prove a learned step, a disagreement since starts the count again', () => {
    expect(provenOf([])).toBe(false)
    expect(provenOf([event(-2000, 'vps', 'green'), event(-1000, 'vps', 'green')])).toBe(true)
    expect(
      provenOf([event(-3000, 'vps', 'green'), event(-2000, 'vps', 'green'), event(-1000, 'vps', 'disagreed')]),
    ).toBe(false)
  })

  test('three disagreements within a week hold it on the mini for 30 days, two do not, a spread-out three do not', () => {
    const three = [-3 * DAY, -2 * DAY, -DAY].map((ms) => event(ms, 'vps', 'disagreed'))
    expect(miniOnlyOf(three.slice(1))).toBeNull()
    expect(miniOnlyOf(three)?.until.toISOString()).toBe(new Date(AT.getTime() - DAY + 30 * DAY).toISOString())
    expect(miniOnlyOf([-20 * DAY, -10 * DAY, -DAY].map((ms) => event(ms, 'vps', 'disagreed')))).toBeNull()
    expect(standingOf({ declared: false, events: three, now: AT }).state).toBe('mini-only')
    expect(standingOf({ declared: false, events: three, now: new Date(AT.getTime() + 40 * DAY) }).state).toBe('trial')
    // the project's own word is not overridden: a declared step is never held for 30 days, only benched as before
    expect(standingOf({ declared: true, events: three, now: AT }).state).toBe('proven')
  })

  test('one green run off the mini that wrote files holds the step on the mini at once, a declared step is not held', () => {
    const wrote = { ...event(-60_000, 'vps', 'disagreed'), wrote: ['packages/ui/dist/index.js'] }
    expect(miniOnlyOf([event(-120_000, 'vps', 'green'), wrote])?.until.toISOString()).toBe(
      new Date(AT.getTime() - 60_000 + 30 * DAY).toISOString(),
    )
    const standing = standingOf({ declared: false, events: [wrote], now: AT })
    expect(standing.state).toBe('mini-only')
    expect(standing.why).toContain('wrote files off the mini (packages/ui/dist/index.js)')
    expect(standingOf({ declared: true, events: [wrote], now: AT }).state).toBe('benched')
  })

  test('a project whose steps run in a warm box is not held for files written', () => {
    const wrote = { ...event(-60_000, 'vps', 'disagreed'), wrote: ['packages/ui/dist/index.js'] }
    expect(ledgerFor([wrote], false)).toEqual([wrote])
    expect(standingOf({ declared: false, events: ledgerFor([wrote], true), now: AT }).state).toBe('trial')
  })

  test('one red for want of a network holds an undeclared step on the mini at once', () => {
    const offline = { ...event(-60_000, 'vps', 'disagreed'), offline: 'Error: getaddrinfo EAI_AGAIN cdn.example.com' }
    const standing = standingOf({ declared: false, events: [offline], now: AT })
    expect(standing.state).toBe('mini-only')
    expect(standing.why).toContain('needed the network off the mini (Error: getaddrinfo EAI_AGAIN cdn.example.com)')
    expect(standingOf({ declared: true, events: [offline], now: AT }).state).toBe('benched')
    // another step image may carry what was downloaded: its revision ends the hold
    expect(miniOnlyOf([{ ...offline, imageRevision: STEP_IMAGE_REVISION - 1 }])).toBeNull()
  })

  test('declared is proven, a bench shows as benched', () => {
    expect(standingOf({ declared: true, events: [], now: AT })).toMatchObject({ state: 'proven' })
    expect(standingOf({ declared: false, events: [event(-60_000, 'vps', 'disagreed')], now: AT }).state).toBe('benched')
  })
})

describe('a red on one branch', () => {
  const red = (ms: number, branch: string, host = 'vps') => ({
    ...event(ms, host, 'disagreed'),
    branch,
    tests: undefined as string[] | undefined,
  })
  const heldFor = (events: ReturnType<typeof red>[], branch: string, host = 'vps') => {
    const { until } = hostBenchOf(events, { host, branch, now: AT })
    return until !== null && until > AT
  }

  test('holds that branch only, for an hour, and leaves the step proven for the others', () => {
    const events = [event(-3000, 'vps', 'green'), event(-2000, 'vps', 'green'), red(-1000, 'factory/a')]
    expect(heldFor(events as never, 'factory/a')).toBe(true)
    expect(heldFor(events as never, 'factory/b')).toBe(false)
    expect(provenOf(events)).toBe(true)
    expect(standingOf({ declared: false, events, now: AT, branch: 'factory/a' }).state).toBe('benched')
    expect(standingOf({ declared: false, events, now: AT, branch: 'factory/b' }).state).toBe('proven')
    expect(heldFor([red(-2 * 3_600_000, 'factory/a')], 'factory/a')).toBe(false)
    expect(standingOf({ declared: false, events, now: AT, branch: null }).state).toBe('proven')
  })

  test('a second branch within a day holds the step, on whichever host it was red', () => {
    const events = [red(-DAY / 2, 'factory/a', 'mac'), red(-1000, 'factory/b')]
    expect(heldFor(events, 'factory/c')).toBe(true)
    // days apart it is a test that fails now and then: the second red holds its own branch
    const apart = [red(-2 * DAY, 'factory/a'), red(-1000, 'factory/b')]
    expect(heldFor(apart, 'factory/c')).toBe(false)
    expect(heldFor(apart, 'factory/b')).toBe(true)
  })

  test('a second branch red of other tests gives two holds of one branch each', () => {
    const events = [
      { ...red(-2000, 'factory/a'), tests: ['one'] },
      { ...red(-1000, 'factory/b'), tests: ['two'] },
    ]
    expect(heldFor(events, 'factory/a')).toBe(true)
    expect(heldFor(events, 'factory/b')).toBe(true)
    expect(heldFor(events, 'factory/c')).toBe(false)
  })

  test('the same test red on two branches holds every branch; a red that names no test is judged as before', () => {
    const first = { ...red(-DAY / 2, 'factory/a'), tests: ['one', 'two'] }
    expect(heldFor([first, { ...red(-1000, 'factory/b'), tests: ['two'] }], 'factory/c')).toBe(true)
    expect(heldFor([first, red(-1000, 'factory/b')], 'factory/c')).toBe(true)
    // an earlier red with no names says nothing about this red's named test
    expect(heldFor([red(-DAY / 2, 'factory/a'), { ...red(-1000, 'factory/b'), tests: ['two'] }], 'factory/c')).toBe(
      false,
    )
  })

  test('a third branch red on one host within six hours holds every branch, whatever failed', () => {
    const at = (ms: number, branch: string, host = 'vps') => ({ ...red(ms, branch, host), tests: [branch] })
    const lately = [at(-2 * 3_600_000, 'factory/a'), at(-3_600_000, 'factory/b'), at(-1000, 'factory/c')]
    expect(heldFor(lately, 'factory/d')).toBe(true)
    expect(heldFor([at(-7 * 3_600_000, 'factory/a'), ...lately.slice(1)], 'factory/d')).toBe(false)
    expect(heldFor([at(-2 * 3_600_000, 'factory/a', 'mac'), ...lately.slice(1)], 'factory/d')).toBe(false)
    // a host that was green between them is not broken; a green before the first red, or on another host, says nothing
    const green = (ms: number, host = 'vps') => event(ms, host, 'green') as never
    expect(heldFor([...lately, green(-1_800_000)], 'factory/d')).toBe(false)
    expect(heldFor([...lately, green(-1_800_000)], 'factory/c')).toBe(true)
    expect(heldFor([...lately, green(-3 * 3_600_000), green(-1_800_000, 'mac')], 'factory/d')).toBe(true)
  })

  test('the default branch, a row with no branch, written files and a missing network hold every branch at once', () => {
    expect(heldFor([red(-1000, 'master')], 'factory/b')).toBe(true)
    expect(heldFor([event(-1000, 'vps', 'disagreed') as never], 'factory/b')).toBe(true)
    expect(heldFor([{ ...red(-1000, 'factory/a'), wrote: ['x'] } as never], 'factory/b')).toBe(true)
    expect(heldFor([{ ...red(-1000, 'factory/a'), offline: 'EAI_AGAIN' } as never], 'factory/b')).toBe(true)
  })

  test("one branch's reds do not add up to the 30 days, three repo-wide ones do", () => {
    const alone = [-3 * DAY, -2 * DAY, -DAY].map((ms) => red(ms, 'factory/a'))
    expect(miniOnlyOf(alone)).toBeNull()
    expect(miniOnlyOf([-3 * DAY, -2 * DAY, -DAY].map((ms) => red(ms, 'master')))).not.toBeNull()
  })
})

describe('placement of a step the project left undeclared', () => {
  let world: World
  let probed: RemoteProbeAnswer | null
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
    world.clock.set(AT)
    probed = answer(AT)
    await world.db.sql`UPDATE factory.slot_aim SET target = 1 WHERE id = 1`
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', ${JSON.stringify(PROJECT)}::text::jsonb)`
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, 1000, 400, 300, 0, 1)`
  })

  const deps = () => ({
    ...world.deps,
    slots: 1,
    cores: 12,
    loadCeiling: 36,
    remote: { target: 'step-host', projects: ['p'], probe: { latest: () => probed } },
  })
  const fillMini = async () =>
    expect(value(await touchSlot(deps(), { id: 'held', name: 'q check' })).granted).toBe(true)
  const step = (name: string, extra: Partial<Parameters<typeof touchSlot>[1]> = {}) =>
    touchSlot(deps(), { id: 'c', name, cwd: WORKTREE, remote: true, ...extra })
  const green = (name: string, host: string, ms: number, minutes = 3_600_000) =>
    world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
      VALUES (${new Date(AT.getTime() - minutes)}, ${name}, '/src/p', 900, 1, ${ms}, 0, 0, ${host})`
  const disagreed = (name: string, ms: number) =>
    world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, disagreed)
      VALUES (${new Date(AT.getTime() + ms)}, ${name}, '/src/p', 900, 1, 1000, 0, 0, true)`

  test('goes to an idle host on trial while the mini makes it wait', async () => {
    await fillMini()
    const granted = value(await step('p lint'))
    expect(granted).toMatchObject({ granted: true, host: 'vps' })
    expect(granted.remote).not.toBeNull()
  })

  test('a step the project does not name goes on trial too, an apple-named one never', async () => {
    await fillMini()
    expect(value(await step('p scratch'))).toMatchObject({ granted: true, host: 'vps' })
    expect(value(await step('p ios-apple', { id: 'd' })).why).toContain('apple step runs on the mini only')
  })

  test('a make target somebody typed is learned under its own name, and keeps the remote: false of the step it names', async () => {
    const steps = {
      ...PROJECT.steps,
      quick: { make: 'test-slow', needs: [] },
      slow: { make: 'test-slow', needs: [], remote: false },
      image: { needs: [], dockerfile: 'tools/Dockerfile' },
    }
    await world.db.sql`
      UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, steps })}::text::jsonb`
    await fillMini()
    const typed = value(await step('p make unit', { id: 'typed' }))
    expect(typed).toMatchObject({ granted: true, host: 'vps' })
    expect(typed.remote?.learned).toBe(true)
    await giveSlotBack(world.deps, 'typed')
    expect(value(await step('p make test-slow')).why).toContain('is declared remote: false')
    expect(value(await step('p make unit+test-slow', { id: 'both' })).why).toContain('is declared remote: false')
    expect(value(await step('p make unit+image', { id: 'images' })).why).toContain('steps with different images')
  })

  test('a step the project does not name stays home where another of its steps needs a browser', async () => {
    const steps = { ...PROJECT.steps, e2e: { needs: ['browser'], remote: true, dockerfile: 'tools/Dockerfile' } }
    await world.db.sql`
      UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, steps })}::text::jsonb`
    await fillMini()
    expect(value(await step('p layout'))).toMatchObject({ granted: false, remote: null })
    expect(value(await step('p layout')).why).toContain('is not named in project.yaml steps')
  })

  test('goes to an idle host on trial though the mini is free', async () => {
    expect(value(await step('p lint'))).toMatchObject({ granted: true, host: 'vps' })
  })

  test('waits for an idle host: one running a step is kept for proven steps', async () => {
    await fillMini()
    expect(value(await step('p unit', { id: 'proven' })).host).toBe('vps')
    const waiting = value(await step('p lint'))
    expect(waiting.granted).toBe(false)
    expect(waiting.why).toContain('is kept for proven steps')
  })

  test('never ahead of a proven step waiting in the mini line', async () => {
    await fillMini()
    // the declared step cannot go now (the VPS is silent) and waits
    probed = null
    expect(value(await step('p unit', { id: 'proven' })).granted).toBe(false)
    probed = answer(AT)
    const trial = value(await step('p lint'))
    expect(trial.granted).toBe(false)
    expect(trial.why).toContain('is kept for proven steps')
    expect(value(await step('p unit', { id: 'proven' })).host).toBe('vps')
  })

  test('a proven step waiting that cannot leave the mini does not keep a trial step waiting', async () => {
    await fillMini()
    // the caller says its command cannot leave, though its name is a declared step
    const own = value(await step('p unit', { id: 'proven', remote: false, stays: 'the command names /bin/zsh' }))
    expect(own.granted).toBe(false)
    expect(value(await step('p lint'))).toMatchObject({ granted: true, host: 'vps' })
  })

  test('a proven step that has lost its hosts since its last refusal holds no trial step back', async () => {
    await fillMini()
    probed = null
    expect(value(await step('p unit', { id: 'proven' })).granted).toBe(false)
    await disagreed('p unit', -30 * 60_000)
    expect(value(await step('p unit', { id: 'proven' })).granted).toBe(false)
    probed = answer(AT)
    expect(value(await step('p lint'))).toMatchObject({ granted: true, host: 'vps' })
  })

  test('a proven step the host would not take does not keep a trial step waiting', async () => {
    await fillMini()
    // the declared step waits (the VPS is silent) and is benched on the VPS for an hour
    probed = null
    await disagreed('p unit', -30 * 60_000)
    expect(value(await step('p unit', { id: 'proven' })).granted).toBe(false)
    probed = answer(AT)
    expect(value(await step('p lint'))).toMatchObject({ granted: true, host: 'vps' })
  })

  test('a step with two green runs off the mini ranks as a declared one: it leaves the free mini when faster there', async () => {
    await green('p lint', 'mini', 400_000)
    await green('p lint', 'vps', 190_000, 7_200_000)
    await green('p lint', 'vps', 190_000)
    expect(value(await step('p lint'))).toMatchObject({ granted: true, host: 'vps' })
  })

  test('a step with a need only the mini has, or declared remote: false, never goes', async () => {
    await fillMini()
    expect(value(await step('p sim')).why).toContain('only the mini has')
    expect(value(await step('p keys')).why).toContain('secrets, which only the mini has')
    const off = value(await step('p stay'))
    expect(off.granted).toBe(false)
    expect(off.why).toContain('declared remote: false')
  })

  test('three disagreements in a week hold it on the mini, with the words saying why', async () => {
    await disagreed('p lint', -3 * DAY)
    await disagreed('p lint', -2 * DAY)
    await disagreed('p lint', -DAY)
    await fillMini()
    const held = value(await step('p lint'))
    expect(held.granted).toBe(false)
    expect(held.why).toContain('disagreed 3 times within a week')
    // a declared step with the same record keeps today's rule: only a bench of the doubling kind
    await disagreed('p unit', -3 * DAY)
    await disagreed('p unit', -2 * DAY)
    await disagreed('p unit', -DAY)
    expect(value(await step('p unit', { id: 'proven' })).host).toBe('vps')
  })

  test('the stored test names decide whether a second branch holds the step', async () => {
    const named = (branch: string, test: string) => world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, disagreed, branch, disagreement)
      VALUES (${new Date(AT.getTime() - 60_000)}, 'p unit', '/src/p', 900, 1, 1000, 0, 0, true, ${branch},
        ${JSON.stringify({ tests: [{ name: test, durationMs: 1, timeoutMs: null }], tail: null })}::text::jsonb)`
    await fillMini()
    await named('factory/a', 'one')
    await named('factory/b', 'two')
    expect(value(await step('p unit', { id: 'other', branch: 'factory/z' })).host).toBe('vps')
    await giveSlotBack(world.deps, 'other')
    await named('factory/c', 'two')
    expect(value(await step('p unit', { id: 'same', branch: 'factory/z' })).granted).toBe(false)
  })

  test('a step held for reds on an older step image is offered to the host again, as a learned one on trial', async () => {
    const redOn = (name: string, imageRevision: number, ms: number) => {
      world.clock.set(new Date(AT.getTime() + ms))
      return recordStepCost(world.deps, {
        name,
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: { tests: [], tail: 'red', imageRevision },
      })
    }
    for (const name of ['p lint', 'p unit'])
      for (const ms of [-2 * DAY, -DAY, -60_000]) await redOn(name, STEP_IMAGE_REVISION - 1, ms)
    world.clock.set(AT)
    await fillMini()
    expect(value(await step('p unit', { id: 'proven' })).host).toBe('vps')
    // the unproven one waits for an idle host as a trial does, not for the 30 days
    expect(value(await step('p lint')).why).toContain('is kept for proven steps')
    // reds on the image in force hold it as before
    for (const ms of [-3000, -2000, -1000]) await redOn('p types', STEP_IMAGE_REVISION, ms)
    world.clock.set(AT)
    expect(value(await step('p types', { id: 'types' })).why).toContain('disagreed 3 times within a week')
  })

  test('a red for want of a network holds the step and files no signal', async () => {
    const filed: Parameters<SignalFiler>[0][] = []
    const file: SignalFiler = async (body) => {
      filed.push(body)
      return { ok: true }
    }
    const offline = 'getaddrinfo EAI_AGAIN cdn.example.com'
    await recordStepCost(
      world.deps,
      {
        name: 'p smoke',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: { tests: [], tail: offline, offline },
      },
      file,
    )
    expect(filed).toEqual([])
    await fillMini()
    expect(value(await step('p smoke')).why).toContain('needed the network off the mini')
  })

  test('the signal for a step the project does not name names no make target', async () => {
    const filed: Parameters<SignalFiler>[0][] = []
    const file: SignalFiler = async (body) => {
      filed.push(body)
      return { ok: true }
    }
    for (const day of [0, 1, 2]) {
      world.clock.set(new Date(AT.getTime() + day * DAY))
      await recordStepCost(
        world.deps,
        {
          name: 'p scratch',
          cwd: WORKTREE,
          peakRssMib: 900,
          cpuSeconds: 1,
          durationMs: 1000,
          waitMs: 0,
          exitCode: 0,
          disagreed: true,
          disagreement: { tests: [], tail: 'sh: 1: tool: not found' },
        },
        file,
      )
    }
    const held = filed.filter((f) => f.title.includes('held on the mini for 30 days'))
    expect(held).toHaveLength(1)
    expect(held[0]?.text).not.toContain('make ')
    expect(held[0]?.text).toContain('tool: not found')
  })

  test('the third disagreement files one signal to the repo naming what failed; the second files none', async () => {
    const filed: Parameters<SignalFiler>[0][] = []
    const file: SignalFiler = async (body) => {
      filed.push(body)
      return { ok: true }
    }
    const red = () =>
      recordStepCost(
        world.deps,
        {
          name: 'p lint',
          cwd: WORKTREE,
          peakRssMib: 900,
          cpuSeconds: 1,
          durationMs: 1000,
          waitMs: 0,
          exitCode: 0,
          disagreed: true,
          disagreement: { tests: [{ name: 'lints the repo', durationMs: 12, timeoutMs: null }], tail: null },
        },
        file,
      )
    await red()
    world.clock.set(new Date(AT.getTime() + DAY))
    await red()
    expect(filed.filter((f) => f.title.includes('held on the mini'))).toEqual([])
    world.clock.set(new Date(AT.getTime() + 2 * DAY))
    await red()
    const held = filed.filter((f) => f.title.includes('held on the mini for 30 days'))
    expect(held).toHaveLength(1)
    expect(held[0]).toMatchObject({ repo: 'p', kind: 'request' })
    expect(held[0]?.text).toContain('lints the repo')
    expect(held[0]?.text).toContain('make lint')
    expect(held[0]?.text).toContain('the newest on the VPS')
  })

  test('a third red of a native step files no 30-day signal: nothing holds it for 30 days', async () => {
    const filed: Parameters<SignalFiler>[0][] = []
    const file: SignalFiler = async (body) => {
      filed.push(body)
      return { ok: true }
    }
    const steps = { ...PROJECT.steps, swift: { make: 'swift', needs: ['mac'], native: true } }
    await world.db.sql`
      UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, steps })}::text::jsonb`
    for (const day of [0, 1, 2]) {
      world.clock.set(new Date(AT.getTime() + day * DAY))
      await recordStepCost(
        world.deps,
        {
          name: 'p swift',
          cwd: WORKTREE,
          peakRssMib: 900,
          cpuSeconds: 1,
          durationMs: 1000,
          waitMs: 0,
          exitCode: 0,
          disagreed: true,
          disagreedWith: 'macbook',
          disagreement: { tests: [], tail: 'red' },
        },
        file,
      )
    }
    expect(filed).toEqual([])
  })
})
