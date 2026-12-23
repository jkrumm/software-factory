import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { OPERATIONS } from '../../../cli/src/generated/operations.ts'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { getQueueStates, setQuietWindow } from '../../src/app/capacity-queue.ts'
import { watchQuiet } from '../../src/app/capacity-quiet.ts'
import { ok } from '../../src/kernel/result.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

/** A quiet window through the real store and the admission pass. */
const NOW = new Date('2026-12-27T00:50:00Z')
const OWNER = 'owner-token-0123456789'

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

    const app_ = createApp({
      tokens: { owner: OWNER },
      health: { read: () => Promise.reject(new Error('unused')) },
      capacity: {
        setQuietWindow: (input: Parameters<CapacityApi['setQuietWindow']>[0]) => setQuietWindow(world.deps, input),
      } as unknown as CapacityApi,
    })
    const off = await app_.handle(
      new Request('http://localhost/queue/quiet', {
        method: 'PUT',
        headers: { authorization: `Bearer ${OWNER}`, 'content-type': 'application/json' },
        body: JSON.stringify({ off: true }),
      }),
    )
    expect(off.status).toBe(200)
    // `--off` takes no project: the command has no positional
    expect(OPERATIONS.find((op) => op.operationId === 'queue.quiet')?.args).toEqual([])

    const after = value(await admissionPass(world.deps))
    expect(after.admitted.map((a) => a.issue)).toContain(other)
  })
})

describe('a quiet window watched', () => {
  test('opens early on a quiet host and admits its project', async () => {
    const window = { project: 'lab', at: '2026-12-27T01:00:00Z', minutes: 60, reason: null }
    value(await setQuietWindow(world.deps, { window, by: 'owner' }))
    const first = await world.queued({ repo: 'lab' })
    world.host.loadValue = ok(3)
    const quiet = { uow: world.leadsUow, clock: world.clock, host: world.host }
    const look = async (at: string) => {
      world.clock.set(new Date(at))
      value(await watchQuiet(quiet))
      return value(await getQueueStates(world.deps)).quiet
    }

    await look('2026-12-27T00:50:00Z')
    const opened = await look('2026-12-27T00:52:00Z')
    expect(opened?.openedAt).toEqual(new Date('2026-12-27T00:52:00Z'))
    expect(opened?.endsAt).toEqual(new Date('2026-12-27T01:52:00Z'))
    world.accounts.rows = [account('a')]
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([first])
  })
})
