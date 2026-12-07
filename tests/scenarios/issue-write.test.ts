import { afterAll, beforeAll, expect, test } from 'bun:test'
import { passIssueRows } from '../../apps/server/src/adapters/postgres/issue-rows.ts'
import { loopReads } from '../../apps/server/src/read/loops.ts'
import { admit, fileIssue, must, run, settle } from './flow.ts'
import { type LeadsWorld, startLeadsWorld } from './leads/support.ts'

/**
 * An Issue from filed to closed through the real routes, against the real server process and Postgres: the event log, the
 * version and the outbox. `issue new`, planning and capacity move it to `working`; the lead's `issue close` ends it. The
 * leads' loop never runs here, so the outbox rows wait undone, in their order.
 */
let w: LeadsWorld

beforeAll(async () => {
  w = await startLeadsWorld()
})

afterAll(async () => {
  await w.stop()
})

const KEY = 'filed-scenario-1'
const FILED = { repo: 'example', title: 'the probe on /health fails', key: KEY }
const CLOSE = ['--attempt', '1', '--outcome', 'done', '--reason', 'nothing to deploy', '--call', 'call-1']

let issueId = ''

async function snapshot() {
  const sql = w.world.db.sql
  const [issue] = await sql`SELECT state, outcome, version FROM factory.issues WHERE id = ${issueId}`
  const events = await sql`
    SELECT kind, result, version, from_state, to_state FROM factory.issue_events WHERE issue_id = ${issueId} ORDER BY at, version`
  const effects =
    await sql`SELECT key, kind, done_at FROM factory.issue_effects WHERE issue_id = ${issueId} ORDER BY version, position`
  return { issue, events, effects }
}

test('filed, settled, admitted, closed by its lead: closed, with its log and its outbox', async () => {
  issueId = await fileIssue(w, FILED)
  expect((await snapshot()).issue).toEqual({ state: 'settling', outcome: null, version: 1 })

  await settle(w, issueId)
  expect((await snapshot()).issue).toEqual({ state: 'queued', outcome: null, version: 2 })
  const admitted = await admit(w)
  expect(admitted.admitted.map((a) => [a.issue, a.attempt])).toEqual([[issueId, 1]])
  expect((await snapshot()).issue).toEqual({ state: 'working', outcome: null, version: 3 })

  const closed = await must(w, ['issue', 'close', issueId, ...CLOSE], 'agent')
  expect(closed.json).toMatchObject({ result: 'applied', issue: { state: 'closed', outcome: 'done', version: 4 } })

  const { issue, events, effects } = await snapshot()
  expect(issue).toEqual({ state: 'closed', outcome: 'done', version: 4 })
  expect(events).toEqual([
    { kind: 'filed', result: 'applied', version: 1, from_state: null, to_state: 'settling' },
    { kind: 'settled', result: 'applied', version: 2, from_state: 'settling', to_state: 'queued' },
    { kind: 'admitted', result: 'applied', version: 3, from_state: 'queued', to_state: 'working' },
    { kind: 'closed', result: 'applied', version: 4, from_state: 'working', to_state: 'closed' },
  ])
  // Nothing ran the outbox: the effects wait, in their order, undone.
  expect(effects).toEqual([
    { key: `start_lead:${issueId}:1`, kind: 'start_lead', done_at: null },
    { key: `finalize:${issueId}:1:closed`, kind: 'finalize', done_at: null },
  ])
})

test('the same calls again are replays: nothing doubles', async () => {
  const before = await snapshot()
  const again = await must(w, ['issue', 'new', '--repo', FILED.repo, '--title', FILED.title, '--key', KEY])
  expect(again.json).toMatchObject({ issue: issueId, filed: false })
  expect((await must(w, ['issue', 'close', issueId, ...CLOSE], 'agent')).json).toMatchObject({
    result: 'replayed',
    issue: { state: 'closed', version: 4 },
  })
  const settled = await run(w, ['plan', 'settle', '--body', JSON.stringify({ issue: issueId, after: [] })])
  expect(settled.json).toMatchObject({ result: 'replayed' })
  expect((await admit(w)).admitted).toEqual([])
  expect(await snapshot()).toEqual(before)
  const [issues] = await w.world.db.sql`SELECT count(*)::int AS n FROM factory.issues`
  expect(issues?.n).toBe(1)
})

test('a closed Issue refuses a lead verb, stores the refusal once and keeps its version', async () => {
  const verb = [
    'issue',
    'close',
    issueId,
    '--attempt',
    '1',
    '--outcome',
    'dropped',
    '--reason',
    'too late',
    '--call',
    'call-2',
  ]
  const refused = await run(w, verb, 'agent')
  expect(refused.code).toBe(5)
  expect(refused.err).toContain('it is closed already: file the work as a signal with')
  // The same call again is the stored refusal, not a second one.
  const again = await run(w, verb, 'agent')
  expect(again.json).toMatchObject({
    result: 'replayed',
    detail: expect.stringContaining('it is closed already: file the work'),
    issue: { version: 4 },
  })
  const [row] = await w.world.db
    .sql`SELECT max(version) AS version, count(*)::int AS n FROM factory.issue_events WHERE issue_id = ${issueId}`
  expect(row).toEqual({ version: 4, n: 5 })
  const [refusal] = await w.world.db
    .sql`SELECT kind, result, detail FROM factory.issue_events WHERE issue_id = ${issueId} AND result = 'refused'`
  expect(refusal).toMatchObject({
    kind: 'closed',
    result: 'refused',
    detail: expect.stringContaining('it is closed already: file the work'),
  })
})

test('writing Issues called neither hc nor agw', async () => {
  expect(await w.world.calls()).toEqual([])
})

test('stated edges are final: --after and --alone mark the filing, a plain filing is unstated', async () => {
  const blocker = await fileIssue(w, { repo: 'example', title: 'the blocker', key: 'stated-0' })
  const withAfter = await fileIssue(w, { repo: 'example', title: 'after it', key: 'stated-1', after: [blocker] })
  const filedAlone = await must(w, [
    'issue',
    'new',
    '--repo',
    'example',
    '--title',
    'alone',
    '--key',
    'stated-2',
    '--alone',
  ])
  const alone = (filedAlone.json as { issue: string }).issue
  const plain = await fileIssue(w, { repo: 'example', title: 'plain', key: 'stated-3' })

  const rows = await loopReads(w.world.db.sql).settling(50)
  const stated = (id: string) => rows.find((row) => row.issue === id)?.statedEdges
  expect([withAfter, alone, plain, blocker].map(stated)).toEqual([true, true, false, false])
  expect(await w.world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${withAfter}`).toEqual([
    { after_issue: blocker },
  ])
  expect(await w.world.db.sql`SELECT 1 FROM factory.planning_edges WHERE issue_id = ${alone}`).toEqual([])

  const both = await run(w, [
    'issue',
    'new',
    '--repo',
    'example',
    '--title',
    'both',
    '--key',
    'stated-4',
    '--alone',
    '--after',
    blocker,
  ])
  expect(both.code).not.toBe(0)
  expect(both.err).toContain('contradict')
})

/** A settled Issue of its own: queued, with no edges. */
async function queued(title: string): Promise<string> {
  const id = await fileIssue(w, { repo: 'example', title, key: `edges-${title}` })
  await settle(w, id)
  return id
}

const edgesOf = async (issue: string) => {
  const rows = await w.world.db.sql`
    SELECT after_issue, kind, held_at IS NOT NULL AS broken, satisfied_at IS NOT NULL AS satisfied
    FROM factory.planning_edges WHERE issue_id = ${issue} ORDER BY kind, after_issue`
  return [...rows]
}

const planned = () => must(w, ['plan', 'pass'])

test('a needs edge breaks when its blocker is cancelled, and --relax lets the dependent run', async () => {
  const [blocker, dependent] = [await queued('relax-blocker'), await queued('relax-dependent')]
  const linked = await must(w, ['issue', 'link', dependent, '--needs', blocker, '--reason', 'builds on it'])
  expect(linked.json).toMatchObject({ added: 1, relaxed: 0 })
  await must(w, ['issue', 'cancel', blocker, '--reason', 'not needed'])
  await planned()
  expect(await edgesOf(dependent)).toEqual([{ after_issue: blocker, kind: 'needs', broken: true, satisfied: false }])

  const relaxed = await must(w, ['issue', 'link', dependent, '--relax', blocker])
  expect(relaxed.json).toMatchObject({ added: 0, relaxed: 1 })
  await planned()
  expect(await edgesOf(dependent)).toEqual([{ after_issue: blocker, kind: 'after', broken: false, satisfied: true }])
})

test('supersede moves the edge, and the dependent is released once the keeper shipped', async () => {
  const [old, keeper, dependent] = [await queued('old'), await queued('keeper'), await queued('moved-dependent')]
  await must(w, ['issue', 'link', dependent, '--needs', old])
  const open = await run(w, ['issue', 'supersede', old, '--by', keeper])
  expect(open.code).not.toBe(0)
  expect(open.err).toContain(`factory issue cancel ${old.slice(6)} --by ${keeper.slice(6)}`)

  await must(w, ['issue', 'cancel', old, '--reason', 'filed twice'])
  await planned()
  const moved = await must(w, ['issue', 'supersede', old, '--by', keeper])
  expect(moved.json).toMatchObject({ moved: 1 })
  expect(await edgesOf(dependent)).toEqual([{ after_issue: keeper, kind: 'needs', broken: false, satisfied: false }])
  expect(await edgesOf(keeper)).toEqual([{ after_issue: old, kind: 'supersedes', broken: false, satisfied: false }])

  await must(w, ['issue', 'cancel', keeper, '--reason', 'done by hand', '--shipped-elsewhere'])
  await planned()
  expect(await edgesOf(dependent)).toEqual([{ after_issue: keeper, kind: 'needs', broken: false, satisfied: true }])
})

test('cancel --by cancels an open duplicate and moves its dependents in one call', async () => {
  const [duplicate, keeper, dependent] = [await queued('dup'), await queued('dup-keeper'), await queued('dup-waiting')]
  await must(w, ['issue', 'link', dependent, '--after', duplicate])
  const cancelled = await must(w, ['issue', 'cancel', duplicate, '--by', keeper, '--reason', 'filed twice'])
  expect(cancelled.json).toMatchObject({ result: 'applied', issue: { state: 'closed', outcome: 'cancelled' } })
  const history = await w.world.db
    .sql`SELECT reason FROM factory.edge_events WHERE issue_id = ${dependent} AND target = ${keeper} AND op = 'added'`
  expect([...history]).toEqual([{ reason: 'filed twice' }])
  expect(await edgesOf(dependent)).toEqual([{ after_issue: keeper, kind: 'after', broken: false, satisfied: false }])
})

test('a cycle through a needs and an after edge is refused with its path, and nothing is stored', async () => {
  const [a, b, c] = [await queued('cycle-a'), await queued('cycle-b'), await queued('cycle-c')]
  await must(w, ['issue', 'link', b, '--needs', a])
  await must(w, ['issue', 'link', c, '--after', b])
  const refused = await run(w, ['issue', 'link', a, '--after', c])
  expect(refused.code).not.toBe(0)
  const path = [a, c, b, a].map((id) => `Issue ${id.slice(6)}`).join(' waits for ')
  expect(refused.err).toContain(path)
  expect(await edgesOf(a)).toEqual([])

  await must(w, ['issue', 'unlink', c, '--after', b])
  expect(await edgesOf(c)).toEqual([])
})

test('a follows edge reads as no wait, and plan unafter refuses a needs edge it would not remove', async () => {
  const [target, dependent] = [await queued('kinds-target'), await queued('kinds-dependent')]
  await must(w, ['issue', 'link', dependent, '--follows', target])
  const followed = await must(w, ['issue', 'show', dependent])
  expect(followed.json).toMatchObject({ edges: { after: [], before: [] } })

  const informed = await must(w, ['read', 'chain'])
  expect(JSON.stringify((informed.json as { edges: unknown }).edges)).not.toContain(dependent)

  await must(w, ['issue', 'link', dependent, '--needs', target])
  const chain = await must(w, ['read', 'chain'])
  expect(chain.json).toMatchObject({ blocking: { [dependent]: [target] } })
  const refused = await run(w, ['plan', 'unafter', '--issue', dependent, '--after', target])
  expect(refused.code).not.toBe(0)
  expect(refused.err).toContain(`factory issue unlink ${dependent.slice(6)} --needs ${target.slice(6)}`)
  expect((await edgesOf(dependent)).map((edge) => edge.kind)).toEqual(['follows', 'needs'])
})

const edgeOps = async (issue: string) => {
  const rows = await w.world.db.sql`
    SELECT target, kind, op FROM factory.edge_events WHERE issue_id = ${issue} ORDER BY id`
  return [...rows]
}

test('refile files a dropped Issue again with its facts, and its dependent waits for the new one', async () => {
  const filed = await must(w, [
    'issue',
    'new',
    '--repo',
    'example',
    '--title',
    'too big',
    '--key',
    'refile-a',
    '--facts',
    '{"why":"the probe is slow"}',
  ])
  const old = (filed.json as { id: string }).id
  await settle(w, old)
  const dependent = await queued('refile-dependent')
  await must(w, ['issue', 'link', dependent, '--needs', old])

  const open = await run(w, ['issue', 'refile', old])
  expect(open.code).not.toBe(0)
  expect(open.err).toContain(`Issue ${old.slice(6)} is queued`)

  await must(w, ['issue', 'cancel', old, '--reason', 'out of depth'])
  await planned()
  await w.world.db.sql`
    INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('example', 'too-big', ${old}, now())`
  const refiled = await must(w, ['issue', 'refile', old, '--title', 'smaller', '--reason', 'cut in half'])
  expect(refiled.json).toMatchObject({ from: old, filed: true, moved: 1 })
  const next = (refiled.json as { id: string }).id

  const [note] = await w.world.db.sql`
    SELECT payload->>'text' AS text FROM factory.issue_events
    WHERE issue_id = ${next} AND kind = 'noted' ORDER BY version LIMIT 1`
  expect(note?.text).toBe('why: the probe is slow')
  expect(await edgesOf(next)).toEqual([{ after_issue: old, kind: 'supersedes', broken: false, satisfied: false }])
  expect(await edgesOf(dependent)).toEqual([{ after_issue: next, kind: 'needs', broken: false, satisfied: false }])
  expect(await edgeOps(dependent)).toEqual([
    { target: old, kind: 'needs', op: 'added' },
    { target: old, kind: 'needs', op: 'broken' },
    { target: old, kind: 'needs', op: 'removed' },
    { target: next, kind: 'needs', op: 'added' },
  ])

  const rows = await w.world.db.sql`SELECT issue_id FROM factory.planning_filed_rows WHERE row_key = 'too-big'`
  expect([...rows]).toEqual([{ issue_id: next }])

  const again = await run(w, ['issue', 'refile', old])
  expect(again.code).not.toBe(0)
  expect(again.err).toContain(`superseded by Issue ${next.slice(6)}`)

  // a replacement dropped too is the one to file again: it holds the dependent now
  await must(w, ['issue', 'cancel', next, '--reason', 'still too big'])
  const stale = await run(w, ['issue', 'refile', old])
  expect(stale.code).not.toBe(0)
  expect(stale.err).toContain(`factory issue refile ${next.slice(6)}`)
})

test('refile points a copied needs edge at the replacement of a blocker that was filed again', async () => {
  const [head, middle] = [await queued('chain-head'), await queued('chain-middle')]
  await must(w, ['issue', 'link', middle, '--needs', head])
  await must(w, ['issue', 'cancel', head, '--cascade', '--reason', 'cut again'])
  const first = (await must(w, ['issue', 'refile', head])).json as { id: string }
  const second = (await must(w, ['issue', 'refile', middle])).json as { id: string }
  expect(await edgesOf(second.id)).toEqual([
    { after_issue: first.id, kind: 'needs', broken: false, satisfied: false },
    { after_issue: middle, kind: 'supersedes', broken: false, satisfied: false },
  ])
})

test('cancel --cascade cancels the queued dependents transitively and leaves the started one', async () => {
  // admitted first, so it is the only queued Issue the admission takes
  const started = await fileIssue(w, { repo: 'example', title: 'cascade-started', key: 'cascade-started' })
  await settle(w, started)
  await must(w, ['issue', 'prio', started, '1000'])
  await admit(w)
  const [state] = await w.world.db.sql`SELECT state FROM factory.issues WHERE id = ${started}`
  expect(state).toEqual({ state: 'working' })

  const [head, first, second] = [await queued('cascade-head'), await queued('cascade-1'), await queued('cascade-2')]
  await must(w, ['issue', 'link', first, '--needs', head])
  await must(w, ['issue', 'link', second, '--needs', first])
  // no verb adds a `needs` edge to a started Issue; one exists when the lead started before its edge was relaxed back
  await w.world.db.sql`
    INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES (${started}, ${head}, 'needs', now())`
  await w.world.db.sql`
    INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
    VALUES (${started}, ${head}, 'needs', 'added', 'verb', 'owner', now())`

  const cascaded = await must(w, ['issue', 'cancel', head, '--cascade', '--reason', 'gone for good'])
  expect(cascaded.json).toMatchObject({
    result: 'applied',
    cascade: { cancelled: [first, second], refused: [{ issue: started, state: 'working' }] },
  })
  await planned()
  expect(await edgesOf(first)).toEqual([{ after_issue: head, kind: 'needs', broken: true, satisfied: false }])
  expect(await edgesOf(second)).toEqual([{ after_issue: first, kind: 'needs', broken: true, satisfied: false }])
  const reasons = await w.world.db.sql`
    SELECT payload->>'reason' AS reason FROM factory.issue_events WHERE issue_id = ${second} AND kind = 'cancelled'`
  expect([...reasons]).toEqual([{ reason: `cascade of ${head}` }])
})

test('an unknown edge kind is a 422 that names the four', async () => {
  const issue = await queued('unknown-kind')
  const refused = await run(w, ['issue', 'link', issue, '--body', JSON.stringify({ blocks: [issue] })])
  expect(refused.code).not.toBe(0)
  expect(refused.err).toContain('an edge kind is after, needs, follows, supersedes')
  expect(refused.err).toContain('unknown_kind')
})

test('--plan files an Issue into a plan; a shelved or unknown plan files nothing', async () => {
  const sql = w.world.db.sql
  await sql`
    INSERT INTO factory.plans (id, project, plan, blob, commit, synced_at)
    VALUES ('elsewhere/upkeep', 'elsewhere', 'upkeep', 'blob', 'commit', now())`
  const args = ['issue', 'new', '--repo', 'example', '--title', 'planned work', '--key', 'plan-1']
  const filed = await must(w, [...args, '--plan', 'elsewhere/upkeep'])
  expect(filed.json).toMatchObject({ filed: true, plan: { id: 'elsewhere/upkeep', rank: null } })
  const issue = (filed.json as { issue: string }).issue
  expect((await must(w, ['issue', 'show', issue])).json).toMatchObject({ plan: 'elsewhere/upkeep' })
  // the row is the fold of its events: a replay of the log rebuilds the plan
  expect((await passIssueRows(sql, { repair: false, kept: true })).mismatches).toEqual([])

  const plain = await must(w, ['issue', 'new', '--repo', 'example', '--title', 'no plan', '--key', 'plan-2'])
  expect(plain.json).not.toHaveProperty('plan')
  const outside = (plain.json as { issue: string }).issue
  expect((await must(w, ['issue', 'show', outside])).json).toMatchObject({ plan: null })

  const count = async () => (await sql`SELECT count(*)::int AS n FROM factory.issues`)[0]?.n
  const before = await count()
  const unknown = await run(w, ['issue', 'new', '--repo', 'example', '--title', 'x', '--plan', 'elsewhere/none'])
  expect(unknown.code).not.toBe(0)
  expect(unknown.err).toContain('unknown_plan')
  await sql`
    INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('elsewhere/upkeep', 'shelved', 'owner', now())`
  const shelved = await run(w, ['issue', 'new', '--repo', 'example', '--title', 'x', '--plan', 'elsewhere/upkeep'])
  expect(shelved.code).not.toBe(0)
  expect(shelved.err).toContain('is shelved')
  expect(await count()).toBe(before)
  await must(w, ['issue', 'cancel', issue, '--reason', 'not now'])
  const refiled = await run(w, ['issue', 'refile', issue])
  expect(refiled.code).not.toBe(0)
  expect(refiled.err).toContain('is shelved')
  expect(await count()).toBe(before)
  // a key filed while the plan was open still answers with its Issue
  expect((await must(w, [...args, '--plan', 'elsewhere/upkeep'])).json).toMatchObject({ issue, filed: false })
})
