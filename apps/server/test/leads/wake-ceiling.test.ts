import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  admissionPass,
  type CapacityDeps,
  claimStalled,
  type LeadHostAnswer,
  releaseClaim,
  resumeClaim,
} from '../../src/app/capacity-admit.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import type { HostLeads } from '../../src/kernel/step-hosts.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const GIB = 1024 ** 3

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
  world.source.add('app', {
    project: { state: 'text', sha: 'sha-app', value: { apiVersion: 'factory/v2', name: 'app', leads: 4, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  // a host takes a new lead only on a green check of the kit and image its reading names
  value(
    await world.deps.uow.run(async ({ capacity }) => ({
      ok: true as const,
      value: await capacity.recordLeadCheck({
        host: 'vps',
        kit: 'kit',
        image: 'image',
        ok: true,
        failed: null,
        probes: [],
        checkedAt: world.clock.now(),
      }),
    })),
  )
})

/** The world with one lead host of `atMost` leads, its reading taken at the clock's time. */
const withHost = (atMost: number): CapacityDeps => {
  const leads: HostLeads = { atMost, projects: ['app'], accounts: ['me'], seats: null, silenceMinutes: 20 }
  return {
    ...world.deps,
    leadHostCeiling: () => atMost,
    leadHosts: async (): Promise<LeadHostAnswer[]> => [
      {
        name: 'vps',
        leads,
        linkUp: true,
        answer: {
          reading: {
            at: world.clock.now(),
            leadKit: 'kit',
            leadImage: 'image',
            cores: 8,
            load1: 1,
            ramMib: 32 * 1024,
            availableMib: 20 * 1024,
            diskSizeBytes: 200 * GIB,
            diskUsedBytes: 50 * GIB,
            memoryPressure: 0,
            ioPressure: 0,
          },
        },
      },
    ],
  }
}
const admit = async (deps: CapacityDeps) => value(await admissionPass(deps)).admitted

/** A lead admitted on the host that went to sleep, its place taken by a newer one, and was then woken. */
async function sleeperAndItsReplacement() {
  const sleeper = await world.queued({ repo: 'app' })
  expect(await admit(withHost(1))).toMatchObject([{ issue: sleeper, host: 'vps' }])
  value(await releaseClaim(world.deps, sleeper))
  await world.db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id = ${sleeper}`
  const newer = await world.queued({ repo: 'app' })
  expect(await admit(withHost(1))).toMatchObject([{ issue: newer, host: 'vps' }])
  await world.db.sql`UPDATE factory.issues SET state = 'working', wait_reason = NULL WHERE id = ${sleeper}`
  return { sleeper, newer }
}

describe("a woken lead and its host's lead ceiling", () => {
  test('it is refused with a retry while the host is full, and takes its claim once a place frees', async () => {
    const { sleeper, newer } = await sleeperAndItsReplacement()
    const refused = await resumeClaim(withHost(1), sleeper)
    expect(refused).toMatchObject({ ok: false, error: { kind: 'refused', retryAfterMs: expect.any(Number) } })
    expect(!refused.ok && refused.error.detail).toContain('vps: it runs 1 of 1 leads')
    // a full host explains the missing claim: the steward is told of no stall
    expect(value(await claimStalled(withHost(1), [sleeper]))).toEqual([])

    value(await releaseClaim(world.deps, newer))
    await world.db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id = ${newer}`
    expect(value(await resumeClaim(withHost(1), sleeper))).toEqual({ result: 'taken' })
  })

  test('atMost 0 lets a sleeping lead finish', async () => {
    const { sleeper } = await sleeperAndItsReplacement()
    expect(value(await resumeClaim(withHost(0), sleeper))).toEqual({ result: 'taken' })
  })
})
