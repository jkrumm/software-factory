import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { lentTrees } from '../../src/kernel/lent-trees.ts'
import { ok } from '../../src/kernel/result.ts'
import {
  forgetStepReads,
  giveSlotBack,
  recordStepCost,
  type SignalFiler,
  touchSlot,
} from '../../src/app/capacity-slots.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { miniCause } from '../../src/read/machine-use.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-11-17T12:00:00Z')
const WORKTREE = '/src/p/.claude/worktrees/factory-1-1'
const GIB = 1024 ** 3

/** A VPS that answered now: 12 cores at load 2, 18 GiB available, a 177 GiB disk 70 % full, production calm. */
const answer = (over: Partial<RemoteProbeAnswer['reading']> = {}): RemoteProbeAnswer => ({
  reading: {
    at: AT,
    cores: 12,
    load1: 2,
    ramMib: 24_000,
    availableMib: 18_000,
    diskSizeBytes: 177 * GIB,
    diskUsedBytes: 124 * GIB,
    memoryPressure: 0,
    ioPressure: 0,
    ...over,
  },
  copies: [],
  steps: [],
})

const PROJECT = {
  apiVersion: 'factory/v2',
  name: 'p',
  steps: {
    unit: {
      make: 'test',
      remote: true,
      bun: '1.4.3',
      carry: ['packages/x/dist'],
      vars: ['UI_SWEEP'],
      returns: ['apps/x/shots'],
    },
    e2e: { make: 'e2e', needs: ['network'], remote: true },
    lint: { make: 'lint', remote: false },
    sim: { make: 'sim', needs: ['apple'] },
    big: { make: 'big', remote: true, bun: '1.4.3', minMemory: '32GiB' },
  },
}

describe('a declared step runs off the mini when the mini makes it wait', () => {
  let world: World
  let probed: RemoteProbeAnswer | null
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  // one world for both: a grant of a warm box is the same grant and one word
  describe.each<[string, string[], boolean]>([
    ['off', [], false],
    ['named', ['p'], true],
    ['every own', ['*'], true],
  ])('box: %s', (_label, boxList, box) => {
    beforeEach(async () => {
      await world.reset()
      world.clock.set(AT)
      probed = answer()
      // one slot on the mini: the aim allows no second step beside the held one
      await world.db.sql`UPDATE factory.slot_aim SET target = 1 WHERE id = 1`
      await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', ${JSON.stringify(PROJECT)}::text::jsonb)`
      await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${AT}, 5, 1000, 400, 300, 0, 1)`
    })

    const deps = (projects: string[] = ['p']) => ({
      ...world.deps,
      slots: 1,
      cores: 12,
      loadCeiling: 36,
      remote: { target: 'step-host', projects, probe: { latest: () => probed } },
      boxProjects: boxList,
    })
    /** the mini's one slot taken by another project's step */
    const fillMini = async () =>
      expect(value(await touchSlot(deps(), { id: 'held', name: 'q check' })).granted).toBe(true)
    const step = (name: string, extra: Parameters<typeof touchSlot>[1] extends infer I ? Partial<I> : never = {}) =>
      touchSlot(deps(), { id: 'c', name, cwd: WORKTREE, remote: true, ...extra })
    /** a caller that asked a day ago: it has waited for a step host longer than its step runs on one */
    const waitedOut = async (id: string) => {
      await world.db.sql`
        INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, cwd)
        VALUES (${id}, 'p unit', ${new Date(AT.getTime() - 86_400_000)}, ${AT}, ${WORKTREE})`
    }

    test('the mini full: the step is granted on the VPS with how to run it there', async () => {
      await fillMini()
      const granted = value(await step('p unit'))
      expect(granted.granted).toBe(true)
      expect(granted.host).toBe('vps')
      expect(granted.remote).toEqual({
        target: 'step-host',
        repo: 'factory-steps/p.git',
        dir: 'factory-steps/p/1',
        bun: '1.4.3',
        dockerfile: null,
        carry: ['packages/x/dist'],
        vars: ['UI_SWEEP'],
        returns: ['apps/x/shots'],
        network: false,
        memoryMib: 3072,
        cores: 10,
        ...(box ? { box } : {}),
      })
      // its renewal keeps the VPS slot, and the mini's slot stays the other step's
      const renewed = value(await step('p unit', { holding: true }))
      expect(renewed).toMatchObject({ granted: true, host: 'vps', remote: null })
      const rows = await world.db.sql`SELECT id, host, slot FROM factory.capacity_slots ORDER BY id`
      expect(rows.map((r: { id: string; host: string | null }) => [r.id, r.host])).toEqual([
        ['c', 'vps'],
        ['held', null],
      ])
    })

    test("a run in a checkout lent to a project from outside its directory is placed as the project's step", async () => {
      await fillMini()
      const checkout = { name: 'make check', cwd: '/data/factory/hygiene/checkout-1' }
      expect(value(await step('make check', { id: 'unlent', ...checkout })).granted).toBe(false)
      await giveSlotBack(world.deps, 'unlent')
      const trees = lentTrees()
      world.deps.trees = trees
      const back = trees.lend(checkout.cwd, '/src/p')
      expect(value(await step('make check', { id: 'lent', ...checkout })).host).toBe('vps')
      back()
      world.deps.trees = undefined
      expect(trees.place(checkout.cwd)).toBe(checkout.cwd)
    })

    test('an install leaves the mini only for a warm box', async () => {
      await fillMini()
      const install = value(await step('p unit', { installs: true }))
      expect(install.host ?? 'mini').toBe(box && install.granted ? 'vps' : 'mini')
      expect(install.granted).toBe(box)
    })

    test('a red to confirm takes a host with room at once, though the mini is free; a host that failed it never', async () => {
      expect(value(await step('fpp unit', { confirms: true }))).toMatchObject({ granted: true, host: 'vps' })
      value(await giveSlotBack(deps(), 'c'))
      const own = { confirms: true, notOn: ['vps' as const], stays: 'back on the mini after a red on the VPS' }
      expect(value(await step('p unit', own))).toMatchObject({ granted: true, host: 'mini', remote: null })
      const [last] = await world.db.sql`SELECT host, reason, why FROM factory.step_placements ORDER BY id DESC LIMIT 1`
      expect(last).toMatchObject({ host: 'mini', reason: 'back', why: own.stays })
    })

    test('a step stating more memory than the host has stays on the mini, however much is free there', async () => {
      expect(value(await step('p big'))).toMatchObject({ granted: true, host: 'mini' })
      value(await giveSlotBack(deps(), 'c'))
      value(await giveSlotBack(deps(), 'c'))
      // pinned to it, the call is not left waiting for it
      expect(value(await step('p big', { pin: 'vps' }))).toMatchObject({ granted: true, host: 'mini' })
      value(await giveSlotBack(deps(), 'c'))
      // swap counts beside RAM
      probed = answer({ swapTotalMib: 9000 })
      // the size it states is also the floor of its container's ceiling there
      expect(value(await step('p big'))).toMatchObject({
        granted: true,
        host: 'vps',
        remote: { memoryMib: 32 * 1024 },
      })
    })

    test('a step found among the words of a typed label goes on trial as <project> <step>, never as remote: true', async () => {
      await fillMini()
      const granted = value(await step('fpp unit'))
      expect(granted).toMatchObject({ host: 'vps', remote: { learned: true, returns: ['apps/x/shots'] } })
      const placed = await world.db.sql`SELECT name FROM factory.step_placements WHERE host = 'vps'`
      expect(placed.map((row: { name: string }) => row.name)).toEqual(['p unit'])
    })

    const make = (target: string, ...vars: string[]) => ({ make: { target, vars } })

    test("a typed label around exactly a declared step's make call is that step in full, its ledger included", async () => {
      // the mini is free and the VPS serves: a declared step goes there
      for (const label of ['fpp unit', 'site build']) {
        const granted = value(await step(label, make('test', 'UI_SWEEP')))
        expect(granted).toMatchObject({ host: 'vps', remote: { returns: ['apps/x/shots'], vars: ['UI_SWEEP'] } })
        expect(granted.remote?.learned).toBeUndefined()
        value(await giveSlotBack(deps(), 'c'))
      }
      await recordStepCost(world.deps, {
        name: 'site build',
        ...make('test'),
        cwd: WORKTREE,
        peakRssMib: 100,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        host: 'vps',
      })
      const costs = await world.db.sql`SELECT name FROM factory.step_costs`
      expect(costs.map((row: { name: string }) => row.name)).toEqual(['p unit'])
    })

    test('a make call of a target no declared step runs is stored by that target under a label naming another step', async () => {
      await recordStepCost(world.deps, {
        name: 'e2e beta',
        ...make('e2e-beta'),
        cwd: WORKTREE,
        peakRssMib: 100,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        host: 'mini',
      })
      const costs = await world.db.sql`SELECT name FROM factory.step_costs`
      expect(costs.map((row: { name: string }) => row.name)).toEqual(['p make e2e-beta'])
    })

    test('a make call under a label naming another step is the declared step of its target when one runs it', async () => {
      expect(value(await step('fpp unit', make('e2e')))).toMatchObject({ granted: true, host: 'vps', name: 'p e2e' })
    })

    test('any other make call under a typed label is judged by the label', async () => {
      // an assignment the step does not name, or a target no step has
      for (const [label, call] of [
        ['fpp unit', make('test', 'EXTRA')],
        ['site build', make('other')],
      ] as const) {
        expect(value(await step(label, call))).toMatchObject({ host: 'vps', remote: { learned: true } })
        value(await giveSlotBack(deps(), 'c'))
      }
    })

    test('the make call of a remote: false step keeps it home under a label matching none', async () => {
      value(await step('site build', make('lint')))
      const rows = await world.db.sql`SELECT name, host, why FROM factory.step_placements`
      expect(rows.map((row: { name: string; host: string; why: string }) => ({ ...row }))).toMatchObject([
        { name: 'p lint', host: 'mini', why: 'the step "lint" is declared remote: false' },
      ])
    })

    test('a label naming a remote: false step stays home with that reason', async () => {
      await fillMini()
      value(await step('fpp lint rerun'))
      const [row] = await world.db.sql`SELECT why FROM factory.step_placements WHERE name = 'p lint'`
      value(await giveSlotBack(deps(), 'held'))
      value(await step('fpp lint rerun'))
      const [after] = await world.db.sql`SELECT why FROM factory.step_placements WHERE name = 'p lint'`
      expect((row ?? after).why).toContain('declared remote: false')
    })

    test('a step that needs the network gets it', async () => {
      await fillMini()
      expect(value(await step('p e2e')).remote?.network).toBe(true)
    })

    test('the mini free: the step still goes to the VPS', async () => {
      const granted = value(await step('p unit'))
      expect(granted).toMatchObject({ granted: true, host: 'vps' })
      expect(granted.remote).not.toBeNull()
    })

    test('offMini: a host or nothing, never a place on the mini', async () => {
      // a calm VPS takes it, the mini free or full
      expect(value(await step('p unit', { offMini: true }))).toMatchObject({ granted: true, host: 'vps' })
      value(await giveSlotBack(deps(), 'c'))
      // no room now: it waits out of the mini's line, though the mini has a slot free
      probed = null
      expect(value(await step('p unit', { offMini: true }))).toMatchObject({ granted: false })
      expect(value(await touchSlot(deps(), { id: 'other', name: 'q check' }))).toMatchObject({
        granted: true,
        ahead: 0,
      })
      value(await giveSlotBack(deps(), 'c'))
      // no host would ever take it
      expect(value(await step('p lint', { offMini: true }))).toMatchObject({ granted: false, never: true })
      expect(value(await step('p sim', { offMini: true }))).toMatchObject({ granted: false, never: true })
    })

    test('the mini free and no VPS with room: the step runs on the mini', async () => {
      probed = null
      expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'mini', remote: null })
    })

    describe('a mini slot free now, for a step that has waited for a host longer than it runs there', () => {
      beforeEach(async () => {
        await waitedOut('c')
      })
      /** one run on the mini and `vpsRuns` on the VPS (five of them make the VPS's figure count against it) */
      const learn = async (miniMs: number, vpsMs: number, vpsRuns = 1) => {
        const at = new Date(AT.getTime() - 3_600_000)
        await world.db.sql`
        INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
        VALUES (${at}, 'p unit', '/src/p', 900, 1, ${miniMs}, 0, 0, 'mini')`
        for (let i = 0; i < vpsRuns; i++)
          await world.db.sql`
          INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
          VALUES (${at}, 'p unit', '/src/p', 900, 1, ${vpsMs}, 0, 0, 'vps')`
      }
      const placed = async () =>
        (await world.db.sql`SELECT host, reason FROM factory.step_placements WHERE name <> 'q check' ORDER BY id`).map(
          (r: { host: string; reason: string }) => `${r.host}:${r.reason}`,
        )

      test('a step learned faster on the VPS goes there although the mini is free', async () => {
        await learn(400_000, 190_000)
        const granted = value(await step('p unit'))
        expect(granted).toMatchObject({ granted: true, host: 'vps' })
        expect(granted.remote).not.toBeNull()
        expect(await placed()).toEqual(['vps:vps'])
      })

      test('a step learned more than a fifth slower on the VPS stays on the mini', async () => {
        await learn(100_000, 190_000, 5)
        expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'mini', remote: null })
        expect(await placed()).toEqual(['mini:free'])
      })

      test('a step with fewer than five runs on the VPS is tried there, however slow they were', async () => {
        await learn(100_000, 190_000, 4)
        expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'vps' })
        expect(await placed()).toEqual(['vps:vps'])
      })

      /** an admission look's wait of one queued Issue, open or already ended */
      const queued = async (kind: string, to: Date | null = null) => {
        const [{ n }] = await world.db.sql`SELECT count(*)::int + 1 AS n FROM factory.issues`
        const id = `issue_${n}`
        await world.db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, 'p', 'queued', 1)`
        await world.db.sql`
        INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
        VALUES (${id}, 'p', ${kind}, 'queued', ${new Date(AT.getTime() - 60_000)}, ${to})`
      }

      test.each(['load', 'memory'])(
        'while an Issue is queued for %s, a step not much slower on the VPS leaves the free mini',
        async (kind) => {
          await learn(100_000, 150_000)
          await queued(kind)
          expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'vps' })
          expect(await placed()).toEqual(['vps:vps'])
        },
      )

      test('a wait that is not for the mini, and one that has ended, leave the step on the free mini', async () => {
        await learn(100_000, 150_000, 5)
        await queued('tests')
        await queued('load', AT)
        expect(value(await step('p unit')).host).toBe('mini')
        expect(await placed()).toEqual(['mini:free'])
      })

      test('while an Issue is queued for load, a declared step 1.9 times slower on the VPS goes there', async () => {
        await learn(100_000, 190_000, 5)
        await queued('load')
        expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'vps' })
        expect(await placed()).toEqual(['vps:vps'])
      })

      test('while an Issue is queued for load, a step more than three times slower on the VPS stays on the free mini', async () => {
        await learn(100_000, 350_000, 5)
        await queued('load')
        expect(value(await step('p unit')).host).toBe('mini')
        expect(await placed()).toEqual(['mini:free'])
      })

      describe('the mini’s load gate holds a step beyond its base slot', () => {
        beforeEach(async () => {
          // one base slot, three allowed: the second step is the one the load gate decides
          await world.db.sql`UPDATE factory.slot_aim SET target = 3 WHERE id = 1`
          // the waiter seeded above would stand first in line for the held step's slot
          await world.db.sql`DELETE FROM factory.capacity_slots`
          await fillMini()
          await waitedOut('c')
        })
        const whyOf = async () =>
          (await world.db.sql`SELECT why FROM factory.step_placements WHERE name <> 'q check' ORDER BY id`).map(
            (r: { why: string | null }) => r.why,
          )

        test('a declared step 1.9 times slower on the VPS goes there, and the placement says why', async () => {
          await learn(100_000, 190_000, 5)
          world.host.loadValue = ok(40)
          expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'vps' })
          expect(await placed()).toEqual(['vps:vps'])
          expect((await whyOf())[0]).toContain("the mini's load gate holds a step")
        })

        test('a step more than three times slower on the VPS goes there too, having waited that long', async () => {
          await learn(100_000, 350_000, 5)
          world.host.loadValue = ok(40)
          expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'vps' })
        })

        test('with the load under the gate the mini keeps the step it has a slot for', async () => {
          await learn(100_000, 190_000, 5)
          world.host.loadValue = ok(10)
          // its own id: a refusal remembered for `c` by the test above would be the placement's words
          await world.db.sql`DELETE FROM factory.capacity_slots WHERE id = 'c'`
          await waitedOut('free')
          expect(value(await step('p unit', { id: 'free' }))).toMatchObject({
            granted: true,
            host: 'mini',
            remote: null,
          })
          expect(await placed()).toEqual(['mini:free'])
        })

        test('steps just started count against the gate before the load shows them', async () => {
          await learn(100_000, 190_000, 5)
          // 30 now plus 8 for the step granted a few seconds ago is over 36
          world.host.loadValue = ok(30)
          await world.db.sql`UPDATE factory.capacity_slots SET granted_at = ${AT} WHERE id = 'held'`
          expect(value(await step('p unit')).host).toBe('vps')
        })
      })

      test('the load gate’s estimate is the median load wait of the mini’s recent grants that waited for load', async () => {
        const wait = (minutesAgo: number, load: number | null, host: string | null) =>
          world.db.sql`
          INSERT INTO factory.slot_waits (at, name, outcome, wait_ms, split, host)
          VALUES (${new Date(AT.getTime() - minutesAgo * 60_000)}, 'p unit', 'granted', ${load ?? 0},
                  ${JSON.stringify(load === null ? {} : { load })}::text::jsonb, ${host})`
        for (const load of [10_000, 20_000, 60_000]) await wait(2, load, 'mini')
        await wait(2, null, 'mini') // no load wait: not counted
        await wait(2, 500_000, 'vps') // another host: not counted
        await wait(30, 500_000, 'mini') // too old: not counted
        const since = new Date(AT.getTime() - 10 * 60_000)
        const median = async (from: Date) =>
          value(await world.deps.uow.run(async ({ capacity }) => ok(await capacity.miniLoadWaitMs(from))))
        expect(await median(since)).toBe(20_000)
        expect(await median(AT)).toBe(0)
      })

      test('the VPS without room keeps the faster-there step on the free mini, placed as no_room', async () => {
        await learn(400_000, 190_000)
        probed = answer({ at: new Date(AT.getTime() - 5 * 60_000) })
        expect(value(await step('p unit')).host).toBe('mini')
        expect(await placed()).toEqual(['mini:no_room'])
      })

      test('a renewal of a step holding the mini stays there', async () => {
        probed = null
        expect(value(await step('p unit')).host).toBe('mini')
        probed = answer()
        await learn(400_000, 190_000)
        expect(value(await step('p unit', { holding: true }))).toMatchObject({ granted: true, host: 'mini' })
        // and it stores the host's reading, which no other call may be there to do
        expect(await world.db.sql`SELECT host FROM factory.remote_samples`).toHaveLength(1)
      })
    })

    describe('while a step host serves, the mini keeps its places for the steps only it can run', () => {
      const full = () => answer({ availableMib: 100, at: world.clock.now() })
      /** one run of 10 s on the VPS: how long the step waits for a host */
      const ranThere = () => world.db.sql`
        INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
        VALUES (${new Date(AT.getTime() - 3_600_000)}, 'p unit', '/src/p', 900, 1, 10000, 0, 0, 'vps')`
      const later = (seconds: number) => {
        world.clock.set(new Date(AT.getTime() + seconds * 1000))
        probed = full()
      }

      test('with every host full it waits its expected run there, then takes the mini, placed as waited', async () => {
        await ranThere()
        probed = full()
        const first = value(await step('p unit'))
        expect(first).toMatchObject({ granted: false, host: 'mini', kind: expect.stringContaining('host') })
        expect(first.why).toContain('waiting for a step host')
        later(9)
        expect(value(await step('p unit')).granted).toBe(false)
        later(11)
        expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'mini' })
        const [placed] = await world.db.sql`SELECT reason, why FROM factory.step_placements`
        expect(placed.why).toStartWith('waited for a step host: ')
        expect(miniCause(placed.reason, placed.why)).toBe('waited_for_host')
      })

      test('a step only the mini can run takes the place a waiting step leaves', async () => {
        await ranThere()
        probed = full()
        expect(value(await step('p unit')).granted).toBe(false)
        expect(value(await step('p sim', { id: 'own' }))).toMatchObject({ granted: true, host: 'mini' })
      })

      test('with every host away it takes the mini at once', async () => {
        probed = null
        expect(value(await step('p unit'))).toMatchObject({ granted: true, host: 'mini' })
      })

      /** five steps the VPS could run, each having waited for it; answers the grant of each */
      const fiveLeaving = async () => {
        await world.db.sql`UPDATE factory.slot_aim SET target = 9 WHERE id = 1`
        await ranThere()
        probed = full()
        const grants = []
        for (const id of ['a', 'b', 'c', 'd', 'e']) {
          await waitedOut(id)
          grants.push(
            value(await touchSlot({ ...deps(), slotsMax: 4 }, { id, name: 'p unit', cwd: WORKTREE, remote: true })),
          )
        }
        return grants
      }

      test('a limit of 4 holds a fifth step that may leave, whatever the aim', async () => {
        const grants = await fiveLeaving()
        expect(grants.map((grant) => grant.granted)).toEqual([true, true, true, true, false])
        expect(grants[4]?.kind).toStartWith('limit')
        expect(grants[4]?.why).toStartWith('all 4 places for steps that may leave the mini are busy')
      })

      test('the limit does not count a step only the mini can run, which passes the held one', async () => {
        await fiveLeaving()
        const own = await touchSlot(
          { ...deps(), slotsMax: 4 },
          { id: 'own', name: 'p sim', cwd: WORKTREE, remote: true },
        )
        expect(value(own)).toMatchObject({ granted: true, host: 'mini' })
      })

      test('steps that wait for a host or could run there are no test line', async () => {
        await fiveLeaving()
        probed = full()
        expect(value(await step('p unit', { id: 'f' })).granted).toBe(false)
        const rows = await world.db.sql`SELECT may_leave, slot FROM factory.capacity_slots WHERE slot IS NULL`
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.every((row: { may_leave: boolean }) => row.may_leave)).toBe(true)
      })
    })

    test('an apple step is never placed off the mini, not even pinned there', async () => {
      await fillMini()
      const apple = value(await step('p sim'))
      expect(apple.granted).toBe(false)
      expect(apple.why).toContain('only the mini has')
      const pinned = value(await step('p sim', { pin: 'vps' }))
      expect(pinned.granted).toBe(false)
      expect(pinned.host).toBe('mini')
      const named = value(await touchSlot(deps(), { id: 'd', name: 'iris-apple', cwd: WORKTREE, remote: true }))
      expect(named.granted).toBe(false)
    })

    test('a step stays on the mini when it is declared remote: false, its project is not admitted, or the CLI cannot', async () => {
      await fillMini()
      expect(value(await step('p lint')).why).toContain('declared remote: false')
      expect(value(await touchSlot(deps([]), { id: 'd', name: 'p unit', cwd: WORKTREE, remote: true })).why).toContain(
        'not admitted',
      )
      expect(value(await touchSlot(deps(), { id: 'e', name: 'p unit', cwd: WORKTREE })).granted).toBe(false)
    })

    test('an unreachable VPS, a full disk or production under pressure keeps the step on the mini', async () => {
      await fillMini()
      probed = answer({ at: new Date(AT.getTime() - 5 * 60_000) })
      const stale = value(await step('p unit')).why
      expect(stale).toContain('the VPS has not answered its probe lately')
      // the reason carries no figure that moves, so the waiting CLI prints it once, not once a second
      world.clock.set(new Date(AT.getTime() + 1000))
      expect(value(await step('p unit')).why).toBe(stale)
      probed = answer({ at: new Date(AT.getTime() + 1000), diskUsedBytes: 162 * GIB })
      expect(value(await step('p unit')).why).toContain('no room under its ceiling')
      probed = answer({ at: new Date(AT.getTime() + 1000), ioPressure: 25 })
      expect(value(await step('p unit')).why).toContain('under pressure')
      probed = null
      expect(value(await step('p unit')).why).toContain('has not answered its probe lately')
    })

    test('a VPS holder whose lapsed row another caller dropped is taken back on the VPS, never on the mini', async () => {
      await fillMini()
      expect(value(await step('p unit')).host).toBe('vps')
      // the server was away past the lease: another caller's save drops the lapsed VPS row
      world.clock.set(new Date(AT.getTime() + 60_000))
      expect(value(await touchSlot(deps(), { id: 'held', name: 'q check', holding: true })).granted).toBe(true)
      const [gone] = await world.db.sql`SELECT count(*)::int AS n FROM factory.capacity_slots WHERE id = 'c'`
      expect(gone).toEqual({ n: 0 })
      const back = value(await step('p unit', { holding: true, runningOn: { host: 'vps', slot: 1 } }))
      expect(back).toMatchObject({ granted: true, host: 'vps', slot: 1 })
      const rows = await world.db.sql`SELECT id, host FROM factory.capacity_slots ORDER BY id`
      expect(rows.map((r: { id: string; host: string | null }) => [r.id, r.host])).toEqual([
        ['c', 'vps'],
        ['held', null],
      ])
    })

    test('the VPS failing a step puts it back in the mini line at its old place', async () => {
      await fillMini()
      const first = value(await step('p unit'))
      expect(first.host).toBe('vps')
      world.clock.set(new Date(AT.getTime() + 5000))
      const back = value(await step('p unit', { notOn: ['vps'] }))
      expect(back.granted).toBe(false)
      const [row] = await world.db.sql`SELECT requested_at, host, slot FROM factory.capacity_slots WHERE id = 'c'`
      expect(row).toMatchObject({ host: null, slot: null })
      expect((row as { requested_at: Date }).requested_at.getTime()).toBe(AT.getTime())
    })

    const disagreedAt = (ms: number) =>
      world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, disagreed)
      VALUES (${new Date(AT.getTime() + ms)}, 'p unit', '/src/p', 900, 1, 1000, 0, 0, true)`
    const placements = async () =>
      (await world.db.sql`SELECT host, reason FROM factory.step_placements WHERE name <> 'q check' ORDER BY id`).map(
        (r: { host: string; reason: string }) => `${r.host}:${r.reason}`,
      )

    test('a step red on the VPS and green on the mini stays home for an hour, and the wait line says until when', async () => {
      await disagreedAt(-30 * 60_000)
      await fillMini()
      expect(value(await step('p unit')).why).toContain(
        `it was red on the VPS and green on the mini; it stays on the mini for 1 h, until ${dayWords('2026-11-17')}, 12:30`,
      )
      expect(await placements()).toEqual([])
    })

    test('the hold doubles with a second disagreement within a week and is over when it ends', async () => {
      await disagreedAt(-3 * 3_600_000)
      await disagreedAt(-30 * 60_000)
      await fillMini()
      expect(value(await step('p unit')).why).toContain(
        `stays on the mini for 2 h, until ${dayWords('2026-11-17')}, 13:30`,
      )
      world.clock.set(new Date(AT.getTime() + 91 * 60_000))
      probed = answer({ at: new Date(AT.getTime() + 91 * 60_000) })
      // the other step still holds the mini's slot: its lease is renewed
      expect(value(await touchSlot(deps(), { id: 'held', name: 'q check', holding: true })).granted).toBe(true)
      expect(value(await step('p unit')).host).toBe('vps')
    })

    test('a step held on the mini and granted there is placed as held', async () => {
      await disagreedAt(-30 * 60_000)
      expect(value(await step('p unit')).host).toBe('mini')
      expect(await placements()).toEqual(['mini:held'])
    })

    test('where a declared step ran and why: a free slot after a wait, the VPS, no room', async () => {
      // a free slot: the VPS's five runs of the week show it more than a fifth slower
      const slow = (at: Date, ms: number, count: number) =>
        Promise.all(
          Array.from(
            { length: count },
            () =>
              world.db.sql`
            INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
            VALUES (${at}, 'p unit', '/src/p', 900, 1, ${ms}, 0, 0, 'vps')`,
          ),
        )
      await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
      VALUES (${new Date(AT.getTime() - 3_600_000)}, 'p unit', '/src/p', 900, 1, 60000, 0, 0, 'mini')`
      await slow(new Date(AT.getTime() - 3_600_000), 600_000, 5)
      await waitedOut('free')
      expect(value(await step('p unit', { id: 'free' })).host).toBe('mini')
      await giveSlotBack(world.deps, 'free')
      await world.db.sql`DELETE FROM factory.step_costs`
      // the ledger was edited behind the server: its kept reads of the steps go with it
      forgetStepReads(world.deps.uow)
      await fillMini()
      expect(value(await step('p unit', { id: 'vps' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'vps')
      // no room: the VPS answers 5 minutes late; the mini frees later and takes the waiting step
      probed = answer({ at: new Date(AT.getTime() - 5 * 60_000) })
      expect(value(await step('p unit', { id: 'noroom' })).granted).toBe(false)
      await giveSlotBack(world.deps, 'held')
      expect(value(await step('p unit', { id: 'noroom' })).host).toBe('mini')
      await giveSlotBack(world.deps, 'noroom')
      expect(await placements()).toEqual(['mini:free', 'vps:vps', 'mini:no_room'])
    })

    const why = async () =>
      (
        await world.db
          .sql`SELECT name, host, reason, why FROM factory.step_placements WHERE name <> 'q check' ORDER BY id`
      ).map((r: { name: string; host: string; reason: string; why: string }) => ({ ...r }))

    test("a label of no declared step is the project's unnamed step, tried off the mini", async () => {
      expect(value(await step('p-app-e2e', { id: 'free' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'free')
      await fillMini()
      // one word and several alike; each is learned under its own words
      expect(value(await step('console shots', { id: 'words' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'words')
      expect(await why()).toMatchObject([
        { name: 'p p-app-e2e', host: 'vps', reason: 'vps' },
        { name: 'p console shots', host: 'vps', reason: 'vps' },
      ])
    })

    test('a bare name the project declares is placed as <project> <step>, a bare one it does not as its own', async () => {
      await fillMini()
      expect(value(await step('unit', { id: 'bare' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'bare')
      expect(value(await step('red', { id: 'red' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'red')
      expect(await why()).toMatchObject([
        { name: 'p unit', host: 'vps', reason: 'vps' },
        { name: 'p red', host: 'vps', reason: 'vps' },
      ])
    })

    test('a label that joins steps with + takes what each of them says', async () => {
      await fillMini()
      // `lint` is remote: false, so the line holding it stays
      expect(value(await step('unit+lint', { id: 'joined' })).granted).toBe(false)
      expect(await why()).toEqual([])
    })

    test("another project's directory step is sized and stored under one name", async () => {
      await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('other', '/src/other', 'file', ${JSON.stringify({ ...PROJECT, name: 'other', steps: {} })}::text::jsonb)`
      await step('other make check', { id: 'other' })
      expect(await why()).toMatchObject([
        {
          name: 'other make check',
          why: 'the step "other make check" runs in another project\'s directory, not in the caller\'s tree',
        },
      ])
    })

    test('a run its caller keeps home, or one with a need only the mini has, says which', async () => {
      await step('p unit', { id: 'a', remote: undefined, stays: 'the command names /opt/x, outside the worktree' })
      await giveSlotBack(world.deps, 'a')
      await step('p sim', { id: 'b' })
      expect((await why()).map((row: { reason: string; why: string }) => [row.reason, row.why])).toEqual([
        ['stays', 'the command names /opt/x, outside the worktree'],
        ['stays', 'the step "sim" needs apple, which only the mini has'],
      ])
    })

    test('a command that runs a browser test stays on the mini unless its step names its own image', async () => {
      await fillMini()
      expect(value(await step('p e2e', { id: 'home', browser: true })).granted).toBe(false)
      await giveSlotBack(world.deps, 'held')
      await step('p e2e', { id: 'home', browser: true })
      expect((await why()).at(-1)).toMatchObject({
        host: 'mini',
        reason: 'stays',
        why: 'the command runs a browser test and the step "e2e" names no dockerfile that has a browser',
      })
    })

    test('a command that calls make by its path here leaves only as a step declared remote: true', async () => {
      await fillMini()
      expect(value(await step('p ui', { id: 'undeclared', hostTool: true })).granted).toBe(false)
      await giveSlotBack(world.deps, 'undeclared')
      expect(value(await step('p unit', { id: 'declared', hostTool: true })).host).toBe('vps')
      await giveSlotBack(world.deps, 'declared')
      await giveSlotBack(world.deps, 'held')
      await step('p ui', { id: 'home', hostTool: true })
      expect((await why()).at(-1)).toMatchObject({
        host: 'mini',
        reason: 'stays',
        why: 'the step "ui" calls make by its path on this host and is not declared remote: true',
      })
    })

    test("a step that names no bun runs with the repo's, and stays home with that reason when the repo names none", async () => {
      await fillMini()
      // e2e names no bun: the caller's package.json says 1.4.2
      expect(value(await step('p e2e', { id: 'named', repoBun: '1.4.2' })).remote).toMatchObject({ bun: '1.4.2' })
      await giveSlotBack(world.deps, 'named')
      // an older CLI says nothing about it and resolves the bun itself
      expect(value(await step('p e2e', { id: 'older' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'older')
      // a step's own bun wins over the repo's
      expect(value(await step('p unit', { id: 'own', repoBun: '1.4.2' })).remote).toMatchObject({ bun: '1.4.3' })
      await giveSlotBack(world.deps, 'own')
      await giveSlotBack(world.deps, 'held')
      // the repo names none and the step names none: placed on no host, the reason written
      expect(value(await step('p e2e', { id: 'none', repoBun: null })).host).toBe('mini')
      expect((await why()).at(-1)).toMatchObject({
        host: 'mini',
        reason: 'stays',
        why: 'the step "e2e" names no bun (project.yaml steps.e2e.bun) and package.json has no packageManager bun@',
      })
      // pinned to a host it fails the same: the pin does not place it there
      await giveSlotBack(world.deps, 'none')
      expect(value(await step('p e2e', { id: 'pinned', repoBun: null, pin: 'vps' })).host).toBe('mini')
    })

    test('a declared step the mini makes wait, with no host to take it, writes why when the mini grants it', async () => {
      probed = answer({ at: new Date(AT.getTime() - 5 * 60_000) })
      await fillMini()
      expect(value(await step('p unit')).granted).toBe(false)
      await giveSlotBack(world.deps, 'held')
      expect(value(await step('p unit')).host).toBe('mini')
      const [row] = await why()
      expect(row).toMatchObject({ reason: 'no_room' })
      expect(row?.why).toContain('the VPS has not answered its probe lately')
    })

    test('a quick run, which asks for no slot, gets its row with its cost', async () => {
      await recordStepCost(world.deps, {
        name: 'p unit quick',
        quick: true,
        cwd: WORKTREE,
        peakRssMib: 100,
        cpuSeconds: 1,
        durationMs: 70_000,
        waitMs: 0,
        exitCode: 0,
      })
      expect(await why()).toMatchObject([{ name: 'p unit quick', host: 'mini', reason: 'stays' }])
    })

    test('a step that has waited minutes for a full mini goes to the VPS though its holder reads overdue', async () => {
      // the VPS has no room at first, so the step waits on the mini; a load wait keeps the mini closed to it
      probed = answer({ at: new Date(AT.getTime() - 5 * 60_000) })
      await world.db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9001', 'p', 'queued', 1)`
      await world.db.sql`
      INSERT INTO factory.queue_intervals (issue_id, project, kind, message, from_at, to_at)
      VALUES ('issue_9001', 'p', 'load', 'queued', ${new Date(AT.getTime() - 60_000)}, null)`
      await fillMini()
      await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, host)
      VALUES (${new Date(AT.getTime() - 3_600_000)}, 'p unit', '/src/p', 900, 1, 28, 0, 0, 'mini'),
             (${new Date(AT.getTime() - 3_600_000)}, 'p unit', '/src/p', 900, 1, 2800, 0, 0, 'vps')`
      expect(value(await step('p unit', { id: 'slow' })).granted).toBe(false)
      // six minutes on, touched every 10 s: the holder keeps its lease (30 s), the step keeps its place (waiter TTL 15 s);
      // the VPS has no room until the end
      for (let s = 10; s <= 360; s += 10) {
        world.clock.set(new Date(AT.getTime() + s * 1000))
        await touchSlot(deps(), { id: 'held', name: 'q check', holding: true })
        await step('p unit', { id: 'slow' })
      }
      // the holder has run past its median estimate while still holding its slot, and the VPS has room now
      probed = answer({ at: new Date(AT.getTime() + 360_000) })
      expect(value(await step('p unit', { id: 'slow' })).host).toBe('vps')
    })

    test('the pressure line is 1 % until a day of samples with no step running exists, then just above their p99', async () => {
      probed = answer({ ioPressure: 0.7 })
      await fillMini()
      expect(value(await step('p unit', { id: 'a' })).host).toBe('vps')
      await giveSlotBack(world.deps, 'a')
      // 300 calm samples over 25 h with no step running, and a busy one with a step running that is no baseline
      await world.db.sql`
      INSERT INTO factory.remote_samples (at, memory_pressure, io_pressure, steps_running)
      SELECT ${new Date(AT.getTime() - 25 * 3_600_000)}::timestamptz + (n * interval '5 minutes'), 0, 0, 0
      FROM generate_series(0, 299) AS n`
      await world.db.sql`
      INSERT INTO factory.remote_samples (at, memory_pressure, io_pressure, steps_running)
      VALUES (${new Date(AT.getTime() - 3_601_000)}, 30, 30, 2)`
      const refused = value(await step('p unit', { id: 'b' }))
      expect(refused.granted).toBe(false)
      expect(refused.why).toContain('under pressure')
    })

    test('each probe reading is stored once with the step containers running then', async () => {
      probed = { ...answer({ memoryPressure: 0.2, ioPressure: 0.1 }), steps: [{ id: 'x', startedMs: 1 }] }
      await step('p unit')
      await step('p unit')
      const rows = await world.db.sql`SELECT memory_pressure, io_pressure, steps_running FROM factory.remote_samples`
      expect(rows).toHaveLength(1)
      expect(rows[0]).toEqual({ memory_pressure: 0.2, io_pressure: 0.1, steps_running: 1 })
    })

    test('a test that disagrees a second time is filed once to its repo, with its remote duration and timeout', async () => {
      const filed: Parameters<SignalFiler>[0][] = []
      const file: SignalFiler = async (body) => {
        filed.push(body)
        return { ok: true }
      }
      const red = {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: { tests: [{ name: 'a.test.ts > slow one', durationMs: 5200, timeoutMs: 5000 }], tail: null },
      }
      expect(value(await recordStepCost(world.deps, red, file))).toBe(true)
      expect(filed).toEqual([])
      await recordStepCost(world.deps, red, file)
      expect(filed).toHaveLength(1)
      expect(filed[0]).toMatchObject({
        repo: 'p',
        title: 'Step "unit" fails on the VPS and passes on the mini',
      })
      expect(filed[0]?.text).toContain('The slowest failing test ran 5.2 s there. Its timeout: 5 s.')
      expect(filed[0]?.text).toContain('"a.test.ts > slow one"')
      // a third time is the same signal's business, not a new one
      await recordStepCost(world.deps, red, file)
      expect(filed).toHaveLength(1)
      // names stored with the row: what disagreed is readable
      const [row] = await world.db
        .sql`SELECT disagreement FROM factory.step_costs WHERE disagreed ORDER BY id DESC LIMIT 1`
      expect(row.disagreement.tests[0].name).toBe('a.test.ts > slow one')
    })

    test('a run on the mini after a placement fault is stored as one and benches nothing', async () => {
      await recordStepCost(world.deps, {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 800,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        placementFault: true,
      })
      const [row] = await world.db
        .sql`SELECT placement_fault, disagreed FROM factory.step_costs ORDER BY id DESC LIMIT 1`
      expect(row).toEqual({ placement_fault: true, disagreed: null })
      await fillMini()
      expect(value(await step('p unit')).host).toBe('vps')
    })

    test('a red that names no test files one signal naming the file when it disagrees a second time', async () => {
      const filed: Parameters<SignalFiler>[0][] = []
      const file: SignalFiler = async (body) => {
        filed.push(body)
        return { ok: true }
      }
      const red = {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: { tests: [], tail: '(fail) (unnamed)', files: ['tests/hook.test.ts'] },
      }
      await recordStepCost(world.deps, red, file)
      expect(filed).toEqual([])
      await recordStepCost(world.deps, red, file)
      await recordStepCost(world.deps, red, file)
      expect(filed).toHaveLength(1)
      expect(filed[0]).toMatchObject({
        repo: 'p',
        title: 'Step "unit" fails on the VPS and passes on the mini',
      })
      expect(filed[0]?.text).toContain('a failure under tests/hook.test.ts')
    })

    test('a red run with 15 failing tests files one signal naming them all', async () => {
      const filed: Parameters<SignalFiler>[0][] = []
      const file: SignalFiler = async (body) => {
        filed.push(body)
        return { ok: true }
      }
      const tests = Array.from({ length: 15 }, (_, i) => ({
        name: `a.test.ts > case ${i}`,
        durationMs: 200,
        timeoutMs: null,
      }))
      const red = {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: { tests, tail: null, firstError: 'bun: command not found' },
      }
      await recordStepCost(world.deps, red, file)
      await recordStepCost(world.deps, red, file)
      expect(filed).toHaveLength(1)
      for (const test of tests) expect(filed[0]?.text).toContain(`"${test.name}"`)
    })

    test('a failure under a second reads as the host lacking something, with its first error line, not as a timeout', async () => {
      const filed: Parameters<SignalFiler>[0][] = []
      const file: SignalFiler = async (body) => {
        filed.push(body)
        return { ok: true }
      }
      const red = {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreement: {
          tests: [{ name: 'a.test.ts > quick', durationMs: 300, timeoutMs: 5000 }],
          tail: null,
          firstError: 'error: Cannot find package "sharp"',
        },
      }
      await recordStepCost(world.deps, red, file)
      await recordStepCost(world.deps, red, file)
      expect(filed).toHaveLength(1)
      expect(filed[0]?.text).toContain('an environment difference, not speed')
      expect(filed[0]?.text).toContain('error: Cannot find package "sharp"')
      expect(filed[0]?.text).not.toContain('Its timeout')
    })

    test('a second red of the same step on the same host has the same title, so it joins the open Issue', async () => {
      const filed: Parameters<SignalFiler>[0][] = []
      const file: SignalFiler = async (body) => {
        filed.push(body)
        return { ok: true }
      }
      const redWith = (test: string) => ({
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 900,
        cpuSeconds: 1,
        durationMs: 1000,
        waitMs: 0,
        exitCode: 0,
        disagreed: true,
        disagreedWith: 'vps' as const,
        disagreement: { tests: [{ name: test, durationMs: 5200, timeoutMs: 5000 }], tail: null },
      })
      await recordStepCost(world.deps, redWith('a.test.ts > one'), file)
      await recordStepCost(world.deps, redWith('a.test.ts > one'), file)
      await recordStepCost(world.deps, redWith('a.test.ts > two'), file)
      await recordStepCost(world.deps, redWith('a.test.ts > two'), file)
      expect(filed.map((f) => f.title)).toEqual([
        'Step "unit" fails on the VPS and passes on the mini',
        'Step "unit" fails on the VPS and passes on the mini',
      ])
      expect(filed[1]?.text).toContain('"a.test.ts > two"')
    })

    test('pinned to the VPS, a declared step waits there and never takes the mini', async () => {
      probed = answer({ availableMib: 1000 })
      const pinned = value(await step('p unit', { pin: 'vps' }))
      expect(pinned.granted).toBe(false)
      expect(pinned.why).toContain('not on the VPS')
      probed = answer()
      expect(value(await step('p unit', { pin: 'vps' })).host).toBe('vps')
    })

    test('pinned to the VPS, a call that did not ask to leave the mini is granted there and says so', async () => {
      const granted = value(await step('p unit', { pin: 'vps', remote: false }))
      expect(granted.granted).toBe(true)
      expect(granted.host).toBe('mini')
      expect(granted.why).toBe('pinned to the VPS, it runs on the mini: the call did not ask to leave the mini')
    })

    test('pinned to the VPS, a call whose VPS run failed is granted on the mini and says so', async () => {
      const granted = value(await step('p unit', { pin: 'vps', notOn: ['vps'] }))
      expect(granted.granted).toBe(true)
      expect(granted.host).toBe('mini')
      expect(granted.why).toBe('pinned to the VPS, it runs on the mini: the VPS failed this step')
    })

    test('pinned to the VPS, a step that must stay on the mini is granted there and says why', async () => {
      const granted = value(await step('p sim', { pin: 'vps' }))
      expect(granted.granted).toBe(true)
      expect(granted.host).toBe('mini')
      expect(granted.why).toBe(
        'pinned to the VPS, it runs on the mini: the step "sim" needs apple, which only the mini has',
      )
    })
  })
})

describe("a step host's red that needs no second run", () => {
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
    remote: { target: 'step-host', projects: ['p'], probe: { latest: () => answer() } },
  })
  let at = 0
  const ran = async (extra: { exitCode: number; host?: string; disagreed?: boolean; redTrusted?: boolean }) => {
    world.clock.set(new Date(AT.getTime() - 2 * 86_400_000 + at++ * 1000))
    value(
      await recordStepCost(deps(), {
        name: 'p unit',
        cwd: WORKTREE,
        peakRssMib: 1000,
        cpuSeconds: 10,
        durationMs: 10_000,
        waitMs: 0,
        ...(extra.disagreed === undefined ? {} : { disagreedWith: 'vps' }),
        ...extra,
      }),
    )
  }
  const agreements = async (n: number) => {
    for (let i = 0; i < n; i++) await ran({ exitCode: 1, disagreed: false })
  }
  /** the grant of one call for the step, with the mini's one slot taken; the slot is given back */
  const granted = async (): Promise<boolean> => {
    world.clock.set(AT)
    value(await touchSlot(deps(), { id: 'held', name: 'q check' }))
    const grant = value(await touchSlot(deps(), { id: 'c', name: 'p unit', cwd: WORKTREE, remote: true }))
    expect(grant.host).toBe('vps')
    value(await giveSlotBack(deps(), 'c'))
    return grant.remote?.redCounts === true
  }

  test('seven agreements confirm, eight trust, a disagreement ends it', async () => {
    await agreements(7)
    expect(await granted()).toBe(false)
    await agreements(1)
    expect(await granted()).toBe(true)
    await ran({ exitCode: 0, disagreed: true })
    expect(await granted()).toBe(false)
    await agreements(8)
    expect(await granted()).toBe(true)
  })

  test('after nine trusted reds the next is confirmed, and its agreement starts the count again', async () => {
    await agreements(8)
    for (let i = 0; i < 9; i++) await ran({ exitCode: 1, host: 'vps', redTrusted: true })
    expect(await granted()).toBe(false)
    await agreements(1)
    expect(await granted()).toBe(true)
  })
})
