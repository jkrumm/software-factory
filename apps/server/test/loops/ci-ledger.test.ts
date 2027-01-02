import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { githubCiAttempt, githubCiJobs, githubCiLedger, githubCiReds } from '../../src/adapters/selfwatch/github.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import { ciLedgerLoop, ciLedgerPass, releasedBy } from '../../src/app/loops/ci-ledger.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { CiJobs, CiLedgerAttempt, CiLedgerRuns, CiPublished, CiReds } from '../../src/domains/improve/ports.ts'
import type { LoopStore } from '../../src/app/loops/stores.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

/** The CI ledger: GitHub's runs as the adapter maps them, and what a pass stores, repeats and prunes, on a real Postgres. */
let db: TestCluster
const NOW = new Date('2026-11-07T12:00:00Z')
const projects = async () => ['app']
const DAY = 24 * 3_600_000
const clock = { now: () => NOW }

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

/** No transaction: the stores run straight on the cluster. */
const uow: UnitOfWork<{ loops: LoopStore }> = {
  run: (work) => work({ loops: postgresLoopStore(db.sql) }),
  inTransaction: () => false,
}

/** An attempt read that is never asked for: no run in the test was rerun. */
const noAttempt: CiLedgerAttempt = async () => ok(null)

/** A jobs read that finds a run with no job that ran. */
const noJobs: CiJobs = async () =>
  ok({
    jobs: 0,
    jobMinutes: 0,
    firstStartedAt: null,
    spans: [],
    longestWaitSeconds: null,
    selfHosted: false,
    stoodIn: false,
    jobTimes: [],
    slowestJob: null,
    deployedNothing: false,
  })

/** A repo that publishes no GitHub release. */
const noReleases: CiPublished = async () => ok({ at: [], from: null })

/** A logs read that is never asked for: no run in the test ended red, or none of its jobs did. */
const noReds: CiReds = { failedJobs: async () => ok([]), failedTests: async () => ok([]) }

const github = (runs: unknown[], calls: string[] = []) =>
  githubCiLedger({
    token: 't',
    apiUrl: 'https://api.example.test',
    locate: async (repo) => ok(`/work/${repo}`),
    run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
    fetch: (async (input: Request | string | URL) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      calls.push(`${url.pathname}${url.search}`)
      return Response.json({ workflow_runs: runs })
    }) as unknown as typeof fetch,
  })

const githubAttempt = (answer: unknown, calls: string[] = []) =>
  githubCiAttempt({
    token: 't',
    apiUrl: 'https://api.example.test',
    locate: async (repo) => ok(`/work/${repo}`),
    run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
    fetch: (async (input: Request | string | URL) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      calls.push(url.pathname)
      return Response.json(answer)
    }) as unknown as typeof fetch,
  })

const run = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  name: ' CI ',
  path: '.github/workflows/ci.yml',
  event: 'pull_request',
  head_branch: 'factory/1-1',
  head_sha: 'abc123',
  conclusion: 'success',
  run_attempt: 1,
  created_at: '2026-11-07T10:00:00Z',
  run_started_at: '2026-11-07T10:02:00Z',
  updated_at: '2026-11-07T10:12:00Z',
  ...over,
})

describe('githubCiLedger', () => {
  test('maps a finished run with its queue and duration, a rerun from its own start, and leaves out a run with no end', async () => {
    const calls: string[] = []
    const read = await github(
      [
        run(1),
        run(2, { run_attempt: 2, run_started_at: '2026-11-07T11:00:00Z', updated_at: '2026-11-07T11:05:00Z' }),
        run(3, { conclusion: null }),
        run(4, { run_started_at: null }),
        // a clock that disagrees with itself is clamped, never refused
        run(5, { run_started_at: '2026-11-07T09:00:00Z', updated_at: '2026-11-07T08:00:00Z' }),
        run(6, { event: 'workflow_dispatch', display_title: `CI full run of ${'d'.repeat(40)}` }),
      ],
      calls,
    )('app', new Date('2026-11-01T00:00:00Z'))
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(
      read.value.map((r) => [r.runId, r.queuedAt.toISOString(), r.startedAt.toISOString(), r.finishedAt.toISOString()]),
    ).toEqual([
      [1, '2026-11-07T10:00:00.000Z', '2026-11-07T10:02:00.000Z', '2026-11-07T10:12:00.000Z'],
      [2, '2026-11-07T11:00:00.000Z', '2026-11-07T11:00:00.000Z', '2026-11-07T11:05:00.000Z'],
      [5, '2026-11-07T09:00:00.000Z', '2026-11-07T09:00:00.000Z', '2026-11-07T09:00:00.000Z'],
      [6, '2026-11-07T10:00:00.000Z', '2026-11-07T10:02:00.000Z', '2026-11-07T10:12:00.000Z'],
    ])
    expect(read.value.map((r) => r.testedSha)).toEqual(['abc123', 'abc123', 'abc123', 'd'.repeat(40)])
    expect(read.value[0]).toMatchObject({
      workflow: 'CI',
      workflowFile: 'ci.yml',
      headBranch: 'factory/1-1',
      headSha: 'abc123',
      conclusion: 'success',
    })
    expect(calls[0]).toContain('created=%3E%3D2026-11-01')
  })
})

describe('githubCiLedger refusals', () => {
  const answering = (status: number, headers: Record<string, string> = {}) =>
    githubCiLedger({
      token: 't',
      apiUrl: 'https://api.example.test',
      locate: async (repo) => ok(`/work/${repo}`),
      run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
      fetch: (async () => new Response('{}', { status, headers })) as unknown as typeof fetch,
    })

  test.each([
    [404, {}, 'refused'],
    [403, {}, 'refused'],
    [403, { 'x-ratelimit-remaining': '0' }, 'timeout'],
    [429, { 'retry-after': '60' }, 'timeout'],
    [500, {}, 'unreadable'],
  ] as const)('a %d answer (%j) is %s', async (status, headers, kind) => {
    const read = await answering(status, headers)('app', NOW)
    expect(read.ok).toBe(false)
    expect(!read.ok && read.error.kind).toBe(kind)
  })
})

describe('ciLedgerPass', () => {
  test('an origin read that times out is no refusal: the next pass asks for the repo again', async () => {
    let asked = 0
    const ledger = githubCiLedger({
      token: 't',
      apiUrl: 'https://api.example.test',
      locate: async (repo) => ok(`/work/${repo}`),
      run: async () => {
        asked++
        return { exitCode: -1, stdout: '' }
      },
    })
    const refused = new Map<string, number>()
    const pass = () =>
      ciLedgerPass({
        uow,
        clock,
        ledger,
        attempt: noAttempt,
        jobs: noJobs,
        published: noReleases,
        reds: noReds,
        projects,
        always: [],
        refused,
      })
    const first = await pass()
    expect(first.ok && first.value.notes).toEqual([expect.stringContaining('could not be read')])
    await pass()
    expect(asked).toBe(2)
  })

  test('stores the runs of the stored projects and the always-followed repo', async () => {
    const asked: [string, string][] = []
    const ledger: CiLedgerRuns = async (repo, since) => {
      asked.push([repo, since.toISOString()])
      return repo === 'broken' ? err(portError('unreadable', 'github 500')) : ok(await first(repo))
    }
    const first = async (repo: string) => {
      const read = await github([run(repo === 'app' ? 1 : 2)])(repo, NOW)
      return read.ok ? read.value : []
    }
    const pass = await ciLedgerPass({
      uow,
      clock,
      ledger,
      attempt: noAttempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects,
      always: ['broken', 'factory'],
      refused: new Map(),
    })
    expect(pass).toEqual(ok({ repos: 2, runs: 2, jobs: 2, pruned: 0, notes: ['ci ledger broken: github 500'] }))
    // a repo with no run is read 14 days back
    expect(asked.map(([repo]) => repo)).toEqual(['app', 'broken', 'factory'])
    expect(asked[0]?.[1]).toBe(new Date(NOW.getTime() - 14 * DAY).toISOString())
    const rows = await db.sql`SELECT repo, run_id::int AS id, head_branch FROM factory.ci_runs ORDER BY repo`
    expect(rows.map((r: { repo: string; id: number }) => [r.repo, r.id])).toEqual([
      ['app', 1],
      ['factory', 2],
    ])
  })

  test('a second pass reads from the day before the newest stored run and overwrites a run it sees again', async () => {
    const asked: string[] = []
    const ledger: CiLedgerRuns = async (repo, since) => {
      if (repo === 'app') asked.push(since.toISOString())
      const read = await github([run(1, { conclusion: 'failure' })])(repo, since)
      return read
    }
    expect(
      (
        await ciLedgerPass({
          uow,
          clock,
          ledger,
          attempt: noAttempt,
          jobs: noJobs,
          published: noReleases,
          reds: noReds,
          projects,
          always: [],
          refused: new Map(),
        })
      ).ok,
    ).toBe(true)
    // the newest run of `app` finished 2026-11-07T10:12
    expect(asked).toEqual(['2026-11-06T10:12:00.000Z'])
    const [row] = await db.sql`SELECT conclusion, count(*) OVER ()::int AS n FROM factory.ci_runs WHERE repo = 'app'`
    expect(row).toEqual({ conclusion: 'failure', n: 1 })
  })

  test('prunes the runs that finished over 30 days ago', async () => {
    await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_sha, queued_at, started_at, finished_at, conclusion)
      VALUES ('app', 99, 'CI', 'push', 'x', ${new Date(NOW.getTime() - 31 * DAY)}, ${new Date(NOW.getTime() - 31 * DAY)},
              ${new Date(NOW.getTime() - 31 * DAY)}, 'success')`
    const ledger: CiLedgerRuns = async () => ok([])
    expect(
      await ciLedgerPass({
        uow,
        clock,
        ledger,
        attempt: noAttempt,
        jobs: noJobs,
        published: noReleases,
        reds: noReds,
        projects,
        always: [],
        refused: new Map(),
      }),
    ).toEqual(ok({ repos: 1, runs: 0, jobs: 1, pruned: 1, notes: [] }))
  })

  test('stops reading when the shared GitHub budget is nearly spent, with no note', async () => {
    const asked: string[] = []
    const ledger: CiLedgerRuns = async (repo) => {
      asked.push(repo)
      return ok([])
    }
    const pass = await ciLedgerPass({
      uow,
      clock,
      ledger,
      attempt: noAttempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects,
      always: [],
      refused: new Map(),
      low: () => true,
    })
    expect(pass.ok && [pass.value.held, pass.value.repos, pass.value.notes]).toEqual([true, 0, []])
    expect(asked).toEqual([])
  })

  test('a refused repo is a note once, left alone for a day, then asked again; a repo that cannot be read for now is asked every pass', async () => {
    const asked: string[] = []
    const ledger: CiLedgerRuns = async (repo) => {
      asked.push(repo)
      if (repo === 'gone') return err(portError('refused', 'github 404'))
      if (repo === 'slow') return err(portError('timeout', 'github 403 (rate limited)'))
      return ok([])
    }
    const refused = new Map<string, number>()
    const deps = {
      uow,
      ledger,
      attempt: noAttempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects: async () => ['app', 'gone', 'slow'],
      always: [],
      refused,
    }
    const first = await ciLedgerPass({ ...deps, clock })
    expect(first.ok && first.value.notes).toEqual([
      'ci ledger gone: github 404',
      'ci ledger slow: github 403 (rate limited)',
    ])
    const later = await ciLedgerPass({ ...deps, clock: { now: () => new Date(NOW.getTime() + 3_600_000) } })
    // only the refusal is one a warning says
    expect(first.ok && first.value.refused).toEqual(['ci ledger gone: github 404'])
    expect(later.ok && later.value.notes).toEqual(['ci ledger slow: github 403 (rate limited)'])
    const nextDay = await ciLedgerPass({ ...deps, clock: { now: () => new Date(NOW.getTime() + DAY + 60_000) } })
    expect(nextDay.ok && nextDay.value.notes).toEqual([
      'ci ledger gone: github 404',
      'ci ledger slow: github 403 (rate limited)',
    ])
    expect(asked.filter((repo) => repo === 'gone')).toHaveLength(2)
    expect(asked.filter((repo) => repo === 'slow')).toHaveLength(3)
  })

  test('a repo without a GitHub origin is no note: the pass names it and leaves it alone for a day', async () => {
    let asked = 0
    const ledger = githubCiLedger({
      token: 't',
      apiUrl: 'https://api.example.test',
      locate: async (repo) => ok(`/work/${repo}`),
      run: async () => {
        asked++
        return { exitCode: 1, stdout: '' }
      },
    })
    const deps = {
      uow,
      clock,
      ledger,
      attempt: noAttempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects: async () => ['scratch'],
      always: [],
      refused: new Map<string, number>(),
    }
    const said: unknown[] = []
    const looped = ciLedgerLoop({ intervalMs: 0, said: (_loop, problems) => said.push(...problems) }, deps)
    const first = await looped.run()
    expect(first.ok && first.value.endsWith('; no GitHub origin: scratch')).toBe(true)
    await looped.run()
    expect(said).toEqual([])
    expect(asked).toBe(1)
  })
})

const job = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  conclusion: 'success',
  created_at: '2026-11-07T10:00:00Z',
  started_at: '2026-11-07T10:03:00Z',
  completed_at: '2026-11-07T10:08:00Z',
  runner_name: 'GitHub Actions 12',
  labels: ['ubuntu-latest'],
  ...over,
})

const githubJobs = (answer: () => Response, calls: string[] = []) =>
  githubCiJobs({
    token: 't',
    apiUrl: 'https://api.example.test',
    locate: async (repo) => ok(`/work/${repo}`),
    run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
    fetch: (async (input: Request | string | URL) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
      calls.push(`${url.pathname}${url.search}`)
      return answer()
    }) as unknown as typeof fetch,
  })

describe('githubCiJobs', () => {
  test('a run of three jobs gives the longest wait and the sum of minutes, and leaves out a skipped job and one no runner took', async () => {
    const calls: string[] = []
    const read = await githubJobs(
      () =>
        Response.json({
          jobs: [
            job('a'),
            job('b', { started_at: '2026-11-07T10:09:00Z', completed_at: '2026-11-07T10:11:00Z' }),
            job('c', { started_at: '2026-11-07T10:01:00Z', completed_at: '2026-11-07T10:02:00Z' }),
            job('d', { conclusion: 'skipped' }),
            job('e', { conclusion: 'cancelled', runner_name: null }),
          ],
        }),
      calls,
    )('app', 77)
    expect(read).toEqual(
      ok({
        jobs: 3,
        jobMinutes: 5 + 2 + 1,
        firstStartedAt: new Date('2026-11-07T10:01:00Z'),
        spans: [
          [new Date('2026-11-07T10:03:00Z'), new Date('2026-11-07T10:08:00Z')],
          [new Date('2026-11-07T10:09:00Z'), new Date('2026-11-07T10:11:00Z')],
          [new Date('2026-11-07T10:01:00Z'), new Date('2026-11-07T10:02:00Z')],
        ],
        longestWaitSeconds: 9 * 60,
        selfHosted: false,
        stoodIn: false,
        jobTimes: [
          { name: 'a', minutes: 5 },
          { name: 'b', minutes: 2 },
          { name: 'c', minutes: 1 },
        ],
        slowestJob: { name: 'a', minutes: 5 },
        deployedNothing: false,
      }),
    )
    expect(calls[0]).toContain('/repos/o/app/actions/runs/77/jobs?filter=latest')
  })

  test('a run whose only job that ran is proven is the stand-in; a self-hosted label is told', async () => {
    const stood = await githubJobs(() =>
      Response.json({ jobs: [job('proven'), job('unit', { conclusion: 'skipped' })] }),
    )('app', 1)
    expect(stood.ok && stood.value).toMatchObject({ jobs: 1, stoodIn: true, selfHosted: false })
    const own = await githubJobs(() => Response.json({ jobs: [job('x', { labels: ['self-hosted', 'vps'] })] }))(
      'app',
      2,
    )
    expect(own.ok && own.value).toMatchObject({ jobs: 1, stoodIn: false, selfHosted: true })
  })

  test('a job on a hosted macOS runner is marked on its span', async () => {
    const read = await githubJobs(() =>
      Response.json({ jobs: [job('linux'), job('mac', { labels: ['macos-latest-large'] })] }),
    )('app', 5)
    const ran = [new Date('2026-11-07T10:03:00Z'), new Date('2026-11-07T10:08:00Z')] as const
    expect(read.ok && read.value?.spans).toEqual([[...ran], [...ran, 'macos']])
  })

  test('a run with no job that ran has no wait; a 404 is refused', async () => {
    const empty = await githubJobs(() => Response.json({ jobs: [job('s', { conclusion: 'skipped' })] }))('app', 3)
    expect(empty).toEqual(
      ok({
        jobs: 0,
        jobMinutes: 0,
        firstStartedAt: null,
        spans: [],
        longestWaitSeconds: null,
        selfHosted: false,
        stoodIn: false,
        jobTimes: [],
        slowestJob: null,
        deployedNothing: false,
      }),
    )
    const gone = await githubJobs(() => new Response('{}', { status: 404 }))('app', 4)
    expect(!gone.ok && gone.error.kind).toBe('refused')
  })
})

describe('what a release or deploy run released', () => {
  test('a deploy whose deploy steps or job were skipped released nothing; one that retried and passed did', async () => {
    const skipped = { conclusion: 'skipped' }
    const of = async (jobs: unknown[]) => {
      const read = await githubJobs(() => Response.json({ jobs }))('app', 9)
      return read.ok && read.value?.deployedNothing
    }
    expect(await of([job('Pick'), job('Deploy site', skipped)])).toBe(true)
    expect(await of([job('Deploy Marketing', { steps: [{ name: 'Deploy', conclusion: 'skipped' }] })])).toBe(true)
    const retried = [
      { name: 'Deploy', conclusion: 'success' },
      { name: 'Deploy again after a failed first try', conclusion: 'skipped' },
    ]
    expect(await of([job('Deploy site', { steps: retried })])).toBe(false)
    expect(await of([job('build')])).toBe(false)
  })

  test('a release run counts only where a release was published while it ran', async () => {
    // run() starts each one at 10:00 and ends it five minutes on; the second publishes nothing
    const release = (id: number, hour: number) =>
      run(id, {
        path: '.github/workflows/release.yml',
        event: 'workflow_dispatch',
        run_started_at: `2026-11-07T0${hour}:00:00Z`,
        updated_at: `2026-11-07T0${hour}:05:00Z`,
      })
    // started by the publication itself, so never judged
    const onPublish = run(603, { path: '.github/workflows/release.yml', event: 'release' })
    let asked = 0
    const deps = {
      uow,
      clock,
      ledger: async (repo: string, since: Date) => github([release(601, 8), release(602, 9), onPublish])(repo, since),
      attempt: noAttempt,
      jobs: noJobs,
      published: (async () => {
        asked++
        return ok({ at: [new Date('2026-11-07T09:02:00Z')], from: null })
      }) satisfies CiPublished,
      reds: noReds,
      projects: async () => ['released-app'],
      always: [],
      refused: new Map<string, number>(),
    }
    await ciLedgerPass(deps)
    await ciLedgerPass(deps)
    expect(
      await db.sql`SELECT run_id::int AS id, released FROM factory.ci_runs WHERE repo = 'released-app' ORDER BY run_id`,
    ).toEqual([
      { id: 601, released: false },
      { id: 602, released: true },
      { id: 603, released: null },
    ])
    expect(asked).toBe(1)
  })

  test('a repo with no GitHub release counts every run, and a run older than the list stays unjudged', () => {
    const at = (hour: number) => new Date(`2026-11-07T0${hour}:00:00Z`)
    const runs = [1, 5].map((hour) => ({ runId: hour, attempt: 1, startedAt: at(hour), finishedAt: at(hour + 1) }))
    expect(releasedBy(runs, { at: [], from: null }).map((judged) => judged.released)).toEqual([true, true])
    expect(releasedBy(runs, { at: [at(8)], from: at(4) }).map((judged) => [judged.runId, judged.released])).toEqual([
      [5, false],
    ])
  })
})

describe('ciLedgerPass reads the jobs of a run once', () => {
  const stats = {
    jobs: 3,
    jobMinutes: 8,
    firstStartedAt: new Date('2026-11-07T10:01:00Z'),
    spans: [] as [Date, Date][],
    longestWaitSeconds: 540,
    selfHosted: false,
    stoodIn: false,
    jobTimes: [],
    slowestJob: null,
    deployedNothing: false,
  }
  const rows = () =>
    db.sql`SELECT run_id::int AS id, job_count, job_minutes, runner_wait_seconds, jobs_read_at IS NOT NULL AS read
      FROM factory.ci_runs WHERE repo = 'jobs-app' ORDER BY run_id`
  const ledger: CiLedgerRuns = async (repo, since) => {
    const read = await github([run(201), run(202), run(203), run(204)])(repo, since)
    return read
  }

  test('stores the figures of a read, marks a refused run read with none, leaves a failed one for the next pass, and asks no run twice', async () => {
    const asked: number[] = []
    const jobs: CiJobs = async (repo, runId) => {
      asked.push(runId)
      if (runId === 202) return err(portError('refused', 'github 404'))
      if (runId === 203) return err(portError('unreadable', 'github 500'))
      return ok(stats)
    }
    const deps = {
      uow,
      clock,
      ledger,
      attempt: noAttempt,
      jobs,
      published: noReleases,
      reds: noReds,
      projects: async () => ['jobs-app'],
      always: [],
      refused: new Map<string, number>(),
    }
    const first = await ciLedgerPass(deps)
    expect(first).toEqual(ok({ repos: 1, runs: 4, jobs: 3, pruned: 0, notes: ['ci ledger jobs-app jobs: github 500'] }))
    expect(await rows()).toEqual([
      { id: 201, job_count: 3, job_minutes: 8, runner_wait_seconds: 540, read: true },
      { id: 202, job_count: null, job_minutes: null, runner_wait_seconds: null, read: true },
      { id: 203, job_count: null, job_minutes: null, runner_wait_seconds: null, read: false },
      { id: 204, job_count: 3, job_minutes: 8, runner_wait_seconds: 540, read: true },
    ])
    asked.length = 0
    const second = await ciLedgerPass(deps)
    expect(second.ok && second.value.jobs).toBe(0)
    expect(asked).toEqual([203])
  })
})

describe('a rerun of a run whose jobs were read', () => {
  test('is read again, and the same attempt seen again is not', async () => {
    const stats = {
      jobs: 2,
      jobMinutes: 4,
      firstStartedAt: NOW,
      spans: [],
      longestWaitSeconds: 30,
      selfHosted: false,
      stoodIn: false,
      jobTimes: [],
      slowestJob: null,
      deployedNothing: false,
    }
    const asked: number[] = []
    const jobs: CiJobs = async (_repo, id) => {
      asked.push(id)
      return ok(stats)
    }
    let attempt = 1
    const ledger: CiLedgerRuns = async (repo, since) => {
      const read = await github([run(401, { run_attempt: attempt })])(repo, since)
      return read
    }
    const deps = {
      uow,
      clock,
      ledger,
      attempt: noAttempt,
      jobs,
      published: noReleases,
      reds: noReds,
      projects: async () => ['rerun-app'],
      always: [],
      refused: new Map<string, number>(),
    }
    await ciLedgerPass(deps)
    await ciLedgerPass(deps)
    expect(asked).toEqual([401])
    attempt = 2
    await ciLedgerPass(deps)
    expect(asked).toEqual([401, 401])
    const rows =
      await db.sql`SELECT run_attempt, job_count FROM factory.ci_runs WHERE repo = 'rerun-app' ORDER BY run_attempt`
    expect(rows).toEqual([
      { run_attempt: 1, job_count: 2 },
      { run_attempt: 2, job_count: 2 },
    ])
  })
})

describe('the job spans the store keeps', () => {
  const spans: [Date, Date][] = [[new Date('2026-11-07T10:03:00Z'), new Date('2026-11-07T10:08:00Z')]]
  const stats = {
    jobs: 1,
    jobMinutes: 5,
    firstStartedAt: NOW,
    spans,
    longestWaitSeconds: 30,
    selfHosted: false,
    stoodIn: false,
    jobTimes: [],
    slowestJob: null,
    deployedNothing: false,
  }
  const stored = () =>
    db.sql`SELECT job_count, job_spans FROM factory.ci_runs WHERE repo = 'spans-app' ORDER BY run_attempt`

  test('are stored with the figures, outlive a refused second read and stay with their attempt when a new one is stored', async () => {
    const store = postgresLoopStore(db.sql)
    const read = await github([run(501)])('spans-app', NOW)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    await store.recordCiRuns('spans-app', read.value)
    await store.recordCiJobs('spans-app', 501, stats, NOW)
    const kept = { job_count: 1, job_spans: [['2026-11-07T10:03:00.000Z', '2026-11-07T10:08:00.000Z']] }
    expect(await stored()).toEqual([kept])
    await store.recordCiJobs('spans-app', 501, null, NOW)
    expect(await stored()).toEqual([kept])
    await store.recordCiRuns(
      'spans-app',
      read.value.map((r) => ({ ...r, runAttempt: 2 })),
    )
    expect(await stored()).toEqual([kept, { job_count: null, job_spans: null }])
  })

  test('a rerun stores only the spans of the jobs it ran again', async () => {
    const store = postgresLoopStore(db.sql)
    const read = await github([run(502)])('carried-app', NOW)
    expect(read.ok).toBe(true)
    if (!read.ok) return
    await store.recordCiRuns('carried-app', read.value)
    // two jobs of one matrix, started and completed in the same seconds
    const twins: [Date, Date][] = [...spans, ...spans]
    await store.recordCiJobs('carried-app', 502, { ...stats, jobs: 2, spans: twins }, NOW)
    await store.recordCiRuns(
      'carried-app',
      read.value.map((r) => ({ ...r, runAttempt: 2 })),
    )
    // the rerun lists one of the two again with its old times, and the one it ran anew
    const again: [Date, Date] = [new Date('2026-11-07T10:20:00Z'), new Date('2026-11-07T10:25:00Z')]
    await store.recordCiJobs('carried-app', 502, { ...stats, jobs: 2, spans: [...spans, again] }, NOW)
    const rows = await db.sql`SELECT job_spans FROM factory.ci_runs WHERE repo = 'carried-app' AND run_attempt = 2`
    expect(rows).toEqual([{ job_spans: [['2026-11-07T10:20:00.000Z', '2026-11-07T10:25:00.000Z']] }])
  })
})

test('a stop ends the pass at once, in the middle of a GitHub read that does not come back, and reads no further repo', async () => {
  const draining = new AbortController()
  const read: string[] = []
  const hanging: CiLedgerRuns = (repo) => {
    read.push(repo)
    return new Promise<never>(() => {})
  }
  const pass = withPassStop(draining.signal, () =>
    ciLedgerPass({
      uow,
      clock,
      ledger: hanging,
      attempt: noAttempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects,
      always: ['software-factory'],
      refused: new Map(),
    }),
  ).catch((error: unknown) => error)
  while (read.length === 0) await Bun.sleep(5)
  draining.abort()
  expect(await pass).toBeInstanceOf(PassStopped)
  expect(read).toHaveLength(1)
})

describe('the attempts of a rerun', () => {
  const failed = run(701, {
    conclusion: 'failure',
    run_started_at: '2026-11-07T08:00:00Z',
    updated_at: '2026-11-07T08:05:00Z',
  })
  const rerun = run(701, { run_attempt: 2, run_started_at: '2026-11-07T09:00:00Z', updated_at: '2026-11-07T09:05:00Z' })
  const attempts =
    (asked: number[] = []): CiLedgerAttempt =>
    async (repo, runId, attempt) => {
      asked.push(attempt)
      const read = await githubAttempt(attempt === 1 ? failed : rerun)(repo, runId, attempt)
      return read
    }
  const pass = (repo: string, ledger: CiLedgerRuns, attempt: CiLedgerAttempt) =>
    ciLedgerPass({
      uow: { run: (work) => work({ loops: postgresLoopStore(db.sql) }), inTransaction: () => false },
      clock,
      ledger,
      attempt,
      jobs: noJobs,
      published: noReleases,
      reds: noReds,
      projects: async () => [repo],
      always: [],
      refused: new Map(),
    })
  const rows = (repo: string) =>
    db.sql`SELECT run_attempt, conclusion FROM factory.ci_runs WHERE repo = ${repo} ORDER BY run_attempt`

  test('a failed first attempt and a green second are two rows', async () => {
    const loops = postgresLoopStore(db.sql)
    const read = await github([failed, rerun])('stored', NOW)
    if (!read.ok) throw new Error('fixture unreadable')
    await loops.recordCiRuns('stored', read.value)
    expect(await rows('stored')).toEqual([
      { run_attempt: 1, conclusion: 'failure' },
      { run_attempt: 2, conclusion: 'success' },
    ])
    // the same attempts stored again change nothing
    await loops.recordCiRuns('stored', read.value)
    expect(await rows('stored')).toHaveLength(2)
  })

  test('runs already stored are not written again; a changed, a new and an incomplete one are', async () => {
    const loops = postgresLoopStore(db.sql)
    const versions = async (): Promise<Record<string, string>> => {
      const stored: { key: string; version: string }[] =
        await db.sql`SELECT run_id || ':' || run_attempt AS key, ctid::text || '/' || xmin::text || '/' || xmax::text AS version
          FROM factory.ci_runs WHERE repo = 'again'`
      return Object.fromEntries(stored.map((row) => [row.key, row.version]))
    }
    const read = async (runs: Parameters<typeof github>[0]) => {
      const answer = await github(runs)('again', NOW)
      if (!answer.ok) throw new Error('fixture unreadable')
      return answer.value
    }
    const [other, old] = [run(702), run(703)]
    await loops.recordCiRuns('again', await read([failed, other, old]))
    await db.sql`UPDATE factory.ci_runs SET workflow_file = NULL WHERE repo = 'again' AND run_id = 703`
    const before = await versions()

    await loops.recordCiRuns('again', await read([failed, other]))
    expect(await versions()).toEqual(before)

    await loops.recordCiRuns('again', await read([failed, rerun, run(702, { conclusion: 'cancelled' }), old]))
    const after = await versions()
    expect(Object.keys(after).sort()).toEqual(['701:1', '701:2', '702:1', '703:1'])
    expect(after['701:1']).toBe(before['701:1'])
    expect(
      await db.sql`SELECT conclusion, workflow_file FROM factory.ci_runs WHERE repo = 'again' AND run_id IN (702, 703) ORDER BY run_id`,
    ).toEqual([
      { conclusion: 'cancelled', workflow_file: 'ci.yml' },
      { conclusion: 'success', workflow_file: 'ci.yml' },
    ])
  })

  test('a pass reads the earlier attempt of a rerun once and keeps both rows', async () => {
    const asked: number[] = []
    const ledger: CiLedgerRuns = async (repo, since) => github([rerun])(repo, since)
    expect(await pass('keyless', ledger, attempts(asked))).toEqual(
      ok({ repos: 1, runs: 2, jobs: 1, reds: 1, pruned: 0, notes: [] }),
    )
    expect(asked).toEqual([1])
    expect(await rows('keyless')).toEqual([
      { run_attempt: 1, conclusion: 'failure' },
      { run_attempt: 2, conclusion: 'success' },
    ])
    // the stored attempt is not read again, and a pass over the same runs changes nothing
    expect((await pass('keyless', ledger, attempts(asked))).ok).toBe(true)
    expect(asked).toEqual([1])
    expect(await rows('keyless')).toHaveLength(2)
  })

  test('the jobs read belong to the newest attempt only', async () => {
    const loops = postgresLoopStore(db.sql)
    const ledger: CiLedgerRuns = async (repo, since) => github([rerun])(repo, since)
    const asked: number[] = []
    const jobs: CiJobs = async (repo, runId) => {
      asked.push(runId)
      return noJobs(repo, runId)
    }
    await ciLedgerPass({
      uow: { run: (work) => work({ loops }), inTransaction: () => false },
      clock,
      ledger,
      attempt: attempts(),
      jobs,
      published: noReleases,
      reds: noReds,
      projects: async () => ['keyless-jobs'],
      always: [],
      refused: new Map(),
    })
    expect(asked).toEqual([701])
    expect(await loops.ciRunsWithoutJobs('keyless-jobs', 10)).toEqual([])
    const [first] =
      await db.sql`SELECT jobs_read_at FROM factory.ci_runs WHERE repo = 'keyless-jobs' AND run_attempt = 1`
    expect(first).toEqual({ jobs_read_at: null })
  })
})

describe('githubCiAttempt', () => {
  test('reads one attempt of a run, queued at its own start', async () => {
    const calls: string[] = []
    const read = await githubAttempt(
      run(9, { run_attempt: 2, run_started_at: '2026-11-07T11:00:00Z', updated_at: '2026-11-07T11:05:00Z' }),
      calls,
    )('app', 9, 2)
    expect(calls).toEqual(['/repos/o/app/actions/runs/9/attempts/2'])
    expect(read.ok && read.value).toMatchObject({ runId: 9, runAttempt: 2 })
    expect(read.ok && read.value?.queuedAt.toISOString()).toBe('2026-11-07T11:00:00.000Z')
  })

  test('an attempt with no end is nothing', async () => {
    expect(await githubAttempt(run(9, { conclusion: null }))('app', 9, 1)).toEqual(ok(null))
  })
})

describe('the tests a red run failed on', () => {
  const PATH = '/repos/o/app/actions'
  const bunLog = (file: string, ...names: string[]) =>
    [`##[group]${file}:`, ...names.map((name) => `(fail) ${name} [1.00ms]`)]
      .map((line) => `2026-11-07T10:05:00.1234567Z ${line}`)
      .join('\n')
  const failedJob = (id: number, name: string, conclusion = 'failure') => ({ id, name, conclusion })

  /** GitHub's jobs and logs by path; a number is the status it answers with, an unknown path is a 500. */
  const githubReds = (answers: Record<string, unknown>, calls: string[] = []) =>
    githubCiReds({
      token: 't',
      apiUrl: 'https://api.example.test',
      locate: async (repo) => ok(`/work/${repo}`),
      run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
      fetch: (async (input: Request | string | URL) => {
        const { pathname } = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
        calls.push(pathname)
        const answer = answers[pathname] ?? 500
        if (typeof answer === 'number') return new Response('{}', { status: answer })
        return typeof answer === 'string' ? new Response(answer) : Response.json({ jobs: answer })
      }) as unknown as typeof fetch,
    })

  const red = (id: number, over: Record<string, unknown> = {}) => run(id, { conclusion: 'failure', ...over })
  const pass = (repo: string, runs: unknown[], reds: CiReds, low?: () => boolean) =>
    ciLedgerPass({
      uow,
      clock,
      ledger: github(runs),
      attempt: githubAttempt(red(801, { run_started_at: '2026-11-07T08:00:00Z', updated_at: '2026-11-07T08:05:00Z' })),
      jobs: noJobs,
      published: noReleases,
      reds,
      projects: async () => [repo],
      always: [],
      refused: new Map(),
      ...(low ? { low } : {}),
    })
  const tests = (repo: string) =>
    db.sql`SELECT run_id::int AS run, run_attempt AS attempt, job, file, name FROM factory.ci_failed_tests
      WHERE repo = ${repo} ORDER BY run_id, run_attempt, job, name`
  const marks = (repo: string) =>
    db.sql`SELECT run_id::int AS run, run_attempt AS attempt, tests_read_at IS NOT NULL AS read, tests_unread AS unread
      FROM factory.ci_runs WHERE repo = ${repo} ORDER BY run_id, run_attempt`

  test('a red first attempt with a green second one stores its tests, once, and a cancelled job is not read', async () => {
    const calls: string[] = []
    const reds = githubReds(
      {
        [`${PATH}/runs/801/attempts/1/jobs`]: [
          failedJob(11, 'unit (1)'),
          failedJob(12, 'unit (2)', 'cancelled'),
          failedJob(13, 'static', 'success'),
          failedJob(14, 'ci'),
        ],
        [`${PATH}/jobs/11/logs`]: bunLog('test/a.test.ts', 'one', 'two'),
        [`${PATH}/jobs/14/logs`]: '2026-11-07T10:05:00Z ##[error]Process completed with exit code 1.',
      },
      calls,
    )
    const rerun = [
      run(801, { run_attempt: 2, run_started_at: '2026-11-07T09:00:00Z', updated_at: '2026-11-07T09:05:00Z' }),
    ]
    const first = await pass('red-app', rerun, reds)
    expect(first).toEqual(ok({ repos: 1, runs: 2, jobs: 1, reds: 1, pruned: 0, notes: [] }))
    expect(calls).toEqual([`${PATH}/runs/801/attempts/1/jobs`, `${PATH}/jobs/11/logs`, `${PATH}/jobs/14/logs`])
    const stored = [
      { run: 801, attempt: 1, job: 'unit (1)', file: 'test/a.test.ts', name: 'one' },
      { run: 801, attempt: 1, job: 'unit (1)', file: 'test/a.test.ts', name: 'two' },
    ]
    expect(await tests('red-app')).toEqual(stored)
    expect(await marks('red-app')).toEqual([
      { run: 801, attempt: 1, read: true, unread: null },
      { run: 801, attempt: 2, read: false, unread: null },
    ])

    calls.length = 0
    const second = await pass('red-app', rerun, reds)
    expect(second.ok && second.value.reds).toBeUndefined()
    expect(calls).toEqual([])
    expect(await tests('red-app')).toEqual(stored)
  })

  test('a log GitHub no longer has is unread with its reason, one with no test says so, and neither is asked again', async () => {
    const calls: string[] = []
    const reds = githubReds(
      {
        [`${PATH}/runs/811/attempts/1/jobs`]: [failedJob(21, 'unit (1)'), failedJob(22, 'unit (2)')],
        [`${PATH}/jobs/21/logs`]: 404,
        [`${PATH}/jobs/22/logs`]: bunLog('test/b.test.ts', 'three'),
        [`${PATH}/runs/812/attempts/1/jobs`]: [failedJob(23, 'static')],
        [`${PATH}/jobs/23/logs`]: 'src/a.ts(3,7): error TS2322',
        [`${PATH}/runs/813/attempts/1/jobs`]: 410,
        [`${PATH}/runs/814/attempts/1/jobs`]: [failedJob(24, 'slow', 'timed_out')],
      },
      calls,
    )
    const runs = [red(811), red(812), red(813), red(814), run(815, { conclusion: 'cancelled' })]
    await pass('gone-app', runs, reds)
    expect(await marks('gone-app')).toEqual([
      { run: 811, attempt: 1, read: true, unread: 'log gone: github 404' },
      { run: 812, attempt: 1, read: true, unread: 'no test named' },
      { run: 813, attempt: 1, read: true, unread: 'jobs gone: github 410' },
      { run: 814, attempt: 1, read: true, unread: 'no failed job' },
      { run: 815, attempt: 1, read: false, unread: null },
    ])
    // what the other job said is kept
    expect(await tests('gone-app')).toEqual([
      { run: 811, attempt: 1, job: 'unit (2)', file: 'test/b.test.ts', name: 'three' },
    ])
    calls.length = 0
    await pass('gone-app', runs, reds)
    expect(calls).toEqual([])
  })

  test('any other failure leaves the run for the next pass and stores nothing of it; the third ends the reads', async () => {
    const calls: string[] = []
    const ended = (minute: number) => ({ updated_at: `2026-11-07T10:${minute}:00Z` })
    const runs = [red(821, ended(14)), red(822, ended(13)), red(823, ended(12)), red(824, ended(11))]
    const jobs = Object.fromEntries(
      runs.map(({ id }) => [
        `${PATH}/runs/${id}/attempts/1/jobs`,
        [failedJob(id * 10, 'a'), failedJob(id * 10 + 1, 'b')],
      ]),
    )
    const good = Object.fromEntries(runs.map(({ id }) => [`${PATH}/jobs/${id * 10}/logs`, bunLog('a.test.ts', 'x')]))
    const first = await pass('flaky-app', runs, githubReds({ ...jobs, ...good }, calls))
    expect(first.ok && first.value.notes).toEqual(['ci ledger flaky-app logs: github 500'])
    expect(calls.filter((path) => path.includes('/runs/'))).toHaveLength(3)
    expect(await tests('flaky-app')).toEqual([])

    const rest = Object.fromEntries(
      runs.map(({ id }) => [`${PATH}/jobs/${id * 10 + 1}/logs`, bunLog('b.test.ts', 'y')]),
    )
    const second = await pass('flaky-app', runs, githubReds({ ...jobs, ...good, ...rest }))
    expect(second.ok && second.value.reds).toBe(4)
    expect(await tests('flaky-app')).toHaveLength(8)
  })

  test('at most 15 logs a pass, newest run first; a run is read whole or later', async () => {
    const asked: number[] = []
    const reds: CiReds = {
      failedJobs: async (_repo, runId) =>
        ok(Array.from({ length: 7 }, (_, i) => ({ id: runId * 10 + i, name: `j${i}` }))),
      failedTests: async (_repo, jobId) => {
        asked.push(jobId)
        return ok([{ file: 'a.test.ts', name: 'x' }])
      },
    }
    const runs = [831, 832, 833].map((id, i) => red(id, { updated_at: `2026-11-07T10:1${i}:00Z` }))
    await pass('many-app', runs, reds)
    expect([...new Set(asked.map((id) => Math.floor(id / 10)))]).toEqual([833, 832])
    expect(asked).toHaveLength(14)
    await pass('many-app', runs, reds)
    expect(asked).toHaveLength(21)

    const wide: CiReds = {
      ...reds,
      failedJobs: async () => ok(Array.from({ length: 20 }, (_, i) => ({ id: i, name: `j${i}` }))),
    }
    await pass('wide-app', [red(841)], wide)
    expect(await tests('wide-app')).toHaveLength(15)
    expect(await marks('wide-app')).toEqual([{ run: 841, attempt: 1, read: true, unread: '5 of 20 logs not read' }])
  })

  test('a low GitHub budget stops the reads, and the run waits', async () => {
    let asked = 0
    const reds: CiReds = {
      failedJobs: async () => {
        asked++
        return ok([])
      },
      failedTests: async () => ok([]),
    }
    let checks = 0
    // enough for the repo's own reads, low when the logs come
    const held = await pass('low-app', [red(851)], reds, () => ++checks > 1)
    expect(held.ok && held.value.held).toBe(true)
    expect(asked).toBe(0)
    expect(await marks('low-app')).toEqual([{ run: 851, attempt: 1, read: false, unread: null }])
  })

  test('the prune of a run takes its rows', async () => {
    const store = postgresLoopStore(db.sql)
    const old = await github([
      red(861, {
        created_at: '2026-09-01T10:00:00Z',
        run_started_at: '2026-09-01T10:02:00Z',
        updated_at: '2026-09-01T10:12:00Z',
      }),
    ])('prune-app', NOW)
    if (!old.ok) throw new Error('fixture unreadable')
    await store.recordCiRuns('prune-app', old.value)
    const test = { job: 'unit', file: 'a.test.ts', name: 'x' }
    await store.recordCiReds({ repo: 'prune-app', runId: 861, attempt: 1 }, [test, test], null, NOW)
    expect(await tests('prune-app')).toHaveLength(1)
    await store.pruneCiRuns(new Date('2026-10-01T00:00:00Z'))
    expect(await tests('prune-app')).toEqual([])
  })

  test('a key in a name is not stored, and a long snapshot name stays itself', async () => {
    const long = 'result--30-unanimous-reveal--1280x800--light'
    const reds = githubReds({
      [`${PATH}/jobs/31/logs`]: bunLog('a.test.ts', long, `takes ghp_${'a1'.repeat(18)}`),
    })
    expect(await reds.failedTests('app', 31)).toEqual(
      ok([
        { file: 'a.test.ts', name: long },
        { file: 'a.test.ts', name: 'takes [redacted]' },
      ]),
    )
  })
})
