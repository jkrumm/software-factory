import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { syncProjects, type SyncDeps } from '../../src/app/planning-sync.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import type { ProjectSource } from '../../src/domains/planning/ports.ts'
import type { RepoRead } from '../../src/domains/planning/sync.ts'
import { err, portError } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from './support.ts'

/** A sync's reads of the stored tables and of the repos: the transaction each read is made in, and how many repos are read at once. */

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
})

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Waits until `ready` holds, for at most two seconds. */
async function settle(ready: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!ready() && Date.now() < deadline) await sleep(25)
}

/** A repo with a project file, a plan folder and a roadmap, none of them with a file. */
const fixture = (name: string): RepoRead => ({
  branch: 'origin/main',
  plan: { state: 'absent' },
  project: { state: 'text', sha: `sha-${name}`, value: { apiVersion: 'factory/v2', name, leads: 1, lanes: {} } },
  folder: { commit: `commit-${name}`, files: [] },
  initiatives: { commit: `commit-${name}`, files: [] },
})

/** The uow of the world, with a tally per transaction of each whole-table read the sync makes. */
function countingUow(tallies: Record<string, number>[]): SyncDeps['uow'] {
  const { uow } = world.deps
  return {
    ...uow,
    run: (work) =>
      uow.run((stores) => {
        const tally: Record<string, number> = {}
        tallies.push(tally)
        const count = (name: string) => {
          tally[name] = (tally[name] ?? 0) + 1
        }
        const { planning } = stores
        return work({
          ...stores,
          planning: {
            ...planning,
            plans: (project) => {
              count('plans')
              return planning.plans(project)
            },
            planRows: (project, plan) => {
              count('planRows')
              return planning.planRows(project, plan)
            },
            initiatives: (project) => {
              count('initiatives')
              return planning.initiatives(project)
            },
          },
        })
      }),
  }
}

test('a sync reads the plans, rows and roadmaps of every project once each in its write transaction', async () => {
  for (const name of ['alpha', 'beta', 'gamma']) world.source.add(name, fixture(name))
  const tallies: Record<string, number>[] = []
  value(await syncProjects({ ...world.deps, uow: countingUow(tallies) }, { fetch: false }))
  // the first transaction reads what the sync checks the repos against, the second writes them
  expect(tallies).toEqual([
    { plans: 1, planRows: 1, initiatives: 1 },
    { plans: 1, planRows: 1, initiatives: 1 },
  ])
})

test('four repo reads run at once, never five', async () => {
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) world.source.add(name, fixture(name))
  const source = world.deps.source
  let inFlight = 0
  let peak = 0
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const waiting: ProjectSource = Object.create(source)
  waiting.read = async (repo, options) => {
    inFlight++
    peak = Math.max(peak, inFlight)
    await gate
    inFlight--
    return source.read(repo, options)
  }
  const pending = syncProjects({ ...world.deps, source: waiting }, { fetch: false })
  await settle(() => inFlight >= 4)
  await sleep(100)
  const atOnce = peak
  release()
  value(await pending)
  expect(atOnce).toBe(4)
})

test('reads that end out of order keep the order of the refs in the errors and in the names', async () => {
  const source = world.source
  // two directories of one name: the one found first keeps the name
  source.repos.set('/src/first/app', { ref: { directory: 'app', path: '/src/first/app' }, read: fixture('app') })
  source.repos.set('/src/second/app', { ref: { directory: 'app', path: '/src/second/app' }, read: fixture('app-2') })
  world.source.add('bad', fixture('bad'))
  world.source.add('worse', fixture('worse'))
  const wrapped: ProjectSource = Object.create(source)
  wrapped.read = async (repo) => {
    // the first directory's read ends last
    await sleep(repo.path === '/src/first/app' ? 60 : 0)
    if (repo.directory === 'bad' || repo.directory === 'worse') return err(portError('gone', 'cannot be read'))
    return source.read(repo)
  }
  const result = value(await syncProjects({ ...world.deps, source: wrapped }, { fetch: false }))
  expect(result.errors).toEqual(['/src/bad: cannot be read', '/src/worse: cannot be read'])
  const names = new Map((await postgresPlanningStore(world.db.sql).projects()).map((p) => [p.repo, p.name]))
  expect(names.get('/src/first/app')).toBe('app')
  expect(names.get('/src/second/app')).toMatch(/^app~/)
})
