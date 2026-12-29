import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { QueueStatesView, queueSwitchWords, dayWords } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { getQueueStates, setProjectPrio, setQueueState } from '../../src/app/capacity-queue.ts'
import { queueNext } from '../../src/app/queue-next.ts'
import { clearPlaces, setLending, setPlaces } from '../../src/app/queue-places.ts'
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
    queueNext: queueNext(world.deps),
    queuePlaces: {
      set: (request) => setPlaces(world.deps, request),
      clear: (request) => clearPlaces(world.deps, request),
      lend: (request) => setLending(world.deps, request),
    },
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
  return {
    status: response.status,
    body: (await response.json()) as { error?: string; notice?: string | null } & Record<string, unknown>,
  }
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
      until: null,
      lapsed: false,
      paused: false,
    } as const
    expect((await states()).switches).toEqual({ queue: null, projects: { app: set } })

    world.clock.set(new Date('2026-11-25T09:00:00Z'))
    value(await setProjectPrio(world.deps, { project: 'app', prio: 5 }))
    expect((await states()).switches.projects.app).toEqual(set)

    const issue = await world.queued({ repo: 'app' })
    const pass = value(await admissionPass(world.deps))
    expect(pass.queue.find((entry) => entry.issue === issue)?.reason?.message).toStartWith(
      `app is draining since ${dayWords('2026-11-22')}, set by the orchestrator: rewritten by hand;`,
    )
    expect((await readProjectQueues(world.db.sql, world.clock.now()))('app')).toEqual({
      state: 'drain',
      prio: 5,
      whole: false,
      setAt: set.setAt,
      setBy: 'orchestrator',
      reason: 'rewritten by hand',
      until: null,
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
    expect((await readProjectQueues(world.db.sql, world.clock.now()))('app')).toMatchObject({
      state: 'drain',
      whole: true,
      setBy: 'owner',
    })

    expect((await call('PUT', OWNER, { state: 'drain', reason: 'x'.repeat(501) })).status).toBe(422)
    await call('PUT', OWNER, { state: 'run' })
    expect((await readProjectQueues(world.db.sql, world.clock.now()))('app')).toEqual({
      state: 'run',
      prio: 5,
      whole: false,
      setAt: null,
      setBy: null,
      reason: null,
      until: null,
    })
  })
})

describe('/v1/queue/next', () => {
  const next = async (method: 'GET' | 'POST' | 'DELETE', path = '', body?: unknown) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/queue/next${path}`, {
        method,
        headers: { authorization: `Bearer ${OWNER}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }

  test('puts an Issue first with its why, lists it and takes it back', async () => {
    const issue = await world.queued({ repo: 'app' })
    const added = await next('POST', '', { issue, why: 'the merge line waits' })
    expect(added.status).toBe(200)
    expect(added.body).toMatchObject({
      stored: true,
      entry: { issue, by: 'owner', why: 'the merge line waits', auto: false },
    })
    expect((await next('GET')).body.entries).toMatchObject([{ issue }])
    expect((await next('DELETE', `/${issue}`)).body).toMatchObject({ stored: true, entry: null })
    expect((await next('GET')).body.entries).toEqual([])
  })

  test('an Issue that is not there is 404, a why is required', async () => {
    expect((await next('POST', '', { issue: 'issue_999', why: 'x' })).status).toBe(404)
    expect((await next('POST', '', { issue: 'issue_999' })).status).toBe(422)
  })
})

describe('the end of a drain', () => {
  const put = (body: Record<string, unknown>) => call('PUT', OWNER, { state: 'drain', project: 'app', ...body })
  const admitted = async () => {
    const issue = await world.queued({ repo: 'app' })
    const pass = value(await admissionPass(world.deps))
    return { issue, entry: pass.queue.find((e) => e.issue === issue), pass }
  }

  test('an until in the future holds the Issue, and queue get says setter, date, reason and end', async () => {
    const until = '2026-12-20T00:00:00Z'
    const response = await put({ reason: 'the host moves', until })
    expect(response.status).toBe(200)
    expect(response.body.notice).toBeNull()
    const set = (await states()).switches.projects.app
    expect(set).toMatchObject({
      state: 'drain',
      setBy: 'owner',
      reason: 'the host moves',
      until: '2026-12-20T00:00:00.000Z',
      lapsed: false,
    })
    expect(queueSwitchWords(set as never)).toBe(
      `since ${dayWords('2026-11-22')}, set by the owner, until ${dayWords('2026-12-20')}: the host moves`,
    )
    const { entry } = await admitted()
    expect(entry?.reason?.message).toStartWith(
      `app is draining since ${dayWords('2026-11-22')}, set by the owner, until ${dayWords('2026-12-20')}: the host moves;`,
    )
    expect((await readProjectQueues(world.db.sql, NOW))('app')).toMatchObject({
      state: 'drain',
      until: '2026-12-20T00:00:00.000Z',
    })
  })

  test('an until that has passed holds nothing, writes nothing, and is still said as passed', async () => {
    await put({ reason: 'the host moves', until: '2026-12-20T00:00:00Z' })
    const issue = await world.queued({ repo: 'app' })
    world.clock.set(new Date('2026-12-21T09:00:00Z'))
    const view = await states()
    expect(view.projects.app ?? 'run').toBe('run')
    expect(view.switches.projects.app).toMatchObject({
      state: 'run',
      lapsed: true,
      until: '2026-12-20T00:00:00.000Z',
      reason: 'the host moves',
    })
    expect(queueSwitchWords(view.switches.projects.app as never)).toBe(
      `since ${dayWords('2026-11-22')}, set by the owner, until ${dayWords('2026-12-20')} (passed): the host moves`,
    )
    const pass = value(await admissionPass(world.deps))
    expect(pass.queue.find((e) => e.issue === issue)?.reason?.kind ?? null).not.toBe('drain')
    expect((await readProjectQueues(world.db.sql, world.clock.now()))('app')).toMatchObject({
      state: 'run',
      setAt: null,
    })
    const [row] = await world.db.sql`SELECT state FROM factory.capacity_queue_states WHERE project = 'app'`
    expect(row.state).toBe('drain')
  })

  test('a drain with no until holds at any age', async () => {
    await put({ reason: 'for ever' })
    world.clock.set(new Date('2028-01-01T00:00:00Z'))
    expect((await states()).projects.app).toBe('drain')
  })

  test('an until in the past, past a year, not a time, or on run is refused naming until, and nothing is stored', async () => {
    for (const until of ['2026-11-21T00:00:00Z', '2027-12-01T00:00:00Z', 'next week']) {
      const refused = await put({ until })
      expect(refused.status).toBe(422)
      expect(refused.body.error).toContain('until')
    }
    const onRun = await call('PUT', OWNER, { state: 'run', project: 'app', until: '2026-12-20T00:00:00Z' })
    expect(onRun.status).toBe(422)
    expect(onRun.body.error).toContain('until')
    expect((await states()).switches.projects).toEqual({})
  })

  test('neither a reason nor an until is accepted with one notice line; a reason alone or an until alone has none', async () => {
    const bare = await put({})
    expect(bare.status).toBe(200)
    expect(bare.body.notice).toContain('no reason and no end')
    expect(bare.body.notice).toContain('--why')
    expect(bare.body.notice).toContain('--until')
    expect((await put({ reason: 'x' })).body.notice).toBeNull()
    expect((await put({ until: '2026-12-20T00:00:00Z' })).body.notice).toBeNull()
  })
})

describe('places and lending over HTTP', () => {
  const send = async (method: 'PUT' | 'DELETE', path: string, body?: unknown, token = OWNER) => {
    const response = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
  const until = new Date(NOW.getTime() + 3_600_000).toISOString()

  test('sets, clears and refuses an override without an end', async () => {
    const bare = await send('PUT', '/v1/queue/places/app', { places: 3 })
    expect(bare.status).toBe(422)
    expect(bare.body.error).toContain('factory queue places 3 --project app --until ')
    const set = await send('PUT', '/v1/queue/places/app', { places: 3, until }, ORCHESTRATOR)
    expect(set.status).toBe(200)
    expect(set.body.override).toMatchObject({ places: 3, until, by: 'orchestrator' })
    const cleared = await send('DELETE', '/v1/queue/places/app')
    expect(cleared.body).toMatchObject({ override: null, stored: true })
  })

  test('turns lending on and off, with who and why', async () => {
    const on = await send('PUT', '/v1/queue/lend', { on: true, project: 'app', why: 'idle nights' })
    expect(on.body).toMatchObject({ on: true, project: 'app', by: 'owner', why: 'idle nights' })
    expect((await send('PUT', '/v1/queue/lend', { on: false })).body).toMatchObject({ on: false, project: null })
  })
})
