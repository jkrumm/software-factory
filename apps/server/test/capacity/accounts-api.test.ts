import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { ledgerPath, liveAccounts, loadRegistry, sampleLogPath, writeHealthCache } from '@software-factory/accounts'
import { AccountLines, AccountsView, ReadAccountList } from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { CapacityApi } from '../../src/api/capacity.ts'
import { deskAccountSource, packageAccountDesk } from '../../src/adapters/planning/accounts-source.ts'
import {
  accountLines,
  accountsView,
  clearAccountMode,
  setAccountMode,
  setShortOrder,
} from '../../src/app/accounts-view.ts'
import { admissionPass, pickNextAccount, refreshAccounts } from '../../src/app/capacity-admit.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'
import { accountsFixture, cleanFixtures, NOW } from './accounts-fixture.ts'

const OWNER = 'owner-token-0123456789'
const AGENT = 'agent-token-0123456789'
const READER = 'read-token-0123456789'

let world: World
let app: ReturnType<typeof createApp>
let paths: ReturnType<typeof accountsFixture>

beforeAll(async () => {
  world = await startWorld()
  await world.reset()
  paths = accountsFixture({ a: { w: 20 }, b: { w: 40 }, c: { w: 60 }, d: { w: 10 } })
  world.clock.set(NOW)
  await world.calm()
  world.source.add('solo', {
    project: { state: 'text' as const, sha: 'sha-solo', value: { apiVersion: 'factory/v2', name: 'solo', leads: 1 } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  const deps = { ...world.deps, desk: packageAccountDesk({ paths }) }
  const capacity = {
    accounts: () => accountsView(deps),
    accountLines: async () => accountLines(deps),
    setAccountMode: (account: string, body: Parameters<CapacityApi['setAccountMode']>[1]) =>
      setAccountMode(deps, account, body),
    clearAccountMode: (account: string) => clearAccountMode(deps, account),
    setShortOrder: (change: Parameters<CapacityApi['setShortOrder']>[0]) => setShortOrder(deps, change),
  } as unknown as CapacityApi
  app = createApp({
    tokens: { owner: OWNER, agent: AGENT, read: READER },
    health: { read: () => Promise.reject(new Error('unused')) },
    capacity,
  })
})
afterAll(async () => {
  cleanFixtures()
  await world.stop()
})

const call = (method: string, path: string, token: string, body?: unknown) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  )

describe('GET /v1/accounts/lines', () => {
  test('every account by the hour, to the read token too', async () => {
    const answer = await call('GET', '/v1/accounts/lines', READER)
    expect(answer.status).toBe(200)
    const lines = AccountLines.parse(await answer.json())
    expect(lines.accounts.map((a) => a.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(lines.accounts.every((a) => a.used.length >= lines.now + 1)).toBe(true)
  })
})

describe('GET /v1/accounts', () => {
  test("is the package's status with the leads running beside it", async () => {
    world.accounts.rows = [account('a'), account('b')]
    const one = await world.queued({ repo: 'solo' })
    const pass = value(await admissionPass(world.deps))
    expect(pass.queue.map((e) => e.reason)).toEqual([])
    expect(pass.admitted.map((a) => a.issue)).toEqual([one])
    const response = await call('GET', '/v1/accounts', READER)
    expect(response.status).toBe(200)
    // oxlint-disable-next-line typescript/no-explicit-any -- the test reads fields of an answer the contract already guarantees
    const body = (await response.json()) as any
    // the Console still reads this URL as the cards' list: the answer is a superset of it
    expect(() => ReadAccountList.parse(body)).not.toThrow()
    expect(body).toMatchObject({ schema: 1, machine: expect.any(String), default_account: 'iu' })
    expect(body.lanes).toContain('bulk')
    const a = body.accounts.find((row: { id: string }) => row.id === 'a')
    expect(a).toMatchObject({
      id: 'a',
      plan: 'max',
      enabled: true,
      leads: [one],
      account: 'a',
      fresh: true,
    })
    expect(a.lanes.bulk).toMatchObject({ open: true })
    // an account in the package's registry that no poll has stored is listed with no card fields
    expect(body.accounts.find((row: { id: string }) => row.id === 'd')).toMatchObject({
      leads: [],
      fresh: false,
      rank: null,
    })
  })
})

describe('GET /v1/accounts, the offers', () => {
  test('passes on the offers that run, a reset with the accounts that used it', async () => {
    const reset = { key: 'k', at: Date.parse('2026-11-18T10:00:00Z'), manual: true, id: 'b', weekly: 90, scoped: null }
    const history = paths.history ?? ''
    mkdirSync(history, { recursive: true })
    writeFileSync(ledgerPath(history), `${JSON.stringify({ ...reset, modes: [], rule: null, closed_hours: 0 })}\n`)
    const body = AccountsView.parse(await (await call('GET', '/v1/accounts', READER)).json())
    expect(body.offers).toMatchObject([{ id: 'fable-5-2-launch-reset', kind: 'reset', used: [], maybe_used: ['b'] }])
  })
})

describe('GET /v1/accounts, the logins', () => {
  const row = (patch: Record<string, unknown>) => ({
    machine: 'mini',
    id: 'a',
    check: 'login' as const,
    state: 'ok' as const,
    detail: '20 d left',
    fix: null,
    ...patch,
  })
  const read = async () => (await (await call('GET', '/v1/accounts', READER)).json()) as { health: unknown }

  test('carry the package rows and when it read them; null before the first read', async () => {
    expect((await read()).health).toBeNull()
    const rows = [
      row({
        detail: 'login ends in 6.9 d',
        state: 'warn',
        fix: 'claude-relogin a --machine mini',
        ends_at: '2026-11-29T10:00:00.000Z',
        days_left: 6.9,
      }),
      row({
        machine: 'macbook',
        id: 'b',
        check: 'quota',
        state: 'warn',
        detail: 'no quota sample for 7 h (token rejected?)',
        via: 'core',
      }),
    ]
    writeHealthCache(rows, NOW.getTime(), paths.cacheDir)
    expect((await read()).health).toEqual({ at: NOW.toISOString(), rows })
  })
})

describe('POST and DELETE /v1/accounts/:id/mode', () => {
  const modeOf = async (id: string) =>
    // oxlint-disable-next-line typescript/no-explicit-any -- the test reads fields of an answer the contract already guarantees
    ((await (await call('GET', '/v1/accounts', OWNER)).json()) as any).accounts.find(
      (row: { id: string }) => row.id === id,
    )

  test('the owner sets a mode that claude-account sees, and clears it again', async () => {
    const set = await call('POST', '/v1/accounts/b/mode', OWNER, {
      mode: 'paused',
      until: '2026-11-20T12:00:00Z',
      why: 'a test',
    })
    expect(set.status).toBe(200)
    expect(await set.json()).toMatchObject({
      account: 'b',
      mode: { kind: 'paused', source: 'override', until: '2026-11-20T12:00:00Z', why: 'a test' },
    })
    expect((await modeOf('b')).lanes.bulk).toMatchObject({ open: false, closed: 'paused' })
    const seen = liveAccounts(loadRegistry(paths.registry), NOW.getTime(), paths).views
    expect(seen.b?.mode.kind).toBe('paused')
    const cleared = await call('DELETE', '/v1/accounts/b/mode', OWNER)
    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toMatchObject({ account: 'b', mode: { kind: 'normal', source: 'registry' } })
    expect((await modeOf('b')).lanes.bulk).toMatchObject({ open: true })
  })

  test('the stored verdict follows the override at once: no lead on an account just paused', async () => {
    const desk = packageAccountDesk({ paths })
    const deps = { ...world.deps, accounts: deskAccountSource(desk), desk }
    const openOf = async () =>
      (
        await world.db.sql`SELECT bulk_open FROM factory.capacity_readings WHERE account = 'c' ORDER BY id DESC LIMIT 1`
      )[0]?.bulk_open
    value(await refreshAccounts(deps)) // a poll stores every account of the fixture as the package judges it
    expect(await openOf()).toBe(true)
    value(await setAccountMode(deps, 'c', { mode: 'paused', until: '2026-11-20T12:00:00Z' }))
    expect(await openOf()).toBe(false)
    value(await clearAccountMode(deps, 'c'))
    expect(await openOf()).toBe(true)
  })

  test('a request the package refuses is 422 with its words', async () => {
    const past = await call('POST', '/v1/accounts/a/mode', OWNER, { mode: 'paused', until: '2026-11-01T00:00:00Z' })
    expect(past.status).toBe(422)
    expect(await past.json()).toMatchObject({ code: 'refused', error: expect.stringContaining('already past') })
    expect((await call('POST', '/v1/accounts/nope/mode', OWNER, { mode: 'paused' })).status).toBe(422)
    expect((await call('POST', '/v1/accounts/a/mode', OWNER, { mode: 'sleep' })).status).toBe(422)
  })

  test('a lead and the read token may not set or clear a mode', async () => {
    for (const token of [AGENT, READER]) {
      expect((await call('POST', '/v1/accounts/a/mode', token, { mode: 'paused' })).status).toBe(403)
      expect((await call('DELETE', '/v1/accounts/a/mode', token)).status).toBe(403)
    }
  })
})

describe('the order for short weeks', () => {
  const DAY_S = 86_400
  /** Four accounts at 92 percent after ten days of steady use: the pool is empty well before the first reset. */
  const shortWorld = () => {
    const short = accountsFixture({ a: { w: 92 }, b: { w: 92 }, c: { w: 92 }, d: { w: 92 } })
    const history = short.history ?? ''
    mkdirSync(history, { recursive: true })
    const now = NOW.getTime()
    const lines = ['a', 'b', 'c', 'd'].flatMap((id) =>
      Array.from({ length: 11 }, (_, i) => ({
        v: 1,
        ts: now - (10 - i) * DAY_S * 1000,
        id,
        s: null,
        s_reset: null,
        w: 12 + i * 8,
        w_reset: now / 1000 + 4 * DAY_S,
        scoped: null,
        src: 'statusline',
        mode: null,
        rule: null,
      })),
    )
    writeFileSync(sampleLogPath(history, now), lines.map((l) => JSON.stringify(l)).join('\n'))
    return short
  }

  test('admission refuses an agent with window once building is at its ceiling; he still gets an account', async () => {
    const desk = packageAccountDesk({ paths: shortWorld() })
    const deps = { ...world.deps, desk, accounts: deskAccountSource(desk) }
    await world.calm()
    value(await refreshAccounts(deps))
    const status = value(desk.status(NOW, { history: false }))
    expect(status.short_order).toMatchObject({
      on: true,
      active: true,
      used_percent: 92,
      held: ['research', 'building'],
    })
    const a = status.accounts.find((row) => row.id === 'a')
    expect(a?.lanes.bulk).toMatchObject({ open: false, closed: 'short-order' })
    expect(a?.lanes.interactive).toMatchObject({ open: true })

    world.source.add('short', {
      project: {
        state: 'text' as const,
        sha: 'sha-short',
        value: { apiVersion: 'factory/v2', name: 'short', leads: 1 },
      },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const one = await world.queued({ repo: 'short' })
    const pass = value(await admissionPass(deps))
    expect(pass.admitted.map((row) => row.issue)).not.toContain(one)
    const refused = pass.queue.find((e) => e.issue === one)?.reason
    expect(refused).toMatchObject({ kind: 'window' })
    expect(JSON.stringify(refused)).toContain('short week')

    // a chat he writes in is him: its agent still starts while leads are held
    expect(value(await pickNextAccount(deps)).account).toBeNull()
    expect(value(await pickNextAccount(deps, null, { owner: true })).account).not.toBeNull()

    // the first stop is stored once, with who it stopped
    const first = status.short_order?.first_stop
    expect(first).toMatchObject({ at: NOW.toISOString(), held: expect.arrayContaining(['research']) })
    expect(value(desk.status(new Date(NOW.getTime() + 60_000), { history: false })).short_order?.first_stop).toEqual(
      first,
    )

    // off: nothing changes, and the stored verdict follows at once
    value(await setShortOrder(deps, { on: false }))
    const off = value(desk.status(NOW, { history: false }))
    expect(off.short_order).toMatchObject({ on: false, active: false, held: [] })
    expect(off.accounts.find((row) => row.id === 'a')?.lanes.bulk).toMatchObject({ open: true })
    const after = value(await admissionPass(deps))
    expect(after.admitted.map((row) => row.issue)).toContain(one)
  })

  test('the owner moves a word and takes it back; a lead may not', async () => {
    const moved = await call('POST', '/v1/accounts/short-order', OWNER, { order: ['building', 'research', 'you'] })
    expect(moved.status).toBe(200)
    expect(await moved.json()).toMatchObject({ on: true, order: ['building', 'research', 'you'] })
    const back = await call('POST', '/v1/accounts/short-order', OWNER, { order: ['research', 'building', 'you'] })
    expect(await back.json()).toMatchObject({ order: ['research', 'building', 'you'] })
    const twice = await call('POST', '/v1/accounts/short-order', OWNER, { order: ['you', 'you', 'research'] })
    expect(twice.status).toBe(422)
    expect((await call('POST', '/v1/accounts/short-order', AGENT, { on: false })).status).toBe(403)
  })
})
