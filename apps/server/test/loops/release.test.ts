import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ReleaseUrgency, SignalRequest } from '@software-factory/contract'
import { type GitRepo, startGitRepo } from '@software-factory/tests/git-repo'
import { type TestCluster } from '@software-factory/tests/pg'
import { until } from 'basalt-server/test'
import { postgresReleaseStore } from '../../src/adapters/postgres/release-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { MakeAndProbes } from '../../src/adapters/quality/proof.ts'
import { detachedReleases, gitReleaseVersions } from '../../src/adapters/quality/release.ts'
import { deployNow } from '../../src/app/deploy-now.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { releasePass } from '../../src/app/loops/release.ts'
import type { LoopFinding } from '../../src/domains/intake/model.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok, type Result } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * The release loop over a real Postgres, a real repo with its origin, and the real process that runs \`make deploy\`,
 * \`make verify\` and \`make rollback\`. Only the clock and the \`factory\` whose deploy lock it takes are fakes.
 */
let db: TestCluster
let repo: GitRepo
let dir: string
const MINUTE = 60_000
const CADENCE_MINUTES = 120

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())
beforeEach(async () => {
  await resetMigrated(db.sql)
  dir = await mkdtemp('/tmp/factory-release-')
})
afterEach(async () => {
  await repo.stop()
  await rm(dir, { recursive: true, force: true })
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

/** What a deploy makes live is a file; a commit that holds the file \`broken\` is red. */
const makefile = (state: string, ref: string, rollback: boolean) =>
  [
    'deploy:',
    `\t@cp ${state}/live ${state}/before 2>/dev/null || true`,
    `\t@git fetch -q origin && git rev-parse origin/${ref} > ${state}/live && cat ${state}/live >> ${state}/deploys`,
    'version:',
    `\t@cat ${state}/live`,
    'verify:',
    `\t@! git cat-file -e $$(cat ${state}/live):broken 2>/dev/null`,
    ...(rollback ? ['rollback:', `\t@cp ${state}/before ${state}/live`] : []),
    '',
  ].join('\n')

async function world(options: { batch?: boolean; rollback?: boolean } = {}) {
  const { batch = false, rollback = true } = options
  repo = await startGitRepo(makefile(dir, batch ? 'green' : 'master', rollback))
  const first = await repo.git('rev-parse', 'HEAD')
  await writeFile(join(dir, 'live'), `${first}\n`)
  await writeFile(join(dir, 'deploys'), '')
  const factoryBin = join(dir, 'factory')
  await writeFile(factoryBin, '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\nexec "$@"\n')
  await chmod(factoryBin, 0o755)

  const clock = fixedClock('2027-01-02T08:00:00Z')
  const ids = sequentialIds()
  const project = {
    name: 'app',
    repo: '/work/app',
    source: 'file',
    project: { work: false, deploy: { mode: 'make', cadence: '2h' } },
  } as unknown as StoredProject
  const planning = { projects: async () => [project] } as never
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    planning,
    releases: postgresReleaseStore(tx),
    work: postgresWorkStore(tx),
  }))
  const runner = detachedReleases({
    dir: join(dir, 'releases'),
    factoryBin,
    path: process.env.PATH ?? '',
    lockDir: join(dir, 'locks'),
    verifyAgainS: 0,
  })
  const incidents = new Map<string, SignalRequest>()
  const deps = {
    uow,
    clock,
    ids,
    locate: async () => ok(repo.path),
    projects: {
      checksOf: async () =>
        ok({
          windowMs: 30 * MINUTE,
          deployMode: 'make' as const,
          makeVerify: true,
          probes: [],
          cadence: { everyMs: CADENCE_MINUTES * MINUTE, project: 'app' },
          ...(batch ? { batch: { afterMs: 60 * MINUTE } } : {}),
        }),
    } as never,
    versions: gitReleaseVersions({ proof: new MakeAndProbes() }),
    runner,
    file: async (body: SignalRequest, finding: LoopFinding) => {
      incidents.set(`${finding.class}:${finding.subject}`, body)
      return ok({ issue: 'issue_99' as IssueId })
    },
  }

  const open = async () => {
    const [row] = await db.sql`SELECT key FROM factory.releases WHERE ended_at IS NULL`
    return (row as { key: string } | undefined)?.key
  }
  const one = async () => {
    const pass = value(await releasePass(deps))
    expect(pass.problems).toEqual([])
    return pass
  }
  const record = async (issue: IssueId, name: string, event: AnyIssueEvent) =>
    value(await recordIssueEvent({ uow, clock, ids }, { issueId: issue, key: key(name, issue), event }))

  let landed = 0
  return {
    first,
    clock,
    deps,
    incidents,
    runner,
    ask: () => deployNow({ uow, clock }).ask({ project: 'app', by: 'owner' }),
    /** one pass; a release it started runs to its end, and a second pass reads the result */
    pass: async () => {
      await one()
      const key = await open()
      if (!key) return
      await until(
        async () => value(await runner.read(key)) !== 'running' && value(await runner.read(key)) !== 'absent',
        'the release ended',
      )
      await one()
    },
    one,
    wait: (minutes: number) => clock.advance(minutes * MINUTE),
    land: (file = `src/${++landed}.ts`, text = 'x\n') => repo.commit(file, text),
    green: (sha: string) => repo.git('push', '-q', '-f', 'origin', `${sha}:refs/heads/green`),
    live: async () => (await readFile(join(dir, 'live'), 'utf8')).trim(),
    deploys: async () => (await readFile(join(dir, 'deploys'), 'utf8')).split('\n').filter(Boolean),
    releases: async () =>
      (await db.sql`SELECT sha, reason, outcome, went_back FROM factory.releases ORDER BY started_at, key`) as {
        sha: string
        reason: string
        outcome: string | null
        went_back: boolean | null
      }[],
    /** an Issue whose lead shipped this commit before it was live */
    ship: async (commit: string, urgent?: ReleaseUrgency): Promise<IssueId> => {
      const { issue } = value(
        await fileIssue(
          { uow, clock, ids },
          {
            key: key('filed', ids.next('signal')),
            event: {
              kind: 'filed',
              payload: { repo: 'app', title: 'a change', kind: 'feature', origin: 'you' },
              actor: 'factory',
            },
          },
        ),
      )
      await record(issue.id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
      await record(issue.id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
      await record(issue.id, 'started', {
        kind: 'lead_started',
        payload: { attempt: 1, terminal: 'lead-1' },
        actor: 'factory',
      })
      await record(issue.id, 'shipped', {
        kind: 'shipped',
        payload: { attempt: 1, release: { commit, repo: 'app', ...(urgent ? { urgent } : {}) } },
        actor: 'lead',
      })
      return issue.id
    },
    shipAgain: (issue: IssueId, commit: string) =>
      record(issue, 'shipped-again', {
        kind: 'shipped',
        payload: { attempt: 1, release: { commit, repo: 'app' } },
        actor: 'lead',
      }),
    state: async (issue: IssueId) => {
      const [row] = await db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
      const { state, wait_reason } = row as { state: string; wait_reason: string | null }
      return wait_reason ? `${state}:${wait_reason}` : state
    },
  }
}

describe('releases on a cadence', () => {
  test('seven landings give one release, and each landed Issue is watched from it', async () => {
    const w = await world()
    const before = await w.land()
    await w.pass()
    expect(await w.deploys()).toEqual([before])

    const issues: IssueId[] = []
    let newest = ''
    for (let n = 0; n < 7; n++) {
      w.wait(10)
      newest = await w.land()
      issues.push(await w.ship(newest))
      await w.pass()
    }
    expect(await w.deploys()).toEqual([before])
    expect(await Promise.all(issues.map(w.state))).toEqual(issues.map(() => 'waiting:release'))

    w.wait(CADENCE_MINUTES - 70)
    await w.pass()
    await w.pass()
    expect(await w.deploys()).toEqual([before, newest])
    expect(await w.releases()).toEqual([
      { sha: before, reason: 'timer', outcome: 'live', went_back: null },
      { sha: newest, reason: 'timer', outcome: 'live', went_back: null },
    ])
    expect(await Promise.all(issues.map(w.state))).toEqual(issues.map(() => 'watching'))
  })

  test('nothing landed: nothing leaves, however long it is', async () => {
    const w = await world()
    w.wait(CADENCE_MINUTES * 5)
    await w.pass()
    expect(await w.releases()).toEqual([])
  })

  test('an incident leaves at once, and only when all tests passed on it', async () => {
    const w = await world({ batch: true })
    const before = await w.land()
    await w.green(before)
    await w.pass()
    w.wait(5)
    const fix = await w.land()
    const incident = await w.ship(fix, 'incident')
    await w.pass()
    expect(await w.deploys()).toEqual([before])
    expect(value(await w.deps.uow.run(async ({ releases }) => ok(await releases.urgent('app'))))).toEqual([fix])

    await w.green(fix)
    await w.pass()
    expect((await w.releases()).at(-1)).toEqual({ sha: fix, reason: 'incident', outcome: 'live', went_back: null })
    expect(await w.state(incident)).toBe('watching')
  })

  test('`factory deploy now` leaves once, with what had landed when it was asked', async () => {
    const w = await world()
    await w.land()
    await w.pass()
    w.wait(5)
    const asked = await w.land()
    expect(value(await w.ask()).asked).toBe(true)
    expect(value(await w.ask()).asked).toBe(false)
    await w.pass()
    await w.land()
    await w.pass()
    expect((await w.releases()).map(({ reason }) => reason)).toEqual(['timer', 'asked'])
    expect(await w.live()).toBe(asked)
  })

  test('a red verify goes back, wakes its lead, files one incident and is not repeated', async () => {
    const w = await world()
    const good = await w.land()
    await w.pass()
    w.wait(CADENCE_MINUTES)
    const bad = await w.land('broken')
    const issue = await w.ship(bad)
    await w.pass()
    expect(await w.live()).toBe(good)
    expect((await w.releases()).at(-1)).toEqual({ sha: bad, reason: 'timer', outcome: 'refused', went_back: true })
    expect([...w.incidents.keys()]).toEqual([`red:${bad}`])
    expect(await w.state(issue)).toBe('working')

    for (let n = 0; n < 3; n++) {
      w.wait(CADENCE_MINUTES)
      await w.pass()
    }
    expect(await w.deploys()).toEqual([good, bad])
    expect(w.incidents.size).toBe(1)

    await repo.git('rm', '-q', 'broken')
    const fixed = await w.land()
    await w.pass()
    expect((await w.releases()).at(-1)).toMatchObject({ sha: fixed, outcome: 'live' })
  })

  test('without a rollback, a red verify stops the timer; an urgent fix still leaves', async () => {
    const w = await world({ rollback: false })
    await w.land('broken')
    await w.pass()
    expect((await w.releases()).at(-1)).toMatchObject({ outcome: 'refused', went_back: false })
    w.wait(CADENCE_MINUTES * 2)
    await repo.git('rm', '-q', 'broken')
    const fixed = await w.land()
    await w.pass()
    expect(await w.releases()).toHaveLength(1)
    await w.ship(fixed, 'incident')
    await w.pass()
    expect((await w.releases()).at(-1)).toMatchObject({ sha: fixed, reason: 'incident', outcome: 'live' })
  })

  test('a release that holds both halves of a migration is refused; one after the other leaves', async () => {
    const w = await world()
    const expand = await w.land('migrations/0001_add.sql', 'ALTER TABLE a ADD b int;\n')
    await w.land('migrations/0002_drop.sql', '-- contract: 0001_add.sql\nALTER TABLE a DROP c;\n')
    await w.pass()
    await w.pass()
    expect(await w.deploys()).toEqual([])
    expect([...w.incidents.keys()]).toEqual(['both_halves:migrations/0002_drop.sql'])

    await writeFile(join(dir, 'live'), `${expand}\n`)
    await w.pass()
    expect((await w.releases()).map(({ outcome }) => outcome)).toEqual(['live'])
  })

  test.each(['a tracked change', 'another branch', 'a commit origin lacks'])(
    'a checkout with %s ships nothing, and leaves once it is clean',
    async (flaw) => {
      const w = await world()
      const landed = await w.land('src/a.ts')
      if (flaw === 'another branch') await repo.git('checkout', '-q', '-b', 'mine')
      if (flaw === 'a tracked change') await writeFile(join(repo.path, 'src/a.ts'), 'mine\n')
      if (flaw === 'a commit origin lacks') await repo.git('commit', '-q', '--allow-empty', '-m', 'mine')
      const pass = value(await releasePass(w.deps))
      expect(pass.problems.join()).toContain('no release leaves')
      expect(await w.releases()).toEqual([])

      await repo.git('checkout', '-q', '-f', 'master')
      await repo.git('reset', '-q', '--hard', 'origin/master')
      await w.pass()
      expect(await w.deploys()).toEqual([landed])
    },
  )

  test('a lead that ships again while a pass reads git keeps waiting for the later commit', async () => {
    const w = await world()
    const first = await w.land()
    const issue = await w.ship(first)
    await writeFile(join(dir, 'live'), `${first}\n`)
    const later = await w.land()
    const { versions } = w.deps
    w.deps.versions = {
      ...versions,
      holds: async (input) => {
        if (input.commit === first) await w.shipAgain(issue, later)
        return versions.holds(input)
      },
    }
    await w.one()
    expect(await w.state(issue)).toBe('waiting:release')
  })

  test('a server that stopped between the claim and the start starts the release it claimed, once', async () => {
    const w = await world()
    const landed = await w.land()
    w.deps.runner = { ...w.runner, start: async () => ok(undefined) }
    await w.one()
    expect(await w.deploys()).toEqual([])
    w.deps.runner = w.runner
    await w.pass()
    await w.pass()
    expect(await w.deploys()).toEqual([landed])
    expect(await w.releases()).toHaveLength(1)
  })
})
