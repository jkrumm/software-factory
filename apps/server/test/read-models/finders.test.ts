import { afterAll, beforeAll, expect, test } from 'bun:test'
import { FindersModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { createApp } from '../../src/api/app.ts'
import { finders } from '../../src/app/loops/finders.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { loopReads } from '../../src/read/loops.ts'
import { createReader } from '../../src/read/reader.ts'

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
  db = await startMigratedCluster()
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
  await finding('friction', 'software-factory', 'touch', day(10, 25), day(10, 28), 'dropped')
  // probation: the same, closed more than 14 days ago
  await finding('throughput', 'software-factory', 'touch', day(9, 20), day(9, 25), 'dropped')
  await finding('throughput', 'software-factory', 'touch', day(9, 21), day(9, 26), 'dropped')
  await finding('throughput', 'software-factory', 'touch', day(9, 22), day(9, 27), 'cancelled')
})
afterAll(() => db.stop())

/** The usage schema is not readable: no finder is priced. */
const unpriced = () => Promise.resolve(null)

test('muted first, then probation, then open, with the counts the verdict stands on', async () => {
  const model = FindersModel.parse(await finders(loopReads(db.sql), NOW, { cost: unpriced }))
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
      figure: 'items the probe still finds',
      readAfterDays: 3,
      measured: 0,
      moved: 0,
      flat: 0,
      worse: 0,
      unmeasured: 0,
      dollars: null,
    },
    {
      loop: 'throughput',
      finder: 'touch',
      status: 'probation',
      issues: 3,
      decided: 3,
      noise: 3,
      share: 1,
      open: 0,
      mutedUntil: day(10, 11).toISOString(),
      held: [],
      figure: 'touch over the days after the ship',
      readAfterDays: 3,
      measured: 0,
      moved: 0,
      flat: 0,
      worse: 0,
      unmeasured: 0,
      dollars: null,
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
      figure: 'items the probe still finds',
      readAfterDays: 3,
      measured: 0,
      moved: 0,
      flat: 0,
      worse: 0,
      unmeasured: 0,
      dollars: null,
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
  const model = FindersModel.parse(await finders(loopReads(db.sql), NOW, { cost: unpriced }))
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
    figure: 'step_peak_mib over the days after the ship',
    readAfterDays: 3,
    measured: 3,
    moved: 0,
    flat: 2,
    worse: 1,
    unmeasured: 0,
    dollars: null,
  })
})

test('a finder counts moved over the measured Issues, unmeasured apart, and sums the list dollars of its Issues', async () => {
  const verdicts = ['moved', 'moved', 'moved', 'flat', 'unmeasured']
  for (const [i, verdict] of verdicts.entries())
    await finding('hygiene', 'app', 'deps', day(10, 1 + i), day(10, 2 + i), i === 4 ? 'dropped' : 'done', { verdict })
  await finding('hygiene', 'app', 'deps', day(11, 6), null)
  const asked: string[][] = []
  const model = FindersModel.parse(
    await finders(loopReads(db.sql), NOW, {
      cost: (issues) => {
        asked.push([...issues])
        return Promise.resolve(issues.length * 1.5)
      },
    }),
  )
  const deps = model.finders.find((f) => f.finder === 'deps')
  expect(deps).toMatchObject({ issues: 6, measured: 4, moved: 3, flat: 1, worse: 0, unmeasured: 1, dollars: 9 })
  expect(asked.some((issues) => issues.length === 6)).toBe(true)
  // 12 of 14 moved was the old reading of a finder whose Issues were mostly never measured: moved stays under measured
  expect(deps ? deps.moved <= deps.measured : false).toBe(true)
})

test('GET /v1/finders reuses a finished answer: a finding filed since is not read until the answer is old', async () => {
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW },
  })
  const issuesOf = async () => {
    const response = await app.handle(
      new Request('http://localhost/v1/finders', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
    )
    return FindersModel.parse(await response.json()).finders.find((c) => c.finder === 'links')?.issues
  }
  const before = await issuesOf()
  await finding('hygiene', 'app', 'links', day(11, 6), null)
  expect(await issuesOf()).toBe(before)
})

test('once the usage schema answers null no further finder is priced, and the read still answers', async () => {
  let calls = 0
  const model = FindersModel.parse(
    await finders(loopReads(db.sql), NOW, {
      cost: () => {
        calls += 1
        return Promise.resolve(null)
      },
    }),
  )
  expect(calls).toBe(1)
  expect(model.finders.every((f) => f.dollars === null)).toBe(true)
})

test('an Issue a loop filed lists under filed-by with that loop, and no other does', async () => {
  await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_900', 'app', 'queued', 1)`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_loop', 'issue_900', 'k_loop', 'filed', '{"loop":"hygiene"}'::jsonb, 'factory', ${NOW}, 'applied', 1, 'settling')`
  // a finder Issue of the fixture above: its filed event names no loop
  await finding('hygiene', 'app', 'links', day(11, 6), null)
  const reader = createReader({
    sql: db.sql,
    clock: { now: () => NOW },
    deriveSession,
    doorLines: async () => [],
    loops: () => [],
    blockedStreak: 3,
    mainCheckouts: () => [],
    macbookProbe: false,
    maxRunTries: 2,
    streamPollMs: 20,
    uptime: () => null,
  })
  const cards = await reader.issues({ redact: false, scope: 'all', filedBy: 'hygiene' })
  expect(cards.issues.map((card) => [card.ref, card.filedBy])).toEqual([['issue_900', 'hygiene']])
})
