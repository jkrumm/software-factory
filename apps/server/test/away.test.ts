import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { AwayView } from '@software-factory/contract'
import { createApp } from '../src/api/app.ts'
import type { CapacityApi } from '../src/api/capacity.ts'
import { endAway, getAway, setAway } from '../src/app/away.ts'
import { startWorld, type World } from './planning/support.ts'

/** The away record through the real routes, the real store and the test clock: its state is derived, its history appended. */
const OWNER = 'owner-token-0123456789'
const ORCHESTRATOR = 'orchestrator-token-0123456789'
const AGENT = 'agent-token-0123456789ab'
const READ = 'read-token-0123456789abcd'
const TODAY = new Date('2026-12-09T09:00:00Z')
const DAY_MS = 86_400_000

let world: World
let app: ReturnType<typeof createApp>

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const awayDeps = () => ({ ...world.deps, spend: async () => null })

beforeEach(async () => {
  await world.reset()
  world.clock.set(TODAY)
  const capacity = {
    away: (input: Parameters<CapacityApi['away']>[0]) => getAway(awayDeps(), input),
    setAway: (input: Parameters<CapacityApi['setAway']>[0]) => setAway(awayDeps(), input),
    endAway: (input: Parameters<CapacityApi['endAway']>[0]) => endAway(awayDeps(), input),
  } as unknown as CapacityApi
  app = createApp({
    tokens: { owner: OWNER, orchestrator: ORCHESTRATOR, agent: AGENT, read: READ },
    health: { read: () => Promise.reject(new Error('unused')) },
    capacity,
  })
})

const call = async (method: 'GET' | 'PUT' | 'POST', path: string, token: string, body?: unknown) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}
const set = (body: Record<string, unknown>, token = OWNER) => call('PUT', '/v1/away', token, body)
const get = async (query = '') => AwayView.parse((await call('GET', `/v1/away${query}`, OWNER)).body)
const tomorrow = () => new Date(TODAY.getTime() + DAY_MS)
const iso = (at: Date) => at.toISOString()

describe('the away record', () => {
  test('nothing is set before the first set', async () => {
    expect(await get()).toEqual({ state: null, record: null })
  })

  test('a record from tomorrow reads scheduled today, active tomorrow, ended after until and after end', async () => {
    const until = new Date(TODAY.getTime() + 10 * DAY_MS)
    const put = await set({ from: iso(tomorrow()), until: iso(until), reason: '  holiday\n trip ' })
    expect(put.status).toBe(200)
    expect((await get()).state).toBe('scheduled')

    world.clock.set(tomorrow())
    const active = await get()
    expect(active.state).toBe('active')
    expect(active.record).toMatchObject({
      from: iso(tomorrow()),
      until: iso(until),
      reach: 'letter',
      workRepos: 'park',
      freeze: ['software-factory'],
      creditCapUsd: null,
      creditBaselineUsd: null,
      signed: [],
      setBy: 'owner',
      setAt: iso(TODAY),
      reason: 'holiday trip',
      endedAt: null,
    })

    world.clock.set(new Date(until.getTime() - 1))
    expect((await get()).state).toBe('active')
    world.clock.set(until)
    expect((await get()).state).toBe('ended')
  })

  test('end marks the record ended at once and the log keeps it', async () => {
    await set({ until: iso(new Date(TODAY.getTime() + 5 * DAY_MS)) })
    expect((await get()).state).toBe('active')

    world.clock.advance(3_600_000)
    const ended = await call('POST', '/v1/away/end', ORCHESTRATOR)
    expect(ended.status).toBe(200)
    const view = await get('?log=true')
    expect(view.state).toBe('ended')
    expect(view.record).toMatchObject({ endedAt: iso(world.clock.now()), endedBy: 'orchestrator' })
    expect(view.log?.map((line) => [line.kind, line.by])).toEqual([
      ['end', 'orchestrator'],
      ['set', 'owner'],
    ])
    expect(view.log?.[1]?.record.endedAt).toBeNull()

    expect((await call('POST', '/v1/away/end', OWNER)).status).toBe(422)
  })

  test('a record that has not begun ends too', async () => {
    await set({ from: iso(tomorrow()), until: iso(new Date(TODAY.getTime() + 3 * DAY_MS)) })
    expect((await call('POST', '/v1/away/end', OWNER)).status).toBe(200)
    expect((await get()).state).toBe('ended')
  })

  test('two sets in a row replace the record and log both', async () => {
    await set({ until: iso(new Date(TODAY.getTime() + 5 * DAY_MS)), reach: 'none' })
    world.clock.advance(60_000)
    await set(
      { until: iso(new Date(TODAY.getTime() + 8 * DAY_MS)), workRepos: 'run', freeze: ['a', 'b', 'a'] },
      ORCHESTRATOR,
    )
    const view = await get('?log=true')
    expect(view.record).toMatchObject({ reach: 'letter', workRepos: 'run', freeze: ['a', 'b'], setBy: 'orchestrator' })
    expect(view.log).toHaveLength(2)
    expect(view.log?.map((line) => line.record.reach)).toEqual(['letter', 'none'])
    expect((await get()).log).toBeUndefined()
  })

  test('signed commands are kept normalized and once each', async () => {
    await set({
      until: iso(new Date(TODAY.getTime() + 5 * DAY_MS)),
      sign: ['make  deploy ;', 'make deploy', ' make release '],
    })
    expect((await get()).record?.signed).toEqual(['make deploy', 'make release'])
  })

  test("the owner's own dates are settable today: 11 February to 1 March 2027", async () => {
    const put = await set({ from: '2027-02-11T00:00:00Z', until: '2027-03-01T00:00:00Z' })
    expect(put.status).toBe(200)
    expect((await get()).state).toBe('scheduled')
  })
})

describe('what a set refuses, with the command that works', () => {
  const refused = async (body: Record<string, unknown>) => {
    const res = await set(body)
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('invalid_away')
    expect(await get()).toEqual({ state: null, record: null })
    return String(res.body.error)
  }

  test('an until in the past', async () => {
    expect(await refused({ until: '2026-12-01T00:00:00Z' })).toContain(
      `factory away set --until ${iso(new Date(TODAY.getTime() + 7 * DAY_MS))}`,
    )
  })

  test('a from after until', async () => {
    const from = new Date(TODAY.getTime() + 20 * DAY_MS)
    expect(await refused({ from: iso(from), until: iso(new Date(TODAY.getTime() + 10 * DAY_MS)) })).toContain(
      `factory away set --from ${iso(from)} --until ${iso(new Date(from.getTime() + 7 * DAY_MS))}`,
    )
  })

  test('a span over 60 days', async () => {
    expect(await refused({ until: iso(new Date(TODAY.getTime() + 61 * DAY_MS)) })).toContain('at most 60 days')
  })

  test('an until that is no time, and a zone that is no IANA name', async () => {
    expect(await refused({ until: 'soon' })).toContain('until must be an ISO time')
    expect(await refused({ until: iso(tomorrow()), letterTz: 'Mars/Olympus' })).toContain('no IANA time zone')
  })

  test('a valid zone is kept; none is the host zone', async () => {
    await set({ until: iso(tomorrow()), letterTz: 'Europe/Berlin' })
    expect((await get()).record?.letterTz).toBe('Europe/Berlin')
    await set({ until: iso(tomorrow()) })
    expect((await get()).record?.letterTz).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
  })

  test('an end with no record', async () => {
    expect((await call('POST', '/v1/away/end', OWNER)).status).toBe(422)
  })
})

describe('who may call it', () => {
  test("a lead's set and end are 403; its read, and the read token's, are 200", async () => {
    const body = { until: iso(tomorrow()) }
    expect((await set(body, AGENT)).status).toBe(403)
    expect((await call('POST', '/v1/away/end', AGENT)).status).toBe(403)
    expect((await call('PUT', '/v1/away', READ, body)).status).toBe(403)
    expect((await call('GET', '/v1/away', AGENT)).status).toBe(200)
    expect((await call('GET', '/v1/away', READ)).status).toBe(200)
    expect(await get()).toEqual({ state: null, record: null })
  })
})
