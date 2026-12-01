import { afterAll, beforeAll, expect, test } from 'bun:test'
import { FindersModel } from '@software-factory/contract'
import { startTestCluster, type TestCluster } from '@software-factory/tests/pg'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { createApp } from '../../src/api/app.ts'
import { finders } from '../../src/app/loops/finders.ts'
import { loopReads } from '../../src/read/loops.ts'

/** The finders over a real Postgres: muted, probation and open in order, with their counts. */
let db: TestCluster
const NOW = new Date('2026-11-07T12:00:00Z')
const day = (month: number, d: number) => new Date(Date.UTC(2026, month - 1, d))
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}

let n = 0
/** An Issue a finder filed, closed (with an outcome) or still open. */
async function finding(
  loop: string,
  repo: string,
  cls: string,
  filed: Date,
  closed: Date | null,
  outcome?: string,
  extra: { key?: string; verdict?: string } = {},
) {
  const id = `issue_${++n}`
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version)
    VALUES (${id}, ${repo}, ${closed ? 'closed' : 'queued'}, ${outcome ?? null}, ${closed ? 2 : 1})`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES (${`ev_f_${n}`}, ${id}, ${`k_f_${n}`}, 'filed', '{}'::jsonb, 'factory', ${filed}, 'applied', 1, 'settling')`
  if (closed)
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_c_${n}`}, ${id}, ${`k_c_${n}`}, 'closed', '{}'::jsonb, 'factory', ${closed}, 'applied', 2, 'closed')`
  await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, verdict)
    VALUES (${id}, ${loop}, ${repo}, ${cls}, ${extra.key ?? `${cls}:${n}`}, ${extra.verdict ?? null})`
}

beforeAll(async () => {
  db = await startTestCluster()
  await migrate(db.sql, await loadMigrations())
  // open: two done, one dropped, one still open
  await finding('hygiene', 'app', 'links', day(10, 1), day(10, 2), 'done')
  await finding('hygiene', 'app', 'links', day(10, 3), day(10, 4), 'done')
  await finding('hygiene', 'app', 'links', day(10, 5), day(10, 6), 'dropped')
  await finding('hygiene', 'app', 'links', day(11, 5), null)
  // muted: three dropped or cancelled, the last closed 6 days ago
  await finding('hygiene', 'app', 'deadcode', day(10, 25), day(10, 28), 'dropped')
  await finding('hygiene', 'web', 'deadcode', day(10, 26), day(10, 30), 'cancelled')
  await finding('hygiene', 'app', 'deadcode', day(10, 27), day(11, 1), 'dropped')
  // a finder no code files for any more keeps its ledger rows and leaves the read
  await finding('hygiene', 'app', 'cochange', day(10, 25), day(10, 28), 'dropped')
  await finding('selfwatch', 'software-factory', 'migration_clash', day(10, 25), day(10, 28), 'done')
  await finding('selfwatch', 'software-factory', 'process_growth', day(10, 25), day(10, 28), 'done')
  // probation: the same, closed more than 14 days ago
  await finding('friction', 'software-factory', 'touch', day(9, 20), day(9, 25), 'dropped')
  await finding('friction', 'software-factory', 'touch', day(9, 21), day(9, 26), 'dropped')
  await finding('friction', 'software-factory', 'touch', day(9, 22), day(9, 27), 'cancelled')
})
afterAll(() => db.stop())

test('muted first, then probation, then open, with the counts the verdict stands on', async () => {
  const model = FindersModel.parse(await finders(loopReads(db.sql), NOW))
  expect(model.at).toBe(NOW.toISOString())
  expect(model.finders).toEqual([
    {
      loop: 'hygiene',
      finder: 'deadcode',
      status: 'muted',
      issues: 3,
      decided: 3,
      noise: 3,
      share: 1,
      open: 0,
      mutedUntil: day(11, 15).toISOString(),
      held: [],
    },
    {
      loop: 'friction',
      finder: 'touch',
      status: 'probation',
      issues: 3,
      decided: 3,
      noise: 3,
      share: 1,
      open: 0,
      mutedUntil: day(10, 11).toISOString(),
      held: [],
    },
    {
      loop: 'hygiene',
      finder: 'links',
      status: 'open',
      issues: 4,
      decided: 3,
      noise: 1,
      share: 1 / 3,
      open: 1,
      mutedUntil: null,
      held: [],
    },
  ])
})

test('GET /v1/finders answers the owner, the agent and the read token, and nobody without a token', async () => {
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW },
  })
  const get = (token?: string) =>
    app.handle(
      new Request('http://localhost/v1/finders', {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      }),
    )
  expect((await get()).status).toBe(401)
  expect((await get(TOKENS.machine)).status).toBe(403)
  for (const token of [TOKENS.owner, TOKENS.agent, TOKENS.read]) {
    const response = await get(token)
    expect(response.status).toBe(200)
    expect(FindersModel.parse(await response.json()).finders.map((c) => c.status)).toEqual([
      'muted',
      'probation',
      'open',
    ])
  }
})

test('throughput finders are listed; a flat verdict counts as a drop; two Issues of one key in a week hold it', async () => {
  const key = 'step_peak_mib:full'
  await finding('throughput', 'app', 'step_peak_mib', day(11, 1), day(11, 2), 'done', { key, verdict: 'flat' })
  await finding('throughput', 'app', 'step_peak_mib', day(11, 3), day(11, 4), 'done', { key, verdict: 'flat' })
  await finding('throughput', 'app', 'step_peak_mib', day(11, 5), day(11, 6), 'done', {
    key: 'step_peak_mib:web',
    verdict: 'worse',
  })
  const model = FindersModel.parse(await finders(loopReads(db.sql), NOW))
  expect(model.finders.find((f) => f.loop === 'throughput')).toEqual({
    loop: 'throughput',
    finder: 'step_peak_mib',
    status: 'muted',
    issues: 3,
    decided: 3,
    noise: 3,
    share: 1,
    open: 0,
    mutedUntil: day(11, 20).toISOString(),
    held: [{ repo: 'app', subject: key, until: day(11, 8).toISOString() }],
  })
})
