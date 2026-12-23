import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass, queueView, resumeClaim } from '../../src/app/capacity-admit.ts'
import { placesPass } from '../../src/app/capacity-places.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import { PLACES_EVERY_MS, placesStep, pushStart, slowPush } from '../../src/domains/capacity/places.ts'
import { ok } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

describe('one hour of the places count', () => {
  const figures = { merges: 5, waitMinutes: 3, holdMinutes: 4, leads: 8, wanted: true }

  test('waits under one hold add a place only when an Issue wants one; over two holds take one off', () => {
    expect(placesStep(3, figures)?.count).toBe(4)
    expect(placesStep(3, { ...figures, wanted: false })).toBeNull()
    expect(placesStep(3, { ...figures, waitMinutes: 6 })).toBeNull()
    expect(placesStep(3, { ...figures, waitMinutes: 9 })?.count).toBe(2)
    expect(placesStep(2, { ...figures, waitMinutes: 9 })).toBeNull()
  })

  test('too few merges never take one off', () => {
    const few = { ...figures, merges: 4, waitMinutes: 90 }
    expect(placesStep(3, few)?.count).toBe(4)
    expect(placesStep(3, { ...few, wanted: false })).toBeNull()
  })

  test("the count never passes the file's leads", () => {
    expect(placesStep(8, figures)).toBeNull()
    expect(placesStep(6, { ...figures, leads: 4 })?.count).toBe(4)
    expect(placesStep(2, { ...figures, leads: 1 })).toBeNull()
  })
})

describe('a push project and its slow windows', () => {
  const figures = (merges: number, holdMinutes: number | null) => ({ merges, holdMinutes, waitMinutes: 1 })

  test('slow from five merges in the week and a 24-hour mean hold of 5 minutes', () => {
    expect(slowPush(figures(5, 9), figures(5, 9))).toBe(true)
    expect(slowPush(figures(4, 9), figures(4, 9))).toBe(false)
    expect(slowPush(figures(5, 4.9), figures(9, 9))).toBe(false)
    expect(slowPush(figures(0, null))).toBe(false)
  })

  test('starts at the running leads, within 2 and leads', () => {
    expect(pushStart(6, 8, figures(5, 9)).count).toBe(6)
    expect(pushStart(0, 8, figures(5, 9)).count).toBe(2)
    expect(pushStart(9, 4, figures(5, 9)).count).toBe(4)
  })
})

describe('the places of a pull-request project', () => {
  let world: World

  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })

  const project = (name: string, via: 'pr' | 'push', leads = 3) => ({
    project: {
      state: 'text' as const,
      sha: `sha-${name}`,
      value: { apiVersion: 'factory/v2', name, leads, ship: [{ via }] },
    },
  })

  beforeEach(async () => {
    await world.reset()
    world.accounts.rows = [account('a'), account('b'), account('c'), account('d')]
    world.source.add('app', project('app', 'pr'))
    world.source.add('direct', project('direct', 'push'))
    value(await syncProjects(world.deps, { fetch: false }))
  })

  /** Admits what the queue lets in, one pace window apart. */
  const admit = async (passes = 4) => {
    const admitted: string[] = []
    for (let i = 0; i < passes; i++) {
      admitted.push(...value(await admissionPass(world.deps)).admitted.map((a) => a.issue))
      world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
    }
    return admitted
  }
  const hourly = async () => value(await placesPass(world.deps))
  const nextHour = () => world.clock.advance(PLACES_EVERY_MS)
  const count = async (name: string) => {
    const [row] = await world.db.sql`SELECT places FROM factory.repo_places WHERE project = ${name}`
    return row ? Number(row.places) : null
  }
  const merges = async (waitMinutes: number, holdMinutes: number, name = 'app') => {
    for (let i = 0; i < 5; i++) {
      const asked = new Date(world.clock.now().getTime() - (i + 1) * 3_600_000)
      const acquired = new Date(asked.getTime() + waitMinutes * 60_000)
      await world.db.sql`
        INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
        VALUES (${name}, ${asked}, ${acquired}, ${new Date(acquired.getTime() + holdMinutes * 60_000)}, 0)`
    }
  }

  test('starts at 2, names the count in the refusal, takes a fix beyond it; a push project with no slow window has none', async () => {
    const app = [
      await world.queued({ repo: 'app' }),
      await world.queued({ repo: 'app' }),
      await world.queued({ repo: 'app' }),
    ]
    const direct = [
      await world.queued({ repo: 'direct' }),
      await world.queued({ repo: 'direct' }),
      await world.queued({ repo: 'direct' }),
    ]
    const admitted = await admit(6)
    expect(admitted.toSorted()).toEqual([...app.slice(0, 2), ...direct].toSorted())
    const held = value(await queueView(world.deps)).queue.find((e) => e.issue === app[2])
    expect(held?.wantsPlace).toBe(true)
    expect(held?.reason?.message).toContain('2 is its places count')

    const fix = await world.queued({ repo: 'app', kind: 'incident' })
    expect(await admit(1)).toEqual([fix])

    await hourly()
    expect(await count('app')).toBe(2)
    expect(await count('direct')).toBeNull()
  })

  test('five merges under one hold with a claim refusal add a place after an hour, up to leads', async () => {
    for (let i = 0; i < 5; i++) await world.queued({ repo: 'app' })
    expect(await admit()).toHaveLength(2)
    await hourly()
    await merges(1, 4)
    await admit(1)
    world.clock.advance(PLACES_EVERY_MS - LEAD_PACE_WINDOW_MS - 1_000 - 60_000)
    expect(await hourly()).toEqual([])
    world.clock.advance(60_000)
    expect((await hourly())[0]).toContain('one more, 2 to 3')
    expect(await admit()).toHaveLength(1)
    nextHour()
    await hourly()
    expect(await count('app')).toBe(3)
  })

  test('a slow push project starts at its running leads, steps down hourly and is freed once fast', async () => {
    world.source.add('direct', project('direct', 'push', 5))
    value(await syncProjects(world.deps, { fetch: false }))
    for (let i = 0; i < 3; i++) await world.queued({ repo: 'direct' })
    expect(await admit()).toHaveLength(3)
    await merges(1, 1, 'direct')
    await hourly()
    expect(await count('direct')).toBeNull()

    await world.db.sql`DELETE FROM factory.merge_windows`
    await merges(20, 9, 'direct')
    expect((await hourly()).join()).toContain('direct places starts at 3 (3 lead(s) running)')
    const held = await world.queued({ repo: 'direct' })
    expect(await admit(1)).toEqual([])
    const view = value(await queueView(world.deps)).queue.find((e) => e.issue === held)
    expect(view?.reason?.message).toContain('3 is its places count')

    nextHour()
    expect((await hourly()).join()).toContain('one less, 3 to 2')

    await world.db.sql`DELETE FROM factory.merge_windows`
    await merges(1, 4, 'direct')
    nextHour()
    expect((await hourly()).join()).toContain('direct places dropped')
    expect(await count('direct')).toBeNull()
    expect(await admit(1)).toEqual([held])
  })

  test('a full host does not hide that the count keeps an Issue out', async () => {
    for (let i = 0; i < 3; i++) await world.queued({ repo: 'app' })
    expect(await admit()).toHaveLength(2)
    await hourly()
    await merges(1, 4)
    await world.db.sql`UPDATE factory.slot_aim SET lead_target = 2 WHERE id = 1`
    world.host.memoryValue = ok({ swapoutMbPer300s: 0, swapUsedPct: 92 })
    expect(await admit(1)).toEqual([])
    nextHour()
    expect((await hourly())[0]).toContain('one more, 2 to 3')

    // an hour without a look that found such an Issue adds nothing
    nextHour()
    await hourly()
    expect(await count('app')).toBe(3)
  })

  test('merges waiting over two holds take one off, and a resumed lead then waits for the count', async () => {
    const first = await world.queued({ repo: 'app' })
    await world.queued({ repo: 'app' })
    await world.queued({ repo: 'app' })
    await admit()
    await hourly()
    await merges(1, 4)
    await admit(1)
    nextHour()
    await hourly()
    expect(await admit()).toHaveLength(1)
    await world.db.sql`DELETE FROM factory.merge_windows`
    await merges(9, 4)
    nextHour()
    expect((await hourly())[0]).toContain('one less, 3 to 2')

    await world.db.sql`DELETE FROM factory.capacity_claims WHERE issue_id = ${first}`
    const resumed = await resumeClaim(world.deps, first)
    expect(resumed.ok ? null : resumed.error.detail).toContain('2 is its places count')
  })
})
