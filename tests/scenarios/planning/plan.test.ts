import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  AdmitAnswer,
  ChainModel,
  PlanningPassAnswer,
  ProjectList,
  ProjectView,
  QueueOrder,
} from '@software-factory/contract'
import { must, tick } from '../flow.ts'
import { type Lab, startLab } from './lab.ts'

let lab: Lab

const PLAN = `version: 1
rows:
  - key: first
    title: The first step
    facts: { why: it unblocks the rest, acceptance: it works }
  - key: second
    title: The second step
    facts: { why: it needs the first }
    after: [first]
  - key: elsewhere
    title: A step in another repo
    facts: { why: another repo }
    repo: lib
`

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: {
      app: { project: 'apiVersion: factory/v2\nname: app\n', plan: PLAN },
      lib: {
        project:
          'apiVersion: factory/v2\nname: lib\nleads: 3\nslots: { run: 45m }\nchecks: { fast: make check-fast, ci: true }\n',
      },
    },
  })
})

afterAll(async () => {
  await lab.stop()
})

const pass = async () => {
  const result = await lab.cli(['plan', 'pass'])
  expect(result.code).toBe(0)
  return PlanningPassAnswer.parse(result.json)
}
const show = async (name: string) => {
  const result = await lab.cli(['project', 'show', name])
  expect(result.code).toBe(0)
  return ProjectView.parse(result.json)
}
const issueCount = async () => {
  const [row] = await lab.world.db.sql`SELECT count(*)::int AS n FROM factory.issues`
  return row?.n as number
}
const rowStates = (view: ProjectView) => view.plan?.rows.map((r) => [r.key, r.state, r.issue]) ?? []

test('projects are read from the default branch: leads, the slot limit and the signals', async () => {
  const synced = await lab.cli(['project', 'sync'])
  expect(synced.json).toMatchObject({ synced: 2, broken: [], retired: [], errors: [] })
  const list = ProjectList.parse((await lab.cli(['project', 'list'])).json)
  expect(list.projects.map((p) => [p.name, p.source, p.leads, p.slotRun, p.branch])).toEqual([
    ['app', 'file', 64, null, 'origin/main'],
    ['lib', 'file', 3, '45m', 'origin/main'],
  ])
  expect(list.projects.map((p) => p.checks)).toEqual([null, { fast: 'make check-fast', full: 'make check', ci: true }])
  expect((await show('lib')).checks).toEqual({ fast: 'make check-fast', full: 'make check', ci: true })
  expect((await show('app')).checks).toBeNull()
  expect((await lab.cli(['project', 'show', 'nothing'])).code).toBe(4)
})

test('a row is filed once when its after row closes: replayed passes file nothing twice', async () => {
  const first = await pass()
  expect(first.filed.map((f) => [f.project, f.row])).toEqual([
    ['app', 'first'],
    ['app', 'elsewhere'],
  ])
  const issues = await lab.world.db.sql`SELECT id, repo, state FROM factory.issues ORDER BY id`
  expect(
    issues.map((i: { id: string; repo: string; state: string }) => [i.id, i.repo.split('/').pop(), i.state]),
  ).toEqual([
    ['issue_1', 'app', 'settling'],
    ['issue_2', 'lib', 'settling'],
  ])
  const [facts] = await lab.world.db.sql`
    SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = 'issue_1' AND kind = 'noted'`
  expect(facts?.text).toBe('Plan row first.\nwhy: it unblocks the rest\nacceptance: it works')

  // a replayed pass does nothing
  expect((await pass()).filed).toEqual([])
  expect(await issueCount()).toBe(2)
  expect(rowStates(await show('app'))).toEqual([
    ['first', 'open', 'issue_1'],
    ['second', 'waiting', null],
    ['elsewhere', 'open', 'issue_2'],
  ])
  expect((await show('app')).plan?.rows.find((r) => r.key === 'second')?.reason).toBe('after app:first')

  // the first row's Issue closes (in any outcome): the second row is filed, once
  await must(lab, ['issue', 'cancel', 'issue_1', '--reason', 'not needed'])
  const second = await pass()
  expect(second.filed).toEqual([{ project: 'app', row: 'second', issue: 'issue_3' }])
  expect((await pass()).filed).toEqual([])
  expect(await issueCount()).toBe(3)
  expect(rowStates(await show('app'))).toEqual([
    ['first', 'done', 'issue_1'],
    ['second', 'open', 'issue_3'],
    ['elsewhere', 'open', 'issue_2'],
  ])
  const filedEvents = await lab.world.db.sql`SELECT key FROM factory.issue_events WHERE kind = 'filed' ORDER BY key`
  expect(filedEvents.map((e: { key: string }) => e.key)).toEqual([
    'plan:app:elsewhere',
    'plan:app:first',
    'plan:app:second',
  ])
})

test('a plan that closes a cycle is refused: the last valid plan stays and the error is shown', async () => {
  await lab.commit('app', {
    'docs/plan.yaml': `version: 1\nrows:\n  - { key: a, title: A, facts: {}, after: [b] }\n  - { key: b, title: B, facts: {}, after: [a] }\n`,
  })
  const pass1 = await pass()
  expect(pass1.sync?.broken).toMatchObject([
    { project: 'app', file: 'docs/plan.yaml', message: expect.stringContaining('cycle: a -> b -> a') },
  ])
  const view = await show('app')
  expect(view.planError).toContain('cycle')
  expect(view.plan?.rows.map((r) => r.key)).toEqual(['first', 'second', 'elsewhere'])
  expect(await issueCount()).toBe(3)
})

test('an edge that closes a cycle is refused (409, nothing stored); a closed blocker and an unknown Issue too', async () => {
  const a = await lab.file('lib', 'a')
  const b = await lab.file('lib', 'b')
  const c = await lab.file('lib', 'c')
  const settled = await lab.cli(['plan', 'settle', '--body', JSON.stringify({ issue: b, after: [a] })])
  expect(settled).toMatchObject({ code: 0, json: { result: 'settled', edges: 1, state: 'queued' } })

  const cycle = await lab.cli(['plan', 'after', '--body', JSON.stringify({ issue: a, after: [b] })])
  expect(cycle.code).toBe(5)
  // a failure is one JSON line on stderr, stdout stays empty, and the cycle's Issues are in details.path
  expect(cycle.out).toBe('')
  expect(cycle.failure).toMatchObject({
    kind: 'conflict',
    message: `that closes a cycle: Issue ${a.slice(6)} waits for Issue ${b.slice(6)} waits for Issue ${a.slice(6)}`,
    code: 'cycle',
    details: { status: 409, path: [a, b, a] },
  })

  const unknown = await lab.cli(['plan', 'after', '--body', JSON.stringify({ issue: a, after: ['issue_999'] })])
  expect(unknown.code).toBe(4)
  await must(lab, ['issue', 'cancel', c, '--reason', 'x'])
  const closed = await lab.cli(['plan', 'settle', '--body', JSON.stringify({ issue: a, after: [c] })])
  expect(closed.code).toBe(5)
  expect(closed.failure).toMatchObject({ code: 'issue_closed' })
  const edges = await lab.world.db.sql`SELECT issue_id, after_issue FROM factory.planning_edges`
  expect(edges.map((e: { issue_id: string; after_issue: string }) => [e.issue_id, e.after_issue])).toEqual([[b, a]])
})

test('an Issue behind a blocker stays queued, naming it, until the blocker closes', async () => {
  const [{ issue_id: dependent, after_issue: blocker }] = await lab.world.db
    .sql`SELECT issue_id, after_issue FROM factory.planning_edges`
  const waiting = QueueOrder.parse((await lab.cli(['queue', 'order'])).json).queue.find((e) => e.issue === dependent)
  expect(waiting?.reason).toMatchObject({ kind: 'chain', message: `waits for Issue ${blocker.slice(6)} to close` })

  expect((await lab.cli(['plan', 'settle', '--body', JSON.stringify({ issue: blocker, after: [] })])).code).toBe(0)
  await lab.accounts([{ id: 'me' }, { id: 'b' }, { id: 'c' }])
  await lab.cli(['capacity', 'refresh'])
  const first = AdmitAnswer.parse((await lab.cli(['capacity', 'admit'])).json)
  expect(first.admitted.map((a) => a.issue)).toContain(blocker)
  expect(first.admitted.map((a) => a.issue)).not.toContain(dependent)

  // Nothing above called hc or agw; now the blocker's lead starts and ends it as the agent.
  expect(await lab.world.calls()).toEqual([])
  await tick(lab)
  await must(
    lab,
    ['issue', 'close', blocker, '--attempt', '1', '--outcome', 'dropped', '--reason', 'not needed'],
    'agent',
  )
  await lab.cli(['capacity', 'refresh'])
  const second = AdmitAnswer.parse((await lab.cli(['capacity', 'admit'])).json)
  expect(second.admitted.map((a) => a.issue)).toContain(dependent)
})

test('a needs edge breaks when its blocker is cancelled: the dependent stays queued with a broken: reason, an after edge releases', async () => {
  const [blocker, needy, plain] = [await lab.file('lib', 'b'), await lab.file('lib', 'n'), await lab.file('lib', 'p')]
  for (const issue of [blocker, needy, plain]) {
    expect((await lab.cli(['plan', 'settle', '--body', JSON.stringify({ issue, after: [] })])).code).toBe(0)
  }
  for (const [issue, kind] of [
    [needy, 'needs'],
    [plain, 'after'],
  ] as const) {
    await lab.world.db.sql`
      INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at) VALUES (${issue}, ${blocker}, ${kind}, now())`
    await lab.world.db.sql`
      INSERT INTO factory.edge_events (issue_id, target, kind, op, source, actor, at)
      VALUES (${issue}, ${blocker}, ${kind}, 'added', 'owner', 'owner', now())`
  }
  await must(lab, ['issue', 'cancel', blocker, '--reason', 'not needed'])
  expect((await pass()).satisfied).toBe(1)
  const order = QueueOrder.parse((await lab.cli(['queue', 'order'])).json).queue
  const held = order.find((entry) => entry.issue === needy)
  expect(held?.reason).toMatchObject({ kind: 'chain' })
  expect(held?.reason?.message).toStartWith(`broken: Issue ${blocker.slice(6)} closed cancelled: not needed;`)
  expect(order.find((entry) => entry.issue === plain)?.reason).toBeNull()
  const [state] = await lab.world.db.sql`SELECT state FROM factory.issues WHERE id = ${needy}`
  expect(state?.state).toBe('queued')
})

test('a broken project.yaml keeps the last valid one and files one Issue for that content', async () => {
  await lab.commit('lib', { 'project.yaml': 'apiVersion: factory/v2\nname: lib\nleads: 0\n' })
  const before = await issueCount()
  const synced = await lab.cli(['project', 'sync'])
  // app's cyclic plan from the test above is still broken, and every sync lists it
  expect(synced.json).toMatchObject({
    broken: [
      { project: 'app', file: 'docs/plan.yaml', issue: null },
      { project: 'lib', file: 'project.yaml', issue: `issue_${before + 1}` },
    ],
  })
  await lab.cli(['project', 'sync'])
  expect(await issueCount()).toBe(before + 1)
  const lib = await show('lib')
  expect(lib.leads).toBe(3)
  expect(lib.projectError?.message).toContain('leads')
})

test('a linked worktree beside its repo is not a project: sync lists the repo once and files nothing for the worktree', async () => {
  const proc = Bun.spawn(
    ['git', '-C', join(lab.root, 'app'), 'worktree', 'add', '-q', '-b', 'tune', join(lab.root, 'app-tune')],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  expect(await proc.exited).toBe(0)
  const before = await issueCount()
  const synced = await lab.cli(['project', 'sync'])
  // app's cyclic plan and lib's broken project.yaml from the tests above are still broken; the sync lists both
  expect(synced.json).toMatchObject({ synced: 2, retired: [], errors: [] })
  expect((synced.json as { broken: { project: string }[] }).broken.map((b) => b.project)).toEqual(['app', 'lib'])
  const list = ProjectList.parse((await lab.cli(['project', 'list'])).json)
  expect(list.projects.map((p) => p.name)).toEqual(['app', 'lib'])
  expect(await issueCount()).toBe(before)
})

test('a leads above the bound is clamped to 64 and named in project show: the file stays in force and files nothing', async () => {
  await lab.commit('lib', { 'project.yaml': 'apiVersion: factory/v2\nname: lib\nleads: 100\nlanes: { apple: 70 }\n' })
  const before = await issueCount()
  await lab.cli(['project', 'sync'])
  const lib = await show('lib')
  expect(lib).toMatchObject({ leads: 64, projectError: null, lanes: { apple: { leads: 64 } } })
  expect(lib.projectWarnings).toEqual([
    'leads is 100, above the most a repo or lane takes: clamped to 64',
    'lanes.apple is 70, above the most a repo or lane takes: clamped to 64',
  ])
  expect(await issueCount()).toBe(before)
})

test('filing at merge: every folder row files on the pass after it lands, its waits as edges and gates, and read chain names them', async () => {
  const fact = (title: string, ...lines: string[]) =>
    [`title: ${title}`, `facts: { why: ${title} }`, ...lines, ''].join('\n')
  await lab.commit('lib', {
    'project.yaml': 'apiVersion: factory/v2\nname: lib\nplan: { filing: merge }\n',
    'docs/plan/m/plan.md': '---\nproduct: lib\ntitle: m\n---\n',
    'docs/plan/m/m-base.yaml': fact('Base'),
    'docs/plan/m/m-after.yaml': fact('After', 'after: [m-base]'),
    'docs/plan/m/m-needs.yaml': fact('Needs', 'needs: [{ row: m-after, days: 2 }]'),
    'docs/plan/m/m-owner.yaml': fact('Owner', "gates: [{ owner: 'Go?' }]"),
    'docs/plan/m/m-ghost.yaml': fact('Ghost', 'after: [m-nowhere]'),
  })
  const before = await issueCount()
  const first = await pass()
  expect(first.filed.filter((f) => f.project === 'lib').map((f) => f.row)).toEqual([
    'm-base',
    'm-ghost',
    'm-owner',
    'm-after',
    'm-needs',
  ])
  expect((await pass()).filed).toEqual([])
  expect(await issueCount()).toBe(before + 5)
  const byRow = new Map(first.filed.map((f) => [f.row, f.issue]))
  for (const issue of byRow.values())
    expect((await lab.cli(['plan', 'settle', '--body', JSON.stringify({ issue, after: [] })])).code).toBe(0)
  const chain = ChainModel.parse((await must(lab, ['read', 'chain'])).json)
  expect(chain.blocking[byRow.get('m-after') as string]).toEqual([byRow.get('m-base') as string])
  expect(chain.blocking[byRow.get('m-needs') as string]).toEqual([byRow.get('m-after') as string])
  expect(chain.nodes.find((n) => n.id === byRow.get('m-owner'))?.gates).toEqual([
    { kind: 'owner', ref: 'Go?', passed: false },
  ])
  const order = QueueOrder.parse((await lab.cli(['queue', 'order'])).json).queue
  expect(order.find((e) => e.issue === byRow.get('m-ghost'))?.reason?.message).toBe(
    'waits for lib:m-nowhere to be filed (no plan names row lib:m-nowhere)',
  )
  expect(order.find((e) => e.issue === byRow.get('m-base'))?.reason?.kind).not.toBe('chain')
})

test('a row file edited after filing amends its Issue, and a deleted one cancels it', async () => {
  const text = (title: string, ...lines: string[]) =>
    [`title: ${title}`, `facts: { why: ${title} }`, ...lines, ''].join('\n')
  const filedBy = async (key: string) => {
    const [row] = await lab.world.db.sql`
      SELECT issue_id FROM factory.planning_filed_rows WHERE project = 'lib' AND row_key = ${key}`
    return row?.issue_id as string
  }
  const [after, owner] = [await filedBy('m-after'), await filedBy('m-owner')]
  await lab.commit('lib', {
    'docs/plan/m/m-after.yaml': text('After, again'),
    'docs/plan/m/m-owner.yaml': null,
  })
  expect((await pass()).errors).toEqual([])
  const [amended] = await lab.world.db.sql`SELECT title, state FROM factory.issues WHERE id = ${after}`
  expect(amended).toEqual({ title: 'After, again', state: 'queued' })
  const chain = ChainModel.parse((await must(lab, ['read', 'chain'])).json)
  expect(chain.blocking[after] ?? []).toEqual([])
  const [cancelled] = await lab.world.db.sql`
    SELECT actor, payload->>'reason' AS reason FROM factory.issue_events
    WHERE issue_id = ${owner} AND kind = 'cancelled' AND result = 'applied'`
  expect(cancelled).toEqual({ actor: 'factory', reason: 'removed from plan' })
})

test('planning never asked agw', async () => {
  expect((await lab.world.calls()).filter((call) => call.tool === 'agw')).toEqual([])
})
