import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicRef } from '@software-factory/contract/project'
import { gitPublicRefs } from '../../src/adapters/git/product-ref.ts'
import { postgresProductLiveStore } from '../../src/adapters/postgres/product-live-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { EXIT_TIMEOUT, runProcess, type Run } from '../../src/adapters/process.ts'
import { productLivePass } from '../../src/app/loops/product-live.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { ok } from '../../src/kernel/result.ts'
import { shipped } from '../support/live-ships.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/*
 * The product-live pass over a real Postgres and real git: an origin and its clone, whose main has four changes and whose
 * `public` branch and `v1.10.0` tag stop at the first.
 */
let db: TestCluster
let dir: string
let clone: string
const shas: string[] = []
const NOW = new Date('2026-12-20T12:00:00Z')
const at = (day: number) => new Date(Date.UTC(2026, 11, day))

const git = async (cwd: string, ...args: string[]) => {
  const done = await runProcess(
    ['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    20_000,
  )
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed`)
  return done.stdout.trim()
}

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await realpath(await mkdtemp(join(tmpdir(), 'product-live-')))
  const origin = join(dir, 'origin')
  await runProcess(['git', 'init', '-q', '-b', 'main', origin], 20_000)
  for (const n of [1, 2, 3, 4]) {
    await git(origin, 'commit', '-q', '--allow-empty', '-m', `change ${n}`)
    shas.push(await git(origin, 'rev-parse', 'HEAD'))
  }
  await git(origin, 'branch', 'public', shas[0] ?? '')
  // by version 1.10.0 is newer than 1.9.0, by name it is not
  await git(origin, 'tag', 'v1.9.0', shas[3] ?? '')
  await git(origin, 'tag', 'v1.10.0', shas[0] ?? '')
  clone = join(dir, 'clone')
  await runProcess(['git', 'clone', '-q', origin, clone], 20_000)
})

afterAll(async () => {
  await db?.stop()
  await rm(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  await db.sql`TRUNCATE factory.product_live, factory.loop_findings, factory.quality_evidence, factory.quality_ships,
    factory.issue_events, factory.issues CASCADE`
})

const project = (name: string, asked?: PublicRef, source: 'file' | 'defaults' = 'file') =>
  ({ name, repo: clone, source, project: { work: false, deploy: asked ? { public: asked } : {} } }) as StoredProject

const pass = async (projects: StoredProject[], run?: Run) => {
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    planning: { projects: async () => projects } as never,
    productLive: postgresProductLiveStore(tx),
  }))
  const done = await productLivePass({
    uow,
    clock: { now: () => NOW },
    refs: gitPublicRefs({ locate: async () => ok(clone) }, { timeoutMs: 20_000, ...(run ? { run } : {}) }),
  })
  if (!done.ok) throw new Error(done.error.detail)
  const rows: { problem: string | null }[] = await db.sql`SELECT * FROM factory.product_live ORDER BY repo`
  return { pass: done.value, rows: [...rows] }
}

const fourShips = async (repo: string, seen: number[] = []) => {
  for (const n of [1, 2, 3, 4]) {
    await shipped(db.sql, `issue_${n}`, repo, at(n), {
      sha: shas[n - 1] ?? '',
      ...(seen.includes(n) ? { seenAt: at(n) } : {}),
    })
  }
}

describe('the product-live pass', () => {
  test('a public branch behind by three', async () => {
    await fourShips('app')
    const { rows } = await pass([project('app', { branch: 'public' })])
    expect(rows).toMatchObject([
      { ref: 'origin/public', commit: shas[0], issue_id: 'issue_1', since: at(1), waiting_since: at(2), behind: 3 },
    ])
  })

  test('a tag: the newest matching one by version', async () => {
    await fourShips('app')
    const { rows } = await pass([project('app', { tag: 'v*' })])
    expect(rows).toMatchObject([{ ref: 'v1.10.0', issue_id: 'issue_1', behind: 3 }])
  })

  test("a tag the checkout made itself is not one of origin's; a moved tag is followed", async () => {
    await fourShips('app')
    await git(clone, 'tag', 'v9.0.0', shas[3] ?? '')
    await git(join(dir, 'origin'), 'tag', '-f', 'v1.10.0', shas[1] ?? '')
    const { rows } = await pass([project('app', { tag: 'v*' })])
    await git(join(dir, 'origin'), 'tag', '-f', 'v1.10.0', shas[0] ?? '')
    expect(rows).toMatchObject([{ ref: 'v1.10.0', issue_id: 'issue_2', behind: 2 }])
  })

  test("a library's own release bump with no finding counts as a bump", async () => {
    await shipped(db.sql, 'issue_1', 'app', at(1), { sha: shas[0] ?? '' })
    await shipped(db.sql, 'issue_2', 'app', at(2), { sha: shas[1] ?? '', release: true })
    const { rows } = await pass([project('app', { branch: 'public' })])
    expect(rows).toMatchObject([{ behind: 0, bumps: 1 }])
  })

  test('bumps are counted apart, a ship that deploys nothing is not counted', async () => {
    await shipped(db.sql, 'issue_1', 'app', at(1), { sha: shas[0] ?? '' })
    await shipped(db.sql, 'issue_2', 'app', at(2), { sha: shas[1] ?? '', bump: true })
    await shipped(db.sql, 'issue_3', 'app', at(3), { sha: shas[2] ?? '', deploys: false })
    await shipped(db.sql, 'issue_4', 'app', at(4), { sha: shas[3] ?? '' })
    const { rows } = await pass([project('app', { branch: 'public' })])
    expect(rows).toMatchObject([{ behind: 1, bumps: 1 }])
  })

  test('no key: the newest ship seen live, and the ones after it with no live time', async () => {
    await fourShips('app', [1, 2])
    const { rows } = await pass([project('app')])
    expect(rows).toMatchObject([
      { ref: null, issue_id: 'issue_2', since: at(2), waiting_since: at(3), behind: 2, problem: null },
    ])
  })

  test('no live time at all is not known, never all waiting', async () => {
    await fourShips('app')
    const { rows } = await pass([project('app')])
    expect(rows).toMatchObject([{ issue_id: null, behind: null, bumps: null }])
    expect(rows[0]?.problem).toContain('seen live')
  })

  test('a git that times out is not known with the reason; a work repo has no row', async () => {
    await fourShips('app', [1])
    const stuck: Run = async () => ({ exitCode: EXIT_TIMEOUT, stdout: '', timedOut: true }) as never
    const { pass: result, rows } = await pass(
      [project('app', { branch: 'public' }), project('theirs', undefined, 'defaults')],
      stuck,
    )
    expect(rows).toMatchObject([{ repo: 'app', behind: null, commit: null }])
    expect(rows).toHaveLength(1)
    expect(result.problems[0]).toContain('timeout')
  })

  test('a ref that is not there is not known', async () => {
    await fourShips('app')
    const { rows } = await pass([project('app', { branch: 'gone' })])
    expect(rows).toMatchObject([{ behind: null, ref: 'origin/gone' }])
    expect(rows[0]?.problem).toContain('branch gone')
  })
})
