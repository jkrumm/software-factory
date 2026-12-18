// The `blocked` closure (packages/accounts/docs/accounts.md §status, §Quota sources): a 403 of the usage endpoint closes an account to
// every lane while its login stands; only this machine's own 200 reopens it.
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Cache,
  type HttpGet,
  type Registry,
  type Sample,
  type SpawnResult,
  buildStatus,
  closure,
  eligible,
  emptyCache,
  emptyOverrides,
  errorExcerpt,
  gradeMachine,
  loadCache,
  pick,
  rank,
  resolveModes,
  runRefresh,
  saveSample,
  statusLine,
} from '../src/index.ts'

const NOW = 1_800_000_000_000
const H = 3600
const TOKEN = 'oat-SECRET-TOKEN-VALUE'
const CREDS = JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: 'r', expiresAt: 1 }, mcpOAuth: {} })
const reg = (): Registry => ({
  accounts: {
    iu: {
      dir: null,
      plan: 'max20x',
      units: { session: 4, weekly: 2 },
      homeLanes: ['interactive', 'headless'],
      enabled: true,
    },
    me: {
      dir: '/home/x/.claude-me',
      plan: 'max5x',
      units: { session: 1, weekly: 1 },
      homeLanes: ['bulk'],
      enabled: true,
    },
  },
})
const sample = (s: number, w: number, o: Partial<Sample> = {}): Sample => ({
  s,
  w,
  s_reset: NOW / 1000 + 3 * H,
  w_reset: NOW / 1000 + 100 * H,
  s_ts: NOW - 60_000,
  w_ts: NOW - 60_000,
  src: 'peer',
  ...o,
})
const DETAIL = 'billing_error: Your account has a payment problem. Update your payment method.'
const blockedCache = (): Cache => ({
  ...emptyCache(),
  samples: { iu: sample(5, 24), me: sample(5, 30) }, // a fresh peer sample keeps iu's weekly figure current
  blocked: { iu: { since: NOW - 3600_000, detail: DETAIL } },
})

describe('a blocked account', () => {
  test('is closed to every lane and never picked, whatever a fresh peer sample says', () => {
    const cache = blockedCache()
    expect(eligible(reg(), cache, 'iu', NOW)).toBe(false)
    expect(closure(reg(), cache, 'iu', NOW)).toEqual({ closed: 'blocked', opens_at: null })
    expect(closure(reg(), cache, 'me', NOW)).toBeNull()
    for (const lane of ['interactive', 'bulk', 'headless']) {
      expect(rank({ reg: reg(), cache, lane, nowMs: NOW }).map((e) => e.account)).not.toContain('iu')
      expect(pick(reg(), cache, lane, NOW).picked).toBe('me')
    }
  })

  test('a failed login stays "auth": the login verdict comes first', () => {
    const cache = { ...blockedCache(), auth_failed: { iu: true } }
    expect(closure(reg(), cache, 'iu', NOW)).toEqual({ closed: 'auth', opens_at: null })
  })

  test('status shows the closure with its reason, and the login as ok', () => {
    const cache = blockedCache()
    const s = buildStatus({
      reg: reg(),
      cache,
      views: resolveModes(reg(), emptyOverrides(), cache, NOW),
      history: {},
      nowMs: NOW,
      machine: 'mini',
    })
    const iu = s.accounts.find((a) => a.id === 'iu')!
    expect(iu.auth_ok).toBe(true)
    expect(iu.closed).toMatchObject({ closed: 'blocked', opens_at: null })
    expect(iu.closed!.why).toContain('HTTP 403')
    expect(iu.closed!.why).toContain(DETAIL)
    expect(iu.lanes.interactive).toMatchObject({ open: false, closed: 'blocked' })
    expect(statusLine(iu, NOW)).toContain('closed:')
  })
})

describe('errorExcerpt', () => {
  test('type and message, cut, control characters out, the token never kept', () => {
    expect(errorExcerpt({ error: { type: 'billing_error', message: 'pay up' } }, TOKEN)).toBe('billing_error: pay up')
    expect(errorExcerpt({ error: { type: 'x', message: 'a'.repeat(500) } }, TOKEN)).toBe(`x: ${'a'.repeat(200)}`)
    expect(errorExcerpt({ error: { type: 'x', message: `bad ${TOKEN}\nline` } }, TOKEN)).toBe('x: bad [token] line')
    expect(errorExcerpt({ error: { type: 'only_type' } }, TOKEN)).toBe('only_type')
    for (const v of [null, 'text', {}, { error: 'no' }, { error: {} }, { error: [] }])
      expect(errorExcerpt(v, TOKEN)).toBeNull()
  })
})

describe('runRefresh and the 403 closure', () => {
  const loggedIn: SpawnResult = { status: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' }
  const body = {
    five_hour: { utilization: 3, resets_at: '2026-10-24T23:49:59.964874+00:00' },
    seven_day: { utilization: 89, resets_at: '2026-10-28T15:59:59.964894+00:00' },
  }
  const http403: HttpGet = async () => ({
    status: 403,
    json: { error: { type: 'billing_error', message: 'payment problem' } },
  })
  const http200: HttpGet = async () => ({ status: 200, json: body })
  const http500: HttpGet = async () => ({ status: 500, json: null })
  const peer = () => ({
    accounts: [
      {
        id: 'iu',
        five_hour: 3,
        five_hour_resets_at: NOW / 1000 + 3 * H,
        five_hour_age_s: 10,
        seven_day: 24,
        seven_day_resets_at: NOW / 1000 + 100 * H,
        seven_day_age_s: 10,
      },
    ],
  })

  function session() {
    const dir = mkdtempSync(join(tmpdir(), 'blocked-'))
    const urls: string[] = []
    const pushed: string[] = []
    const run = (http: HttpGet, o: { peer?: boolean } = {}) =>
      runRefresh({
        modesPath: join(dir, 'modes.json'),
        reg: reg(),
        claudeBin: 'claude',
        baseEnv: { PATH: '/bin', USER: 'owner' },
        now: () => NOW,
        ids: ['iu'],
        dir,
        manualRetry: true,
        log: () => undefined,
        push: (m) => pushed.push(m),
        peerUsage: o.peer ? peer : undefined,
        spawn: (cmd) => (cmd === '/usr/bin/security' ? { status: 0, stdout: `${CREDS}\n`, stderr: '' } : loggedIn),
        httpGet: async (...a) => {
          urls.push(a[0])
          return http(...a)
        },
      })
    return { dir, urls, pushed, run, cache: () => loadCache(dir), done: () => rmSync(dir, { recursive: true }) }
  }

  test('a 403 closes the account, keeps the excerpt, pushes once; a peer sample still asks the endpoint and never reopens it', async () => {
    const s = session()
    expect(await s.run(http403)).toEqual({ iu: 'stale' }) // logged in, no sample at all
    const first = s.cache()
    expect(first.blocked?.iu).toMatchObject({ since: NOW, detail: 'billing_error: payment problem' })
    expect(first.endpoint?.iu).toMatchObject({ status: 403, outcome: 'auth', detail: 'billing_error: payment problem' })
    expect(first.auth_failed.iu).toBeUndefined() // the login verdict is ok
    expect(s.pushed).toHaveLength(1)
    expect(s.pushed[0]).toContain('iu')
    expect(s.pushed[0]).toContain('payment problem')
    expect(s.pushed[0]).not.toContain(TOKEN)

    // a fresh peer sample would normally skip the GET: not for a blocked account, and it does not reopen it
    s.urls.length = 0
    await s.run(http403, { peer: true })
    expect(s.urls).toHaveLength(1)
    expect(s.pushed).toHaveLength(1) // the same closure never pushes twice
    const again = s.cache()
    expect(again.samples.iu).toMatchObject({ src: 'peer', w: 24 })
    expect(again.blocked?.iu?.since).toBe(NOW)
    expect(closure(reg(), again, 'iu', NOW)).toEqual({ closed: 'blocked', opens_at: null })
    expect(rank({ reg: reg(), cache: again, lane: 'interactive', nowMs: NOW }).map((e) => e.account)).not.toContain(
      'iu',
    )

    // another answer than 200 proves nothing: still closed
    await s.run(http500)
    expect(s.cache().blocked?.iu).toBeDefined()
    expect(s.cache().endpoint?.iu).toMatchObject({ status: 500 })

    // this machine's own 200 reopens it, and a later 403 is a new closure that pushes again
    await s.run(http200)
    const reopened = s.cache()
    expect(reopened.blocked).toBeUndefined()
    expect(existsSync(join(s.dir, 'iu.blocked.json'))).toBe(false)
    expect(closure(reg(), reopened, 'iu', NOW)).toBeNull()
    await s.run(http403)
    expect(s.pushed).toHaveLength(2)
    expect(readdirSync(s.dir).some((f) => readFileSync(join(s.dir, f), 'utf8').includes(TOKEN))).toBe(false)
    s.done()
  })

  test('a 401 is not a closure: it takes the renew path', async () => {
    const s = session()
    const http401: HttpGet = async () => ({
      status: 401,
      json: { error: { type: 'authentication_error', message: 'expired' } },
    })
    await s.run(http401)
    expect(s.cache().blocked).toBeUndefined()
    expect(s.cache().endpoint?.iu).toMatchObject({ status: 401, outcome: 'auth' })
    expect(s.pushed).toEqual([])
    s.done()
  })

  test('a 200 with a sample saved earlier by a peer reads as open again', async () => {
    const s = session()
    saveSample('iu', sample(5, 24), s.dir)
    await s.run(http403)
    expect(closure(reg(), s.cache(), 'iu', NOW)).toMatchObject({ closed: 'blocked' })
    await s.run(http200)
    expect(closure(reg(), s.cache(), 'iu', NOW)).toBeNull()
    s.done()
  })
})

describe('health', () => {
  test('a blocked account is a fail row naming the account and the excerpt; a re-login is no fix', () => {
    const rows = gradeMachine('mini', {
      usage: {
        default_account: 'iu',
        accounts: [{ id: 'iu', auth_ok: true, age_s: 30, blocked: { since_s: 60, detail: DETAIL } }],
      },
      expiry: {
        accounts: [
          { id: 'iu', severity: 'PASS', days_left: 20, expired: false, refresh_expires_at: NOW + 20 * 86_400_000 },
        ],
      },
    })
    const row = rows.find((r) => r.check === 'quota')!
    expect(row).toMatchObject({ machine: 'mini', id: 'iu', state: 'fail', fix: null })
    expect(row.detail).toContain('HTTP 403')
    expect(row.detail).toContain(DETAIL)
    expect(rows.find((r) => r.check === 'login')).toMatchObject({ state: 'ok' })
  })
})
