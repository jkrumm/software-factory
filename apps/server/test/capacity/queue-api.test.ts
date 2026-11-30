import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { QueueStatesView } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { getQueueStates, setProjectPrio, setQueueState } from '../../src/app/capacity-queue.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { readProjectQueues } from '../../src/read/project-queue.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

/** The switch's memory: who set it, when and why, through the real route, the real store and the admission pass. */
const OWNER = 'owner-token-0123456789'
const ORCHESTRATOR = 'orchestrator-token-0123456789'
const NOW = new Date('2026-11-22T09:00:00Z')

let world: World
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(NOW)
  world.source.add('app', {
    project: { state: 'text' as const, sha: 'sha-app', value: { apiVersion: 'factory/v2', name: 'app', leads: 1 } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a')]
  const capacity = {
    queueStates: () => getQueueStates(world.deps),
    setQueueState: (input: Parameters<CapacityApi['setQueueState']>[0]) => setQueueState(world.deps, input),
  } as unknown as CapacityApi
  app = createApp({
    tokens: { owner: OWNER, orchestrator: ORCHESTRATOR },
    health: { read: () => Promise.reject(new Error('unused')) },
    capacity,
  })
})

const call = async (method: 'GET' | 'PUT', token: string, body?: unknown) => {
  const response = await app.handle(
    new Request('http://localhost/queue', {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  )
  return { status: response.status, body: await response.json() }
}
const states = async () => QueueStatesView.parse((await call('GET', OWNER)).body)

describe('PUT /queue', () => {
  test('keeps the caller, the time and the reason, and GET says them; a priority leaves them alone', async () => {
    const put = await call('PUT', ORCHESTRATOR, { project: 'app', state: 'drain', reason: '  rewritten\n by hand ' })
    expect(put.status).toBe(200)
    const set = {
      state: 'drain',
      setAt: NOW.toISOString(),
      setBy: 'orchestrator',
      reason: 'rewritten by hand',
    } as const
    expect((await states()).switches).toEqual({ queue: null, projects: { app: set } })

    world.clock.set(new Date('2026-11-25T09:00:00Z'))
    value(await setProjectPrio(world.deps, { project: 'app', prio: 5 }))
    expect((await states()).switches.projects.app).toEqual(set)

    const issue = await world.queued({ repo: 'app' })
    const pass = value(await admissionPass(world.deps))
    expect(pass.queue.find((entry) => entry.issue === issue)?.reason?.message).toStartWith(
      'app is draining since 2026-11-22, set by the orchestrator: rewritten by hand;',
    )
    expect((await readProjectQueues(world.db.sql))('app')).toEqual({
      state: 'drain',
      prio: 5,
      whole: false,
      setAt: set.setAt,
      setBy: 'orchestrator',
      reason: 'rewritten by hand',
    })
  })

  test('a state that is neither run nor drain is refused and nothing is stored', async () => {
    expect((await call('PUT', OWNER, { state: 'pace' })).status).toBe(422)
    expect((await states()).switches.queue).toBeNull()
  })

  test('no reason, or a blank one, is stored as none; a priority alone is no switch; over 500 characters is refused', async () => {
    value(await setProjectPrio(world.deps, { project: 'app', prio: 5 }))
    expect((await states()).switches).toEqual({ queue: null, projects: {} })

    await call('PUT', OWNER, { state: 'drain', reason: '   ' })
    expect((await states()).switches.queue).toMatchObject({ state: 'drain', setBy: 'owner', reason: null })
    // the whole queue's switch applies to a project that has none of its own
    expect((await readProjectQueues(world.db.sql))('app')).toMatchObject({
      state: 'drain',
      whole: true,
      setBy: 'owner',
    })

    expect((await call('PUT', OWNER, { state: 'drain', reason: 'x'.repeat(501) })).status).toBe(422)
    await call('PUT', OWNER, { state: 'run' })
    expect((await readProjectQueues(world.db.sql))('app')).toEqual({
      state: 'run',
      prio: 5,
      whole: false,
      setAt: null,
      setBy: null,
      reason: null,
    })
  })
})
