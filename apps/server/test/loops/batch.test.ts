import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { githubBatch } from '../../src/adapters/github/batch.ts'
import { postgresBatchStore } from '../../src/adapters/postgres/batch-store.ts'
import { postgresReleaseStore } from '../../src/adapters/postgres/release-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { batchPass } from '../../src/app/loops/batch.ts'
import type { CauseDeps } from '../../src/app/loops/cause.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { ok } from '../../src/kernel/result.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** The batch loop over a real Postgres, a fake clock and a fake GitHub: when it starts the full tests, and on which commit. */
let db: TestCluster
const START = Date.parse('2027-01-02T08:00:00Z')
const MINUTE = 60_000

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())
beforeEach(async () => {
  await db.sql`TRUNCATE factory.batch_runs, factory.merge_windows, factory.lead_attempts, factory.intake_subjects CASCADE`
})

const shaOf = (n: number) => String(n).padStart(40, 'a')

interface Run {
  sha: string
  status: string
  conclusion: string | null
}

/** What is done about a red run has its own test (`cause.test.ts`): here no run is taken up. */
const noRed: CauseDeps = {
  uow: {
    run: (work: (stores: never) => unknown) =>
      work({ verdicts: { undecided: async () => [], flaky: async () => new Set() } } as never),
  } as never,
  clock: { now: () => new Date(START) },
  cause: { look: async () => ok({ slug: 'o/app', branch: 'master', runs: [], changes: [] }) } as never,
  file: async () => ok(undefined),
  note: async () => ok(0),
  takeBack: async () => ok(0),
}

/** A GitHub with one repo: `land` moves its master, `starts` are the commits it was asked to test. */
function world(
  rule: {
    changes: number
    after: string
    workflow?: string
    inputs?: Record<string, string>
    paths?: string[]
  } | null = {
    changes: 10,
    after: '60m',
  },
) {
  const workflow = rule?.workflow ?? 'full.yml'
  const sent: Record<string, string>[] = []
  /** runs of the batch workflow that other events started */
  const others: { sha: string; conclusion: string }[] = []
  let now = START
  let landed = 0
  let answer: () => Response = () => new Response(null, { status: 204 })
  const activity: { before: string; after: string; timestamp: string; activity_type: string }[] = []
  const files = new Map<string, string[]>()
  const runs: Run[] = []
  const starts: string[] = []
  const inert = new Map<string, boolean>()
  const moved: string[] = []
  const flaky = new Set<string>()
  const greenAt = new Map<string, string>()

  const fetchFake = (async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { ref: string; inputs: { sha: string } }
      expect(body.ref).toBe('master')
      expect(url.pathname).toEndWith(`/workflows/${workflow}/dispatches`)
      sent.push(body.inputs)
      starts.push(body.inputs.sha)
      return answer()
    }
    if (url.pathname === '/repos/o/app') return Response.json({ default_branch: 'master' })
    if (url.pathname.endsWith('/activity')) return Response.json(activity)
    if (url.pathname.endsWith(`/workflows/${workflow}/runs`))
      // GitHub files every started run under the tip of the branch: only the title names the commit
      return Response.json({
        workflow_runs: [
          ...others.map((run, id) => ({
            id: 1000 + id,
            event: 'push',
            head_sha: run.sha,
            display_title: 'feat: a push',
            status: 'completed',
            conclusion: run.conclusion,
          })),
          ...runs.map((run, id) => ({
            id,
            event: 'workflow_dispatch',
            head_sha: activity[0]?.after,
            display_title: `CI full run of ${run.sha}`,
            status: run.status,
            conclusion: run.conclusion,
          })),
        ],
      })
    const after = url.pathname.split('...')[1] ?? ''
    return Response.json({ files: (files.get(after) ?? []).map((filename) => ({ filename })) })
  }) as unknown as typeof fetch

  const project = {
    name: 'app',
    repo: '/work/app',
    source: 'file',
    project: { work: false, deploy: {}, ...(rule ? { batch: { workflow, inputs: {}, paths: [], ...rule } } : {}) },
  } as StoredProject
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    planning: { projects: async () => [project] } as never,
    batches: postgresBatchStore(tx),
    releases: postgresReleaseStore(tx),
  }))
  return {
    starts,
    sent,
    others,
    /** where `green` was asked to move */
    moved,
    /** commits whose red run was judged flaky */
    flaky,
    runs,
    tip: () => activity[0]?.after ?? '',
    wait: (minutes: number) => {
      now += minutes * MINUTE
    },
    now: () => new Date(now),
    answers: (next: () => Response) => {
      answer = next
    },
    land: (changed: string[] = ['apps/a.ts']) => {
      const [before, after] = [shaOf(landed), shaOf(++landed)]
      activity.unshift({ before, after, timestamp: new Date(now).toISOString(), activity_type: 'pr_merge' })
      files.set(after, changed)
    },
    /** GitHub lists the started run, ended as given; no conclusion: it still runs */
    list: (sha: string, conclusion: string | null) => {
      const known = runs.find((run) => run.sha === sha)
      const run = { sha, status: conclusion ? 'completed' : 'in_progress', conclusion }
      if (known) Object.assign(known, run)
      else runs.unshift(run)
    },
    pass: async () => {
      const done = await batchPass({
        uow,
        cause: {
          ...noRed,
          uow: {
            run: (work: (stores: never) => unknown) =>
              work({ verdicts: { undecided: async () => [], flaky: async () => flaky } } as never),
          } as never,
        },
        clock: { now: () => new Date(now) },
        forge: githubBatch({
          token: 't',
          apiUrl: 'https://api.example.test',
          locate: async () => ok('/work/app'),
          run: async () => ({ exitCode: 0, stdout: 'git@github.com:o/app.git\n' }),
          fetch: fetchFake,
        }),
        inert,
        green: {
          move: async ({ sha }) => {
            moved.push(sha)
            return ok('moved' as const)
          },
        },
        greenAt,
      })
      if (!done.ok) throw new Error(done.error.detail)
      return done.value
    },
  }
}

/** A repair landed: a lead of an Issue filed for a red check of the repo gave the merge window back. */
async function repairLands(at: Date, subject = 'o/app:unit (1/3)') {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_7', 'app', 'watching', 1) ON CONFLICT DO NOTHING`
  await db.sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at)
    VALUES ('issue_7', 1, 'factory/7-1', '/work/app-7', ${at})`
  await db.sql`INSERT INTO factory.intake_subjects (source, subject, fingerprint, issue_id, filed_at, last_seen)
    VALUES ('checks', ${subject}, 'f', 'issue_7', ${at}, ${at})`
  await db.sql`INSERT INTO factory.merge_windows (project, cwd, requested_at, acquired_at, released_at, exit_code)
    VALUES ('app', '/work/app-7', ${at}, ${at}, ${at}, 0)`
}

describe('a repair that landed later than a commit', () => {
  test('is not the merge window that landed the commit itself', async () => {
    const landed = new Date(START)
    const repaired = (since: Date) =>
      postgresBatchStore(db.sql).repairLanded({ project: 'app', slug: 'o/app', since, later: true })
    // released after its own push, so a plain "since" counts it
    await db.sql`TRUNCATE factory.merge_windows`
    await repairLands(new Date(START + 60_000))
    await db.sql`UPDATE factory.merge_windows SET requested_at = ${new Date(START - 60_000)}, acquired_at = ${new Date(START - 60_000)}`
    expect(await repaired(landed)).toBe(false)
    await db.sql`UPDATE factory.merge_windows SET acquired_at = ${new Date(START + 30_000)}`
    expect(await repaired(landed)).toBe(true)
  })
})

describe('the batch loop', () => {
  test('the 10th landed change starts the newest commit, the 9th does not', async () => {
    const w = world()
    for (let n = 0; n < 9; n++) w.land()
    await w.pass()
    expect(w.starts).toEqual([])
    w.land()
    expect((await w.pass()).started).toEqual([{ repo: 'app', sha: shaOf(10), reason: 'changes' }])
    expect(w.starts).toEqual([shaOf(10)])
  })

  test('the 60th minute after the first change starts a run, the 59th does not', async () => {
    const w = world()
    w.land()
    w.wait(30)
    w.land()
    w.wait(29)
    await w.pass()
    expect(w.starts).toEqual([])
    w.wait(1)
    expect((await w.pass()).started).toEqual([{ repo: 'app', sha: shaOf(2), reason: 'age' }])
  })

  test('a repeated pass starts nothing twice: before GitHub lists the run, while it runs and after it', async () => {
    const w = world({ changes: 1, after: '60m' })
    w.land()
    await w.pass()
    await w.pass()
    w.list(w.tip(), null)
    w.land()
    await w.pass()
    expect(w.starts).toEqual([shaOf(1)])
    w.list(shaOf(1), 'success')
    await w.pass()
    await w.pass()
    expect(w.starts).toEqual([shaOf(1), shaOf(2)])
  })

  test('two passes at once start one run', async () => {
    const w = world({ changes: 1, after: '60m' })
    w.land()
    await Promise.all([w.pass(), w.pass()])
    expect(w.starts).toEqual([shaOf(1)])
  })

  test('a tested commit is not tested again, and the count starts after it', async () => {
    const w = world({ changes: 2, after: '60m' })
    w.land()
    w.land()
    w.list(w.tip(), 'failure')
    w.wait(600)
    await w.pass()
    w.land()
    await w.pass()
    expect(w.starts).toEqual([])
    w.land()
    await w.pass()
    expect(w.starts).toEqual([shaOf(4)])
  })

  test('a cancelled run judged nothing: its commit is left, the changes before it still count', async () => {
    const w = world({ changes: 2, after: '60m' })
    w.land()
    w.list(w.tip(), 'cancelled')
    await w.pass()
    expect(w.starts).toEqual([])
    w.land()
    await w.pass()
    expect(w.starts).toEqual([shaOf(2)])
  })

  test('a landed repair starts a run at once; the landing of any other Issue does not', async () => {
    const w = world()
    w.land()
    await repairLands(w.now(), 'o/other:unit')
    await w.pass()
    expect(w.starts).toEqual([])
    await db.sql`UPDATE factory.intake_subjects SET subject = 'o/app:unit (1/3)'`
    expect((await w.pass()).started).toEqual([{ repo: 'app', sha: shaOf(1), reason: 'repair' }])
  })

  test('a repair that landed before the last tested commit starts nothing', async () => {
    const w = world()
    w.land()
    await repairLands(w.now())
    w.list(w.tip(), 'success')
    w.wait(5)
    w.land()
    await w.pass()
    expect(w.starts).toEqual([])
  })

  test('plan files alone are no change', async () => {
    const w = world({ changes: 1, after: '60m' })
    w.land(['docs/plan/landing/ld-red.yaml'])
    w.wait(120)
    await w.pass()
    expect(w.starts).toEqual([])
  })

  test('a start GitHub refuses is a problem, and is asked again after 10 minutes', async () => {
    const w = world({ changes: 1, after: '60m' })
    w.land()
    w.answers(() => Response.json({ message: 'Resource not accessible' }, { status: 403 }))
    expect((await w.pass()).problems).toEqual(['app: github 403 on the start: Resource not accessible'])
    w.answers(() => new Response(null, { status: 204 }))
    w.wait(9)
    await w.pass()
    expect(w.starts).toHaveLength(1)
    w.wait(2)
    expect((await w.pass()).started).toHaveLength(1)
  })

  test('a red run leaves green where it is; a green one moves it to its commit, once', async () => {
    const w = world()
    w.land()
    w.list(w.tip(), 'success')
    expect((await w.pass()).green).toEqual([{ repo: 'app', sha: shaOf(1) }])
    w.land()
    w.list(w.tip(), 'failure')
    await w.pass()
    await w.pass()
    expect(w.moved).toEqual([shaOf(1)])
    w.land()
    w.list(w.tip(), 'success')
    await w.pass()
    await w.pass()
    expect(w.moved).toEqual([shaOf(1), shaOf(3)])
  })

  test('a red run judged flaky moves green too', async () => {
    const w = world()
    w.land()
    w.list(w.tip(), 'failure')
    await w.pass()
    expect(w.moved).toEqual([])
    w.flaky.add(w.tip())
    await w.pass()
    expect(w.moved).toEqual([shaOf(1)])
  })

  test('another workflow file is started with its inputs, and only its runs started under a commit count', async () => {
    const w = world({ changes: 1, after: '60m', workflow: 'ci.yml', inputs: { suite: 'all' } })
    w.land()
    // a push run of the same workflow is no batch run: it tests nothing and holds nothing back
    w.others.push({ sha: w.tip(), conclusion: 'success' })
    expect((await w.pass()).green).toEqual([])
    expect(w.sent).toEqual([{ suite: 'all', sha: shaOf(1) }])
    w.list(shaOf(1), 'success')
    expect((await w.pass()).green).toEqual([{ repo: 'app', sha: shaOf(1) }])
  })

  test('a batch outside the paths is counted as tested without a run, and green moves over it', async () => {
    const w = world({ changes: 1, after: '60m', paths: ['apps/**'] })
    w.land(['README.md'])
    w.land(['docs/guide/a.md', 'site/index.html'])
    w.wait(600)
    await w.pass()
    expect(w.starts).toEqual([])
    w.land(['README.md', 'apps/web/a.ts'])
    await w.pass()
    expect(w.starts).toEqual([shaOf(3)])
    w.list(shaOf(3), 'success')
    w.land(['README.md'])
    await w.pass()
    expect(w.moved).toEqual([shaOf(4)])
    expect(w.starts).toEqual([shaOf(3)])
  })

  test('green does not move past a change in the paths', async () => {
    const w = world({ changes: 10, after: '60m', paths: ['apps/**'] })
    w.land()
    w.list(w.tip(), 'success')
    w.land()
    w.land(['README.md'])
    await w.pass()
    expect(w.moved).toEqual([shaOf(1)])
  })

  test('after: 6h waits six hours', async () => {
    const w = world({ changes: 10, after: '6h' })
    w.land()
    w.wait(359)
    await w.pass()
    expect(w.starts).toEqual([])
    w.wait(1)
    expect((await w.pass()).started).toEqual([{ repo: 'app', sha: shaOf(1), reason: 'age' }])
  })

  test('a project without the rule is never read', async () => {
    const w = world(null)
    w.land()
    expect(await w.pass()).toEqual({ repos: 0, started: [], green: [], red: [], problems: [] })
    expect(w.moved).toEqual([])
  })
})
