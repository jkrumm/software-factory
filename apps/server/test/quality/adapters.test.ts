import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { type GitRepo, startGitRepo } from '@software-factory/tests/git-repo'
import { githubCi } from '../../src/adapters/quality/ci.ts'
import { makefileProjects } from '../../src/adapters/quality/projects.ts'
import { MakeAndProbes } from '../../src/adapters/quality/proof.ts'
import { AgwReview } from '../../src/adapters/quality/review.ts'
import { type Run, runProcess } from '../../src/adapters/process.ts'
import { reviewOf } from '../../src/domains/quality/evidence.ts'
import { NO_VERSION_TARGET } from '../../src/domains/quality/watch.ts'
import type { Check } from '../../src/domains/quality/watch.ts'
import type { Ci } from '../../src/domains/quality/ports.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'

// A lead host's make shim relays `make verify` when the cwd is under the lead work dir, and the fixtures' make inherits the
// test's cwd. Point the shim's test seam at a dir no lead works in for this file's run, then restore the caller's value.
const callerLeadWork = process.env.LEAD_WORK_DIR
beforeAll(() => {
  process.env.LEAD_WORK_DIR = '/nonexistent/lead-work'
})
afterAll(() => {
  if (callerLeadWork === undefined) delete process.env.LEAD_WORK_DIR
  else process.env.LEAD_WORK_DIR = callerLeadWork
})

const repos: GitRepo[] = []
afterEach(async () => {
  for (const repo of repos.splice(0)) await repo.stop()
})

const MAKEFILE = 'verify:\n\t@test ! -e red\nversion:\n\t@git rev-parse HEAD\ndeploy:\n\t@true\n'
const fresh = async (makefile = MAKEFILE) => {
  const repo = await startGitRepo(makefile)
  repos.push(repo)
  return repo
}

const checks = (result: Result<Check[]>): Check[] => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const signal = () => new AbortController().signal
/** the wait before a CI that was not read is read again, without the time */
const waits: number[] = []
const wait = async (ms: number) => {
  waits.push(ms)
}
const verify = (repo: GitRepo, input: { landedAt?: string; makeVerify?: boolean; problem?: string } = {}) =>
  new MakeAndProbes().run(
    {
      repo: repo.path,
      makeVerify: input.makeVerify ?? true,
      probes: [],
      ...(input.problem
        ? { version: { problem: input.problem } }
        : input.landedAt
          ? { version: { landedAt: input.landedAt } }
          : {}),
    },
    signal(),
  )

test('verify runs make verify and the deployed version check; green is every check passing', async () => {
  const repo = await fresh()
  const landedAt = await repo.git('rev-parse', 'HEAD')
  const got = checks(await verify(repo, { landedAt }))
  expect(got.map((c) => [c.name, c.ok])).toEqual([
    ['deployed version', true],
    ['make verify', true],
  ])
})

test('a red make verify carries its exit and its last output', async () => {
  const repo = await fresh()
  await Bun.write(`${repo.path}/red`, '')
  const [only] = checks(await verify(repo))
  expect(only).toMatchObject({ name: 'make verify', ok: false, detail: expect.stringContaining('exit 2') })
})

test('a red make verify with long output keeps the error and the end, and a watchdog list keeps the red check', async () => {
  const plain = await fresh(
    "verify:\n\t@seq 1 300 | sed 's/^/passing line /'; echo 'src/x.ts: error TS1: boom'; seq 301 600 | sed 's/^/passing line /'; exit 2\n",
  )
  const [one] = checks(await verify(plain, { makeVerify: true }))
  expect(one?.detail).toContain('error TS1: boom')
  expect(one?.detail).toContain('passing line 600')
  expect(one?.detail).toMatch(/\[… \d+ lines cut\]/)
  expect((one?.detail.length ?? 0) < 1_700).toBe(true)

  const json = JSON.stringify([
    { name: 'quiet', ok: true, detail: 'q'.repeat(2_000) },
    { name: 'round_integrity', ok: false, detail: 'no blend row' },
  ])
  const list = await fresh(`verify:\n\t@printf '%s\\n' '${json}'; exit 1\n`)
  const [red] = checks(await verify(list, { makeVerify: true }))
  expect(red?.detail).toBe('exit 2: 1 of 2 checks failing:\nround_integrity: no blend row')
})

test('the deployed version must hold where the work landed', async () => {
  const repo = await fresh()
  const before = await repo.git('rev-parse', 'HEAD')
  const landed = await repo.commit('a.ts', 'a\n')
  // The checkout is behind origin: it is fast-forwarded first, so make reads what was merged.
  await repo.git('reset', '-q', '--hard', before)
  const got = checks(await verify(repo, { landedAt: landed }))
  expect(got.map((c) => [c.name, c.ok])).toEqual([
    ['checkout', true],
    ['deployed version', true],
    ['make verify', true],
  ])
  await repo.git('reset', '-q', '--hard', before)
  const behind = checks(
    await new MakeAndProbes({ sync: async () => ({ state: 'current', detail: 'held' }) }).run(
      { repo: repo.path, makeVerify: false, probes: [], version: { landedAt: landed } },
      signal(),
    ),
  )
  expect(behind).toMatchObject([
    {
      name: 'deployed version',
      ok: false,
      lacks: true,
      detail: expect.stringContaining('`make deploy` has not run'),
    },
  ])
})

test('make version is told the shipped commits and the one the deploy is held to, each once', async () => {
  const repo = await fresh('version:\n\t@printf %s "$$FACTORY_COMMITS" > seen; git rev-parse HEAD\n')
  const landedAt = await repo.git('rev-parse', 'HEAD')
  const own = 'a'.repeat(40)
  checks(
    await new MakeAndProbes().run(
      { repo: repo.path, makeVerify: false, probes: [], version: { landedAt, commits: [own, landedAt] } },
      signal(),
    ),
  )
  expect(await Bun.file(`${repo.path}/seen`).text()).toBe(`${own} ${landedAt}`)
})

test('a repo with no make version target reds with the line that says the owner adds it', async () => {
  const repo = await fresh('verify:\n\t@true\n')
  const [only, second] = checks(await verify(repo, { landedAt: await repo.git('rev-parse', 'HEAD') }))
  expect(only).toEqual({ name: 'deployed version', ok: false, detail: NO_VERSION_TARGET })
  expect(second).toMatchObject({ name: 'make verify', ok: true })
})

test('a ship that found nowhere it landed reds the version check with that reason', async () => {
  const repo = await fresh()
  const [only] = checks(await verify(repo, { makeVerify: false, problem: 'no landed commit' }))
  expect(only).toEqual({ name: 'deployed version', ok: false, detail: 'no landed commit' })
})

test('a checkout that is not ours to move stays as it is: version and verify read origin’s default in a scratch worktree', async () => {
  const repo = await fresh()
  const other = await repo.other()
  const landed = await other.commit('n.ts', 'n\n')
  await repo.git('checkout', '-q', '-b', 'side')
  const before = await repo.git('rev-parse', 'HEAD')
  const got = checks(await verify(repo, { landedAt: landed }))
  expect(got).toMatchObject([
    { name: 'checkout', ok: true, detail: expect.stringContaining('on branch side') },
    { name: 'deployed version', ok: true },
    { name: 'make verify', ok: true },
  ])
  expect(await repo.git('rev-parse', 'HEAD')).toBe(before)
  expect(await repo.git('branch', '--show-current')).toBe('side')
  expect(await repo.git('worktree', 'list')).not.toContain('factory-verify-')
})

test('a blocked checkout whose scratch worktree cannot be made is a blocked check, and nothing runs', async () => {
  const repo = await fresh()
  const got = checks(
    await new MakeAndProbes({
      sync: async () => ({ state: 'blocked', detail: 'on another branch', ref: 'origin/nowhere' }),
    }).run({ repo: repo.path, makeVerify: true, probes: [] }, signal()),
  )
  expect(got).toMatchObject([{ name: 'checkout', ok: false, blocked: true, detail: 'on another branch' }])
})

test('a probe passes on the status the project expects, redirects included', async () => {
  const repo = await fresh()
  const answers = new Map([
    ['http://probe.example/ok', 200],
    ['http://probe.example/moved', 302],
    ['http://probe.example/down', 503],
  ])
  const fetch = (async (url: string) => {
    if (url.endsWith('/boom')) throw new Error('connect ECONNREFUSED')
    return new Response(null, { status: answers.get(url) ?? 404 })
  }) as unknown as typeof globalThis.fetch
  const got = checks(
    await new MakeAndProbes({ fetch }).run(
      {
        repo: repo.path,
        makeVerify: false,
        probes: [
          { name: 'ok', http: 'http://probe.example/ok', expect: 200 },
          { name: 'moved', http: 'http://probe.example/moved', expect: 302 },
          { name: 'down', http: 'http://probe.example/down', expect: 200 },
          { name: 'boom', http: 'http://probe.example/boom', expect: 200 },
        ],
      },
      signal(),
    ),
  )
  expect(got.map((c) => [c.name, c.ok])).toEqual([
    ['ok', true],
    ['moved', true],
    ['down', false],
    ['boom', false],
  ])
  expect(got[2]?.detail).toBe('HTTP 503, expected 200')
})

test('a server that is stopping gets no answer: the checks would say nothing', async () => {
  const repo = await fresh()
  const stopping = new AbortController()
  stopping.abort()
  const got = await new MakeAndProbes().run({ repo: repo.path, makeVerify: true, probes: [] }, stopping.signal)
  expect(got).toEqual({ ok: false, error: { kind: 'gone', detail: 'the server is stopping' } })
})

test('a Makefile says what the watch runs; no Makefile has nothing to run', async () => {
  const repo = await fresh()
  const projects = makefileProjects({ windowMs: 5 })
  expect(await projects.checksOf(repo.path)).toEqual({
    ok: true,
    value: { windowMs: 5, deployMode: 'make', makeVerify: true, probes: [] },
  })
  expect(await projects.checksOf('/nonexistent/repo')).toEqual({
    ok: true,
    value: { windowMs: 5, deployMode: 'none', makeVerify: false, probes: [] },
  })
})

// agw's review reads: the ledger is agw's, and any failure is a result for the ship to record, never a throw.
const agw = (answers: Record<string, { exitCode: number; stdout: string }>): AgwReview => {
  const run: Run = async (cmd) => answers[cmd[2] ?? ''] ?? { exitCode: 1, stdout: '' }
  return new AgwReview({ bin: 'agw', run })
}
const range = { base: 'b'.repeat(40), head: 'a'.repeat(40) }

test('agw review: covered ranges are a review at the highest level asked', async () => {
  const review = agw({
    route: { exitCode: 0, stdout: JSON.stringify({ tier: 'deep' }) },
    covered: { exitCode: 0, stdout: JSON.stringify({ covered: true, commits: [], uncovered: [] }) },
  })
  expect(await review.read({ repo: '/r', ranges: [range] })).toEqual({
    ok: true,
    value: { tier: 'deep', covered: true, uncovered: [] },
  })
})

test('agw review: an uncovered commit is named with the level it needs and agw’s reason', async () => {
  const sha = 'c'.repeat(40)
  const review = agw({
    route: { exitCode: 0, stdout: JSON.stringify({ tier: 'standard' }) },
    covered: {
      exitCode: 0,
      stdout: JSON.stringify({
        covered: false,
        commits: [{ sha, subject: 'feat: x', required: 'standard', reason: 'an important finding is open' }],
        uncovered: [sha],
      }),
    },
  })
  expect(await review.read({ repo: '/r', ranges: [range] })).toEqual({
    ok: true,
    value: {
      tier: 'standard',
      covered: false,
      uncovered: [{ sha, subject: 'feat: x', required: 'standard', reason: 'an important finding is open' }],
    },
  })
})

test('agw review: every range shares one limit, so batches of ranges do not add their waits up', async () => {
  let clock = 0
  const limits: number[] = []
  const run: Run = async (cmd, timeoutMs) => {
    limits.push(timeoutMs)
    await Promise.resolve() // the work takes its time after every call of the batch has been started
    clock += 40_000
    return cmd[2] === 'route'
      ? { exitCode: 0, stdout: JSON.stringify({ tier: 'light' }) }
      : { exitCode: 0, stdout: JSON.stringify({ covered: true, commits: [], uncovered: [] }) }
  }
  const review = new AgwReview({ bin: 'agw', run, timeoutMs: 100_000, now: () => clock })
  // five ranges: a batch of four, then one; the second batch gets what the first left of the 100 s
  await review.read({ repo: '/r', ranges: Array.from({ length: 5 }, () => range) })
  expect(limits.slice(0, 8).every((ms) => ms === 100_000)).toBe(true)
  expect(limits.slice(8)).toEqual([1, 1])
})

test('agw review: a failing, silent or unexpected agw is an error result', async () => {
  expect(await agw({}).read({ repo: '/r', ranges: [range] })).toMatchObject({
    ok: false,
    error: { kind: 'refused', detail: expect.stringContaining('exited 1') },
  })
  const garbage = agw({ route: { exitCode: 0, stdout: 'nope' }, covered: { exitCode: 0, stdout: '{}' } })
  expect(await garbage.read({ repo: '/r', ranges: [range] })).toMatchObject({
    ok: false,
    error: { kind: 'unreadable', detail: expect.stringContaining('printed no JSON') },
  })
  const odd = agw({ route: { exitCode: 0, stdout: '{"tier":1}' }, covered: { exitCode: 0, stdout: '{}' } })
  expect(await odd.read({ repo: '/r', ranges: [range] })).toMatchObject({
    ok: false,
    error: { kind: 'unreadable', detail: expect.stringContaining('unexpected') },
  })
})

test('a project’s other make target runs beside verify, each its own check; a missing one is red', async () => {
  const repo = await fresh()
  const got = checks(
    await new MakeAndProbes().run(
      { repo: repo.path, makeVerify: true, makeTargets: ['no-such-target'], probes: [] },
      signal(),
    ),
  )
  expect(got.map((c) => [c.name, c.ok])).toEqual([
    ['make verify', true],
    ['make no-such-target', false],
  ])
})

const github = (routes: Record<string, unknown>, seen: string[] = []): typeof fetch =>
  (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    seen.push(path)
    return path in routes ? Response.json(routes[path]) : new Response('not found', { status: 404 })
  }) as typeof fetch

const withOrigin = async (url: string) => {
  const repo = await fresh()
  await repo.git('remote', 'set-url', 'origin', url)
  return repo
}

test('github CI: the merged pull request of the named commits and the conclusion of its head', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const seen: string[] = []
  const fetch = github(
    {
      '/repos/o/app/commits/c1/pulls': [{ number: 4, merged_at: null, head: { sha: 'h0' } }],
      '/repos/o/app/commits/c2/pulls': [
        {
          number: 9,
          html_url: 'https://github.com/o/app/pull/9',
          merged_at: '2026-01-01T00:00:00Z',
          head: { sha: 'h9' },
        },
      ],
      '/repos/o/app/commits/h9/check-runs': {
        check_runs: [
          { name: 'build', head_sha: 'h9', status: 'completed', conclusion: 'success' },
          {
            name: 'test',
            head_sha: 'h9',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/o/app/runs/2',
          },
        ],
      },
      '/repos/o/app/commits/h9/status': { sha: 'h9', statuses: [] },
    },
    seen,
  )
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch })
  expect(await ci.ofShip({ repo: repo.path, commits: ['c1', 'c2', 'c3'] })).toEqual({
    ok: true,
    value: {
      status: 'red',
      pr: 9,
      headSha: 'h9',
      url: 'https://github.com/o/app/runs/2',
      reason: 'test failure',
      failed: ['test'],
    },
  })
  expect(seen.some((path) => path.includes('c3'))).toBe(false)
})

test('github CI: a head whose run was cancelled is read by the run of its tree, else by the merged commit, never red', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const check = (name: string, conclusion: string, run: number) => ({
    name,
    head_sha: 'h9',
    status: 'completed',
    conclusion,
    html_url: `https://github.com/o/app/actions/runs/${run}/job/1`,
  })
  const routes = (provingTree: string, merged: unknown[]) => ({
    '/repos/o/app/commits/c1/pulls': [{ number: 9, merged_at: '2026-01-01T00:00:00Z', head: { sha: 'h9' } }],
    '/repos/o/app/commits/h9/check-runs': {
      total_count: 3,
      check_runs: [check('plan', 'success', 5), check('unit', 'cancelled', 5), check('ci', 'failure', 5)],
    },
    '/repos/o/app/commits/h9/status': { sha: 'h9', statuses: [] },
    '/repos/o/app/actions/runs': { workflow_runs: [{ id: 5, workflow_id: 7, conclusion: 'cancelled' }] },
    '/repos/o/app/commits/h9': { commit: { tree: { sha: 't9' } } },
    '/repos/o/app/actions/workflows/7/runs': {
      workflow_runs: [{ head_sha: 'proved123', html_url: 'https://x/proving', head_commit: { tree_id: provingTree } }],
    },
    '/repos/o/app/commits/m9/check-runs': { total_count: merged.length, check_runs: merged },
    '/repos/o/app/commits/m9/status': { sha: 'm9', statuses: [] },
    '/repos/o/app/commits/m9': { commit: { tree: { sha: 'other' } } },
  })
  const ofShip = async (provingTree: string, merged: unknown[]) => {
    const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(routes(provingTree, merged)) })
    const read = await ci.ofShip({ repo: repo.path, commits: ['c1'], mergedSha: 'm9' })
    return read.ok ? read.value : read.error
  }
  expect(await ofShip('t9', [])).toMatchObject({
    status: 'green',
    url: 'https://x/proving',
    reason: 'the run on proved1, same tree, proved it',
    headSha: 'h9',
  })
  expect(await ofShip('t8', [check('ci', 'success', 6)])).toMatchObject({ status: 'green', headSha: 'h9' })
  expect(await ofShip('t8', [])).toMatchObject({
    status: 'missing',
    reason: "the head's run was cancelled and no other run judged it",
  })
  // a proof that cannot be read is an error, not a verdict
  const { '/repos/o/app/actions/workflows/7/runs': _runs, ...unlisted } = routes('t9', [])
  const down = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(unlisted) })
  expect(await down.ofShip({ repo: repo.path, commits: ['c1'], mergedSha: 'm9' })).toMatchObject({
    ok: false,
    error: { detail: 'github 404' },
  })
})

test('github CI: one later commit that cannot be read does not end the search for a covering one', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const commit = (sha: string, ...parents: string[]) => ({ sha, parents: parents.map((parent) => ({ sha: parent })) })
  const fetch = github({
    '/repos/o/app/commits': [commit('c2', 'c1'), commit('c1', 's0'), commit('s0')],
    '/repos/o/app/commits/c2/check-runs': {
      check_runs: [{ name: 'ci', head_sha: 'c2', status: 'completed', conclusion: 'success' }],
    },
    '/repos/o/app/commits/c2/status': { sha: 'c2', statuses: [] },
  })
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch, log: () => {} })
  expect(await ci.coveredBy({ repo: repo.path, sha: 's0' })).toEqual({ ok: true, value: 'c2' })
})

test('github CI: a run list that cannot be read is an error; one the token may never read leaves the red', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const routes = {
    '/repos/o/app/commits/s1/check-runs': {
      check_runs: [
        {
          name: 'ci',
          head_sha: 's1',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'https://github.com/o/app/actions/runs/5/job/1',
        },
      ],
    },
    '/repos/o/app/commits/s1/status': { sha: 's1', statuses: [] },
  }
  const ofCommit = (status: number) => {
    const fetch = (async (input: string | URL | Request) =>
      String(input).includes('/actions/runs?')
        ? new Response('no', { status })
        : github(routes)(input)) as typeof globalThis.fetch
    return githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch, log: () => {} }).ofCommit({
      repo: repo.path,
      sha: 's1',
    })
  }
  expect(await ofCommit(500)).toMatchObject({ ok: false, error: { detail: 'github 500' } })
  expect(await ofCommit(403)).toMatchObject({ ok: true, value: { status: 'red' } })
})

test('github CI: the Actions runs of the commits, each with its workflow file without the ref it ran at', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const fetch = github({
    '/repos/o/app/actions/runs': {
      workflow_runs: [
        {
          path: '.github/workflows/demo.yml@refs/heads/master',
          status: 'completed',
          conclusion: 'cancelled',
          head_sha: 'm1',
          event: 'push',
        },
        { path: '.github/workflows/ci.yml', status: 'in_progress', conclusion: null, head_sha: 'm1' },
      ],
    },
  })
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch })
  expect(await ci.workflowRuns({ repo: repo.path, shas: ['m1'] })).toEqual({
    ok: true,
    value: [
      { path: '.github/workflows/demo.yml', status: 'completed', conclusion: 'cancelled', sha: 'm1', event: 'push' },
      { path: '.github/workflows/ci.yml', status: 'in_progress', conclusion: null, sha: 'm1' },
    ],
  })
  const down = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github({}) })
  expect(await down.workflowRuns({ repo: repo.path, shas: ['m1'] })).toMatchObject({ ok: false })
})

test('github CI: a hand-started run filed under a later tip proves the commit its title says it tested', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const [older, shipped, tip] = ['a', 'b', 'c'].map((letter) => letter.repeat(40)) as [string, string, string]
  const run = (tested: string) => ({
    path: '.github/workflows/full.yml',
    status: 'completed',
    conclusion: 'success',
    head_sha: tip,
    event: 'workflow_dispatch',
    display_title: `CI full run of ${tested}`,
  })
  const asked = {
    repo: repo.path,
    sha: shipped,
    path: '.github/workflows/full.yml',
    event: 'workflow_dispatch' as const,
  }
  const answer = (tested: string[]) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({
        '/repos/o/app': { default_branch: 'master' },
        '/repos/o/app/actions/workflows/full.yml/runs': { workflow_runs: tested.map(run) },
        [`/repos/o/app/compare/${shipped}...${older}`]: { status: 'behind' },
      }),
    }).greenAfter(asked)
  expect(await answer([older, shipped])).toMatchObject({ ok: true, value: { sha: shipped } })
  expect(await answer([older])).toEqual({ ok: true, value: null })
})

test('github CI: the green run after a dropped one is a push run of the default branch on a commit that contains it', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const run = (head: string, conclusion = 'success') => ({
    path: '.github/workflows/demo.yml',
    status: 'completed',
    conclusion,
    head_sha: head,
    event: 'push',
  })
  const fetch = github({
    '/repos/o/app': { default_branch: 'master' },
    '/repos/o/app/actions/workflows/demo.yml/runs': { workflow_runs: [run('side'), run('s2')] },
    '/repos/o/app/compare/s1...side': { status: 'diverged' },
    '/repos/o/app/compare/s1...s2': { status: 'ahead' },
  })
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch })
  const asked = { repo: repo.path, sha: 's1', path: '.github/workflows/demo.yml', event: 'push' as const }
  expect(await ci.greenAfter(asked)).toMatchObject({ ok: true, value: { sha: 's2' } })
  const none = github({ '/repos/o/app/actions/workflows/demo.yml/runs': { workflow_runs: [run('s1')] } })
  expect(
    await githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: none }).greenAfter({
      ...asked,
      base: 'master',
    }),
  ).toEqual({ ok: true, value: null })
})

test('github CI: a run named by its id is read whatever its commit; a run GitHub lists none of is no run', async () => {
  const repo = await withOrigin('git@github.com:o/app.git')
  const fetch = github({
    '/repos/o/app/actions/runs/53146181589': {
      id: 53146181589,
      path: '.github/workflows/demo.yml@refs/heads/tmp',
      status: 'completed',
      conclusion: 'success',
      head_sha: 't1',
      event: 'pull_request',
    },
  })
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch })
  expect(await ci.workflowRuns({ repo: repo.path, shas: [], runIds: [53146181589, 111111111] })).toEqual({
    ok: true,
    value: [
      {
        path: '.github/workflows/demo.yml',
        status: 'completed',
        conclusion: 'success',
        sha: 't1',
        event: 'pull_request',
        id: 53146181589,
      },
    ],
  })
  const broken = (async (_input: string | URL | Request) => new Response('no', { status: 500 })) as typeof fetch
  expect(
    await githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: broken }).workflowRuns({
      repo: repo.path,
      shas: [],
      runIds: [53146181589],
    }),
  ).toMatchObject({ ok: false })
})

test('github CI: no pull request is missing; no token, no github origin and a failing github are errors', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const none = github({ '/repos/o/app/commits/c1/pulls': [] })
  expect(
    await githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: none }).ofShip({
      repo: repo.path,
      commits: ['c1'],
    }),
  ).toMatchObject({
    ok: true,
    value: { status: 'missing', pr: null, headSha: null },
  })
  const down = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github({}) })
  expect(await down.ofShip({ repo: repo.path, commits: ['c1'] })).toMatchObject({
    ok: false,
    error: { detail: 'github 404' },
  })
  const tokenless = githubCi({ token: null, apiUrl: 'https://api.example.test', fetch: none })
  expect(await tokenless.ofCommit({ repo: repo.path, sha: 'c1' })).toMatchObject({
    ok: false,
    error: { detail: 'no token' },
  })
  const local = await fresh()
  expect(
    await githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: none }).ofCommit({
      repo: local.path,
      sha: 'c1',
    }),
  ).toMatchObject({
    ok: false,
    error: { detail: expect.stringContaining('no github.com origin') },
  })
})

test('github CI: where the token may not read check runs, the commit’s Actions jobs stand in, and refused statuses stay an error', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const sha = 'a'.repeat(40)
  const routes: Record<string, unknown> = {
    '/repos/o/app/actions/runs': {
      workflow_runs: [{ id: 7, workflow_id: 5, event: 'pull_request', status: 'completed' }],
    },
    '/repos/o/app/actions/runs/7/jobs': {
      jobs: [{ name: 'build', head_sha: sha, status: 'completed', conclusion: 'success' }],
    },
    [`/repos/o/app/commits/${sha}/status`]: { sha, statuses: [] },
  }
  const refusing = (refused: string[], limited = false): typeof fetch => {
    const answer = github(routes)
    return (async (input: string | URL | Request, init?: RequestInit) =>
      refused.some((end) => new URL(String(input)).pathname.endsWith(end))
        ? new Response('Resource not accessible', {
            status: 403,
            ...(limited ? { headers: { 'x-ratelimit-remaining': '0' } } : {}),
          })
        : answer(input, init)) as typeof fetch
  }
  const logged: string[] = []
  const read = (fetch: typeof globalThis.fetch) =>
    githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch, log: (line) => logged.push(line) }).ofCommit({
      repo: repo.path,
      sha,
    })
  const green = { ok: true, value: { status: 'green', url: null, reason: null } } as const
  expect(await read(refusing(['/check-runs']))).toEqual(green)
  // a red status unseen would read as green, so no verdict without them
  expect(await read(refusing(['/check-runs', '/status']))).toMatchObject({
    ok: false,
    error: { kind: 'refused', detail: 'github 403 (commit statuses)' },
  })
  expect(logged).toEqual(['github ci: o/app status 403, its commit statuses are unseen until a restart'])
  // Actions refused too is the token not seeing the checks, never a missing or green CI
  expect(await read(refusing(['/check-runs', '/actions/runs']))).toMatchObject({
    ok: false,
    error: { kind: 'refused', detail: 'github 403' },
  })
  expect(await read(refusing(['/check-runs'], true))).toMatchObject({
    ok: false,
    error: { kind: 'timeout', detail: 'github 403 (rate limited)' },
  })
  routes['/repos/o/app/actions/runs'] = { workflow_runs: [] }
  expect(await read(refusing(['/check-runs']))).toMatchObject({
    ok: true,
    value: { status: 'missing', reason: 'no Actions job or commit status (check runs were refused)' },
  })
  logged.length = 0
  routes[`/repos/o/app/commits/${sha}/check-runs`] = {
    check_runs: Array.from({ length: 100 }, (_, i) => ({
      name: `job ${i}`,
      head_sha: sha,
      status: 'completed',
      conclusion: 'success',
    })),
  }
  expect(await read(refusing([]))).toEqual(green)
  expect(logged).toEqual(['github ci: o/app a full page of checks, more may be unseen'])
})

test('github CI: a check run with a conclusion and a completed_at is finished, whatever its status still says', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const run = (status: string, completed_at: string | null) => ({
    name: 'warm',
    head_sha: 'c1',
    status,
    conclusion: 'success',
    completed_at,
  })
  const routes: Record<string, unknown> = { '/repos/o/app/commits/c1/status': { sha: 'c1', statuses: [] } }
  const ofCommit = (check: unknown) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({ ...routes, '/repos/o/app/commits/c1/check-runs': { check_runs: [check] } }),
    }).ofCommit({ repo: repo.path, sha: 'c1' })
  expect(await ofCommit(run('in_progress', '2026-01-01T12:00:00Z'))).toEqual({
    ok: true,
    value: { status: 'green', url: null, reason: null },
  })
  expect(await ofCommit(run('in_progress', null))).toEqual({
    ok: true,
    value: { status: 'running', url: null, reason: 'warm is still running', unfinished: ['warm'] },
  })
})

test('github CI: a commit status counts beside the check runs; a head with a pending status is running', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const fetch = github({
    '/repos/o/app/commits/s1/check-runs': {
      check_runs: [{ name: 'build', head_sha: 'h9', status: 'completed', conclusion: 'success' }],
    },
    '/repos/o/app/commits/s1/status': {
      sha: 's1',
      statuses: [{ context: 'lint', state: 'pending', target_url: 'https://x/lint' }],
    },
  })
  expect(
    await githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch }).ofCommit({ repo: repo.path, sha: 's1' }),
  ).toEqual({
    ok: true,
    value: { status: 'running', url: 'https://x/lint', reason: 'lint is still running', unfinished: ['lint'] },
  })
})

test('the ci check reads the landed commit; a CI that cannot be read does not hold the watch; unset reads nothing', async () => {
  const repo = await fresh()
  const asked: string[] = []
  const ci: Ci = {
    ofShip: async () => err(portError('refused', 'unused')),
    ofCommit: async ({ sha }) => {
      asked.push(sha)
      return ok({ status: 'red', url: null, reason: 'build failure' })
    },
    workflowRuns: async () => err(portError('unreadable', 'github 502')),
    greenAfter: async () => err(portError('unreadable', 'github 502')),
    ofParent: async () => err(portError('unreadable', 'github 502')),
    clearedBy: async () => err(portError('unreadable', 'github 502')),
    coveredBy: async () => ok(null),
  }
  const now = '2026-01-01T12:05:00.000Z'
  const input = {
    repo: repo.path,
    makeVerify: false,
    probes: [],
    ci: { landedAt: 'abcdef0123', mergedAt: '2026-01-01T12:00:00.000Z', now },
  }
  expect(checks(await new MakeAndProbes({ ci }).run(input, signal()))).toEqual([
    { name: 'ci', ok: false, detail: 'build failure for abcdef0' },
  ])
  expect(asked).toEqual(['abcdef0123'])
  // The merged commit is the one asked after, not the tip a later commit moved.
  asked.length = 0
  await new MakeAndProbes({ ci }).run({ ...input, ci: { ...input.ci, mergedSha: '1234567890' } }, signal())
  expect(asked).toEqual(['1234567890'])
  const unread: Ci = { ...ci, ofCommit: async () => err(portError('refused', 'no token')) }
  expect(checks(await new MakeAndProbes({ ci: unread, wait }).run(input, signal()))).toEqual([
    { name: 'ci', ok: true, unread: true, unreadCode: 'no_token', detail: 'CI was not read: no token' },
  ])
  expect(checks(await new MakeAndProbes({ ci }).run({ ...input, ci: undefined }, signal()))).toEqual([])
})

test('a CI that cannot be read is read once more after a wait: a second read that works leaves the check read', async () => {
  const repo = await fresh()
  waits.length = 0
  let reads = 0
  const ci: Ci = {
    ofShip: async () => err(portError('refused', 'unused')),
    ofCommit: async () => {
      reads++
      return reads === 1 ? err(portError('unreadable', 'github 502')) : ok({ status: 'green', url: null, reason: null })
    },
    workflowRuns: async () => err(portError('unreadable', 'github 502')),
    greenAfter: async () => err(portError('unreadable', 'github 502')),
    ofParent: async () => err(portError('unreadable', 'github 502')),
    clearedBy: async () => ok(null),
    coveredBy: async () => ok(null),
  }
  const input = {
    repo: repo.path,
    makeVerify: false,
    probes: [],
    ci: { landedAt: 'abcdef0123', mergedAt: '2026-01-01T12:00:00.000Z', now: '2026-01-01T12:05:00.000Z' },
  }
  expect(checks(await new MakeAndProbes({ ci, wait }).run(input, signal()))).toEqual([
    { name: 'ci', ok: true, detail: 'CI green for abcdef0' },
  ])
  expect(reads).toBe(2)
  expect(waits).toEqual([60_000])
  // a read that fails twice stays unread, coded read_error, after exactly one more try
  reads = 0
  const broken: Ci = {
    ...ci,
    ofCommit: async () => {
      reads++
      return err(portError('unreadable', 'github 502'))
    },
  }
  expect(checks(await new MakeAndProbes({ ci: broken, wait }).run(input, signal()))).toEqual([
    { name: 'ci', ok: true, unread: true, unreadCode: 'read_error', detail: 'CI was not read: github 502' },
  ])
  expect(reads).toBe(2)
  // a read that worked the first time is not waited for
  waits.length = 0
  const green: Ci = { ...ci, ofCommit: async () => ok({ status: 'green', url: null, reason: null }) }
  await new MakeAndProbes({ ci: green, wait }).run(input, signal())
  expect(waits).toEqual([])
  // the server stopping ends the wait and the second read is not made
  reads = 0
  const stopping = new AbortController()
  const stops = async () => stopping.abort()
  await new MakeAndProbes({ ci: broken, wait: stops }).run(input, stopping.signal)
  expect(reads).toBe(1)
})

test('the ci check: a commit with no run passes on a later commit that contains it and has a green run; else it is unread as no_run', async () => {
  const repo = await fresh()
  let covering: Awaited<ReturnType<Ci['coveredBy']>> = ok('fedcba9876')
  const ci: Ci = {
    ofShip: async () => err(portError('refused', 'unused')),
    ofCommit: async () => ok({ status: 'missing', url: null, reason: 'no check ran' }),
    workflowRuns: async () => err(portError('unreadable', 'github 502')),
    greenAfter: async () => err(portError('unreadable', 'github 502')),
    ofParent: async () => err(portError('unreadable', 'github 502')),
    clearedBy: async () => ok(null),
    coveredBy: async () => covering,
  }
  const input = {
    repo: repo.path,
    makeVerify: false,
    probes: [],
    ci: { landedAt: 'abcdef0123', mergedAt: '2026-01-01T12:00:00.000Z', now: '2026-01-01T12:15:00.000Z' },
  }
  const run = async () => checks(await new MakeAndProbes({ ci, wait }).run(input, signal()))
  expect(await run()).toEqual([
    {
      name: 'ci',
      ok: true,
      detail: 'no CI run for abcdef0, covered by fedcba9: a later commit that contains it, CI green',
    },
  ])
  const unread = {
    name: 'ci',
    ok: true,
    unread: true,
    unreadCode: 'no_run' as const,
    detail: 'CI not read: no CI run found for abcdef0',
  }
  covering = ok(null)
  expect(await run()).toEqual([unread])
  covering = err(portError('unreadable', 'github 502'))
  expect(await run()).toEqual([unread])
})

test('github CI: coveredBy is the first later commit of the branch with a green CI; none green is null', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const log = [
    { sha: 'c3', parents: [{ sha: 'c2' }] },
    { sha: 'c2', parents: [{ sha: 'c1' }] },
    { sha: 'c1', parents: [{ sha: 'm' }] },
  ]
  const runs = (conclusion: string) => ({
    check_runs: [{ name: 'ci', head_sha: 'x', status: 'completed', conclusion, html_url: 'https://x/r' }],
  })
  const ci = (verdicts: Record<string, unknown>) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({
        '/repos/o/app/commits': log,
        ...Object.fromEntries(
          ['c1', 'c2', 'c3'].flatMap((sha) => [
            [`/repos/o/app/commits/${sha}/check-runs`, verdicts[sha] ?? { check_runs: [] }],
            [`/repos/o/app/commits/${sha}/status`, { sha, statuses: [] }],
          ]),
        ),
      }),
    })
  const asked = { repo: repo.path, sha: 'm' }
  expect(await ci({ c2: runs('failure'), c3: runs('success') }).coveredBy(asked)).toEqual({ ok: true, value: 'c3' })
  expect(await ci({ c1: runs('success'), c3: runs('success') }).coveredBy(asked)).toEqual({ ok: true, value: 'c1' })
  expect(await ci({ c2: runs('failure') }).coveredBy(asked)).toEqual({ ok: true, value: null })
})

test('github CI: a full run speaks for the commit its name says, not for the tip GitHub files it under', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const [tip, tested, red] = ['c'.repeat(40), 'b'.repeat(40), 'a'.repeat(40)]
  const job = (conclusion: string, sha: string) => ({
    name: 'unit',
    head_sha: sha,
    status: 'completed',
    conclusion,
    html_url: 'https://github.com/o/app/actions/runs/50/job/1',
  })
  const ci = (conclusion: string) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({
        '/repos/o/app/commits': [
          { sha: tip, parents: [{ sha: tested }] },
          { sha: tested, parents: [{ sha: red }] },
        ],
        // GitHub shows the run's checks on the tip, and none on the commit it tested
        [`/repos/o/app/commits/${tip}/check-runs`]: { check_runs: [job(conclusion, tip)] },
        [`/repos/o/app/commits/${tip}/status`]: { sha: tip, statuses: [] },
        [`/repos/o/app/commits/${tested}/check-runs`]: { check_runs: [] },
        [`/repos/o/app/commits/${tested}/status`]: { sha: tested, statuses: [] },
        '/repos/o/app/actions/workflows/full.yml/runs': {
          workflow_runs: [
            {
              id: 50,
              workflow_id: 9,
              event: 'workflow_dispatch',
              status: 'completed',
              conclusion,
              head_sha: tip,
              display_title: `CI full run of ${tested}`,
            },
          ],
        },
        '/repos/o/app/actions/runs/50/jobs': { jobs: [job(conclusion, tip)] },
        '/repos/o/app/actions/runs': { workflow_runs: [] },
      }),
    })
  const asked = { repo: repo.path, sha: red }
  expect(await ci('success').coveredBy(asked)).toEqual({ ok: true, value: tested })
  expect(await ci('failure').coveredBy(asked)).toEqual({ ok: true, value: null })
  expect(await ci('failure').ofCommit({ repo: repo.path, sha: tip })).toMatchObject({ value: { status: 'missing' } })
  expect(await ci('failure').ofCommit({ repo: repo.path, sha: tested })).toMatchObject({ value: { status: 'red' } })
})

test("github CI: a commit's own CI is what landing it started, and no scheduled or hand-started job", async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const sha = 'd'.repeat(40)
  const job = (name: string, run: number) => ({
    name,
    head_sha: sha,
    status: 'completed',
    conclusion: 'success',
    html_url: `https://github.com/o/app/actions/runs/${run}/job/1`,
  })
  const run = (id: number, event: string) => ({
    id,
    workflow_id: id,
    event,
    status: 'completed',
    conclusion: 'success',
  })
  const ci = (check_runs: unknown[]) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({
        [`/repos/o/app/commits/${sha}/check-runs`]: { check_runs },
        [`/repos/o/app/commits/${sha}/status`]: { sha, statuses: [] },
        '/repos/o/app/actions/runs': {
          workflow_runs: [run(1, 'push'), run(2, 'schedule'), run(3, 'workflow_dispatch'), run(4, 'workflow_run')],
        },
      }),
    })
  const own = (check_runs: unknown[]) => ci(check_runs).ofCommit({ repo: repo.path, sha, ownOnly: true })
  const started = [job('start', 2), job('full', 3)]
  expect(await own(started)).toMatchObject({ value: { status: 'missing' } })
  expect(await own([...started, job('static', 1)])).toMatchObject({ value: { status: 'green' } })
  const deploy = { ...job('deploy', 4), conclusion: 'failure' }
  expect(await own([...started, job('static', 1), deploy])).toMatchObject({ value: { status: 'red' } })
})

test('the ci check: a red already on the first parent with the same failing check is inherited; any other parent leaves it the change’s', async () => {
  const repo = await fresh()
  const asked: string[] = []
  let parent: Awaited<ReturnType<Ci['ofParent']>> = ok({ status: 'red', url: null, reason: 'build failure' })
  let cleared: Awaited<ReturnType<Ci['clearedBy']>> = ok(null)
  const ci: Ci = {
    ofShip: async () => err(portError('refused', 'unused')),
    ofCommit: async () => ok({ status: 'red', url: 'https://x/run/2', reason: 'build failure' }),
    workflowRuns: async () => err(portError('unreadable', 'github 502')),
    greenAfter: async () => err(portError('unreadable', 'github 502')),
    ofParent: async ({ sha }) => {
      asked.push(sha)
      return parent
    },
    clearedBy: async () => cleared,
    coveredBy: async () => ok(null),
  }
  const input = {
    repo: repo.path,
    makeVerify: false,
    probes: [],
    ci: {
      landedAt: 'abcdef0123',
      mergedSha: '1234567890',
      mergedAt: '2026-01-01T12:00:00.000Z',
      now: '2026-01-01T12:05:00.000Z',
    },
  }
  const run = async () => checks(await new MakeAndProbes({ ci }).run(input, signal()))
  expect(await run()).toEqual([
    {
      name: 'ci',
      ok: false,
      inherited: true,
      detail: 'build failure for 1234567 (https://x/run/2), already red on the commit before it',
    },
  ])
  expect(asked).toEqual(['1234567890'])
  const mine = { name: 'ci', ok: false, detail: 'build failure for 1234567 (https://x/run/2)' }
  parent = ok({ status: 'green', url: null, reason: null })
  expect(await run()).toEqual([mine])
  parent = ok({ status: 'red', url: null, reason: 'lint failure' })
  expect(await run()).toEqual([mine])
  parent = ok({ status: 'running', url: null, reason: 'build is still running' })
  expect(await run()).toEqual([mine])
  parent = err(portError('unreadable', 'github 502'))
  expect(await run()).toEqual([mine])
  // a red a later commit has cleared is a pass that names it, and the parent is not asked
  asked.length = 0
  cleared = ok('fedcba9876')
  expect(await run()).toEqual([
    {
      name: 'ci',
      ok: true,
      detail: 'build failure for 1234567 (https://x/run/2), cleared by fedcba9, a later commit that contains it',
    },
  ])
  expect(asked).toEqual([])
  cleared = ok(null)
  // a green commit asks nothing of its parent
  asked.length = 0
  const green: Ci = { ...ci, ofCommit: async () => ok({ status: 'green', url: null, reason: null }) }
  await new MakeAndProbes({ ci: green }).run(input, signal())
  expect(asked).toEqual([])
})

test('github CI: a finished job still listed in_progress is read by its steps; one with a step to come stays running', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const job = (id: number) => ({
    name: `job${id}`,
    head_sha: 's',
    status: 'in_progress',
    conclusion: null,
    html_url: `https://github.com/o/app/actions/runs/1/job/${id}`,
  })
  const step = (name: string, conclusion: string | null) => ({
    name,
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
  })
  const ciOfJobs = (second: unknown) =>
    githubCi({
      token: 't',
      apiUrl: 'https://api.example.test',
      fetch: github({
        '/repos/o/app/commits/s/check-runs': { check_runs: [job(1), job(2)] },
        '/repos/o/app/commits/s/status': { sha: 's', statuses: [] },
        '/repos/o/app/actions/jobs/1': {
          status: 'in_progress',
          steps: [step('test', 'success'), step('Complete job', 'success')],
        },
        '/repos/o/app/actions/jobs/2': second,
      }),
    }).ofCommit({ repo: repo.path, sha: 's' })
  const ended = { status: 'in_progress', steps: [step('test', 'success'), step('Complete job', 'success')] }
  expect(await ciOfJobs(ended)).toMatchObject({ ok: true, value: { status: 'green' } })
  const failed = { status: 'in_progress', steps: [step('test', 'failure'), step('Complete job', 'success')] }
  expect(await ciOfJobs(failed)).toMatchObject({ ok: true, value: { status: 'red', reason: 'job2 failure' } })
  const running = { status: 'in_progress', steps: [step('setup', 'success'), step('test', null)] }
  expect(await ciOfJobs(running)).toMatchObject({ ok: true, value: { status: 'running' } })
})

test('github CI: the parent is the first parent of the commit; a commit with none is an error', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const fetch = github({
    '/repos/o/app/commits/s1': { parents: [{ sha: 'p1' }, { sha: 'p2' }] },
    '/repos/o/app/commits/p1/check-runs': {
      check_runs: [
        { name: 'build', head_sha: 'p1', status: 'completed', conclusion: 'failure', html_url: 'https://x/b' },
      ],
    },
    '/repos/o/app/commits/p1/status': { sha: 'p1', statuses: [] },
    '/repos/o/app/commits/root': { parents: [] },
  })
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch })
  expect(await ci.ofParent({ repo: repo.path, sha: 's1' })).toEqual({
    ok: true,
    value: { status: 'red', url: 'https://x/b', reason: 'build failure', failed: ['build'] },
  })
  expect(await ci.ofParent({ repo: repo.path, sha: 'root' })).toMatchObject({ ok: false })
  expect(await ci.ofParent({ repo: repo.path, sha: 'gone' })).toMatchObject({
    ok: false,
    error: { detail: 'github 404' },
  })
})

test('github CI: a red commit is cleared by a later commit of the branch that contains it and ran the failed check green', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const run = (name: string, conclusion: string) => ({ name, head_sha: 'x', status: 'completed', conclusion })
  const commit = (sha: string, ...parents: string[]) => ({ sha, parents: parents.map((parent) => ({ sha: parent })) })
  const ciOfCommits = (
    log: unknown[],
    runs: Record<string, ReturnType<typeof run>[]>,
    seen: string[] = [],
    statuses: Record<string, { context: string; state: string }[]> = {},
  ) => {
    const routes: Record<string, unknown> = { '/repos/o/app/commits': log }
    for (const [sha, check_runs] of Object.entries(runs)) {
      routes[`/repos/o/app/commits/${sha}/check-runs`] = { check_runs }
      routes[`/repos/o/app/commits/${sha}/status`] = { sha, statuses: statuses[sha] ?? [] }
    }
    return githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(routes, seen) })
  }
  const red = [run('matrix (7/8)', 'failure'), run('lint', 'success')]
  const log = [commit('c4', 'c3'), commit('c3', 'c2'), commit('c2', 'red'), commit('red', 'old'), commit('old')]
  // c2 skipped the failed check (a CI that runs a selection); c3 ran it under another shard count and passed
  const runs = {
    red,
    c2: [run('lint', 'success'), run('matrix (1/8)', 'skipped')],
    c3: [run('matrix (1/2)', 'success'), run('matrix (2/2)', 'success')],
    c4: [run('matrix (1/2)', 'success')],
  }
  const asked = { repo: repo.path, sha: 'red' }
  expect(await ciOfCommits(log, runs).clearedBy(asked)).toEqual({ ok: true, value: 'c3' })
  const stillRed = { ...runs, c3: [run('matrix (1/2)', 'failure')], c4: [run('lint', 'success')] }
  expect(await ciOfCommits(log, stillRed).clearedBy(asked)).toEqual({ ok: true, value: null })
  // a red commit the branch does not hold is cleared by nothing, and no later commit's CI is read
  const seen: string[] = []
  const elsewhere = [commit('c4', 'old'), commit('old')]
  expect(await ciOfCommits(elsewhere, runs, seen).clearedBy(asked)).toEqual({ ok: true, value: null })
  expect(seen.some((path) => path.includes('c4'))).toBe(false)
  // a commit a merge brought in is contained by the merge commit
  const merged = [commit('m', 'old', 'red'), commit('old')]
  expect(await ciOfCommits(merged, { red, m: [run('matrix (7/8)', 'success')] }).clearedBy(asked)).toEqual({
    ok: true,
    value: 'm',
  })
  // a verdict posted as a status on a newer head, whose own run is still going, counts for the commit that ran green
  const relayed = {
    red: [run('ci', 'failure')],
    c2: [run('ci', 'success')],
    c3: [run('ci', 'success'), { name: 'unit', head_sha: 'c3', status: 'in_progress', conclusion: '' }],
    c4: [],
  }
  const verdicts = {
    red: [{ context: 'full-suite', state: 'failure' }],
    c3: [{ context: 'full-suite', state: 'success' }],
  }
  expect(await ciOfCommits(log, relayed, [], verdicts).clearedBy(asked)).toEqual({ ok: true, value: 'c2' })
  // no later commit passed it: still red
  expect(await ciOfCommits(log, relayed, [], { red: verdicts.red }).clearedBy(asked)).toEqual({ ok: true, value: null })
  // a green commit that passed none of the red checks borrows nothing
  const unrelated = {
    red: [run('ci', 'failure')],
    c2: [run('lint', 'success')],
    c3: [run('ci', 'success'), run('lint', 'failure')],
    c4: [],
  }
  expect(await ciOfCommits(log, unrelated).clearedBy(asked)).toEqual({ ok: true, value: null })
  // two workflows name a job alike: the one that skipped it does not undo the one that ran it green
  const both = { red, c2: [run('matrix', 'skipped'), run('matrix (7/8)', 'success')], c3: [], c4: [] }
  expect(await ciOfCommits(log, both).clearedBy(asked)).toEqual({ ok: true, value: 'c2' })
  // a search past its time is unread, never "none cleared it"
  const late = githubCi({
    token: 't',
    apiUrl: 'https://api.example.test',
    clearanceMs: 0,
    fetch: github({
      '/repos/o/app/commits': log,
      '/repos/o/app/commits/red/check-runs': { check_runs: red },
      '/repos/o/app/commits/red/status': { sha: 'red', statuses: [] },
    }),
  })
  expect(await late.clearedBy(asked)).toMatchObject({ ok: false, error: { kind: 'timeout' } })
  // a later commit whose CI cannot be read is an error, never a clearance
  expect(await ciOfCommits(log, { red }).clearedBy(asked)).toMatchObject({ ok: false })
})

test('github CI: a red is cleared by the last green run of the failed check workflow, far past the commits read', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const check = (conclusion: string) => ({
    name: 'lab-room',
    head_sha: 'x',
    status: 'completed',
    conclusion,
    html_url: 'https://github.com/o/app/actions/runs/7/job/1',
  })
  const run = 'https://github.com/o/app/actions/runs'
  const passed = { name: 'polish', head_sha: 'x', status: 'completed', conclusion: 'success', html_url: '' }
  const routes: Record<string, unknown> = {
    '/repos/o/app': { default_branch: 'master' },
    // the branch has moved on so far that the red commit is not in the pages read
    '/repos/o/app/commits': [{ sha: 'tip', parents: [] }],
    '/repos/o/app/actions/runs/7': { workflow_id: 9 },
    '/repos/o/app/actions/workflows/9/runs': {
      workflow_runs: [{ path: '.github/workflows/nightly.yml', head_sha: 'green' }],
    },
    '/repos/o/app/compare/red...green': { status: 'ahead' },
    '/repos/o/app/commits/red/check-runs': { check_runs: [check('failure')] },
    '/repos/o/app/commits/red/status': { sha: 'red', statuses: [] },
    '/repos/o/app/commits/green/check-runs': { check_runs: [check('success')] },
    '/repos/o/app/commits/green/status': { sha: 'green', statuses: [] },
  }
  const cleared = () =>
    githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(routes), log: () => {} }).clearedBy({
      repo: repo.path,
      sha: 'red',
    })
  expect(await cleared()).toEqual({ ok: true, value: 'green' })
  // a green run on a commit that does not hold the red clears nothing
  routes['/repos/o/app/compare/red...green'] = { status: 'diverged' }
  expect(await cleared()).toEqual({ ok: true, value: null })
  // a green run whose CI cannot be read is unread, never "still red"; the window is searched all the same
  routes['/repos/o/app/compare/red...green'] = { status: 'ahead' }
  delete routes['/repos/o/app/commits/green/check-runs']
  expect(await cleared()).toMatchObject({ ok: false, error: { detail: 'github 404' } })
  // a second failed check whose workflow cannot be read does not drop the first one's green run
  routes['/repos/o/app/commits/green/check-runs'] = { check_runs: [check('success'), passed] }
  routes['/repos/o/app/commits/red/check-runs'] = {
    check_runs: [check('failure'), { ...passed, conclusion: 'failure', html_url: `${run}/8/job/2` }],
  }
  expect(await cleared()).toEqual({ ok: true, value: 'green' })
  routes['/repos/o/app/commits/red/check-runs'] = { check_runs: [check('failure')] }
  delete routes['/repos/o/app/actions/workflows/9/runs']
  routes['/repos/o/app/commits'] = [{ sha: 'next', parents: [{ sha: 'red' }] }]
  routes['/repos/o/app/commits/next/check-runs'] = { check_runs: [check('success')] }
  routes['/repos/o/app/commits/next/status'] = { sha: 'next', statuses: [] }
  expect(await cleared()).toEqual({ ok: true, value: 'next' })
})

test('github CI: a red only a dispatch runs is cleared by an older green dispatch that short pushes crowd out', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const check = (conclusion: string) => ({
    name: 'quality-matrix (4/4)',
    head_sha: 'x',
    status: 'completed',
    conclusion,
    html_url: 'https://github.com/o/app/actions/runs/7/job/1',
  })
  const nightly = { workflow_runs: [{ path: '.github/workflows/ci.yml', head_sha: 'c26' }] }
  const pushes = { workflow_runs: [{ path: '.github/workflows/ci.yml', head_sha: 'c40' }] }
  // 40 later commits, newest first: c26 is past the 20 oldest and before the 10 newest
  const log = Array.from({ length: 40 }, (_, i) => ({ sha: `c${40 - i}`, parents: [{ sha: `c${39 - i}` }] }))
  log[39] = { sha: 'c1', parents: [{ sha: 'red' }] }
  const routes: Record<string, unknown> = {
    '/repos/o/app': { default_branch: 'master' },
    '/repos/o/app/commits': log,
    '/repos/o/app/actions/runs/7': { workflow_id: 9, event: 'workflow_dispatch' },
    '/repos/o/app/compare/red...c26': { status: 'ahead' },
    '/repos/o/app/compare/red...c40': { status: 'ahead' },
  }
  const statuses = (sha: string) => ({ sha, statuses: [] })
  for (const sha of ['red', ...log.map((one) => one.sha)]) {
    routes[`/repos/o/app/commits/${sha}/check-runs`] = { check_runs: [] }
    routes[`/repos/o/app/commits/${sha}/status`] = statuses(sha)
  }
  routes['/repos/o/app/commits/red/check-runs'] = { check_runs: [check('failure')] }
  const answer = github(routes)
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname !== '/repos/o/app/actions/workflows/9/runs') return answer(input)
    return Response.json(url.searchParams.get('event') === 'workflow_dispatch' ? nightly : pushes)
  }) as typeof globalThis.fetch
  const cleared = () =>
    githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch, log: () => {} }).clearedBy({
      repo: repo.path,
      sha: 'red',
    })
  routes['/repos/o/app/commits/c26/check-runs'] = { check_runs: [check('success')] }
  expect(await cleared()).toEqual({ ok: true, value: 'c26' })
  routes['/repos/o/app/commits/c26/check-runs'] = { check_runs: [check('failure')] }
  expect(await cleared()).toEqual({ ok: true, value: null })
})

test('agw review: only a covered commit at standard or deep makes a range with a light leftover reviewed', async () => {
  const sha = (c: string) => c.repeat(40)
  const statusOf = async (required: string) => {
    const review = agw({
      route: { exitCode: 0, stdout: JSON.stringify({ tier: required }) },
      covered: {
        exitCode: 0,
        stdout: JSON.stringify({
          covered: false,
          commits: [
            { sha: sha('a'), subject: 'x', required, coveredBy: 'rv_1' },
            { sha: sha('c'), subject: 'z', required: 'light', coveredBy: null },
          ],
          uncovered: [sha('c')],
        }),
      },
    })
    const read = await review.read({ repo: '/r', ranges: [range] })
    return reviewOf({ ranges: [range], read: read.ok ? read.value : null, problem: null }).status
  }
  expect(await statusOf('deep')).toBe('covered')
  expect(await statusOf('standard')).toBe('covered')
  expect(await statusOf('light')).toBe('not_required')
})

test('agw review: the covering jobs of a range are named, each once, and each thread’s record is read from the ledger', async () => {
  const sha = (c: string) => c.repeat(40)
  const review = agw({
    route: { exitCode: 0, stdout: JSON.stringify({ tier: 'standard' }) },
    covered: {
      exitCode: 0,
      stdout: JSON.stringify({
        covered: true,
        commits: [
          { sha: sha('a'), subject: 'x', required: 'standard', coveredBy: 'rv_1' },
          { sha: sha('b'), subject: 'y', required: 'light', coveredBy: 'rv_1' },
          { sha: sha('c'), subject: 'z', required: 'light', coveredBy: null },
        ],
        uncovered: [],
      }),
    },
    status: {
      exitCode: 0,
      stdout: JSON.stringify({
        job: {
          id: 'rv_1',
          thread: 'th_1',
          threadKey: 'factory-9',
          round: 2,
          tier: 'standard',
          outcome: 'clean',
          seat: { model: 'sonnet', effort: 'medium' },
          createdAt: '2026-11-17T10:00:00.000Z',
          submittedAt: '2026-11-17T10:00:40.000Z',
        },
        findings: [
          { tag: 'important', disposition: 'fixed' },
          { tag: 'nit', disposition: 'intentional' },
          { tag: 'nit', disposition: 'wrong' },
          { tag: 'nit', disposition: 'open' },
        ],
      }),
    },
  })
  const read = await review.read({ repo: '/r', ranges: [range] })
  expect(read).toMatchObject({ ok: true, value: { jobs: ['rv_1'] } })
  expect(await review.threads({ repo: '/r', jobs: ['rv_1', 'rv_1'] })).toEqual({
    ok: true,
    value: [
      {
        thread: 'th_1',
        key: 'factory-9',
        job: 'rv_1',
        tier: 'standard',
        rounds: 2,
        outcome: 'clean',
        routed: { model: 'sonnet', effort: 'medium' },
        startedAt: '2026-11-17T10:00:00.000Z',
        wallMs: 40_000,
        findings: { total: 4, important: 1, applied: 1, declined: 2, open: 1 },
      },
    ],
  })
})

test('agw review: the ledger reads of a ship’s threads share a short limit of their own', async () => {
  const limits: number[] = []
  const run: Run = async (_cmd, timeoutMs) => {
    limits.push(timeoutMs)
    return { exitCode: 1, stdout: '' }
  }
  await new AgwReview({ bin: 'agw', run, now: () => 0 }).threads({ repo: '/r', jobs: ['rv_1', 'rv_2'] })
  expect(limits).toEqual([20_000, 20_000])
})

test('agw review: a job the ledger cannot answer for is left out of the threads, never an error', async () => {
  expect(await agw({}).threads({ repo: '/r', jobs: ['rv_1'] })).toEqual({ ok: true, value: [] })
})

/** A branch landed after a rebase that regenerated `table.txt`, with the record `factory land` leaves of it. */
const keptLand = async (extra: Record<string, string> = {}) => {
  const repo = await fresh()
  const commit = async (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) await Bun.write(`${repo.path}/${path}`, text)
    await repo.git('add', '-A')
    await repo.git('commit', '-q', '-m', message)
    return repo.git('rev-parse', 'HEAD')
  }
  const from = await commit('chore: table', { '.gitattributes': 'table.txt merge=generated\n', 'table.txt': 'z\n' })
  await repo.git('checkout', '-q', '-b', 'factory/7-1')
  const tip = await commit('feat: b', { b: 'b\n', 'table.txt': 'b\nz\n' })
  await repo.git('checkout', '-q', 'master')
  const base = await commit('feat: a', { a: 'a\n', 'table.txt': 'a\nz\n' })
  await repo.git('checkout', '-q', 'factory/7-1')
  await repo.git('-c', 'merge.generated.driver=true', 'rebase', '-q', 'master')
  const rebased = await repo.git('rev-parse', 'HEAD')
  const head = await commit('chore: regenerate after rebase', { 'table.txt': 'a\nb\nz\n', ...extra })
  await Bun.write(
    `${repo.path}/.git/factory-reviewed-tip/7.accepted`,
    `${JSON.stringify({ from, tip, head, base, renames: [] })}\n`,
  )
  const stale = [rebased, head]
  const run: Run = async (cmd, timeoutMs, options) => {
    if (cmd[0] !== 'agw') return runProcess(cmd, timeoutMs, options)
    if (cmd[2] === 'route') return { exitCode: 0, stdout: '{"tier":"standard"}' }
    const reviewed = cmd.includes(`${from}..${tip}`)
    return {
      exitCode: 0,
      stdout: JSON.stringify(
        reviewed
          ? {
              covered: true,
              commits: [{ sha: tip, subject: 'feat: b', required: 'standard', coveredBy: 'rv_1' }],
              uncovered: [],
            }
          : {
              covered: false,
              commits: stale.map((sha) => ({ sha, subject: 'feat: b', required: 'standard', reason: 'stale' })),
              uncovered: stale,
            },
      ),
    }
  }
  const review = new AgwReview({ bin: 'agw', run })
  return { read: (issue: number) => review.read({ repo: repo.path, ranges: [{ base, head }], issue }), base, head }
}

test('agw review: a landed range that differs from the reviewed one only in generated files is covered', async () => {
  const land = await keptLand()
  const read = await land.read(7)
  expect(read).toEqual({
    ok: true,
    value: { tier: 'standard', covered: true, uncovered: [], reviewed: true, jobs: ['rv_1'] },
  })
  const ranges = [{ base: land.base, head: land.head }]
  expect(reviewOf({ ranges, read: read.ok ? read.value : null, problem: null }).status).toBe('covered')
  // another Issue's record keeps nothing
  expect(await land.read(8)).toMatchObject({ ok: true, value: { covered: false } })
})

test('agw review: a change outside the generated files keeps no review', async () => {
  const land = await keptLand({ b: 'changed\n' })
  expect(await land.read(7)).toMatchObject({ ok: true, value: { covered: false } })
})

test('agw review: a squash of a head land had renamed counts through both records', async () => {
  const repo = await fresh()
  const commit = async (message: string, path: string) => {
    await Bun.write(`${repo.path}/${path}`, 'x\n')
    await repo.git('add', '-A')
    await repo.git('commit', '-q', '-m', message)
    return repo.git('rev-parse', 'HEAD')
  }
  const from = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', '-b', 'factory/7-1')
  const tip = await commit('feat: m', '1_way.sql')
  await repo.git('mv', '1_way.sql', '2_way.sql')
  await repo.git('commit', '-q', '--amend', '--no-edit')
  const renamed = await repo.git('rev-parse', 'HEAD')
  await repo.git('checkout', '-q', 'master')
  await repo.git('merge', '-q', '--squash', 'factory/7-1')
  await repo.git('commit', '-q', '-m', 'feat: m (#1)')
  const squash = await repo.git('rev-parse', 'HEAD')
  const records = [
    { from, tip, head: renamed, base: from, renames: [['1_way.sql', '2_way.sql']] },
    { from, tip: renamed, head: squash, base: from, renames: [] },
  ]
  await Bun.write(
    `${repo.path}/.git/factory-reviewed-tip/7.accepted`,
    records.map((record) => `${JSON.stringify(record)}\n`).join(''),
  )
  const run: Run = async (cmd, timeoutMs, options) => {
    if (cmd[0] !== 'agw') return runProcess(cmd, timeoutMs, options)
    if (cmd[2] === 'route') return { exitCode: 0, stdout: '{"tier":"deep"}' }
    const covered = cmd.includes(`${from}..${tip}`)
    const sha = covered ? tip : squash
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        covered,
        commits: [{ sha, subject: 'feat: m', required: 'deep', ...(covered ? { coveredBy: 'rv_1' } : {}) }],
        uncovered: covered ? [] : [sha],
      }),
    }
  }
  const read = await new AgwReview({ bin: 'agw', run }).read({
    repo: repo.path,
    ranges: [{ base: from, head: squash }],
    issue: 7,
  })
  expect(read).toMatchObject({ ok: true, value: { covered: true, uncovered: [], jobs: ['rv_1'] } })
})

test('the head stands for a merged commit of its tree: proven checks count as green, the rest are waited for', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const run = (name: string, conclusion: string | null) => ({
    name,
    head_sha: 'x',
    status: conclusion ? 'completed' : 'in_progress',
    conclusion,
  })
  const merged: ReturnType<typeof run>[] = []
  const routes = {
    '/repos/o/app/commits/m1/check-runs': { check_runs: merged },
    '/repos/o/app/commits/m1/status': { sha: 'm1', statuses: [] },
    '/repos/o/app/commits/abcdef0123/check-runs': { check_runs: [run('build', 'success'), run('test', 'success')] },
    '/repos/o/app/commits/abcdef0123/status': { sha: 'abcdef0123', statuses: [] },
  }
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(routes) })
  const ask = async (head?: { sha: string; pushOnly: boolean }) =>
    checks(
      await new MakeAndProbes({ ci }).run(
        {
          repo: repo.path,
          makeVerify: false,
          probes: [],
          ci: {
            landedAt: 'm1',
            mergedSha: 'm1',
            mergedAt: '2026-01-01T12:00:00.000Z',
            now: '2026-01-01T12:05:00.000Z',
            ...(head ? { head } : {}),
          },
        },
        signal(),
      ),
    )[0]
  const head = { sha: 'abcdef0123', pushOnly: false }

  // no check on the merged commit yet: at once, unless a workflow runs on push alone
  expect(await ask(head)).toMatchObject({ ok: true, detail: expect.stringContaining('by its head abcdef0') })
  expect(await ask({ ...head, pushOnly: true })).toMatchObject({ ok: false, blocked: true })
  expect(await ask()).toMatchObject({ ok: false, blocked: true })

  // the default branch's run of what the head ran is still running
  merged.push(run('build', null), run('test', 'failure'))
  expect(await ask(head)).toEqual({
    name: 'ci',
    ok: true,
    detail: "CI green for m1: same tree as the green head abcdef0, 2 check(s) counted by the head's run",
  })

  // a check only the default branch runs is waited for, and regresses when red
  merged.push(run('deploy', null))
  expect(await ask(head)).toMatchObject({ ok: false, blocked: true })
  merged[2] = run('deploy', 'failure')
  expect(await ask(head)).toMatchObject({ ok: false, detail: 'deploy failure for m1' })

  // unequal trees (no head given): today's answer
  expect(await ask()).toMatchObject({ ok: false, detail: 'test failure for m1' })
})

test('github CI: the ship compares the merged commit’s tree with the head’s; an unread tree says nothing', async () => {
  const repo = await withOrigin('https://github.com/o/app.git')
  const routes = {
    '/repos/o/app/commits/c1/pulls': [
      { number: 9, merged_at: '2026-01-01T00:00:00Z', head: { sha: 'h9' }, base: { ref: 'main' } },
    ],
    '/repos/o/app/commits/h9/check-runs': { check_runs: [] },
    '/repos/o/app/commits/h9/status': { sha: 'h9', statuses: [] },
    '/repos/o/app/commits/h9': { commit: { tree: { sha: 't1' } } },
    '/repos/o/app/commits/same': { commit: { tree: { sha: 't1' } } },
    '/repos/o/app/commits/other': { commit: { tree: { sha: 't2' } } },
  }
  const ci = githubCi({ token: 't', apiUrl: 'https://api.example.test', fetch: github(routes) })
  const of = async (mergedSha: string) => {
    const read = await ci.ofShip({ repo: repo.path, commits: ['c1'], mergedSha })
    return read.ok ? { base: read.value.base, sameTree: read.value.sameTree } : null
  }
  expect(await of('same')).toEqual({ base: 'main', sameTree: true })
  expect(await of('other')).toEqual({ base: 'main', sameTree: false })
  expect(await of('gone')).toEqual({ base: 'main', sameTree: undefined })
})
