import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { fileIssue } from '../flow.ts'
import { type LeadsWorld, startLeadsWorld } from './support.ts'

let w: LeadsWorld

/** The package registry a `release` gate reads: `published` is what it lists. */
const published: Record<string, string> = { '3.1.0': '2026-01-01T00:00:00.000Z' }
const registry = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: () =>
    Response.json({ versions: Object.fromEntries(Object.keys(published).map((v) => [v, {}])), time: published }),
})

beforeAll(async () => {
  w = await startLeadsWorld({
    FACTORY_TEST_MODE: '1',
    FACTORY_TEST_NPM_REGISTRY: `http://127.0.0.1:${registry.port}`,
  })
})

afterAll(async () => {
  await w.stop()
  await registry.stop(true)
})

const body = (value: unknown) => JSON.stringify(value)

test('the lead closes its Issue done: finalize takes the terminal and the worktree away, once', async () => {
  const issue = await w.admitted()
  await w.tick()
  const [terminal] = w.terminals()
  expect(existsSync(terminal?.cwd ?? '')).toBe(true)

  const closed = await w.cli([
    'issue',
    'close',
    issue,
    '--body',
    body({ attempt: 1, outcome: 'done', reason: 'nothing to deploy', call: 'c1' }),
  ])
  expect(closed.code).toBe(0)
  expect(JSON.parse(closed.out)).toMatchObject({ result: 'applied', issue: { state: 'closed', outcome: 'done' } })

  // The same call again is the same event.
  const again = await w.cli([
    'issue',
    'close',
    issue,
    '--body',
    body({ attempt: 1, outcome: 'done', reason: 'nothing to deploy', call: 'c1' }),
  ])
  expect(JSON.parse(again.out)).toMatchObject({ result: 'replayed' })

  expect((await w.tick()).outbox.failed).toBe(0)
  expect(w.terminals()).toHaveLength(0)
  expect(existsSync(terminal?.cwd ?? '')).toBe(false)
  const [fin] = await w.world.db.sql`SELECT * FROM factory.lead_finalizations WHERE issue_id = ${issue}`
  expect(fin).toMatchObject({ attempt: 1, worktree_kept: null })
  expect(fin?.done_at).not.toBeNull()
  await w.tick()
  const done = await w.world.db.sql`SELECT 1 FROM factory.lead_finalizations WHERE issue_id = ${issue}`
  expect(done).toHaveLength(1)
})

test("defer and block are the lead's; a verb of another attempt is refused with exit 5", async () => {
  const issue = await w.admitted()
  await w.tick()
  const stale = await w.cli(['issue', 'block', issue, '--body', body({ attempt: 2, reason: 'wrong attempt' })])
  expect(stale.code).toBe(5)

  const unknown = await w.cli(['issue', 'defer', issue, '--body', body({ attempt: 1, after: ['issue_999'] })])
  expect(unknown.code).toBe(4)

  const other = await w.admitted()
  await w.tick()
  const deferred = await w.cli(['issue', 'defer', issue, '--body', body({ attempt: 1, after: [other] })])
  expect(deferred.code).toBe(0)
  expect(JSON.parse(deferred.out)).toMatchObject({ issue: { state: 'waiting', waitReason: 'dependency' } })

  const blocked = await w.admitted()
  await w.tick()
  const result = await w.cli([
    'issue',
    'block',
    blocked,
    '--body',
    body({ attempt: 1, reason: 'the caller contract is broken' }),
  ])
  expect(JSON.parse(result.out)).toMatchObject({ issue: { state: 'waiting', waitReason: 'blocked' } })
})

/** an open Issue no lead works, so it takes none of the project's places */
const filed = () => fileIssue({ world: w.world, server: w.server }, { repo: 'example', title: 'something waited for' })

const stateOf = async (issue: string) => {
  const [row] = await w.world.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return [row?.state, row?.wait_reason]
}
const wakeTexts = async (issue: string): Promise<string[]> =>
  (
    await w.world.db.sql`
      SELECT payload->>'detail' AS detail FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'woken' AND result = 'applied' ORDER BY version`
  ).map((row: { detail: string }) => row.detail)

test('a defer behind an Issue and a release is an edge and a gate, and the last of them wakes the lead', async () => {
  const blocker = await w.admitted()
  const issue = await w.admitted()
  await w.tick()

  const deferred = await w.cli([
    'issue',
    'defer',
    issue,
    '--attempt',
    '1',
    '--after',
    blocker,
    '--gate',
    'release:basalt-ui@>=3.2.0',
  ])
  expect(deferred.code).toBe(0)
  expect(JSON.parse(deferred.out)).toMatchObject({ issue: { state: 'waiting', waitReason: 'dependency' } })

  const events = await w.world.db.sql`
    SELECT target, kind, op, source, actor FROM factory.edge_events WHERE issue_id = ${issue}`
  expect([...events]).toEqual([{ target: blocker, kind: 'after', op: 'added', source: 'defer', actor: 'lead' }])
  const chain = JSON.parse((await w.cli(['read', 'chain'])).out)
  expect(chain.blocking[issue]).toEqual([blocker])
  expect(chain.nodes.find((node: { id: string }) => node.id === issue)?.gates).toEqual([
    { kind: 'release', ref: 'basalt-ui@>=3.2.0', passed: false },
  ])

  // The blocker closes: the release is still out, so the lead sleeps on.
  await w.cli(['issue', 'close', blocker, '--body', body({ attempt: 1, outcome: 'dropped', reason: 'not needed' })])
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  expect(await stateOf(issue)).toEqual(['waiting', 'dependency'])

  published['3.2.0'] = '2026-02-01T00:00:00.000Z'
  // a gate on the world outside is looked at every 15 minutes: bring the next look on
  await w.world.db.sql`UPDATE factory.planning_gates SET checked_at = NULL WHERE issue_id = ${issue}`
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  expect(await stateOf(issue)).toEqual(['working', null])
  expect(await wakeTexts(issue)).toEqual([
    `Issue ${blocker.replace('issue_', '')} closed dropped: not needed; release gate basalt-ui@>=3.2.0 passed: released 3.2.0`,
  ])
})

test('a wait the owner ends by waking the lead leaves no edge and no gate behind', async () => {
  const blocker = await w.admitted()
  const issue = await w.admitted()
  await w.tick()
  const gate = 'release:basalt-ui@>=9.0.0'
  const stated = await filed()
  // the owner's own edge on the working Issue: the lead's defer behind the same Issue does not make it the wait's
  expect((await w.cli(['plan', 'after', '--body', body({ issue, after: [stated] })])).code).toBe(0)
  await w.cli(['issue', 'defer', issue, '--attempt', '1', '--after', blocker, '--after', stated, '--gate', gate])
  await w.note(issue, 'go on without it', { wake: true })
  expect(await stateOf(issue)).toEqual(['working', null])
  // deferred again before a pass ran: the new wait keeps what it names, the rest of the old one goes
  const other = await filed()
  await w.cli(['issue', 'defer', issue, '--attempt', '1', '--after', other])
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  const kept = await w.world.db.sql`
    SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue} ORDER BY created_at`
  expect([...kept]).toEqual([{ after_issue: stated }, { after_issue: other }])
  await w.note(issue, 'and without that one', { wake: true })
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  const edges = await w.world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue}`
  expect([...edges]).toEqual([{ after_issue: stated }])
  // the retired defer's history does not claim an edge a person later relaxes into the same pair
  await w.world.db.sql`
    INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES (${issue}, ${blocker}, 'after', now())`
  await w.world.db.sql`
    INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
    VALUES (${issue}, ${blocker}, 'needs', 'relaxed', 'verb', 'owner', now())`
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  const relaxed = await w.world.db.sql`
    SELECT 1 FROM factory.planning_edges WHERE issue_id = ${issue} AND after_issue = ${blocker}`
  expect(relaxed).toHaveLength(1)
  const [gates] = await w.world.db.sql`SELECT count(*)::int AS n FROM factory.planning_gates WHERE issue_id = ${issue}`
  expect(gates?.n).toBe(0)
})

test('a superseded blocker hands the wait of its lead to the successor: it wakes once that closes', async () => {
  const blocker = await filed()
  const successor = await filed()
  const issue = await w.admitted()
  await w.tick()
  await w.cli(['issue', 'defer', issue, '--attempt', '1', '--after', blocker])
  const cancelled = await w.cli(['issue', 'cancel', blocker, '--reason', 'a duplicate', '--by', successor])
  expect(cancelled.code).toBe(0)
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  expect(await stateOf(issue)).toEqual(['waiting', 'dependency'])
  const edges = await w.world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue}`
  expect([...edges]).toEqual([{ after_issue: successor }])
  expect((await w.cli(['issue', 'cancel', successor, '--reason', 'done elsewhere'])).code).toBe(0)
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  expect(await stateOf(issue)).toEqual(['working', null])
})

test('a defer until a time waits and wakes as before, with no edge and no gate', async () => {
  const issue = await w.admitted()
  await w.tick()
  const until = new Date(Date.now() + 3_600_000).toISOString()
  const deferred = await w.cli(['issue', 'defer', issue, '--attempt', '1', '--until', until])
  expect(JSON.parse(deferred.out)).toMatchObject({ issue: { state: 'waiting', waitReason: 'timer' } })
  const [edge] = await w.world.db.sql`SELECT count(*)::int AS n FROM factory.edge_events WHERE issue_id = ${issue}`
  const [gate] = await w.world.db.sql`SELECT count(*)::int AS n FROM factory.planning_gates WHERE issue_id = ${issue}`
  expect([edge?.n, gate?.n]).toEqual([0, 0])
  expect((await w.cli(['plan', 'pass'])).code).toBe(0)
  expect(await stateOf(issue)).toEqual(['waiting', 'timer'])
})

test('a bad body is exit 2 and the bare Issue number works', async () => {
  const bad = await w.cli([
    'issue',
    'close',
    'issue_1',
    '--body',
    body({ attempt: 1, outcome: 'finished', reason: 'x' }),
  ])
  expect(bad.code).toBe(2)
  const missing = await w.cli(['issue', 'show', '999'])
  expect(missing.code).toBe(4)
})
