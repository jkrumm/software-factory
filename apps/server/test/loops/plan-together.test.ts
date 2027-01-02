import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { ReleaseUrgency } from '@software-factory/contract'
import { postgresBatchStore } from '../../src/adapters/postgres/batch-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresReleaseStore } from '../../src/adapters/postgres/release-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { batchJudge } from '../../src/adapters/quality/batch-judge.ts'
import { batchPass } from '../../src/app/loops/batch.ts'
import type { CauseDeps } from '../../src/app/loops/cause.ts'
import { releasePass } from '../../src/app/loops/release.ts'
import { isTogether, testsWaitOf, togetherReads } from '../../src/app/plan-together.ts'
import { recordDeferral } from '../../src/app/planning-chain.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { planViews } from '../../src/app/planning-row-states.ts'
import { setPlanStatus } from '../../src/app/planning-slate.ts'
import type { FullRun, LandedChange } from '../../src/domains/quality/batch.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { readRuleRows } from '../../src/read/landing-rules.ts'
import { readIssues } from '../../src/read/planning.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/**
 * A plan with `release: together`, from its first row to its release: the planning pass, the batch loop and the release
 * loop over one real Postgres. Only the clock, GitHub and the deploy are fakes.
 */
let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(() => world.stop())
beforeEach(() => world.reset())

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const shaOf = (n: number) => String(n).padStart(40, '0')

interface Row {
  key: string
  after?: string[]
}

/** Rows `r1` to `r<count>`; `chained` ones each wait for the row before. */
const rowsOf = (count: number, chained: readonly number[] = []): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `r${i + 1}`,
    ...(chained.includes(i + 1) ? { after: [`r${i}`] } : {}),
  }))

const folderOf = (plans: Record<string, { together: boolean; rows: Row[] }>) => ({
  commit: 'c1',
  files: Object.entries(plans)
    .flatMap(([plan, { together, rows }]) => [
      [`${plan}/plan.md`, `---\nproduct: app\ntitle: ${plan}\n${together ? 'release: together\n' : ''}---\n`] as const,
      ...rows.map(
        ({ key, after }) =>
          [
            `${plan}/${key}.yaml`,
            `title: Row ${key}\nfacts: { why: w }\n${after ? `after: [${after.join(', ')}]\n` : ''}`,
          ] as const,
      ),
    ])
    .map(([path, text]) => ({
      path: `docs/plan/${path}`,
      blob: new Bun.CryptoHasher('sha1').update(text).digest('hex'),
      state: 'text' as const,
      text,
    })),
})

const noRed: CauseDeps = {
  uow: {
    run: (work: (stores: never) => unknown) =>
      work({ verdicts: { undecided: async () => [], flaky: async () => new Set() } } as never),
  } as never,
  clock: { now: () => new Date() },
  cause: { look: async () => ok({ slug: 'o/app', branch: 'main', runs: [], changes: [] }) } as never,
  file: async () => ok(undefined),
  note: async () => ok(0),
  takeBack: async () => ok(0),
}

/** The repo `app`, which tests in batches and, with `cadence`, releases on a timer. */
function repoOf(
  plans: Record<string, { together: boolean; rows: Row[] }>,
  { cadence = true }: { cadence?: boolean } = {},
) {
  const { clock } = world
  const batch = { changes: 10, after: '60m', workflow: 'full.yml' }
  world.source.add('app', {
    project: {
      state: 'text',
      sha: 'sha',
      value: {
        apiVersion: 'factory/v2',
        name: 'app',
        batch,
        deploy: { mode: 'make', ...(cadence ? { cadence: '2h' } : {}) },
      },
    },
    folder: folderOf(plans),
  })
  const uow = postgresUnitOfWork(world.db.sql, (tx) => ({
    planning: postgresPlanningStore(tx),
    reads: readIssues(tx),
    work: postgresWorkStore(tx),
    batches: postgresBatchStore(tx),
    releases: postgresReleaseStore(tx),
  }))
  const changes: LandedChange[] = [{ before: shaOf(0), after: shaOf(1), at: clock.now() }]
  const runs: FullRun[] = [
    { id: 1, attempt: 1, sha: shaOf(1), at: clock.now(), done: true, conclusion: 'success', endedAt: clock.now() },
  ]
  const numberOf = (sha: string) => Number(sha)
  const issues = new Map<string, IssueId>()
  const started: { reason: string; at: Date }[] = []
  const deploys: string[] = []
  /** the verdict stored for a red run, by its commit */
  const reds = new Map<string, string[]>()
  let green = shaOf(1)
  let live = shaOf(1)

  const forge = {
    look: async () => ok({ slug: 'o/app', branch: 'main', runs: [...runs], changes: [...changes] }),
    inert: async () => ok(false),
    holds: async (_slug: string, later: string, sha: string) => ok(numberOf(later) >= numberOf(sha)),
    start: async ({ sha }: { sha: string }) => {
      const at = clock.now()
      runs.unshift({ id: runs.length + 1, attempt: 1, sha, at, done: false, conclusion: null, endedAt: null })
      return ok(undefined)
    },
  }
  const judge = batchJudge({
    forge,
    ruling: async (_slug, sha) => {
      const culprits = reds.get(sha)
      return culprits ? { verdict: 'red' as const, words: 'unit is red', culprits } : null
    },
  })
  const together = togetherReads(uow)

  const pass = async () => {
    for (const { row, issue } of value(await planningPass(world.deps)).filed) {
      issues.set(row, issue)
      await world.send(issue, 'settled', 'settled', {})
    }
    const tested = value(
      await batchPass({
        uow,
        cause: noRed,
        clock,
        forge,
        green: {
          move: async ({ sha }) => {
            green = sha
            return ok('moved' as const)
          },
        },
        greenAt: new Map(),
        inert: new Map(),
        together,
      }),
    )
    const released = value(
      await releasePass({
        uow,
        clock,
        ids: world.deps.ids,
        locate: async () => ok('/work/app'),
        projects: {
          checksOf: async () =>
            ok({
              windowMs: 30 * MINUTE,
              deployMode: 'make' as const,
              makeVerify: true,
              probes: [],
              batch: { afterMs: HOUR, workflow: 'full.yml', paths: [] },
              ...(cadence ? { cadence: { everyMs: 2 * HOUR, project: 'app' } } : {}),
            }),
        },
        versions: {
          refs: async () => ok({ target: green, head: changes[0]?.after ?? green }),
          live: async () => ok(live),
          ready: async () => ok(undefined),
          holds: async ({ at, commit }) => ok(numberOf(at) >= numberOf(commit)),
          addedSql: async () => ok([]),
        },
        runner: {
          start: async () => {
            live = green
            deploys.push(live)
            return ok(undefined)
          },
          read: async () => ok({ deploy: 0, verify: 0, back: null, log: '' }),
        },
        file: async () => ok({ issue: null }),
        together: { plans: together, judge },
      }),
    )
    expect([...tested.problems, ...released.problems]).toEqual([])
    started.push(...tested.started.map(({ reason }) => ({ reason, at: clock.now() })))
  }

  const begin = async (row: string, attempt: number) => {
    const issue = issues.get(row)
    if (!issue) throw new Error(`row ${row} is not filed: it waits`)
    if (attempt === 1) {
      await world.send(issue, 'admitted', 'admitted', {})
      await world.send(issue, 'started', 'lead_started', { attempt, terminal: `lead-${row}` })
      await world.db.sql`INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at)
        VALUES (${issue}, 1, ${row}, ${`/work/${row}`}, ${clock.now()})`
    }
    return issue
  }
  /** the row's change lands in a merge window of its lead, which ships it */
  const land = async (row: string, { urgent, attempt = 1 }: { urgent?: ReleaseUrgency; attempt?: number } = {}) => {
    const issue = await begin(row, attempt)
    // one merge window at a time
    clock.advance(MINUTE)
    const at = clock.now()
    const before = changes[0]?.after ?? shaOf(0)
    const commit = shaOf(numberOf(before) + 1)
    changes.unshift({ before, after: commit, at })
    await world.db
      .sql`INSERT INTO factory.merge_windows (project, cwd, requested_at, acquired_at, released_at, exit_code)
      VALUES ('app', ${`/work/${row}`}, ${at}, ${at}, ${at}, 0)`
    // as the ship does: what may not wait keeps the repo's own rule
    const waits =
      cadence || urgent
        ? null
        : await testsWaitOf(
            { uow, judge },
            {
              issue: { id: issue },
              repo: '/work/app',
              sha: commit,
              batch: { afterMs: HOUR, workflow: 'full.yml', paths: [] },
            },
          )
    const release = {
      commit,
      repo: 'app',
      ...(urgent ? { urgent } : {}),
      ...(waits ? { tests: true as const } : {}),
    }
    const payload = { attempt: 1, ...(cadence || waits ? { release } : { watch: { windowMs: 30 * MINUTE } }) }
    await world.send(issue, `shipped-${commit}`, 'shipped', payload, 'lead')
    return commit
  }

  return {
    uow,
    started,
    deploys,
    pass,
    land,
    issueOf: (row: string) => issues.get(row) as IssueId,
    files: (next: Record<string, { together: boolean; rows: Row[] }>) =>
      world.source.set('app', { folder: { ...folderOf(next), commit: 'c2' } }),
    /** the clock goes on, with a pass every ten minutes, as the loops tick */
    wait: async (minutes: number) => {
      for (let gone = 0; gone < minutes; gone += 10) {
        clock.advance(Math.min(10, minutes - gone) * MINUTE)
        await pass()
      }
    },
    /** the run under way ends; `culprits`: the commits its stored verdict names */
    finish: async (conclusion: 'success' | 'failure', culprits: string[] = []) => {
      const run = runs.find((one) => !one.done)
      if (!run) throw new Error('no run is under way')
      Object.assign(run, { done: true, conclusion, endedAt: clock.now() })
      if (conclusion === 'failure') reds.set(run.sha, culprits)
      await pass()
      await pass()
    },
    state: async (row: string) => {
      const [found] = (await world.db
        .sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issues.get(row) ?? ''}`) as {
        state: string
        wait_reason: string | null
      }[]
      return found?.wait_reason ? `${found.state}:${found.wait_reason}` : found?.state
    },
    waitsFor: async (plan: string) => {
      const views = value(await uow.run(async (stores) => ok(await planViews(stores, clock.now()))))
      return views.find((view) => view.project === 'app')?.together?.[plan]
    },
  }
}

const reasons = (started: readonly { reason: string }[]) => started.map(({ reason }) => reason)

describe('a plan released together', () => {
  test('twelve rows over ten hours, some chained: one full run, one release, and no row waits for the run', async () => {
    const rows = rowsOf(12, [2, 3, 6, 7, 11])
    const app = repoOf({ big: { together: true, rows } })
    await app.pass()
    for (const { key } of rows) {
      await app.wait(50)
      // throws where the row before has landed and this one is still not filed
      await app.land(key)
      await app.pass()
      if (key === 'r9')
        expect(await app.waitsFor('big')).toBe('9 of 12 landed; all tests and one release after the last')
    }
    expect(reasons(app.started)).toEqual(['plan'])
    expect(app.deploys).toEqual([])
    expect(await app.waitsFor('big')).toBe('12 of 12 landed; all tests, then one release')

    await app.wait(20)
    await app.finish('success')
    await app.wait(180)
    expect(reasons(app.started)).toEqual(['plan'])
    expect(app.deploys).toEqual([shaOf(13)])
    for (const { key } of rows) expect(await app.state(key)).toBe('watching')
  })

  test('without the key the same rows are tested and released as before, and a chained row waits for the close', async () => {
    const rows = rowsOf(4, [2])
    const app = repoOf({ big: { together: false, rows } })
    await app.pass()
    await app.land('r1')
    await app.wait(50)
    expect(app.started).toEqual([])
    expect(app.issueOf('r2')).toBeUndefined()
    await app.wait(20)
    expect(reasons(app.started)).toEqual(['age'])
    await app.finish('success')
    expect(app.deploys).toEqual([shaOf(2)])
    expect(await app.waitsFor('big')).toBeUndefined()
  })

  test('a red run at the end: the row it names goes on, its repair gets one more run, then the one release', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) } })
    await app.pass()
    await app.land('r1')
    const culprit = await app.land('r2')
    await app.land('r3')
    await app.pass()
    await app.finish('failure', [culprit])
    await app.wait(180)
    expect(app.deploys).toEqual([])
    expect(reasons(app.started)).toEqual(['plan'])

    // the cause workflow's verdict wakes the lead of the named row, which lands its repair
    await world.send(app.issueOf('r2'), 'red', 'woken', { since: world.clock.now().toISOString(), detail: 'red' })
    await app.land('r2', { attempt: 2 })
    await app.pass()
    expect(reasons(app.started)).toEqual(['plan', 'plan'])
    await app.finish('success')
    await app.wait(180)
    expect(app.deploys).toEqual([shaOf(5)])
    expect(reasons(app.started)).toEqual(['plan', 'plan'])
  })

  test('an urgent fix in the middle is tested and leaves at once, and the plan still ends with one run and one release', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(4) }, other: { together: false, rows: [{ key: 'fix' }] } })
    await app.pass()
    await app.land('r1')
    await app.land('r2')
    await app.wait(120)
    expect(app.started).toEqual([])
    await app.land('fix', { urgent: 'incident' })
    await app.pass()
    expect(reasons(app.started)).toEqual(['release'])
    await app.finish('success')
    expect(app.deploys).toEqual([shaOf(4)])

    await app.land('r3')
    await app.wait(180)
    expect(app.deploys).toHaveLength(1)
    await app.land('r4')
    await app.pass()
    await app.finish('success')
    expect(reasons(app.started)).toEqual(['release', 'plan'])
    expect(app.deploys).toEqual([shaOf(4), shaOf(6)])
  })

  test('the overdue figure knows a landing of such a plan, and takes one without a folder as none', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(2) } })
    await app.pass()
    await app.land('r1')
    const { sql } = world.db
    await sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
      VALUES ('app', ${world.clock.now()}, ${world.clock.now()}, ${world.clock.now()}, 0)`
    const until = new Date(world.clock.now().getTime() + HOUR)
    const { landings } = await readRuleRows(sql, { since: new Date(until.getTime() - 2 * HOUR), until })
    expect(landings.map(({ together }) => together).toSorted()).toEqual([false, true])
  })

  test('a lead that waits on a row of its own plan goes on once that has landed; one of another plan waits for the close', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) }, other: { together: false, rows: [{ key: 'one' }] } })
    await app.pass()
    const defer = async (row: string) => {
      const issue = app.issueOf(row)
      await world.send(issue, 'admitted', 'admitted', {})
      await world.send(issue, 'started', 'lead_started', { attempt: 1, terminal: `lead-${row}` })
      const deferral = {
        kind: 'deferred' as const,
        payload: { attempt: 1, after: [app.issueOf('r1')] },
        actor: 'lead' as const,
      }
      const recorded = await world.deps.uow.run((stores) =>
        recordDeferral(stores, world.deps, { issueId: issue, key: key('deferred', issue), event: deferral }),
      )
      expect(recorded.ok).toBe(true)
    }
    await defer('r2')
    await defer('one')
    await app.pass()
    expect(await app.state('r2')).toBe('waiting:dependency')
    await app.land('r1')
    await app.pass()
    expect(await app.state('r2')).toBe('working')
    expect(await app.state('one')).toBe('waiting:dependency')
  })

  test('a paused plan holds nothing until it goes on', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) } })
    await app.pass()
    await app.land('r1')
    await app.wait(180)
    expect(app.started).toEqual([])
    const turn = async (verb: 'pause' | 'resume') =>
      value(await setPlanStatus(world.deps, { plan: 'app/big', verb, reason: 'r', actor: 'owner' }))
    await turn('pause')
    expect(await app.waitsFor('big')).toBeUndefined()
    // the Watch still allows for the day its run may take
    expect(await isTogether(app.uow, app.issueOf('r1'))).toBe(true)
    await app.pass()
    expect(reasons(app.started)).toEqual(['age'])
    await app.finish('success')
    expect(app.deploys).toEqual([shaOf(2)])

    await turn('resume')
    await app.land('r2')
    await app.wait(180)
    expect(app.started).toHaveLength(1)
  })

  test('24 hours after the oldest untested change its run starts, and the release follows', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) } })
    await app.pass()
    await app.land('r1')
    await app.wait(23 * 60)
    expect(app.started).toEqual([])
    await app.wait(60)
    expect(reasons(app.started)).toEqual(['age'])
    await app.finish('success')
    expect(app.deploys).toEqual([shaOf(2)])
  })

  test('a change of another plan keeps its own rule, and its run tests everything landed', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) }, other: { together: false, rows: [{ key: 'one' }] } })
    await app.pass()
    await app.land('r1')
    await app.wait(120)
    await app.land('one')
    await app.wait(50)
    expect(app.started).toEqual([])
    await app.wait(10)
    expect(reasons(app.started)).toEqual(['age'])
    await app.finish('success')
    // tested, and its release waits with the plan's
    await app.wait(180)
    expect(app.deploys).toEqual([])
    await app.land('r2')
    await app.land('r3')
    await app.pass()
    await app.finish('success')
    expect(reasons(app.started)).toEqual(['age', 'plan'])
    expect(app.deploys).toEqual([shaOf(5)])
  })

  test('in a repo without a timer a shipped row waits for the one run, and its watch begins once it is judged', async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(2, [2]) } }, { cadence: false })
    await app.pass()
    await app.land('r1')
    await app.wait(60)
    expect(await app.state('r1')).toBe('waiting:release')
    await app.land('r2')
    await app.pass()
    expect(reasons(app.started)).toEqual(['plan'])
    await app.wait(20)
    expect(await app.state('r1')).toBe('waiting:release')
    await app.finish('success')
    expect([await app.state('r1'), await app.state('r2')]).toEqual(['watching', 'watching'])
  })

  test("in such a repo an urgent row keeps the repo's own rule: its watch begins, and its run starts by age", async () => {
    const app = repoOf({ big: { together: true, rows: rowsOf(3) } }, { cadence: false })
    await app.pass()
    await app.land('r1')
    await app.land('r2', { urgent: 'security' })
    expect(await app.state('r2')).toBe('watching')
    await app.wait(50)
    expect(app.started).toEqual([])
    await app.wait(20)
    expect(reasons(app.started)).toEqual(['age'])
  })
})
