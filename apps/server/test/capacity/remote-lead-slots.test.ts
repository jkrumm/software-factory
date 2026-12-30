// The line of a lead on another machine: its steps run in its container, charged to its host.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { createApp } from '../../src/api/app.ts'
import { asRemoteLead } from '../../src/api/remote-lead.ts'
import { setQuietWindow } from '../../src/app/capacity-queue.ts'
import { greenStep, giveSlotBack, recordStepCost, type SlotDeps, touchSlot } from '../../src/app/capacity-slots.ts'
import { giveLeadSlotBack, recordLeadStepCost, touchLeadSlot } from '../../src/app/lead-slots.ts'
import type { RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import { slotLiveIn } from '../../src/domains/capacity/slots.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2026-11-17T12:00:00Z')
const GIB = 1024 ** 3
const LEAD = { issue: issueId(1), attempt: 1, repo: 'p' }
const OTHER_LEAD = { issue: issueId(2), attempt: 1, repo: 'p' }

/** A step host that answered now: 8 cores at load 1, 30 of 32 GiB available, production calm. */
const probed = (): RemoteProbeAnswer => ({
  reading: {
    at: AT,
    cores: 8,
    load1: 1,
    ramMib: 32_000,
    availableMib: 30_000,
    diskSizeBytes: 200 * GIB,
    diskUsedBytes: 100 * GIB,
    memoryPressure: 0,
    ioPressure: 0,
  },
  copies: [],
  steps: [],
})

const PROJECT = { apiVersion: 'factory/v2', name: 'p', steps: { unit: { make: 'test', remote: true } } }

describe("a remote lead's steps run in its container, charged to its host", () => {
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
    for (const issue of [1, 2])
      await world.db.sql`
        INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at, host)
        VALUES (${issueId(issue)}, 1, ${`factory/${issue}-1`}, ${`/src/p/.claude/worktrees/factory-${issue}-1`}, ${AT}, 'vps')`
  })

  const deps = (): SlotDeps => ({
    ...world.deps,
    slots: 1,
    cores: 12,
    loadCeiling: 36,
    remote: { target: 'step-host', projects: ['p'], probe: { latest: probed } },
  })
  const fillMini = async () =>
    expect(value(await touchSlot(deps(), { id: 'held', name: 'q check' })).granted).toBe(true)
  const miniHolders = async () => {
    const [row] = await world.db.sql`
      SELECT count(*)::int AS n FROM factory.capacity_slots WHERE host IS NULL AND slot IS NOT NULL`
    return row.n as number
  }
  // the label names the directory the step ran in: what the CLI sends from the lead's checkout
  const ask = (id: string, lead = LEAD, extra: { holding?: boolean } = {}) =>
    touchLeadSlot(
      deps(),
      {
        id,
        name: 'p unit',
        cwd: `/factory/work/${lead === LEAD ? 1 : 2}-1`,
        pin: 'mini',
        offMini: true,
        remote: true,
        ...extra,
      },
      lead,
    )

  test("granted on its host while the mini's slots are full, as a local grant", async () => {
    await fillMini()
    const granted = value(await ask('a'))
    expect(granted).toMatchObject({ id: 'a', granted: true, host: 'mini', remote: null })
    expect(await miniHolders()).toBe(1)
    const rows = await world.db.sql`SELECT host FROM factory.capacity_slots WHERE host IS NOT NULL`
    expect(rows.map((row: { host: string }) => row.host)).toEqual(['vps'])
    // its renewal keeps the slot and still reads as local
    expect(value(await ask('a', LEAD, { holding: true }))).toMatchObject({ granted: true, host: 'mini', remote: null })
  })

  // a lead that waits for its step is not idle: the steward looks for a live slot under the attempt's worktree
  test("its slot stands in the attempt's worktree", async () => {
    value(await ask('a'))
    const rows = value(await world.deps.uow.run(async ({ capacity }) => ok(await capacity.slots())))
    expect(slotLiveIn(rows, '/src/p/.claude/worktrees/factory-1-1', AT)).toBe(true)
    expect(slotLiveIn(rows, '/src/p/.claude/worktrees/factory-2-1', AT)).toBe(false)
  })

  test("with the host's share in use a second one waits, and is granted when the first ends", async () => {
    // learned at 5 cores a run: two are more than half of the host's 8
    await recordStepCost(world.deps, {
      name: 'p unit',
      cwd: '/src/p',
      peakRssMib: 1000,
      cpuSeconds: 50,
      durationMs: 10_000,
      waitMs: 0,
      exitCode: 0,
    })
    expect(value(await ask('a')).granted).toBe(true)
    const waiting = value(await ask('b', OTHER_LEAD))
    expect(waiting).toMatchObject({ granted: false, host: 'mini', remote: null })
    expect(waiting.why).toContain('share')
    // the mini's line has no one in it: its next caller is granted
    await fillMini()
    value(await giveLeadSlotBack(deps(), 'a', LEAD))
    expect(value(await ask('b', OTHER_LEAD)).granted).toBe(true)
  })

  /** The VPS, where the lead stands, and the MacBook beside it. */
  const twoHosts = (vpsAvailableMib: number, macAvailableMib: number): SlotDeps => {
    const host = (name: string, availableMib: number) => {
      const probe = probed()
      const { reading } = probe
      if (reading === null) throw new Error('the fake probe reads nothing')
      return {
        name,
        target: name,
        projects: ['p'],
        probe: { latest: () => ({ ...probe, reading: { ...reading, availableMib } }) },
      }
    }
    return { ...deps(), remote: [host('vps', vpsAvailableMib), host('laptop', macAvailableMib)] }
  }
  const relayed = (hosts: SlotDeps, extra: { relay?: boolean } = { relay: true }) =>
    touchLeadSlot(hosts, { id: 'a', name: 'p unit', cwd: '/factory/work/1-1', ...extra }, LEAD)
  const rowHosts = async () => {
    const rows = await world.db.sql`SELECT host, slot FROM factory.capacity_slots`
    return rows.map((row: { host: string | null; slot: number | null }) => [row.host, row.slot !== null])
  }

  test('with its host full and another with room, a relayable step is sent off and holds nothing', async () => {
    const answer = value(await relayed(twoHosts(100, 30_000)))
    expect(answer).toMatchObject({ id: 'a', granted: false, relay: true, host: 'mini', remote: null })
    expect(answer.why).toContain('room on')
    expect(await rowHosts()).toEqual([])
  })

  test('with room on its own host it runs there', async () => {
    const answer = value(await relayed(twoHosts(30_000, 30_000)))
    expect(answer.granted).toBe(true)
    expect(answer.relay).toBeUndefined()
  })

  test('with both full it waits in the line of its host, never in the mini’s', async () => {
    await fillMini()
    const answer = value(await relayed(twoHosts(100, 100)))
    expect(answer.granted).toBe(false)
    expect(answer.relay).toBeUndefined()
    expect(await rowHosts()).toContainEqual(['vps', false])
    expect(await miniHolders()).toBe(1)
  })

  test('an install is not sent to a host the mini would refuse it on', async () => {
    const answer = value(
      await touchLeadSlot(
        twoHosts(100, 30_000),
        { id: 'a', name: 'p unit', cwd: '/factory/work/1-1', relay: true, installs: true },
        LEAD,
      ),
    )
    expect(answer.relay).toBeUndefined()
  })

  test('an install is sent off when the project has a warm box, named or by `*`', async () => {
    for (const boxProjects of [['p'], ['*']]) {
      const answer = value(
        await touchLeadSlot(
          { ...twoHosts(100, 30_000), boxProjects },
          { id: 'a', name: 'p unit', cwd: '/factory/work/1-1', relay: true, installs: true },
          LEAD,
        ),
      )
      expect(answer.relay).toBe(true)
    }
  })

  test('a work project is given no warm box by `*`', async () => {
    await world.db
      .sql`UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, work: true })}::text::jsonb`
    const answer = value(
      await touchLeadSlot(
        { ...twoHosts(100, 30_000), boxProjects: ['*'] },
        { id: 'a', name: 'p unit', cwd: '/factory/work/1-1', relay: true, installs: true },
        LEAD,
      ),
    )
    expect(answer.relay).toBeUndefined()
  })

  test('a step benched on the other host is not sent off', async () => {
    await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, disagreed, disagreed_with)
      VALUES (${AT}, 'p unit', '/src/p', 900, 1, 1000, 0, 0, true, 'laptop')`
    expect(value(await relayed(twoHosts(100, 30_000))).relay).toBeUndefined()
  })

  test('a call that cannot be relayed waits as before', async () => {
    const answer = value(await relayed(twoHosts(100, 30_000), {}))
    expect(answer.granted).toBe(false)
    expect(answer.relay).toBeUndefined()
  })

  test('a step the project does not declare remote is not sent off', async () => {
    await world.db
      .sql`UPDATE factory.planning_projects SET project = ${JSON.stringify({ ...PROJECT, steps: { unit: { make: 'test' } } })}::text::jsonb`
    const answer = value(await relayed(twoHosts(100, 30_000)))
    expect(answer.relay).toBeUndefined()
  })

  test('learned to end much sooner elsewhere, it is sent off although its host has room', async () => {
    const run = { name: 'p unit', peakRssMib: 500, cpuSeconds: 5, waitMs: 0, exitCode: 0 }
    for (let i = 0; i < 3; i++) {
      value(await recordLeadStepCost(deps(), { ...run, cwd: '/factory/work/1-1', durationMs: 100_000 }, LEAD))
      value(await recordStepCost(world.deps, { ...run, cwd: '/src/p', durationMs: 20_000, host: 'laptop' }))
    }
    expect(value(await relayed(twoHosts(30_000, 30_000)))).toMatchObject({ relay: true })
  })

  test('a lead gives back its own slot only', async () => {
    value(await ask('a'))
    expect(value(await giveLeadSlotBack(deps(), 'a', OTHER_LEAD))).toBe(false)
    expect(value(await giveSlotBack(deps(), 'a'))).toBe(false)
    expect(value(await giveLeadSlotBack(deps(), 'a', LEAD))).toBe(true)
  })

  const RUN = {
    name: 'p unit',
    peakRssMib: 500,
    cpuSeconds: 5,
    durationMs: 1000,
    waitMs: 0,
    exitCode: 0,
    tree: 'tree-1',
    commandKey: 'key-1',
  }

  test('its cost carries its host whatever the body says, and its green answers no later call', async () => {
    const cwd = '/factory/work/1-1'
    value(await recordLeadStepCost(deps(), { ...RUN, cwd, host: 'mini' }, LEAD))
    const [cost] = await world.db.sql`SELECT host, repo, cwd, tree, lead_container FROM factory.step_costs`
    expect(cost).toMatchObject({ host: 'vps', repo: '/src/p', tree: null, lead_container: true })
    for (const from of [cost.cwd as string, '/src/p', cwd])
      expect(
        value(await greenStep(deps(), { name: 'p unit', cwd: from, tree: 'tree-1', commandKey: 'key-1' })),
      ).toEqual({
        green: null,
        red: null,
      })
    // nor is it proof that the step runs off the mini
    const proofs = await world.deps.uow.run(async ({ capacity }) => ({
      ok: true as const,
      value: await capacity.ledgerEvents('p unit', new Date(AT.getTime() - 3_600_000)),
    }))
    expect(value(proofs)).toEqual([])
  })

  test('refused by a quiet window, it leaves the line of its host', async () => {
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('q', '/src/q', 'file', ${JSON.stringify({ apiVersion: 'factory/v2', name: 'q' })}::text::jsonb)`
    const window = { project: 'q', at: new Date(AT.getTime() + 60_000).toISOString(), minutes: 60, reason: 'campaign' }
    value(await setQuietWindow(world.deps, { window, by: 'owner' }))
    const refused = value(await ask('a'))
    expect(refused).toMatchObject({ granted: false, host: 'mini' })
    expect(refused.why).toContain('quiet window')
    const rows = await world.db.sql`SELECT id FROM factory.capacity_slots`
    expect(rows).toHaveLength(0)
  })

  // the container is not trusted, so what it says about a merge window is not believed
  test("a quiet window holds a lead's step that claims a held merge window", async () => {
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('q', '/src/q', 'file', ${JSON.stringify({ apiVersion: 'factory/v2', name: 'q' })}::text::jsonb)`
    const window = { project: 'q', at: new Date(AT.getTime() + 60_000).toISOString(), minutes: 60, reason: 'campaign' }
    value(await setQuietWindow(world.deps, { window, by: 'owner' }))
    const held = { heldProjects: async () => ok(new Set(['p'])) }
    const request = { id: 'land', name: 'p unit', cwd: '/factory/work/1-1', landing: 'window' as const }
    const refused = value(await touchLeadSlot({ ...deps(), mergeWindows: held }, request, LEAD))
    expect(refused.why).toContain('quiet window')
  })

  test('its quick run is no placement on the mini', async () => {
    value(
      await recordLeadStepCost(deps(), { ...RUN, name: 'p unit quick', cwd: '/factory/work/1-1', quick: true }, LEAD),
    )
    const rows = await world.db.sql`SELECT name FROM factory.step_placements`
    expect(rows).toHaveLength(0)
  })

  test("the slot routes tell a lead's call from any other", async () => {
    const seen: unknown[] = []
    const gone = err(portError('refused', 'no database in this test'))
    const heard = async (_: unknown, lead: unknown) => {
      seen.push(lead)
      return gone
    }
    const capacity = {
      touchSlot: heard,
      greenStep: heard,
    } as unknown as CapacityApi
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      capacity,
      log: () => {},
    })
    const request = (path: string, method: string, body: unknown) =>
      new Request(`http://localhost${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    await app.handle(asRemoteLead(request('/slots/a', 'PUT', { name: 'p unit' }), LEAD))
    await app.handle(
      asRemoteLead(
        request('/slots/green', 'POST', {
          name: 'p unit',
          cwd: '/x',
          tree: 'a'.repeat(40),
          commandKey: 'b'.repeat(64),
        }),
        LEAD,
      ),
    )
    expect(seen).toEqual([LEAD, LEAD])
  })
})
