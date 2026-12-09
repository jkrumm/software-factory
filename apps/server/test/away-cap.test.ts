import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { AwayView } from '@software-factory/contract'
import { createApp } from '../src/api/app.ts'
import type { CapacityApi } from '../src/api/capacity.ts'
import { awayCappedAgw } from '../src/app/away-cap.ts'
import { endAway, getAway, setAway } from '../src/app/away.ts'
import { nextSevenAm } from '../src/domains/capacity/away.ts'
import type { AgwPort } from '../src/kernel/agw.ts'
import { key } from '../src/kernel/keys.ts'
import { ok } from '../src/kernel/result.ts'
import { startWorld, type World } from './planning/support.ts'

/** The away credit cap through the real routes and store, the guard in front of a counting agw port, and the test clock. */
const OWNER = 'owner-token-0123456789'
const TODAY = new Date('2026-12-09T09:00:00Z')
const DAY_MS = 86_400_000

let world: World
let app: ReturnType<typeof createApp>
/** the metered key's rolling 30-day spend the snapshot holds; null: stale or missing */
let spend: number | null
let started: number
let agw: AgwPort

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(TODAY)
  spend = 100
  started = 0
  const deps = () => ({ ...world.deps, spend: async () => spend })
  const capacity = {
    away: (input: Parameters<CapacityApi['away']>[0]) => getAway(deps(), input),
    setAway: (input: Parameters<CapacityApi['setAway']>[0]) => setAway(deps(), input),
    endAway: (input: Parameters<CapacityApi['endAway']>[0]) => endAway(deps(), input),
  } as unknown as CapacityApi
  app = createApp({
    tokens: {
      owner: OWNER,
      orchestrator: 'orchestrator-token-0123456789',
      agent: 'agent-token-0123456789ab',
      read: 'read-token-0123456789abcd',
    },
    health: { read: () => Promise.reject(new Error('unused')) },
    capacity,
  })
  const inner: AgwPort = {
    run: async () => {
      started += 1
      return ok({} as never)
    },
  }
  agw = awayCappedAgw(inner, {
    away: () => world.deps.uow.run(async ({ capacity: store }) => ok(await store.away())),
    spend: async () => spend,
    now: () => world.clock.now(),
  })
})

const call = async (method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) => {
  const response = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${OWNER}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}
const set = (body: Record<string, unknown>) => call('PUT', '/v1/away', body)
const get = async () => AwayView.parse((await call('GET', '/v1/away')).body)
const window = (cap: number | null) => ({
  until: new Date(TODAY.getTime() + 10 * DAY_MS).toISOString(),
  ...(cap === null ? {} : { creditCapUsd: cap }),
})
const ask = () => agw.run('steward', {} as never, key('test', 'cap'))

describe('the away credit cap', () => {
  test('no record, no cap: a call runs as it does today', async () => {
    expect((await ask()).ok).toBe(true)
    spend = null
    expect((await ask()).ok).toBe(true)
    expect(started).toBe(2)
  })

  test('a set with a cap stores the spend of that moment as its baseline and get prints spend against cap', async () => {
    expect((await set(window(50))).status).toBe(200)
    const view = await get()
    expect(view.record).toMatchObject({ creditCapUsd: 50, creditBaselineUsd: 100 })
    expect(view.credit).toEqual({ capUsd: 50, baselineUsd: 100, spentUsd: 0, held: false })
    spend = 130.5
    expect((await get()).credit).toEqual({ capUsd: 50, baselineUsd: 100, spentUsd: 30.5, held: false })
  })

  test('under the cap a call runs', async () => {
    await set(window(50))
    spend = 149.99
    expect((await ask()).ok).toBe(true)
    expect(started).toBe(1)
  })

  test('at the cap it is refused until 07:00, and a retry after that runs when the spend fell', async () => {
    await set(window(50))
    spend = 150
    const refused = await ask()
    expect(refused).toMatchObject({ ok: false, error: { kind: 'refused' } })
    const retryAfterMs = !refused.ok ? refused.error.retryAfterMs : undefined
    expect(retryAfterMs).toBe(nextSevenAm(TODAY).getTime() - TODAY.getTime())
    expect(retryAfterMs).toBeGreaterThan(0)
    expect(retryAfterMs).toBeLessThanOrEqual(DAY_MS)
    expect(started).toBe(0)
    expect((await get()).credit).toMatchObject({ spentUsd: 50, held: true })

    world.clock.advance(retryAfterMs ?? 0)
    spend = 120
    expect((await ask()).ok).toBe(true)
    expect(started).toBe(1)
  })

  test('a stale or missing snapshot refuses only while a cap is set', async () => {
    await set(window(50))
    spend = null
    expect(await ask()).toMatchObject({
      ok: false,
      error: { kind: 'refused', detail: expect.stringContaining('stale') },
    })
    expect((await get()).credit).toMatchObject({ spentUsd: null, held: true })

    spend = 100
    await set(window(null))
    spend = null
    expect((await ask()).ok).toBe(true)
    expect((await get()).credit).toBeUndefined()
  })

  test('a set with a cap and no fresh snapshot is refused with the command that works', async () => {
    spend = null
    const res = await set(window(50))
    expect(res.status).toBe(422)
    expect(String(res.body.error)).toContain(`factory away set --until ${window(50).until} (no cap)`)
    expect(await get()).toEqual({ state: null, record: null })
  })

  test('a window that has not begun or has ended holds nothing', async () => {
    const from = new Date(TODAY.getTime() + DAY_MS).toISOString()
    await set({ ...window(50), from })
    spend = 500
    expect((await ask()).ok).toBe(true)
    expect((await get()).credit).toMatchObject({ held: false })

    world.clock.advance(2 * DAY_MS)
    expect((await ask()).ok).toBe(false)
    expect((await call('POST', '/v1/away/end')).status).toBe(200)
    expect((await ask()).ok).toBe(true)
  })

  test('a cap must be a positive number', async () => {
    expect((await set(window(0))).status).toBe(422)
    expect((await set(window(-5))).status).toBe(422)
  })

  test('the next 07:00 is after now and at most a day away', () => {
    for (const at of ['2026-12-09T00:30:00Z', '2026-12-09T05:59:00Z', '2026-12-09T06:00:00Z', '2026-12-09T23:59:00Z']) {
      const now = new Date(at)
      const next = nextSevenAm(now)
      expect(next.getTime()).toBeGreaterThan(now.getTime())
      expect(next.getTime() - now.getTime()).toBeLessThanOrEqual(DAY_MS + 3_600_000)
      expect([next.getHours(), next.getMinutes()]).toEqual([7, 0])
    }
  })
})
