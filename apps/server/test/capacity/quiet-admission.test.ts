import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { setQuietWindow } from '../../src/app/capacity-queue.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

/** A quiet window through the real store and the admission pass. */
const NOW = new Date('2026-12-27T00:50:00Z')

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  for (const name of ['lab', 'app'])
    world.source.add(name, {
      project: { state: 'text' as const, sha: `sha-${name}`, value: { apiVersion: 'factory/v2', name, leads: 3 } },
    })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a')]
})

describe('a quiet window', () => {
  test('lets nothing start before it, then one lead of its project, and everything after it', async () => {
    const window = { project: 'lab', at: '2026-12-27T01:00:00Z', minutes: 60, reason: 'campaign' }
    const states = value(await setQuietWindow(world.deps, { window, by: 'owner' }))
    expect(states.quiet?.endsAt).toEqual(new Date('2026-12-27T02:00:00Z'))

    const other = await world.queued({ repo: 'app' })
    const first = await world.queued({ repo: 'lab' })
    const second = await world.queued({ repo: 'lab' })

    const before = value(await admissionPass(world.deps))
    expect(before.admitted).toEqual([])

    world.clock.set(new Date('2026-12-27T01:01:00Z'))
    world.accounts.rows = [account('a')]
    const during = value(await admissionPass(world.deps))
    expect(during.admitted.map((a) => a.issue)).toEqual([first])
    expect(during.queue.find((entry) => entry.issue === other)?.reason?.message).toStartWith('quiet window of lab')
    expect(during.queue.find((entry) => entry.issue === second)?.reason?.kind).toBe('drain')

    value(await setQuietWindow(world.deps, { window: null, by: 'owner' }))
    const after = value(await admissionPass(world.deps))
    expect(after.admitted.map((a) => a.issue)).toContain(other)
  })
})
