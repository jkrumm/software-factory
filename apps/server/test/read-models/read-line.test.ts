import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { until } from 'basalt-server/test'
import type { SQL } from 'bun'
import { createApp } from '../../src/api/app.ts'
import type { PlanningApi } from '../../src/api/planning.ts'
import { stoppingSql } from '../../src/read/bounded.ts'
import { connect } from '../../src/adapters/postgres/connection.ts'
import { ReadAbandoned } from '../../src/kernel/turns.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * The pile of 2026-12-24: a dozen sessions asked for the planning context again and again, every copy ran, and no loop
 * found a database connection. Over a real Postgres and the server's own pool of 8.
 */
const tokens = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }
let db: TestCluster
let pool: SQL

beforeAll(async () => {
  db = await startMigratedCluster()
  pool = connect(db.url)
})
beforeEach(() => resetMigrated(db.sql))
afterAll(async () => {
  await pool.end()
  await db.stop()
})

function serve(projects: PlanningApi['projects']) {
  const app = createApp({
    tokens,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    planning: { projects } as unknown as PlanningApi,
    readModels: { sql: pool },
  })
  return (path: string, signal?: AbortSignal) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${tokens.owner}` }, signal }))
}

const addProjects = async (names: readonly string[]) => {
  for (const name of names) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
      VALUES (${name}, ${`/src/${name}`}, 'file', '{}'::jsonb, NULL, 'master', now())`
  }
}

/** One pass of a loop, as far as the database sees it. */
const loopPass = () => pool.begin(async (tx) => (await tx`SELECT count(*)::int AS n FROM factory.planning_projects`)[0])

test('50 equal and 20 different planning contexts at once: 4 run, equal ones share one, a loop pass ends meanwhile', async () => {
  const names = Array.from({ length: 21 }, (_, i) => `p${i}`)
  await addProjects(names)
  let runs = 0
  const get = serve(async () => {
    runs += 1
    return { ok: true, value: [] }
  })
  // a transaction that holds a table every context reads: the running reads stand in their queries
  const release = Promise.withResolvers<void>()
  const locked = Promise.withResolvers<void>()
  const holder = db.sql.begin(async (tx) => {
    await tx`LOCK TABLE factory.issues IN ACCESS EXCLUSIVE MODE`
    locked.resolve()
    await release.promise
  })
  await locked.promise
  let answered = 0
  const answers = names
    .flatMap((name, i) => (i === 0 ? Array<string>(50).fill(name) : [name]))
    .map(async (name) => {
      const answer = await get(`/v1/planning/context?repo=${name}`)
      answered += 1
      return answer.status
    })
  const waiting = async () =>
    (await db.sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`)[0].n as number
  await until(async () => (await waiting()) === 4, 'four reads stand at the lock')
  // the four reads at once hold four connections, however many queries each asks side by side
  await Bun.sleep(200)
  expect(await waiting()).toBe(4)
  expect(runs).toBe(4)
  expect(await loopPass()).toEqual({ n: 21 })
  expect(answered).toBe(0)
  release.resolve()
  await holder
  expect(new Set(await Promise.all(answers))).toEqual(new Set([200]))
  expect(answers).toHaveLength(70)
  expect(runs).toBe(21)
}, 60_000)

test('a caller that leaves: its waiting read never starts; a line that is full answers 503 with when to ask again', async () => {
  let runs = 0
  const release = Promise.withResolvers<void>()
  const get = serve(async () => {
    runs += 1
    await release.promise
    return { ok: true, value: [] }
  })
  const plan = (name: string, signal?: AbortSignal) => get(`/v1/projects/${name}/plan`, signal)
  const first = Array.from({ length: 4 }, (_, i) => plan(`run${i}`))
  const leaver = new AbortController()
  const left = plan('left', leaver.signal)
  const rest = Array.from({ length: 31 }, (_, i) => plan(`wait${i}`))
  await until(() => runs === 4, 'four reads run')
  const refused = await plan('one-too-many')
  expect(refused.status).toBe(503)
  expect(refused.headers.get('retry-after')).toBe('30')
  expect(await refused.json()).toMatchObject({ code: 'busy', details: { retryAfterS: 30 } })
  leaver.abort()
  expect((await left).status).toBe(499)
  release.resolve()
  await Promise.all([...first, ...rest])
  expect(runs).toBe(35)
})

test('over a socket: a caller that closes its connection takes its read out of the line', async () => {
  const release = Promise.withResolvers<void>()
  const asked: AbortSignal[] = []
  const app = createApp({
    tokens,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    planning: {
      projects: async (signal: AbortSignal) => {
        asked.push(signal)
        await release.promise
        return { ok: true, value: [] }
      },
    } as unknown as PlanningApi,
    readModels: { sql: pool },
  }).listen({ hostname: '127.0.0.1', port: 0 })
  const caller = new AbortController()
  const call = fetch(`http://127.0.0.1:${app.server?.port}/v1/projects/app/plan`, {
    headers: { authorization: `Bearer ${tokens.owner}` },
    signal: caller.signal,
  }).catch((error: unknown) => error)
  await until(() => asked.length === 1, 'the read has begun')
  caller.abort()
  await call
  await until(() => asked[0]?.aborted === true, 'the read is stopped')
  release.resolve()
  await app.stop(true)
})

test('stoppingSql: with every caller gone no further query is sent, in a transaction and outside one', async () => {
  const stop = new AbortController()
  const sql = stoppingSql(pool, stop.signal)
  const part = sql`WHERE n > ${1}`
  const found = await sql`SELECT n FROM (VALUES (1), (2)) AS t(n) ${part} AND n IN ${sql([1, 2])}`
  expect([...found]).toEqual([{ n: 2 }])
  const steps: number[] = []
  const inside = sql.begin(async (tx) => {
    steps.push((await tx`SELECT 1 AS n`)[0].n)
    stop.abort(new ReadAbandoned())
    steps.push((await tx`SELECT 2 AS n`)[0].n)
  })
  expect(await inside.catch((error: unknown) => error)).toBeInstanceOf(ReadAbandoned)
  expect(steps).toEqual([1])
  expect(await sql`SELECT 3`.catch((error: unknown) => error)).toBeInstanceOf(ReadAbandoned)
})
