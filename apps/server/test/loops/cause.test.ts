import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { SignalRequest } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import * as z from 'zod'
import { githubCause } from '../../src/adapters/github/cause.ts'
import { commitChecks } from '../../src/adapters/github/commit-checks.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresVerdictStore } from '../../src/adapters/postgres/verdict-store.ts'
import { GithubHttpError } from '../../src/adapters/github/checks.ts'
import { type CauseDeps, causeSteps } from '../../src/app/loops/cause.ts'
import type { LoopFinding } from '../../src/domains/intake/model.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { ok } from '../../src/kernel/result.ts'
import { readBatchRuling, readBatchVerdict } from '../../src/read/batch-verdict.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** A red batch run over a real Postgres and a fake GitHub whose CI knows which change broke what. */
let db: TestCluster
const START = Date.parse('2027-01-02T08:00:00Z')
const MINUTE = 60_000

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())
beforeEach(async () => {
  await db.sql`TRUNCATE factory.batch_verdicts`
})

const shaOf = (n: number) => String(n).padStart(40, '0')
const numberOf = (sha: string) => Number(sha)
const A = 'apps/a.test.ts'
const B = 'tests/b.test.ts'

interface CauseRun {
  id: number
  sha: string
  batch: string
  files: string[]
  status: string
  red: string[]
}

/**
 * Eleven landed changes, the first of them green in a full run, the last red. `broke` is the change that turned a target
 * red (a test file, or `static`); a target in `flaky` failed once and passes ever after.
 */
function world(input: {
  broke?: Record<string, number>
  flaky?: string[]
  startAnswers?: number
  nameless?: boolean
  cancelled?: boolean
  /** a test step of every cause run fails and names no file of its own */
  unnamedStep?: boolean
  /** GitHub refuses to say which pull request a commit came from */
  noPulls?: boolean
  /** the change that holds a migration */
  migration?: number
  /** nobody can be told to take a change back: no lead at work and no incident yet */
  nobody?: boolean
}) {
  const { broke = {}, flaky = [] } = input
  let now = START
  const causeRuns: CauseRun[] = []
  const filed: { body: SignalRequest; finding: LoopFinding }[] = []
  const notes: { slug: string; sha: string; jobs: readonly string[]; words: string }[] = []
  const asked: { sha: string; issue: number | null; words: string }[] = []
  let repairedAt: number | null = null
  let nobody = input.nobody ?? false
  /** full runs that ended after the first two, newest first */
  const later: object[] = []
  const activity = Array.from({ length: 11 }, (_, i) => ({
    before: shaOf(11 - i - 1),
    after: shaOf(11 - i),
    timestamp: new Date(START).toISOString(),
    activity_type: 'pr_merge',
  }))
  const tip = shaOf(11)
  const redTargets = [...Object.keys(broke), ...flaky]
  const staticRed = redTargets.includes('static')
  const testFiles = redTargets.filter((target) => target !== 'static')
  const fullJobs = [
    ...(staticRed ? [{ id: 1, name: 'static', conclusion: 'failure' }] : []),
    ...(testFiles.length > 0 ? [{ id: 2, name: 'unit (1/3)', conclusion: 'failure' }] : []),
    ...(input.nameless ? [{ id: 3, name: 'scenarios (1/3)', conclusion: 'failure' }] : []),
    ...(input.cancelled ? [{ id: 4, name: 'e2e (1/2)', conclusion: 'cancelled' }] : []),
  ]
  const logOf = (files: readonly string[]) => files.map((file) => `${file}:\n(fail) breaks [1.2ms]\n`).join('')
  const fullRun = (id: number, sha: string, conclusion: string) => ({
    id,
    run_attempt: 1,
    event: 'workflow_dispatch',
    head_sha: tip,
    display_title: `CI full run of ${sha}`,
    status: 'completed',
    conclusion,
    updated_at: new Date(now).toISOString(),
  })
  const fulls = [fullRun(2, tip, 'failure'), fullRun(1, shaOf(1), 'success')]
  const Dispatch = z.object({ inputs: z.object({ sha: z.string(), batch: z.string(), files: z.string() }) })

  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace('/repos/o/app', '')
    if (init?.method === 'POST') {
      if (input.startAnswers) return new Response(null, { status: input.startAnswers })
      expect(path).toBe('/actions/workflows/cause.yml/dispatches')
      const { inputs } = Dispatch.parse(JSON.parse(String(init.body)))
      causeRuns.push({
        id: 100 + causeRuns.length,
        sha: inputs.sha,
        batch: inputs.batch,
        files: inputs.files.split(' '),
        status: 'queued',
        red: [],
      })
      return new Response(null, { status: 204 })
    }
    if (path === '') return Response.json({ default_branch: 'master' })
    if (path === '/activity') return Response.json(activity)
    if (path === '/contents/project.yaml') return new Response(null, { status: 404 })
    if (path === '/workflows/full.yml/runs' || path === '/actions/workflows/full.yml/runs')
      return Response.json({ workflow_runs: [...later, ...fulls] })
    if (path.startsWith('/compare/')) {
      const migrated = input.migration !== undefined && path.endsWith(`...${shaOf(input.migration)}`)
      return Response.json({ files: [{ filename: migrated ? 'apps/server/migrations/0009_x.sql' : 'apps/a.ts' }] })
    }
    if (path === '/actions/runs/2/attempts/1/jobs') return Response.json({ jobs: fullJobs })
    if (path === '/actions/jobs/2/logs') return new Response(logOf(testFiles))
    if (path === '/actions/jobs/1/logs') return new Response('error TS2322: no number\n')
    if (path === '/actions/workflows/cause.yml/runs')
      return Response.json({
        workflow_runs: causeRuns.map((run) => ({
          id: run.id,
          event: 'workflow_dispatch',
          display_title: `CI cause run of ${run.sha} for ${run.batch}`,
          status: run.status,
          conclusion:
            run.status === 'completed' ? (run.red.length > 0 || input.unnamedStep ? 'failure' : 'success') : null,
        })),
      })
    const [, jobsOf] = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path) ?? []
    if (jobsOf) {
      const run = causeRuns.find((candidate) => candidate.id === Number(jobsOf))
      const step = (name: string, red: boolean | undefined) => ({ name, conclusion: red ? 'failure' : 'success' })
      return Response.json({
        jobs: [
          {
            id: Number(jobsOf),
            name: 'cause run',
            conclusion: 'failure',
            steps: [
              step('static checks', run?.red.includes('static')),
              step(
                'unit tests',
                run?.red.some((target) => target !== 'static'),
              ),
              step('browser tests', input.unnamedStep),
            ],
          },
        ],
      })
    }
    const [, logs] = /^\/actions\/jobs\/(\d+)\/logs$/.exec(path) ?? []
    if (logs) {
      const run = causeRuns.find((candidate) => candidate.id === Number(logs))
      return new Response(logOf(run?.red.filter((target) => target !== 'static') ?? []))
    }
    const [, pulled] = /^\/commits\/(\d+)\/pulls$/.exec(path) ?? []
    if (input.noPulls && pulled) return new Response(null, { status: 403 })
    const n = numberOf(pulled ?? '')
    return Response.json([
      { number: 500 + n, merged_at: '2027-01-02T07:00:00Z', head: { ref: `factory/${900 + n}-1` } },
    ])
  }) as unknown as typeof fetch

  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    verdicts: postgresVerdictStore(tx),
    batches: {
      repairLanded: async ({ since }: { since: Date }) => repairedAt !== null && repairedAt >= since.getTime(),
    },
  }))
  const deps: CauseDeps = {
    uow,
    clock: { now: () => new Date(now) },
    cause: githubCause({
      token: 't',
      apiUrl: 'https://api.example.test',
      locate: async () => ok('/work/app'),
      run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
      fetch: fetchFake,
    }),
    file: async (body, finding) => ok(filed.push({ body, finding })),
    note: async (note) => ok(notes.push(note)),
    takeBack: async ({ sha, issue, words }) => {
      if (nobody) return ok(0)
      asked.push({ sha, issue, words })
      return ok(1)
    },
  }
  const project = { name: 'app', repo: '/work/app' } as StoredProject
  const TARGET = { workflow: 'full.yml', inputs: {}, paths: [] }
  return {
    causeRuns,
    filed,
    notes,
    asked,
    tip,
    repair: () => {
      repairedAt = now
    },
    someone: () => {
      nobody = false
    },
    green: () => later.unshift(fullRun(3, tip, 'success')),
    wait: (minutes: number) => {
      now += minutes * MINUTE
    },
    /** a pass that may fail, as one does while GitHub refuses */
    tick: () => causeSteps(deps, project, TARGET),
    pass: async () => {
      const done = await causeSteps(deps, project, TARGET)
      if (!done.ok) throw new Error(done.error.detail)
      return done.value
    },
    /** every started run ends: red for what its commit has broken */
    finish: () => {
      for (const run of causeRuns.filter((candidate) => candidate.status !== 'completed')) {
        run.status = 'completed'
        run.red = run.files.filter((file) => numberOf(run.sha) >= (broke[file] ?? Number.POSITIVE_INFINITY))
      }
    },
    verdict: () => readBatchVerdict(db.sql, 'o/app', tip),
  }
}

describe('a red batch run', () => {
  test('a cause run with a red step that names no file of its own clears nothing as flaky', async () => {
    const w = world({ flaky: [A], unnamedStep: true })
    for (let round = 0; round < 2; round++) {
      await w.pass()
      w.finish()
    }
    expect((await w.verdict()).state).toBe('red')
    expect(w.filed).toEqual([])
  })

  test('one bad change of ten: its files run again, then every change at once, and that change is named', async () => {
    const w = world({ broke: { [A]: 7 } })
    await w.pass()
    await w.pass()
    // the red commit alone, once
    expect(w.causeRuns.map((run) => [run.sha, run.files])).toEqual([[w.tip, [A]]])
    expect(await w.verdict()).toEqual({ state: 'pending', words: '' })
    w.finish()
    await w.pass()
    expect(w.causeRuns.map((run) => numberOf(run.sha))).toEqual([11, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    w.finish()
    await w.pass()

    const words = `The full run of ${w.tip.slice(0, 10)} is red: change ${shaOf(7).slice(0, 10)} (#507, lead of Issue 907) turned ${A} red. Range: ${shaOf(1).slice(0, 10)}..${w.tip.slice(0, 10)}.`
    expect(await w.verdict()).toEqual({ state: 'red', words })
    // what the Watch reads: the one change it sends back
    expect((await readBatchRuling(db.sql, 'o/app', w.tip))?.culprits).toEqual([shaOf(7)])
    expect(w.notes).toEqual([{ slug: 'o/app', sha: w.tip, jobs: ['unit (1/3)'], words }])
    expect(w.filed).toEqual([])
    // decided once: nothing more is asked
    await w.pass()
    expect(w.causeRuns).toHaveLength(10)
  })

  test('two bad changes: each is named for the file it broke', async () => {
    const w = world({ broke: { [A]: 4, [B]: 8 } })
    for (let round = 0; round < 3; round++) {
      await w.pass()
      w.finish()
    }
    const { words } = await w.verdict()
    expect(words).toContain(`change ${shaOf(4).slice(0, 10)} (#504, lead of Issue 904) turned ${A} red`)
    expect(words).toContain(`change ${shaOf(8).slice(0, 10)} (#508, lead of Issue 908) turned ${B} red`)
  })

  test('a flaky file: green on the same commit counts as green, with one finding for the file', async () => {
    const w = world({ flaky: [A] })
    await w.pass()
    w.finish()
    await w.pass()
    expect(await w.verdict()).toEqual({
      state: 'flaky',
      words: `${A} failed in the full run and passed again on the same commit.`,
    })
    expect(w.causeRuns).toHaveLength(1)
    expect(w.notes).toEqual([])
    expect(w.filed.map(({ body, finding }) => [body.title, body.repo, finding])).toEqual([
      [`Flaky: ${A}`, 'app', { loop: 'batch', class: 'flaky', subject: A, repeatWindowMs: 0 }],
    ])
  })

  test('a red type check names no test: the static checks run in place of files', async () => {
    const w = world({ broke: { static: 5 } })
    for (let round = 0; round < 3; round++) {
      await w.pass()
      w.finish()
    }
    expect(w.causeRuns.every((run) => run.files.join() === 'static')).toBe(true)
    expect((await w.verdict()).words).toContain(
      `change ${shaOf(5).slice(0, 10)} (#505, lead of Issue 905) turned the static checks red`,
    )
  })

  test('a red test job that names no test is never flaky, whatever the static checks say', async () => {
    const w = world({ nameless: true })
    await w.pass()
    w.finish()
    await w.pass()
    const { state, words } = await w.verdict()
    expect(state).toBe('red')
    expect(words).toContain('scenarios (1/3) failed or did not finish without naming a test, so it cannot be run again')
  })

  test('a cancelled job beside a flaky file keeps the run red', async () => {
    const w = world({ broke: {}, flaky: ['apps/a.test.ts'], cancelled: true })
    await w.pass()
    w.finish()
    await w.pass()
    const { state, words } = await w.verdict()
    expect(state).toBe('red')
    expect(words).toContain('e2e (1/2) failed or did not finish')
  })

  test('a repo that cannot start the run is red at once, with no change named', async () => {
    const w = world({ broke: { [A]: 7 }, startAnswers: 404 })
    await w.pass()
    const { state, words } = await w.verdict()
    expect(state).toBe('red')
    expect(words).toContain('no change is named: no cause run could start')
  })

  test('an error of GitHub fails the pass and leaves the verdict to a later one', async () => {
    const w = world({ broke: { [A]: 7 }, noPulls: true })
    for (let round = 0; round < 3; round++) {
      await w.tick()
      w.finish()
    }
    expect((await w.tick()).ok).toBe(false)
    expect((await w.verdict()).state).toBe('pending')
  })

  test('runs that never end are given up after 90 minutes', async () => {
    const w = world({ broke: { [A]: 7 } })
    await w.pass()
    w.wait(90)
    await w.pass()
    expect((await w.verdict()).words).toContain('no change is named: the failed files did not run again in time')
  })
})

describe('a branch left red for half an hour', () => {
  /** a red run of change 7, decided, at minute 0 */
  const named = async (input: Parameters<typeof world>[0] = {}) => {
    const w = world({ broke: { [A]: 7 }, ...input })
    for (let round = 0; round < 3; round++) {
      await w.pass()
      w.finish()
    }
    return w
  }

  test('the lead of the named change is asked for the revert at minute 30, once', async () => {
    const w = await named()
    w.wait(29)
    await w.pass()
    expect(w.asked).toEqual([])
    w.wait(1)
    expect(await w.pass()).toEqual([`app: asked back ${shaOf(7).slice(0, 10)}`])
    w.wait(30)
    await w.pass()
    expect(w.asked).toEqual([
      {
        sha: shaOf(7),
        issue: 907,
        words: `master has been red for 30 minutes and no repair has landed. Change ${shaOf(7).slice(0, 10)} (#507, lead of Issue 907) turned ${A} red. Take it back now and repair it later: on a branch rebased onto origin/master run git revert --no-edit ${shaOf(7)} (every commit of it where it landed as several, -m 1 for a merge commit), then factory land --allow-red.`,
      },
    ])
  })

  test('a change with a migration is to be repaired forward', async () => {
    const w = await named({ migration: 7 })
    w.wait(30)
    await w.pass()
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]?.words).toContain('It holds a migration, so it is not taken back: repair it forward')
    expect(w.asked[0]?.words).not.toContain('git revert')
  })

  test('a repair that landed since the red commit, or a green run, asks nobody', async () => {
    const repaired = await named()
    repaired.wait(10)
    repaired.repair()
    repaired.wait(30)
    await repaired.pass()
    expect(repaired.asked).toEqual([])

    await db.sql`TRUNCATE factory.batch_verdicts`
    const green = await named()
    green.green()
    green.wait(30)
    await green.pass()
    expect(green.asked).toEqual([])
  })

  test('a sentence nobody could take is asked again at a later pass', async () => {
    const w = await named({ nobody: true })
    w.wait(30)
    await w.pass()
    w.someone()
    await w.pass()
    await w.pass()
    expect(w.asked).toHaveLength(1)
  })
})

describe('what a reader of the red full run sees', () => {
  const sha = shaOf(11)
  const read = (state: 'none' | 'pending' | 'flaky' | 'red', endedAt: string) =>
    commitChecks({
      api: 'https://api.example.test',
      read: async (url, schema) => {
        if (url.endsWith('/contents/project.yaml')) throw new GithubHttpError(404)
        if (url.includes('/full.yml/runs'))
          return schema.parse({
            workflow_runs: [
              {
                id: 2,
                workflow_id: 9,
                event: 'workflow_dispatch',
                status: 'completed',
                display_title: `CI full run of ${sha}`,
                conclusion: 'failure',
                updated_at: endedAt,
              },
            ],
          })
        if (url.includes('/jobs')) {
          const job = { name: 'static', status: 'completed', html_url: null, head_sha: sha }
          return schema.parse({ jobs: [{ ...job, conclusion: 'failure' }] })
        }
        if (url.includes('/compare/')) return schema.parse({ status: 'identical' })
        return schema.parse({ workflow_runs: [] })
      },
      verdictOf: async () => ({ state, words: state === 'red' ? 'who broke it' : '' }),
    }).redFullRun('o/app', 'master', (name) => name)
  const old = '2027-01-01T00:00:00Z'

  test('a run undecided for two hours reads as red, whatever holds the verdict up', async () => {
    expect((await read('pending', old))?.jobs.map((job) => job.name)).toEqual(['static'])
  })

  test('nothing while it is undecided or flaky, the red with its words once decided', async () => {
    expect(await read('pending', new Date().toISOString())).toBeNull()
    expect(await read('flaky', old)).toBeNull()
    // just ended, and the loop has not taken it up yet
    expect(await read('none', new Date().toISOString())).toBeNull()
    expect((await read('red', old))?.words).toBe('who broke it')
    expect((await read('none', old))?.jobs.map((job) => job.name)).toEqual(['static'])
  })
})
