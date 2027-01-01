import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from './support/migrated-cluster.ts'
import { githubMeter, SAMPLE_EVERY_MS, type GithubMeter } from '../src/adapters/github/meter.ts'
import { postgresLoopStore } from '../src/adapters/postgres/loop-store.ts'
import { readGithubBudget } from '../src/read/github-budget.ts'

/** What the server's requests cost GitHub's shared budget: the meter, its storage and read, and the `gh` factory sessions run. */
const API = 'https://api.example.test'
const NOW = Date.parse('2026-12-01T16:00:00Z')
const RESET = NOW / 1000 + 1800

const rate = (used: number, reset = RESET) => ({
  'x-ratelimit-resource': 'core',
  'x-ratelimit-limit': '5000',
  'x-ratelimit-used': String(used),
  'x-ratelimit-reset': String(reset),
})

/** A GitHub that answers one ETag per path, and 304 to whoever sends it back. */
function github(used: () => number, seen: string[] = []) {
  return (async (input: string, init?: RequestInit) => {
    const path = input.slice(API.length)
    const sent = new Headers(init?.headers).get('if-none-match')
    seen.push(`${init?.method ?? 'GET'} ${path}${sent ? ` ${sent}` : ''}`)
    if (path === '/rate_limit')
      return Response.json(
        { resources: { core: { limit: 5000, used: 0, reset: RESET + 3600 } } },
        { headers: rate(used()) },
      )
    if (sent === '"v1"') return new Response(null, { status: 304, headers: rate(used()) })
    return Response.json({ path }, { headers: { etag: '"v1"', ...rate(used()) } })
  }) as unknown as typeof fetch
}

/** The next pass's counts, of all its windows together. */
const callsOf = async (meter: GithubMeter) => {
  const spend = await meter.sample()
  return spend ? Object.assign({}, ...spend.windows.map((w) => w.calls)) : undefined
}

describe('githubMeter', () => {
  test('a GET answered before is conditional: the 304 gives the kept body and counts as free', async () => {
    const seen: string[] = []
    const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 10, seen), now: () => NOW })
    const read = meter.fetchFor('intake')
    expect(await (await read(`${API}/repos/o/a/issues`)).json()).toEqual({ path: '/repos/o/a/issues' })
    const again = await read(`${API}/repos/o/a/issues`)
    expect([again.status, await again.json()]).toEqual([200, { path: '/repos/o/a/issues' }])
    await read(`${API}/repos/o/a/issues/1/comments`, { method: 'POST', body: '{}' })
    expect(seen).toEqual(['GET /repos/o/a/issues', 'GET /repos/o/a/issues "v1"', 'POST /repos/o/a/issues/1/comments'])
    expect(await meter.sample()).toEqual({
      windows: [
        {
          resetAt: new Date(RESET * 1000),
          used: 10,
          limit: 5000,
          calls: { intake: { counted: 2, free: 1, refused: 0 } },
        },
      ],
    })
  })

  test('a request outside the API (a job log) is passed through and not counted', async () => {
    const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 10), now: () => NOW })
    await meter.fetchFor('intake')(`${API}/a`)
    await meter.fetchFor('intake')('https://blob.example.test/log')
    expect(await callsOf(meter)).toEqual({ intake: { counted: 1, free: 0, refused: 0 } })
  })

  test('keeps the highest used of a window, whatever a replica that knows nothing of it answers', async () => {
    let used = 4000
    const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => used), now: () => NOW })
    await meter.fetchFor('ci')(`${API}/a`)
    used = 0
    await meter.fetchFor('ci')(`${API}/b`)
    expect((await meter.sample())?.windows).toMatchObject([
      { resetAt: new Date(RESET * 1000), used: 4000, limit: 5000 },
    ])
  })

  test('counts a request in the window its answer names, and gh in the one the Actions endpoints answer from', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'github-spool-'))
    const spoolFile = join(dir, 'gh-calls')
    const later = RESET + 1800
    const meter = githubMeter({
      apiUrl: API,
      token: null,
      spoolFile,
      now: () => NOW,
      fetch: (async (input: string) =>
        new Response('{}', {
          headers: input.includes('/actions/') ? rate(900) : rate(5, later),
        })) as unknown as typeof fetch,
    })
    try {
      await meter.fetchFor('ci-ledger')(`${API}/repos/o/a/actions/runs`)
      await meter.fetchFor('intake')(`${API}/repos/o/a/pulls`)
      const at = NOW / 1000
      // a line from before the last window, and one that is no spool line, are left out
      writeFileSync(spoolFile, `${at} 18 gh run view\n${at} 2 gh run watch\n${at - 7200} 2 gh run list\nrubbish\n`)
      expect((await meter.sample())?.windows.map((w) => [w.used, w.calls])).toEqual([
        [
          900,
          {
            'ci-ledger': { counted: 1, free: 0, refused: 0 },
            'gh run view': { counted: 18, free: 0, refused: 0 },
            'gh run watch': { counted: 2, free: 0, refused: 0 },
          },
        ],
        [5, { intake: { counted: 1, free: 0, refused: 0 } }],
      ])
      expect(await meter.sample()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('is low under 15 % of an open window, and not once it has reset', async () => {
    let now = NOW
    let used = 4250
    const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => used), now: () => now })
    await meter.fetchFor('ci')(`${API}/a`)
    expect(meter.low()).toBe(false)
    used = 4251
    await meter.fetchFor('ci')(`${API}/b`)
    expect(meter.low()).toBe(true)
    now = (RESET + 1) * 1000
    expect(meter.low()).toBe(false)
  })

  test('counts an answer refused for the rate limit as refused', async () => {
    const meter = githubMeter({
      apiUrl: API,
      token: null,
      fetch: (async () =>
        new Response('{}', {
          status: 403,
          headers: { ...rate(5000), 'x-ratelimit-remaining': '0' },
        })) as unknown as typeof fetch,
      now: () => NOW,
    })
    await meter.fetchFor('ci-ledger')(`${API}/a`)
    expect(await callsOf(meter)).toEqual({ 'ci-ledger': { counted: 0, free: 0, refused: 1 } })
    expect(meter.low()).toBe(true)
  })

  test('reads rate_limit every five minutes and hands each count over once, at the next pass', async () => {
    let now = NOW
    const seen: string[] = []
    const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 7, seen), now: () => now })
    await meter.fetchFor('ci')(`${API}/a`)
    expect(await callsOf(meter)).toEqual({ ci: { counted: 1, free: 0, refused: 0 } })
    now += 60_000
    expect(await meter.sample()).toBeNull()
    await meter.fetchFor('ci')(`${API}/b`)
    expect(await callsOf(meter)).toEqual({ ci: { counted: 1, free: 0, refused: 0 } })
    expect(seen.filter((request) => request === 'GET /rate_limit')).toHaveLength(1)
    now = NOW + SAMPLE_EVERY_MS
    expect(await callsOf(meter)).toEqual({})
    expect(seen.filter((request) => request === 'GET /rate_limit')).toHaveLength(2)
  })
})

describe('the kept answers', () => {
  test('a restart keeps them: the next poll of a new meter is a 304 that spends nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'github-etags-'))
    const cacheFile = join(dir, 'github-etags.json')
    try {
      const seen: string[] = []
      const before = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 10, seen), now: () => NOW, cacheFile })
      await before.fetchFor('intake')(`${API}/repos/o/a/issues`)
      await before.sample()

      const after = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 10, seen), now: () => NOW, cacheFile })
      const again = await after.fetchFor('intake')(`${API}/repos/o/a/issues`)
      expect([again.status, await again.json()]).toEqual([200, { path: '/repos/o/a/issues' }])
      expect(seen).toContain('GET /repos/o/a/issues "v1"')
      expect(await callsOf(after)).toEqual({ intake: { counted: 0, free: 1, refused: 0 } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a cache that cannot be written costs the cache, not the pass', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'github-etags-'))
    const lines: string[] = []
    try {
      writeFileSync(join(dir, 'blocked'), '')
      const meter = githubMeter({
        apiUrl: API,
        token: 't',
        fetch: github(() => 10),
        now: () => NOW,
        cacheFile: join(dir, 'blocked', 'github-etags.json'),
        warn: (line) => lines.push(line),
      })
      await meter.fetchFor('intake')(`${API}/a`)
      expect(await callsOf(meter)).toEqual({ intake: { counted: 1, free: 0, refused: 0 } })
      expect(lines).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a cache file that does not read is no cache: the first poll pays in full', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'github-etags-'))
    const cacheFile = join(dir, 'github-etags.json')
    try {
      writeFileSync(cacheFile, '{not json')
      const meter = githubMeter({ apiUrl: API, token: 't', fetch: github(() => 10), now: () => NOW, cacheFile })
      await meter.fetchFor('intake')(`${API}/a`)
      expect(await callsOf(meter)).toEqual({ intake: { counted: 1, free: 0, refused: 0 } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the stored budget', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  afterAll(() => db.stop())

  test('stores the counts of two passes a minute apart, between two readings of rate_limit', async () => {
    let now = NOW - 86_400_000
    const reset = now / 1000 + 1800
    const store = postgresLoopStore(db.sql)
    const meter = githubMeter({
      apiUrl: API,
      token: null,
      fetch: (async () => new Response('{}', { headers: rate(7, reset) })) as unknown as typeof fetch,
      now: () => now,
    })
    for (const _ of [1, 2]) {
      await meter.fetchFor('ci')(`${API}/a`)
      const spend = await meter.sample()
      if (spend) await store.recordGithubSpend(new Date(now), spend)
      now += 60_000
    }
    expect(await readGithubBudget(db.sql, new Date(now))).toEqual([
      {
        resetAt: new Date(reset * 1000).toISOString(),
        used: 7,
        limit: 5000,
        calls: [{ caller: 'ci', counted: 2, free: 0, refused: 0 }],
      },
    ])
    await store.pruneGithubBudget(new Date(now))
  })

  test('reads one line per window: the highest used and the calls summed over its readings', async () => {
    const store = postgresLoopStore(db.sql)
    const first = new Date(NOW + 1_800_000)
    const second = new Date(NOW + 5_400_000)
    await store.recordGithubSpend(new Date(NOW), {
      windows: [{ resetAt: first, used: 100, limit: 5000, calls: { intake: { counted: 3, free: 1, refused: 0 } } }],
    })
    await store.recordGithubSpend(new Date(NOW + SAMPLE_EVERY_MS), {
      windows: [
        // a replica's reset a second off is the same window
        { resetAt: new Date(first.getTime() + 1000), used: 900, limit: 5000, calls: {} },
        { resetAt: second, used: 5, limit: 5000, calls: { intake: { counted: 2, free: 8, refused: 0 } } },
      ],
    })
    expect(await readGithubBudget(db.sql, new Date(NOW + SAMPLE_EVERY_MS))).toEqual([
      {
        resetAt: first.toISOString(),
        used: 900,
        limit: 5000,
        calls: [{ caller: 'intake', counted: 3, free: 1, refused: 0 }],
      },
      {
        resetAt: second.toISOString(),
        used: 5,
        limit: 5000,
        calls: [{ caller: 'intake', counted: 2, free: 8, refused: 0 }],
      },
    ])
    expect(await store.pruneGithubBudget(new Date(NOW + SAMPLE_EVERY_MS))).toBe(1)
  })
})

describe("a factory session's gh", () => {
  const shim = join(import.meta.dir, '..', '..', '..', 'integrations', 'claude-code', 'bin')
  let dir: string
  let data: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'gh-shim-'))
    data = join(dir, 'data')
    mkdirSync(data)
    // prints its arguments; a `--json` read of a run answers a finished run, failed for run 13
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
case "$*" in
  *status,conclusion*) [ "$3" = 13 ] && echo 'completed failure' || echo 'completed success' ;;
  *) for a in "$@"; do printf "[%s]" "$a"; done; echo ;;
esac
`,
    )
    chmodSync(join(dir, 'gh'), 0o755)
    // the shim's own directory a second time, under another name
    symlinkSync(shim, join(dir, 'again'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const gh = (...args: string[]) => {
    rmSync(join(data, 'gh-calls'), { force: true })
    const ran = Bun.spawnSync([join(shim, 'gh'), ...args], {
      env: { PATH: `${shim}:${join(dir, 'again')}:${dir}:/usr/bin:/bin`, FACTORY_DATA_DIR: data },
    })
    const noted = existsSync(join(data, 'gh-calls')) ? readFileSync(join(data, 'gh-calls'), 'utf8') : ''
    return {
      out: ran.stdout.toString(),
      exit: ran.exitCode,
      noted: noted.split('\n').flatMap((line) => (line ? [line.slice(line.indexOf(' ') + 1)] : [])),
    }
  }

  test('run watch polls the status and reads the jobs once', () => {
    const watched = gh('run', 'watch', '12', '--exit-status', '--interval', '3', '-R', 'o/a')
    expect(watched.out).toBe(
      '[run][view][12][--repo][o/a][--json][jobs][--jq][.jobs[] | (.conclusion // .status) + "  " + .name]\nRun 12 completed with \'success\'\n',
    )
    expect([watched.exit, watched.noted]).toEqual([0, ['2 gh run watch', '3 gh run watch']])
    expect(gh('run', 'watch', '13', '--exit-status').exit).toBe(1)
    expect(gh('run', 'watch', '13').exit).toBe(0)
    expect(gh('run', 'watch', '12', '-Ro/a').out).toContain('[--repo][o/a]')
  })

  test('a watch it cannot read is gh own', () => {
    expect(gh('run', 'watch').out).toBe('[run][watch][--interval][60]\n')
    expect(gh('run', 'watch', '12', '--log').out).toBe('[run][watch][--interval][60][12][--log]\n')
    expect(gh('run', 'watch', '--log', '-i10').out).toBe('[run][watch][--log][-i10]\n')
  })

  test('notes what a call costs and passes it on as it is', () => {
    expect(gh('run', 'view', '12')).toMatchObject({ out: '[run][view][12]\n', noted: ['18 gh run view'] })
    expect(gh('run', 'view', '12', '--json', 'jobs').noted).toEqual(['3 gh run view'])
    expect(gh('run', 'view', '12', '--json=status', '--repo=o/a').noted).toEqual(['2 gh run view'])
    expect(gh('run', 'list').noted).toEqual(['2 gh run list'])
    expect(gh('api', 'repos/o/a').noted).toEqual(['1 gh api'])
    expect(gh('api', '-i', 'rate_limit').noted).toEqual([])
    expect(gh('pr', 'create', '--title', 'a b *')).toMatchObject({ out: '[pr][create][--title][a b *]\n', noted: [] })
  })
})
