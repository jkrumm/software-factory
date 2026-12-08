import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type Cache,
  type PollerDeps,
  type Registry,
  claimRefresh,
  lastFeedAt,
  parseRegistry,
  recordSample,
  runPoller,
} from '../src/index.ts'

const MIN = 60_000
const dirs: string[] = []
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'poller-'))
  dirs.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** The poller on a fake clock for `minutes`: each sleep moves the clock, the end of the run aborts it. */
async function run(minutes: number, over: Partial<PollerDeps> = {}) {
  let now = 0
  let seed = 7
  const stop = new AbortController()
  const attempts: Record<string, number[]> = {}
  const slow: number[] = []
  const log: string[] = []
  await runPoller({
    now: () => now,
    random: () => (seed = (seed * 48271) % 2147483647) / 2147483647,
    sleep: async (ms) => {
      now += ms
      if (now >= minutes * MIN) stop.abort()
    },
    accounts: () => ['fed', 'idle'],
    lastFeedAt: (id) => (id === 'fed' ? now : null),
    attempt: async (ids) => {
      for (const id of ids) (attempts[id] ??= []).push(now)
    },
    slowLane: async () => {
      slow.push(now)
    },
    log: (m) => log.push(m),
    signal: stop.signal,
    ...over,
  })
  return { attempts, slow, log }
}

/** The waits between two attempts of one account, in minutes; the slow lane stands for an attempt of every account. */
const waits = (at: number[], slow: number[]) => {
  const all = [...at, ...slow].sort((a, b) => a - b)
  return all.slice(1).map((t, i) => (t - (all[i] ?? 0)) / MIN)
}

describe('the poller schedule', () => {
  test('a fed account is attempted every 8 to 12 minutes, an idle one every 24 to 36; the first attempt is at start', async () => {
    // inside the first hour the slow lane runs only at start, so every wait is one cadence
    const { attempts, slow } = await run(59)
    expect(slow).toEqual([0])
    for (const [id, min, max] of [
      ['fed', 8, 12],
      ['idle', 24, 36],
    ] as const) {
      const w = waits(attempts[id] ?? [], slow)
      expect(w.length).toBeGreaterThan(0)
      for (const m of w) {
        expect(m).toBeGreaterThanOrEqual(min)
        expect(m).toBeLessThanOrEqual(max)
      }
    }
  })

  test('over a day the slow lane runs once per 60 minutes and no account waits longer than its cadence', async () => {
    const { attempts, slow } = await run(24 * 60)
    expect(slow).toEqual(Array.from({ length: 24 }, (_, i) => i * 60 * MIN))
    expect(Math.max(...waits(attempts.fed ?? [], slow))).toBeLessThanOrEqual(12)
    expect(Math.max(...waits(attempts.idle ?? [], slow))).toBeLessThanOrEqual(36)
    expect((attempts.fed ?? []).length).toBeGreaterThan((attempts.idle ?? []).length * 2)
  })

  test('a feed older than an hour counts as idle', async () => {
    const { attempts, slow } = await run(59, { accounts: () => ['fed'], lastFeedAt: () => -61 * MIN })
    for (const m of waits(attempts.fed ?? [], slow)) expect(m).toBeGreaterThanOrEqual(24)
  })

  test('a throwing step is one log line and the loop goes on', async () => {
    let reads = 0
    const { slow, log } = await run(130, {
      accounts: () => {
        if (reads++ === 0) throw new Error('registry gone')
        return ['fed']
      },
      attempt: async () => {
        throw new Error('boom')
      },
    })
    expect(log[0]).toBe('poll: tick failed: registry gone')
    expect(log).toContain('poll: attempt of fed failed: boom')
    expect(slow.length).toBe(3)
  })

  test('an abort ends the loop', async () => {
    const stop = new AbortController()
    let sleeps = 0
    await run(24 * 60, {
      signal: stop.signal,
      sleep: async () => {
        sleeps++
        stop.abort()
      },
    })
    expect(sleeps).toBe(1)
  })
})

describe('what an attempt may claim', () => {
  const reg: Registry = parseRegistry(
    {
      accounts: Object.fromEntries(
        ['ok', 'limited', 'dead', 'later'].map((id) => [
          id,
          { dir: id === 'ok' ? null : `~/.claude-${id}`, plan: 'max', homeLanes: ['bulk'], enabled: true },
        ]),
      ),
    },
    'registry.json',
  )
  const NOW = Date.parse('2026-12-08T12:00:00Z')
  const fresh = { s: 1, w: 1, s_reset: null, w_reset: null, s_ts: NOW, w_ts: NOW, src: 'oauth' as const }
  const cache: Cache = {
    samples: { ok: fresh },
    exhausted: {},
    auth_failed: { dead: true, later: true },
    auth_failed_at: { dead: NOW - 29 * MIN, later: NOW - 31 * MIN },
    backoff: { limited: { until: NOW + MIN, step: 1 } },
  }
  const claim = (ids: string[], dir: string) => claimRefresh(reg, ids, NOW, cache, dir, false, false, true)

  test('not an account in backoff or auth cooldown; a fresh sample does not hold the poller back', () => {
    const dir = tmp()
    expect(claim(['ok', 'limited', 'dead', 'later'], dir)).toEqual(['ok', 'later'])
    expect(claim(['ok'], dir)).toEqual([]) // the 5 min claim
  })

  test('the last statusline feed is the stamp record writes', () => {
    const dir = tmp()
    expect(lastFeedAt('ok', dir)).toBeNull()
    recordSample('ok', { s: 3 }, NOW, dir)
    expect(lastFeedAt('ok', dir)).toBe(NOW)
  })
})

describe('claude-account poll', () => {
  const cli = () => {
    const home = tmp()
    writeFileSync(
      join(home, 'registry.json'),
      JSON.stringify({ accounts: { off: { dir: null, plan: 'max', homeLanes: ['bulk'], enabled: false } } }),
    )
    return {
      cmd: [process.execPath, join(import.meta.dir, '..', 'bin', 'claude-account.ts'), 'poll'],
      env: {
        ...process.env,
        HOME: home,
        CLAUDE_ACCOUNTS_REGISTRY: join(home, 'registry.json'),
        CLAUDE_ACCOUNTS_CACHE_DIR: join(home, 'cache'),
        CLAUDE_ACCOUNTS_HISTORY: join(home, 'history'),
        CLAUDE_ACCOUNTS_MODES: join(home, 'modes.json'),
        CLAUDE_ACCOUNTS_SECURITY_BIN: '/usr/bin/false',
      },
    }
  }

  test('without --daemon is a usage error', () => {
    const c = cli()
    const r = Bun.spawnSync(c.cmd, { env: c.env })
    expect(r.exitCode).toBe(2)
    expect(r.stderr.toString()).toContain('usage: claude-account poll --daemon')
  })

  test('--daemon runs until SIGTERM and then exits 0', async () => {
    const c = cli()
    const p = Bun.spawn([...c.cmd, '--daemon'], { env: c.env, stderr: 'pipe' })
    const reader = p.stderr.getReader()
    let err = ''
    const read = async (until: string) => {
      while (!err.includes(until)) {
        const { value, done } = await reader.read()
        if (done) return
        err += new TextDecoder().decode(value)
      }
    }
    await read('poll: started')
    p.kill('SIGTERM')
    expect(await p.exited).toBe(0)
    await read('poll: stopped')
    expect(err).toContain('poll: stopped')
  })
})
