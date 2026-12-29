import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { noteIssue } from '../../src/app/issue-owner.ts'
import { chainEdges, planningPass } from '../../src/app/planning-pass.ts'
import { getQueueStates, setQueueState } from '../../src/app/capacity-queue.ts'
import { admissionPass, queueView } from '../../src/app/capacity-admit.ts'
import { describeEvent } from '../../src/read/describe.ts'
import { addAfter, removeAfter, setPrio, settleIssue, supersedeIssue } from '../../src/app/planning-chain.ts'
import { projectSignals } from '../../src/app/planning-signals.ts'
import { projectStates } from '../../src/app/planning-views.ts'
import { readChain } from '../../src/read/chain.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { readProjectGroups } from '../../src/read/project-groups.ts'
import { readProjectIndex } from '../../src/read/project-index.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { createSaid } from '../../src/app/loops/runner.ts'
import { type OpenIssue, orderQueue } from '../../src/domains/planning/queue.ts'
import { type IssueId, issueId, issueNumber } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from './support.ts'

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

const PROJECT = (name: string, extra = '') => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, ...(extra ? JSON.parse(extra) : {}) },
})
const plan = (sha: string, rows: object[]) => ({ state: 'text' as const, sha, value: { version: 1, rows } })
const row = (k: string, extra: object = {}) => ({
  key: k,
  title: `Title of ${k}`,
  facts: { why: `because ${k}` },
  ...extra,
})

const states = async () => value(await projectStates(world.deps))
const issues = async () =>
  world.db.sql`SELECT id, repo, state FROM factory.issues ORDER BY id`.then((r) =>
    r.map((x: { id: string; state: string }) => `${x.id}:${x.state}`),
  )

describe('syncing the projects', () => {
  test('a project and its plan are read from the default branch and stored with the branch', async () => {
    world.source.add('app', { project: PROJECT('app', '{"leads":2}'), plan: plan('p1', [row('a')]) })
    const synced = value(await syncProjects(world.deps, { fetch: false }))
    expect(synced).toMatchObject({ synced: 1, broken: [], errors: [] })
    const [app] = await states()
    expect(app?.project).toMatchObject({ name: 'app', repo: '/src/app', source: 'file', branch: 'origin/main' })
    expect(app?.project.project.leads).toBe(2)
    expect(app?.plan?.rows.map((r) => [r.key, r.state])).toEqual([['a', 'filable']])
  })

  test('a repo with only a host-local file is stored as local with its keys; a committed file overrides it with a warning', async () => {
    const local = PROJECT('team', '{"ship":[{"via":"pr"}],"leads":3,"checks":{"fast":"make check-fast"}}')
    world.source.add('team', { hostFile: local })
    expect(value(await syncProjects(world.deps, { fetch: false }))).toMatchObject({ synced: 1, broken: [], errors: [] })
    const [only] = await states()
    expect(only?.project).toMatchObject({ name: 'team', source: 'local', projectSha: 'sha-team', projectWarnings: [] })
    expect(only?.project.project).toMatchObject({
      leads: 3,
      ship: [{ via: 'pr' }],
      checks: { fast: 'make check-fast' },
    })

    world.source.set('team', { project: PROJECT('team', '{"leads":5}') })
    value(await syncProjects(world.deps, { fetch: false }))
    const [both] = await states()
    expect(both?.project).toMatchObject({ source: 'file', projectWarnings: [expect.stringContaining('host-local')] })
    expect(both?.project.project.leads).toBe(5)

    world.source.set('team', { project: { state: 'absent' }, hostFile: { state: 'absent' } })
    value(await syncProjects(world.deps, { fetch: false }))
    expect((await states())[0]?.project).toMatchObject({ source: 'defaults', projectWarnings: [] })
  })

  test('the repo an open Issue names is read even without a project.yaml: a project on the defaults', async () => {
    world.source.add('work')
    const issue = await world.file({ repo: 'work' })
    value(await syncProjects(world.deps, { fetch: false }))
    const [work] = await states()
    expect(work?.project).toMatchObject({ name: 'work', source: 'defaults' })
    expect(work?.project.project.leads).toBe(64)
    expect(issue).toBe(issueId(1))
  })

  test('a repo that cannot be read keeps its row and is named in the errors', async () => {
    world.source.add('app', { project: PROJECT('app') })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.repos.set('/src/app', { ref: { directory: 'app', path: '/src/app' }, read: 'fail' })
    const again = value(await syncProjects(world.deps, { fetch: false }))
    expect(again.errors).toEqual(['/src/app: /src/app: cannot be read'])
    expect((await states())[0]?.project.source).toBe('file')
  })

  test('the pass reports a repo that cannot be read every time, and it is logged once', async () => {
    world.source.add('app', { project: PROJECT('app') })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.repos.set('/src/app', { ref: { directory: 'app', path: '/src/app' }, read: 'fail' })
    const lines: string[] = []
    const said = createSaid((line) => lines.push(line))
    for (let pass = 0; pass < 2; pass++) {
      const { errors } = value(await planningPass(world.deps))
      expect(errors).toEqual(['/src/app: /src/app: cannot be read'])
      said('planning', errors)
    }
    expect(lines).toEqual(['planning loop: /src/app: /src/app: cannot be read'])
  })

  test('a failed fetch is in the errors and the repo is still synced', async () => {
    const fetchError = 'git fetch origin in /src/app: fatal: no network'
    world.source.add('app', { project: PROJECT('app'), fetchError })
    expect(value(await syncProjects(world.deps, { fetch: false }))).toMatchObject({ synced: 1, errors: [fetchError] })
  })

  test('a stored project whose repo is gone is retired and never planned; the rows it filed stay recorded', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('a')]) })
    world.source.add('app-tune', { project: PROJECT('app-tune'), plan: plan('p1', [row('a'), row('b')]) })
    value(await planningPass(world.deps))
    expect((await states()).map((s) => s.project.name)).toEqual(['app', 'app-tune'])
    expect(await issues()).toEqual(['issue_1:settling', 'issue_2:settling', 'issue_3:settling'])

    world.source.repos.delete('/src/app-tune')
    await world.send(issueId(3), 'cancelled', 'cancelled', { reason: 'phantom' }, 'owner')
    const pass = value(await planningPass(world.deps))
    expect(pass.sync).toMatchObject({ synced: 1, retired: ['app-tune'], errors: [] })
    expect(pass.filed).toEqual([])
    expect((await states()).map((s) => s.project.name)).toEqual(['app'])
    const filedRows = await world.db.sql`SELECT project FROM factory.planning_filed_rows WHERE project = 'app-tune'`
    expect(filedRows.length).toBe(2)
    expect(value(await syncProjects(world.deps, { fetch: false })).retired).toEqual([])
  })

  test('a queue state kept for a project the store does not have is dropped; the global state and a living project stay', async () => {
    world.source.add('app', { project: PROJECT('app') })
    value(await syncProjects(world.deps, { fetch: false }))
    for (const project of ['app', 'homelab-w7', 'worktrees']) {
      value(await setQueueState(world.deps, { project, state: 'drain', by: 'owner' }))
    }
    value(await setQueueState(world.deps, { project: null, state: 'drain', by: 'owner' }))

    value(await syncProjects(world.deps, { fetch: false }))
    const kept = value(await getQueueStates(world.deps))
    expect(kept.global).toBe('drain')
    expect([...kept.projects]).toEqual([['app', 'drain']])
  })

  test('a broken project.yaml keeps the last valid content and files one Issue per content, settled', async () => {
    world.source.add('app', { project: PROJECT('app', '{"leads":3}') })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.set('app', {
      project: { state: 'text', sha: 'bad1', value: { apiVersion: 'factory/v2', name: 'app', leads: 0 } },
    })
    const first = value(await syncProjects(world.deps, { fetch: false }))
    expect(first.broken).toMatchObject([{ project: 'app', file: 'project.yaml', issue: issueId(1) }])
    value(await syncProjects(world.deps, { fetch: false }))
    expect(await issues()).toEqual(['issue_1:queued'])
    expect((await states())[0]?.project.project.leads).toBe(3)
    world.source.set('app', {
      project: { state: 'text', sha: 'bad2', value: { apiVersion: 'factory/v2', name: 'app', leads: -1 } },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    expect(await issues()).toEqual(['issue_1:queued', 'issue_2:queued'])
  })

  test('a broken project.yaml newer than the running release is listed but files no Issue until a release holds it', async () => {
    const project = { state: 'text' as const, sha: 'new', value: { apiVersion: 'factory/v2', name: 'app', later: 1 } }
    world.source.add('app', { project, projectAheadOfRelease: true })
    const before = value(await syncProjects(world.deps, { fetch: false }))
    expect(before.broken).toMatchObject([{ project: 'app', file: 'project.yaml', issue: null }])
    expect(await issues()).toEqual([])
    world.source.set('app', { projectAheadOfRelease: false })
    value(await syncProjects(world.deps, { fetch: false }))
    expect(await issues()).toEqual(['issue_1:queued'])
  })
})

describe('the plan files its rows', () => {
  test('a row is filed once when its after row has closed, as a stated-edge Issue left to triage, with its facts as a note', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [row('first'), row('second', { after: ['first'] })]),
    })
    const one = value(await planningPass(world.deps))
    expect(one.filed).toEqual([{ project: 'app', row: 'first', issue: issueId(1) }])
    // the plan states the row's edges; the triage loop settles it and takes its size (NL51)
    expect(await issues()).toEqual(['issue_1:settling'])
    const [filed] = await world.db
      .sql`SELECT payload FROM factory.issue_events WHERE issue_id = 'issue_1' AND kind = 'filed'`
    expect(filed?.payload).toMatchObject({ origin: 'factory', edges: 'stated', filer: { plan: 'app:first' } })
    const [facts] = await world.db.sql`
      SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = 'issue_1' AND kind = 'noted'`
    expect(facts?.text).toBe('Plan row first.\nwhy: because first')

    // nothing doubles while the first row is open, nor when the pass runs again
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    await world.send(issueId(1), 'cancelled', 'cancelled', { reason: 'not needed' }, 'owner')
    const two = value(await planningPass(world.deps))
    expect(two.filed).toEqual([{ project: 'app', row: 'second', issue: issueId(2) }])
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    expect(await issues()).toEqual(['issue_1:closed', 'issue_2:settling'])
    const rows = (await states())[0]?.plan?.rows
    expect(rows?.map((r) => [r.key, r.state, r.issue])).toEqual([
      ['first', 'done', 'issue_1'],
      ['second', 'open', 'issue_2'],
    ])
  })

  test('a filed row whose facts change reaches its open Issue as one note of the changed facts; unchanged and closed get none', async () => {
    const texts = async (id: string) =>
      (
        await world.db.sql`
          SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted' ORDER BY version`
      ).map((e: { text: string }) => e.text)
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [
        row('first', { facts: { why: 'because', acceptance: 'it works' } }),
        row('second', { after: ['first'] }),
      ]),
    })
    value(await planningPass(world.deps))
    value(await planningPass(world.deps))
    expect(await texts('issue_1')).toEqual(['Plan row first.\nwhy: because\nacceptance: it works'])

    world.source.set('app', {
      plan: plan('p2', [
        row('first', { facts: { why: 'because', acceptance: 'it works twice' } }),
        row('second', { after: ['first'] }),
      ]),
    })
    value(await planningPass(world.deps))
    value(await planningPass(world.deps))
    expect(await texts('issue_1')).toEqual([
      'Plan row first.\nwhy: because\nacceptance: it works',
      'Plan row first changed.\nacceptance: it works twice',
    ])

    // a value that goes back and then changes again is told again
    for (const [sha, acceptance] of [
      ['p2b', 'it works'],
      ['p2c', 'it works twice'],
    ] as const) {
      world.source.set('app', {
        plan: plan(sha, [row('first', { facts: { why: 'because', acceptance } }), row('second', { after: ['first'] })]),
      })
      value(await planningPass(world.deps))
    }
    expect(await texts('issue_1')).toEqual([
      'Plan row first.\nwhy: because\nacceptance: it works',
      'Plan row first changed.\nacceptance: it works twice',
      'Plan row first changed.\nacceptance: it works',
      'Plan row first changed.\nacceptance: it works twice',
    ])

    // a closed Issue hears nothing of a later change
    await world.send(issueId(1), 'cancelled', 'cancelled', { reason: 'not needed' }, 'owner')
    world.source.set('app', {
      plan: plan('p3', [row('first', { facts: { why: 'changed again' } }), row('second', { after: ['first'] })]),
    })
    value(await planningPass(world.deps))
    expect(await texts('issue_1')).toHaveLength(4)
  })

  test('a row seats its Issue above the lead row only with a why: without one it files on the lead row with move-up', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [
        row('direct', { seat: { tier: 'opus', effort: 'high' } }),
        row('named', { seat: { role: 'deep', why: 'a schema the next rows build on' } }),
        row('plain'),
      ]),
    })
    value(await planningPass(world.deps))
    const filed = await world.db.sql`
      SELECT payload->'seat' AS seat FROM factory.issue_events WHERE kind = 'filed' ORDER BY issue_id`
    expect(filed.map((e: { seat: unknown }) => e.seat)).toEqual([
      { tier: 'sonnet', effort: 'high', role: 'lead', moveUp: true },
      { tier: 'opus', effort: 'max', role: 'deep', why: 'a schema the next rows build on' },
      null,
    ])
  })

  test('a row with a lane files an Issue that carries it, and the plan warns about a lane the project lacks', async () => {
    world.source.add('app', {
      project: PROJECT('app', '{"lanes":{"apple":1}}'),
      plan: plan('p1', [row('mac', { lane: 'apple' }), row('typo', { lane: 'appel' }), row('plain')]),
    })
    value(await planningPass(world.deps))
    const filed = await world.db.sql`
      SELECT payload->>'lane' AS lane FROM factory.issue_events WHERE kind = 'filed' ORDER BY issue_id`
    expect(filed.map((e: { lane: unknown }) => e.lane)).toEqual(['apple', 'appel', null])
    const [stored] = await world.db.sql`SELECT plan_warnings FROM factory.planning_projects WHERE name = 'app'`
    expect(stored?.plan_warnings).toEqual([expect.stringContaining('row typo: lane appel is not declared')])
  })

  test('a row with a prio files an Issue that carries it into the queue order, once', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [row('late', { prio: 0 }), row('urgent', { prio: 50 }), row('plain')]),
    })
    value(await planningPass(world.deps))
    value(await planningPass(world.deps))
    const prios = await world.db.sql`SELECT issue_id, value, actor FROM factory.planning_prios ORDER BY id`
    expect(
      prios.map((p: { issue_id: string; value: number; actor: string }) => [p.issue_id, p.value, p.actor]),
    ).toEqual([[issueId(2), 50, 'plan']])
  })

  test('a row whose role does not resolve files nothing and the pass names the field', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('lost', { seat: { role: 'gone' } })]) })
    const pass = value(await planningPass(world.deps))
    expect(pass.filed).toEqual([])
    expect(pass.errors).toEqual([expect.stringContaining('app:lost: seat.role:')])
    expect(await issues()).toEqual([])
  })

  test('a row may target another repo: its Issue is filed there', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('far', { repo: 'lib' })]) })
    world.source.add('lib', { project: PROJECT('lib') })
    value(await planningPass(world.deps))
    const [filed] = await world.db.sql`SELECT repo FROM factory.issues WHERE id = 'issue_1'`
    expect(filed?.repo).toBe('lib')
  })

  test('a row whose time has not come is filed on the first pass after it, not before', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('later', { not_before: '2026-11-08' })]) })
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    world.clock.set(new Date('2026-11-08T00:00:01Z'))
    expect(value(await planningPass(world.deps)).filed).toHaveLength(1)
  })

  test('a row with after_days is filed on the first pass after the window that began at the close', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [row('first'), row('second', { after: ['first'], after_days: 7 })]),
    })
    value(await planningPass(world.deps))
    await world.send(issueId(1), 'cancelled', 'cancelled', { reason: 'not needed' }, 'owner')
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    const [waiting] = await states()
    expect(waiting?.plan?.rows.find((r) => r.key === 'second')?.reason).toBe(
      `after_days 7: closed ${dayWords('2026-11-07')}, 12:00, until ${dayWords('2026-11-14')}, 12:00`,
    )
    world.clock.set(new Date('2026-11-14T11:59:59Z'))
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    world.clock.set(new Date('2026-11-14T12:00:01Z'))
    expect(value(await planningPass(world.deps)).filed).toEqual([{ project: 'app', row: 'second', issue: issueId(2) }])
  })

  test('a plan row filed by two passes at once is one Issue (the row key is the filed event key)', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('a')]) })
    value(await syncProjects(world.deps, { fetch: false }))
    await Promise.all([planningPass(world.deps), planningPass(world.deps)])
    // one Issue; which of the two passes drew the id first is not the test's to say
    expect(await issues()).toEqual([expect.stringMatching(/^issue_\d+:settling$/)])
  })

  test('a plan that does not parse files nothing, keeps the last valid plan and says so', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('a', { after: ['b'] }), row('b')]) })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.set('app', { plan: plan('p2', [row('a', { after: ['b'] }), row('b', { after: ['a'] })]) })
    const pass = value(await syncProjects(world.deps, { fetch: false }))
    expect(pass.broken).toMatchObject([
      { file: 'docs/plan.yaml', message: expect.stringContaining('cycle: a -> b -> a') },
    ])
    const [app] = await states()
    expect(app?.project.planError?.message).toContain('cycle')
    expect(app?.plan?.rows).toHaveLength(2)
  })

  test('a plan that stays broken is listed by every sync, not only the first to see it', async () => {
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('a', { after: ['b'] }), row('b')]) })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.set('app', { plan: plan('p2', [row('a', { after: ['b'] }), row('b', { after: ['a'] })]) })
    for (let i = 0; i < 2; i++) {
      const again = value(await syncProjects(world.deps, { fetch: false }))
      expect(again.broken).toMatchObject([{ file: 'docs/plan.yaml', message: expect.stringContaining('cycle') }])
    }
  })

  test('the broken list is ordered by project, not by the order the repos were found in', async () => {
    world.source.add('lib', { project: PROJECT('lib') })
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('a', { after: ['b'] }), row('b')]) })
    value(await syncProjects(world.deps, { fetch: false }))
    world.source.set('app', { plan: plan('p2', [row('a', { after: ['b'] }), row('b', { after: ['a'] })]) })
    world.source.set('lib', {
      project: { state: 'text', sha: 'bad', value: { apiVersion: 'factory/v2', name: 'lib', leads: 0 } },
    })
    const pass = value(await syncProjects(world.deps, { fetch: false }))
    expect(pass.broken.map((b) => b.project)).toEqual(['app', 'lib'])
  })
})

describe('what intake hears', () => {
  test('a project is found by name, path or worktree; polled lists the projects with automatic sources', async () => {
    const listens = JSON.stringify({ signals: { github: { label: 'factory' } } })
    world.source.add('app', { project: PROJECT('app', listens) })
    world.source.add('plain', { project: PROJECT('plain') })
    world.source.add('work')
    await world.file({ repo: 'work' })
    value(await syncProjects(world.deps, { fetch: false }))
    const port = projectSignals(world.deps)
    expect(value(await port.find('app'))).toMatchObject({ repo: 'app', work: false, sources: ['github', 'checks'] })
    expect(value(await port.find('/src/app/.claude/worktrees/x'))).toMatchObject({ repo: 'app' })
    expect(value(await port.find('work'))).toMatchObject({ work: true, sources: [] })
    expect(value(await port.find('unknown'))).toBeNull()
    expect(value(await port.polled()).map((v) => v.repo)).toEqual(['app', 'plain'])
  })
})

describe('the chain', () => {
  test('settling an Issue with edges queues it; a closed blocker, an unknown one and a cycle are refused and store nothing', async () => {
    const [a, b, c] = [
      await world.file({ repo: 'x' }),
      await world.file({ repo: 'x' }),
      await world.file({ repo: 'x' }),
    ]
    if (!a || !b || !c) throw new Error('no issues')
    const settled = value(await settleIssue(world.deps, { issue: b, after: [a] }))
    expect(settled).toEqual({ result: 'settled', edges: 1, state: 'queued' })
    // a repeat of the call settles nothing twice, even when the blocker has closed since
    expect(value(await settleIssue(world.deps, { issue: b, after: [a] }))).toMatchObject({
      result: 'replayed',
      edges: 0,
    })
    await world.send(a, 'cancelled-a', 'cancelled', { reason: 'x' }, 'owner')
    expect(value(await settleIssue(world.deps, { issue: b, after: [a] }))).toMatchObject({ result: 'replayed' })
    await world.send(a, 'reopened-a', 'reopened', { reason: 'again' }, 'owner')

    const cycle = await addAfter(world.deps, { issue: a, after: [b] })
    expect(cycle).toMatchObject({ ok: false, error: { kind: 'cycle', path: [a, b, a] } })

    await world.send(c, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
    const d = await world.file({ repo: 'x' })
    expect(await settleIssue(world.deps, { issue: d, after: [c] })).toMatchObject({
      ok: false,
      error: { kind: 'issue_closed', issue: c },
    })
    expect(await settleIssue(world.deps, { issue: d, after: [issueId(99)] })).toMatchObject({
      ok: false,
      error: { kind: 'unknown_issue' },
    })
    const [{ n }] = await world.db.sql`SELECT count(*)::int AS n FROM factory.planning_edges`
    expect(n).toBe(1)
    expect(await issues()).toEqual(['issue_1:queued', 'issue_2:queued', 'issue_3:closed', 'issue_4:settling'])
  })

  test('two settles at once that would close a cycle: one is refused, never both stored', async () => {
    const [a, b] = [await world.file({ repo: 'x' }), await world.file({ repo: 'x' })]
    if (!a || !b) throw new Error('no issues')
    const results = await Promise.all([
      settleIssue(world.deps, { issue: a, after: [b] }),
      settleIssue(world.deps, { issue: b, after: [a] }),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: { kind: 'cycle' } })
    const [{ n }] = await world.db.sql`SELECT count(*)::int AS n FROM factory.planning_edges`
    expect(n).toBe(1)
  })

  test('a settle on an Issue that is not settling chains nothing: the event is ignored and no edge is kept', async () => {
    const a = await world.queued({ repo: 'x' })
    const b = await world.file({ repo: 'x' })
    const result = value(await settleIssue(world.deps, { issue: a, after: [b] }))
    expect(result).toMatchObject({ result: 'ignored', edges: 0, state: 'queued' })
    const [{ n }] = await world.db.sql`SELECT count(*)::int AS n FROM factory.planning_edges`
    expect(n).toBe(0)
  })

  test('by default a working Issue takes no edge (a loop may hold a stale snapshot); the owner’s flag allows it', async () => {
    const a = await world.queued({ repo: 'x' })
    const b = await world.queued({ repo: 'x' })
    await world.send(a, 'admitted', 'admitted', {})
    expect(await addAfter(world.deps, { issue: a, after: [b] })).toMatchObject({
      ok: false,
      error: { kind: 'wrong_state' },
    })
    expect(value(await addAfter(world.deps, { issue: a, after: [b], running: true }))).toEqual({ edges: 1 })
  })

  test('unafter removes a stored edge, lets the Issue run, and notes it on the Issue', async () => {
    const a = await world.queued({ repo: 'x' })
    const b = await world.queued({ repo: 'x' })
    value(await addAfter(world.deps, { issue: b, after: [a] }))
    const held = await world.db.sql`SELECT issue_id FROM factory.planning_edges WHERE issue_id = ${b}`
    expect(held).toHaveLength(1)
    expect(value(await removeAfter(world.deps, { issue: b, after: [a] }))).toEqual({ removed: 1 })
    expect(await world.db.sql`SELECT issue_id FROM factory.planning_edges WHERE issue_id = ${b}`).toHaveLength(0)
    const [note] = await world.db.sql`
      SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${b} AND kind = 'noted'`
    expect(note?.text).toBe(`owner removed stored after edge(s): Issue ${issueNumber(a)}`)
    const open = (id: IssueId): OpenIssue => ({
      id,
      project: 'x',
      kind: 'feature',
      state: 'queued',
      waitReason: null,
      finalizing: false,
    })
    const edges = value(await world.deps.uow.run(async ({ planning }) => ok(await planning.edges())))
    const rows = orderQueue({ open: [open(b)], edges, prio: new Map() })
    expect(rows[0]?.reason).toBeNull()
  })

  test('unafter refuses an unknown edge naming it, and removes none of a set holding one', async () => {
    const [a, b, c] = [
      await world.queued({ repo: 'x' }),
      await world.queued({ repo: 'x' }),
      await world.queued({ repo: 'x' }),
    ]
    expect(await removeAfter(world.deps, { issue: b, after: [a] })).toMatchObject({
      ok: false,
      error: { kind: 'unknown_edge', issue: b, after: a },
    })
    value(await addAfter(world.deps, { issue: b, after: [a] }))
    expect(await removeAfter(world.deps, { issue: b, after: [a, c] })).toMatchObject({
      ok: false,
      error: { kind: 'unknown_edge', issue: b, after: c },
    })
    expect(await world.db.sql`SELECT issue_id FROM factory.planning_edges WHERE issue_id = ${b}`).toHaveLength(1)
  })

  test('a waiting Issue takes no edge', async () => {
    const a = await world.queued({ repo: 'x' })
    const b = await world.queued({ repo: 'x' })
    await world.send(a, 'admitted', 'admitted', {})
    await world.send(a, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.send(a, 'errand_raised', 'errand_raised', { attempt: 1, errand: { id: 'e1', summary: 'x' } }, 'lead')
    expect(await addAfter(world.deps, { issue: a, after: [b], running: true })).toMatchObject({
      ok: false,
      error: { kind: 'wrong_state' },
    })
  })

  test('a lead that defers on an Issue is woken once, when that Issue closes in any outcome', async () => {
    world.source.add('x', { project: PROJECT('x') })
    const lead = await world.queued({ repo: 'x' })
    const blocker = await world.queued({ repo: 'x' })
    await world.send(lead, 'admitted', 'admitted', {})
    await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    expect(await world.send(lead, 'deferred', 'deferred', { attempt: 1, after: [blocker] }, 'lead')).toBe('waiting')

    expect(value(await planningPass(world.deps)).woken).toEqual([])
    await world.send(blocker, 'cancelled', 'cancelled', { reason: 'dropped' }, 'owner')
    expect(value(await planningPass(world.deps)).woken).toEqual([lead])
    expect(value(await planningPass(world.deps)).woken).toEqual([])
    const [row] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${lead}`
    expect(row?.state).toBe('working')
  })

  describe('a lead that defers until a time', () => {
    const deferredUntil = async (offsetMs: number) => {
      world.source.add('x', { project: PROJECT('x') })
      const lead = await world.queued({ repo: 'x' })
      await world.send(lead, 'admitted', 'admitted', {})
      await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      const until = new Date(world.clock.now().getTime() + offsetMs).toISOString()
      expect(await world.send(lead, 'deferred', 'deferred', { attempt: 1, until }, 'lead')).toBe('waiting')
      return lead
    }
    const stateOf = async (lead: IssueId) => {
      const [row] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${lead}`
      return row?.state
    }

    test('is woken once, when the time has come, and the lead is told', async () => {
      const lead = await deferredUntil(60_000)
      expect(value(await planningPass(world.deps)).woken).toEqual([])
      expect(await stateOf(lead)).toBe('waiting')
      world.clock.advance(61_000)
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
      expect(await stateOf(lead)).toBe('working')
      expect(value(await planningPass(world.deps)).woken).toEqual([])
      const told = await world.db
        .sql`SELECT 1 FROM factory.issue_effects WHERE issue_id = ${lead} AND kind = 'note_lead'`
      expect(told.length).toBe(1)
    })

    test('overdue by days, is woken on the first pass', async () => {
      const lead = await deferredUntil(60_000)
      world.clock.advance(3 * 24 * 60 * 60_000)
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
      expect(await stateOf(lead)).toBe('working')
    })
  })

  test('an edge is satisfied once, when its blocker is seen closed', async () => {
    const a = await world.file({ repo: 'x' })
    const b = await world.file({ repo: 'x' })
    value(await settleIssue(world.deps, { issue: b, after: [a] }))
    await world.send(a, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
    expect(value(await planningPass(world.deps)).satisfied).toBe(1)
    expect(value(await planningPass(world.deps)).satisfied).toBe(0)
    await world.send(a, 'reopened', 'reopened', { reason: 'again' }, 'owner')
    const [edge] = await world.db.sql`SELECT satisfied_at IS NOT NULL AS done FROM factory.planning_edges`
    expect(edge?.done).toBe(true)
  })

  test('an unstarted dependent is told once of a blocker that did not ship, and nothing of one that shipped', async () => {
    world.source.add('x', { project: PROJECT('x') })
    const dropped = await world.file({ repo: 'x' })
    const shipped = await world.file({ repo: 'x' })
    const dependent = await world.queued({ repo: 'x' })
    const waiting = await world.queued({ repo: 'x' })
    await world.send(waiting, 'admitted', 'admitted', {})
    await world.send(waiting, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    value(await addAfter(world.deps, { issue: dependent, after: [dropped, shipped] }))
    await world.send(waiting, 'deferred', 'deferred', { attempt: 1, after: [dropped] }, 'lead')
    await world.send(dropped, 'cancelled', 'cancelled', { reason: 'no longer wanted' }, 'owner')
    await world.send(shipped, 'cancelled', 'cancelled', { reason: 'by hand', shippedElsewhere: true }, 'owner')
    value(await planningPass(world.deps))
    value(await planningPass(world.deps))
    const notes = async (id: IssueId) =>
      (
        await world.db
          .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted' AND result = 'applied'`
      ).map((n: { text: string }) => n.text)
    expect(await notes(dependent)).toEqual([
      `Issue ${issueNumber(dropped)}, which this Issue waited for, closed cancelled: no longer wanted. It did not ship.`,
    ])
    expect(await notes(waiting)).toEqual([])
  })

  const notesOf = async (id: IssueId) =>
    (
      await world.db
        .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted' AND result = 'applied'`
    ).map((n: { text: string }) => n.text)

  test('capacity admission tells an unstarted dependent of a dropped blocker once', async () => {
    world.source.add('x', { project: PROJECT('x') })
    const dropped = await world.file({ repo: 'x' })
    const dependent = await world.queued({ repo: 'x' })
    value(await addAfter(world.deps, { issue: dependent, after: [dropped] }))
    await world.send(dropped, 'cancelled', 'cancelled', { reason: 'no longer wanted' }, 'owner')
    value(await admissionPass(world.deps))
    value(await admissionPass(world.deps))
    value(await planningPass(world.deps))
    expect(await notesOf(dependent)).toEqual([
      `Issue ${issueNumber(dropped)}, which this Issue waited for, closed cancelled: no longer wanted. It did not ship.`,
    ])
  })

  test('a lead still waiting on a second blocker holds the note of a dropped one through an early wake', async () => {
    world.source.add('x', { project: PROJECT('x') })
    const dropped = await world.file({ repo: 'x' })
    const open = await world.file({ repo: 'x' })
    const waiting = await world.queued({ repo: 'x' })
    value(await addAfter(world.deps, { issue: waiting, after: [dropped, open] }))
    await world.send(waiting, 'admitted', 'admitted', {})
    await world.send(waiting, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.send(waiting, 'deferred', 'deferred', { attempt: 1, after: [dropped, open] }, 'lead')
    value(await planningPass(world.deps))
    await world.send(dropped, 'cancelled', 'cancelled', { reason: 'no longer wanted' }, 'owner')
    value(await planningPass(world.deps))
    value(await noteIssue(world.deps, { issueId: waiting, text: 'look now', actor: 'owner', call: 'c1', wake: true }))
    value(await planningPass(world.deps))
    expect((await notesOf(waiting)).filter((t: string) => t.includes('It did not ship.'))).toEqual([
      `Issue ${issueNumber(dropped)}, which this Issue waited for, closed cancelled: no longer wanted. It did not ship.`,
    ])
  })

  describe('an edge by kind', () => {
    const edgeOf = (issue: IssueId, after: IssueId, kind: 'after' | 'needs', days?: number) =>
      world.deps.uow.run(async ({ planning }) =>
        ok(
          await planning.addEdge({
            issue,
            after,
            key: '',
            at: world.clock.now(),
            kind,
            days: days ?? null,
            source: 'owner',
            actor: 'owner',
          }),
        ),
      )
    const edgesOf = () => world.deps.uow.run(async ({ planning }) => ok(await planning.edges())).then(value)
    const open = (id: IssueId): OpenIssue => ({
      id,
      project: 'x',
      kind: 'feature',
      state: 'queued',
      waitReason: null,
      finalizing: false,
    })

    test('a needs edge whose blocker is dropped is held with a broken event, once; an after edge to it releases', async () => {
      const blocker = await world.file({ repo: 'x' })
      const needy = await world.queued({ repo: 'x' })
      const plain = await world.queued({ repo: 'x' })
      value(await edgeOf(needy, blocker, 'needs'))
      value(await edgeOf(plain, blocker, 'after'))
      await world.send(blocker, 'cancelled', 'cancelled', { reason: 'no longer wanted' }, 'owner')

      expect(value(await planningPass(world.deps)).satisfied).toBe(1)
      expect(value(await planningPass(world.deps)).satisfied).toBe(0)
      const stored = await world.db.sql`
        SELECT issue_id, kind, held_at IS NOT NULL AS held, satisfied_at IS NOT NULL AS done FROM factory.planning_edges ORDER BY issue_id`
      expect(
        stored.map((e: { issue_id: string; held: boolean; done: boolean }) => [e.issue_id, e.held, e.done]),
      ).toEqual([
        [needy, true, false],
        [plain, false, true],
      ])
      const broken = await world.db
        .sql`SELECT reason FROM factory.edge_events WHERE issue_id = ${needy} AND op = 'broken'`
      expect(broken.map((e: { reason: string }) => e.reason)).toEqual(['closed cancelled: no longer wanted'])
      // the event history replays to the table
      value(await world.deps.uow.run(async ({ planning }) => ok(await planning.edgeEvents())))

      const rows = orderQueue({ open: [open(needy), open(plain)], edges: await edgesOf(), prio: new Map() })
      expect(rows.map((r) => [r.issue.id, r.reason?.kind ?? null])).toEqual([
        [plain, null],
        [needy, 'chain'],
      ])
      expect(rows[1]?.reason?.message).toStartWith(
        `broken: Issue ${issueNumber(blocker)} closed cancelled: no longer wanted;`,
      )
      // the dependent is queued still, never cancelled
      const [row] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${needy}`
      expect(row?.state).toBe('queued')
    })

    test('a needs edge is released when its blocker is cancelled as shipped elsewhere', async () => {
      const blocker = await world.file({ repo: 'x' })
      const needy = await world.file({ repo: 'x' })
      value(await edgeOf(needy, blocker, 'needs'))
      await world.send(
        blocker,
        'cancelled',
        'cancelled',
        { reason: 'shipped by hand', shippedElsewhere: true },
        'owner',
      )
      expect(value(await planningPass(world.deps)).satisfied).toBe(1)
      const [edge] = await world.db
        .sql`SELECT held_at IS NOT NULL AS held, satisfied_at IS NOT NULL AS done FROM factory.planning_edges`
      expect(edge).toMatchObject({ held: false, done: true })
    })

    test('a days edge is released seven days after the close, not before, and the queue names the date until then', async () => {
      const blocker = await world.file({ repo: 'x' })
      const later = await world.file({ repo: 'x' })
      value(await edgeOf(later, blocker, 'after', 7))
      await world.send(blocker, 'cancelled', 'cancelled', { reason: 'done elsewhere' }, 'owner')
      expect(value(await planningPass(world.deps)).satisfied).toBe(0)
      const held = await world.deps.uow.run(async (stores) => ok(await chainEdges(stores))).then(value)
      expect(orderQueue({ open: [open(later)], edges: held, prio: new Map() })[0]?.reason?.message).toBe(
        `Starts ${dayWords('2026-11-14')}, 12:00, seven days after Issue ${issueNumber(blocker)} closed`,
      )
      world.clock.advance(6 * 86_400_000)
      expect(value(await planningPass(world.deps)).satisfied).toBe(0)
      world.clock.advance(86_400_000)
      expect(value(await planningPass(world.deps)).satisfied).toBe(1)
    })

    test('a lead deferred after a dropped Issue is woken with the outcome in the text', async () => {
      const lead = await world.queued({ repo: 'x' })
      const blocker = await world.queued({ repo: 'x' })
      await world.send(lead, 'admitted', 'admitted', {})
      await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      await world.send(lead, 'deferred', 'deferred', { attempt: 1, after: [blocker] }, 'lead')
      await world.send(blocker, 'cancelled', 'cancelled', { reason: 'superseded by a rewrite' }, 'owner')
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
      const [woken] = await world.db
        .sql`SELECT payload->>'detail' AS detail FROM factory.issue_events WHERE issue_id = ${lead} AND kind = 'woken'`
      expect(woken?.detail).toBe(`Issue ${issueNumber(blocker)} closed cancelled: superseded by a rewrite`)
    })

    test('a lead deferred after a superseded Issue waits for the one that replaces it, and is woken once that closes', async () => {
      const lead = await world.queued({ repo: 'x' })
      const [old, next, last] = [
        await world.queued({ repo: 'x' }),
        await world.queued({ repo: 'x' }),
        await world.queued({ repo: 'x' }),
      ]
      await world.send(lead, 'admitted', 'admitted', {})
      await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      await world.send(lead, 'deferred', 'deferred', { attempt: 1, after: [old] }, 'lead')
      const replace = async (issue: IssueId, by: IssueId) => {
        await world.send(issue, 'cancelled', 'cancelled', { reason: 'superseded bump' }, 'factory')
        value(await supersedeIssue(world.deps, { issue, by, actor: 'owner' }))
        expect(value(await planningPass(world.deps)).woken).toEqual([])
      }
      await replace(old, next)
      await replace(next, last)
      const edges = await world.db.sql`SELECT after_issue FROM factory.planning_edges
        WHERE issue_id = ${lead} AND kind = 'after' AND satisfied_at IS NULL`
      expect(edges.map((e: { after_issue: string }) => e.after_issue)).toEqual([last])
      const moves = await world.db.sql`SELECT payload FROM factory.issue_events
        WHERE issue_id = ${lead} AND kind = 'deferred' AND actor = 'factory' AND result = 'applied' ORDER BY version`
      expect(describeEvent('deferred', moves[0]?.payload)).toStartWith(
        `Now follows Issue ${issueNumber(next)}, not Issue ${issueNumber(old)}`,
      )
      await world.send(last, 'cancelled', 'cancelled', { reason: 'done elsewhere' }, 'owner')
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
    })

    test('a lead deferred after a split Issue waits for every replacement', async () => {
      const lead = await world.queued({ repo: 'x' })
      const [old, one, two] = [
        await world.queued({ repo: 'x' }),
        await world.queued({ repo: 'x' }),
        await world.queued({ repo: 'x' }),
      ]
      await world.send(lead, 'admitted', 'admitted', {})
      await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      await world.send(lead, 'deferred', 'deferred', { attempt: 1, after: [old] }, 'lead')
      await world.send(old, 'cancelled', 'cancelled', { reason: 'split' }, 'owner')
      for (const by of [one, two]) value(await supersedeIssue(world.deps, { issue: old, by, actor: 'owner' }))
      await world.send(one, 'cancelled', 'cancelled', { reason: 'done elsewhere' }, 'owner')
      expect(value(await planningPass(world.deps)).woken).toEqual([])
      await world.send(two, 'cancelled', 'cancelled', { reason: 'done elsewhere' }, 'owner')
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
    })

    test('a wake over many dropped Issues keeps every outcome whole and shortens only the reasons', async () => {
      const lead = await world.queued({ repo: 'x' })
      const blockers: IssueId[] = []
      for (let n = 0; n < 15; n++) blockers.push(await world.queued({ repo: 'x' }))
      await world.send(lead, 'admitted', 'admitted', {})
      await world.send(lead, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      await world.send(lead, 'deferred', 'deferred', { attempt: 1, after: blockers }, 'lead')
      for (const blocker of blockers) {
        await world.send(blocker, 'cancelled', 'cancelled', { reason: 'r'.repeat(400) }, 'owner')
      }
      expect(value(await planningPass(world.deps)).woken).toEqual([lead])
      const [woken] = await world.db
        .sql`SELECT payload->>'detail' AS detail FROM factory.issue_events WHERE issue_id = ${lead} AND kind = 'woken'`
      const parts = String(woken?.detail).split('; ')
      expect(parts).toHaveLength(15)
      for (const [i, part] of parts.entries()) {
        expect(part).toStartWith(`Issue ${issueNumber(blockers[i] as IssueId)} closed cancelled: r`)
      }
      expect(String(woken?.detail).length).toBeLessThan(1700)
    })

    test('a blocker that reopens leaves a released edge released and notes it once on the dependent', async () => {
      const blocker = await world.file({ repo: 'x' })
      const dependent = await world.file({ repo: 'x' })
      value(await edgeOf(dependent, blocker, 'after'))
      await world.send(blocker, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
      value(await planningPass(world.deps))
      await world.send(blocker, 'reopened', 'reopened', { reason: 'again' }, 'owner')
      value(await planningPass(world.deps))
      value(await planningPass(world.deps))
      const notes = await world.db
        .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${dependent} AND kind = 'noted' AND result = 'applied'`
      expect(notes.map((n: { text: string }) => n.text)).toEqual([
        `Issue ${issueNumber(blocker)}, which this Issue waited for, closed cancelled: x. It did not ship.`,
        `Issue ${issueNumber(blocker)}, which this Issue waited for, has reopened. The edge stays released: nothing here is held again.`,
      ])
      const [edge] = await world.db.sql`SELECT satisfied_at IS NOT NULL AS done FROM factory.planning_edges`
      expect(edge?.done).toBe(true)
    })
  })

  test("the owner's prio: the latest by time wins, the same key records nothing again, a closed Issue takes none", async () => {
    const a = await world.queued({ repo: 'x' })
    expect(value(await setPrio(world.deps, { issue: a, value: 10, key: key('prio', 'k1') }))).toEqual({
      recorded: true,
    })
    expect(value(await setPrio(world.deps, { issue: a, value: 10, key: key('prio', 'k1') }))).toEqual({
      recorded: false,
    })
    world.clock.advance(1000)
    value(await setPrio(world.deps, { issue: a, value: -3, key: key('prio', 'k2') }))
    const prios = await world.deps.uow.run(async ({ planning }) => ok2(await planning.prios()))
    expect(value(prios).get(a)).toBe(-3)
    await world.send(a, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
    expect(await setPrio(world.deps, { issue: a, value: 1, key: key('prio', 'k3') })).toMatchObject({
      ok: false,
      error: { kind: 'issue_closed' },
    })
  })
})

const ok2 = <T>(v: T) => ({ ok: true as const, value: v })

/** Files the first pass's rows and closes the Issue of the first one as done. */
async function finishFirstRow(rows: object[]): Promise<void> {
  world.source.add('app', { project: PROJECT('app'), plan: plan('p1', rows) })
  await planningPass(world.deps)
  await world.send(issueId(1), 'settled', 'settled', {})
  await world.send(issueId(1), 'admitted', 'admitted', {})
  await world.send(issueId(1), 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
  expect(
    await world.send(issueId(1), 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'shipped' }, 'lead'),
  ).toBe('closed')
}

const rewrite = async (sha: string, rows: object[]) => {
  world.source.add('app', { project: PROJECT('app'), plan: plan(sha, rows) })
  const pass = value(await planningPass(world.deps))
  const app = (await states()).find((s) => s.project.name === 'app')
  return { filed: pass.filed.map((f) => f.row), rows: app?.plan?.rows ?? [] }
}

describe('a reused row key', () => {
  test('a new row under the key of a pruned done row is never read as done and releases nothing', async () => {
    await finishFirstRow([row('shell')])
    await rewrite('p2', [])
    const after = await rewrite('p3', [
      row('shell', { title: 'Another change', facts: { why: 'something else' } }),
      row('split', { after: ['shell'], after_needs: 'shipped' }),
    ])
    expect(after.filed).toEqual([])
    expect(after.rows.map((r) => [r.key, r.state, r.issue])).toEqual([
      ['shell', 'waiting', null],
      ['split', 'waiting', null],
    ])
    expect(after.rows[0]?.reason).toStartWith('key reused: shell was filed as issue_1, now closed')
    expect(after.rows[1]?.reason).toBe('after app:shell')
    // the other two reads of a row's state agree: the chain and the Projects table
    const chain = await readChain(world.db.sql, world.clock.now())
    expect(chain.nodes.map((n) => [n.id, n.state])).toEqual([
      ['row:app:shell', 'waiting'],
      ['row:app:split', 'waiting'],
    ])
    expect(chain.edges).toEqual([{ from: 'row:app:split', to: 'row:app:shell', closed: false }])
    const [project] = (
      await readProjectIndex(world.db.sql, {
        now: world.clock.now(),
        groups: await readProjectGroups(undefined),
      })
    ).projects
    expect(project?.plan).toEqual({ done: 0, total: 2 })
  })

  test('the same row written again, or with only its title or only its facts edited, stays the done row', async () => {
    await finishFirstRow([row('shell')])
    for (const [sha, again] of [
      ['p2', row('shell')],
      ['p3', row('shell', { title: 'A better title' })],
      ['p4', row('shell', { facts: { why: 'said better' } })],
    ] as const) {
      expect((await rewrite(sha, [again])).rows.map((r) => [r.state, r.issue])).toEqual([['done', issueId(1)]])
    }
  })

  test('a row edited while its Issue was open, whose lead was told, stays the done row', async () => {
    const edited = row('shell', { title: 'A better title', facts: { why: 'said better' } })
    world.source.add('app', { project: PROJECT('app'), plan: plan('p1', [row('shell')]) })
    await planningPass(world.deps)
    await rewrite('p2', [edited])
    await finishFirstRow([edited])
    expect((await rewrite('p3', [edited])).rows.map((r) => r.state)).toEqual(['done'])
  })
})

describe('the plan progress counts a pruned done row', () => {
  test('a filed row the plan no longer names counts as pruned when its Issue closed done; cancelled counts nowhere', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      plan: plan('p1', [row('first'), row('second'), row('third')]),
    })
    expect(value(await planningPass(world.deps)).filed.map((f) => f.issue)).toEqual([
      issueId(1),
      issueId(2),
      issueId(3),
    ])
    expect(await world.send(issueId(1), 'settled', 'settled', {})).toBe('queued')
    expect(await world.send(issueId(1), 'admitted', 'admitted', {})).toBe('working')
    expect(await world.send(issueId(1), 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })).toBe('working')
    expect(
      await world.send(issueId(1), 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'shipped' }, 'lead'),
    ).toBe('closed')
    expect(await world.send(issueId(2), 'cancelled', 'cancelled', { reason: 'not needed' }, 'owner')).toBe('closed')
    // the plan drops the first two rows (docs/plan.md "Pruning"): one closed done, one cancelled
    world.source.add('app', { project: PROJECT('app'), plan: plan('p2', [row('third')]) })
    await planningPass(world.deps)
    const app = (await states()).find((s) => s.project.name === 'app')
    expect(app?.plan?.pruned).toBe(1)
    expect(app?.plan?.rows.map((r) => r.key)).toEqual(['third'])
  })
})

/** A plan folder as the source lists it: each file read, its blob the hash of its text. */
const folder = (commit: string, files: Record<string, string>) => ({
  commit,
  files: Object.entries(files).map(([path, text]) => ({
    path,
    blob: new Bun.CryptoHasher('sha1').update(text).digest('hex'),
    state: 'text' as const,
    text,
  })),
})

/** One row file: its title and facts, then the YAML lines given. */
const rowFile = (title: string, ...lines: string[]) =>
  [`title: ${title}`, `facts: { why: ${title} }`, ...lines, ''].join('\n')

/**
 * The six rows the filing-at-merge acceptance names: a cross-repo row (into lib), a row after it, a row that needs that
 * one with days, a date gate, an owner gate, and a row that waits for lib's row `later`, which is not filed yet.
 */
const SIX = {
  'docs/plan/build/plan.md': '---\nproduct: app\ntitle: build\n---\n',
  'docs/plan/build/cross.yaml': rowFile('Cross', 'repo: lib'),
  'docs/plan/build/after-row.yaml': rowFile('After', 'after: [cross]'),
  'docs/plan/build/needs-days.yaml': rowFile('Needs', 'needs: [{ row: after-row, days: 3 }]'),
  'docs/plan/build/dated.yaml': rowFile('Dated', "gates: [{ date: '2026-11-10' }]"),
  'docs/plan/build/owner-gated.yaml': rowFile(
    'Owner',
    "gates: [{ owner: 'Ship the beta?', answers: [{ answer: 'yes', does: the beta ships }, { answer: 'no', does: it waits }], default: 'yes', by: '2026-11-12' }]",
  ),
  'docs/plan/build/pending.yaml': rowFile('Pending', 'after: [lib:later]'),
}

/** lib files by the old path: `later` waits for `first`. */
const LIB = plan('l1', [row('first'), row('later', { after: ['first'] })])

/** How each filed row of a project stands on the chain: its Issue's title, repo, gates and edges, each named by the row it points at. */
async function rowSheets(project: string) {
  const filed: { project: string; row_key: string; issue_id: string }[] = await world.db
    .sql`SELECT project, row_key, issue_id FROM factory.planning_filed_rows ORDER BY filed_at, issue_id`
  const rowOf = new Map(filed.map((f) => [f.issue_id, `${f.project === project ? '' : `${f.project}:`}${f.row_key}`]))
  const sheets: Record<string, unknown> = {}
  for (const f of filed.filter((x) => x.project === project)) {
    const [issue] = await world.db.sql`SELECT repo, title FROM factory.issues WHERE id = ${f.issue_id}`
    const edges = await world.db.sql`
      SELECT target, kind, days FROM factory.edge_events WHERE issue_id = ${f.issue_id} AND op = 'added' AND position(':' in target) = 0
      ORDER BY id`
    const gates = await world.db.sql`
      SELECT kind, ref, default_answer FROM factory.planning_gates WHERE issue_id = ${f.issue_id} ORDER BY kind`
    sheets[f.row_key] = {
      title: issue?.title,
      repo: issue?.repo === project ? 'its own' : issue?.repo,
      edges: edges.map(
        (e: { target: string; kind: string; days: number | null }) =>
          `${e.kind} ${rowOf.get(e.target)}${e.days ? ` ${e.days}d` : ''}`,
      ),
      gates: gates.map(
        (g: { kind: string; ref: string; default_answer: string | null }) =>
          `${g.kind} ${g.ref}${g.default_answer ? ` (${g.default_answer})` : ''}`,
      ),
    }
  }
  return sheets
}

/** Takes an Issue through a lead to a close as `done`: it shipped. */
async function ship(issue: IssueId): Promise<void> {
  await world.send(issue, 'settled', 'settled', {})
  await world.send(issue, 'admitted', 'admitted', {})
  await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
  expect(await world.send(issue, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'shipped' }, 'lead')).toBe(
    'closed',
  )
}

const filedIssue = async (project: string, key: string): Promise<IssueId> => {
  const [found] = await world.db.sql`
    SELECT issue_id FROM factory.planning_filed_rows WHERE project = ${project} AND row_key = ${key}`
  if (!found) throw new Error(`${project}:${key} is not filed`)
  return found.issue_id as IssueId
}

describe('filing at merge', () => {
  test('every folder row of a merge project files in one pass, in dependency order, with its waits as edges and gates', async () => {
    world.source.add('app', { project: PROJECT('app', '{"plan":{"filing":"merge"}}'), folder: folder('c1', SIX) })
    world.source.add('lib', { project: PROJECT('lib'), plan: LIB })
    const pass = value(await planningPass(world.deps))
    const order = pass.filed.filter((f) => f.project === 'app').map((f) => f.row)
    expect(order).toEqual(['cross', 'dated', 'owner-gated', 'pending', 'after-row', 'needs-days'])
    expect(pass.errors).toEqual([])
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    // under merge a filed row is open from the pass after its file lands
    expect((await states()).find((s) => s.project.name === 'app')?.plan?.rows.map((r) => [r.key, r.state])).toEqual([
      ['after-row', 'open'],
      ['cross', 'open'],
      ['dated', 'open'],
      ['needs-days', 'open'],
      ['owner-gated', 'open'],
      ['pending', 'open'],
    ])
    expect(await rowSheets('app')).toEqual({
      cross: { title: 'Cross', repo: 'lib', edges: [], gates: [] },
      dated: { title: 'Dated', repo: 'its own', edges: [], gates: ['date 2026-11-10'] },
      'owner-gated': { title: 'Owner', repo: 'its own', edges: [], gates: ['owner Ship the beta? (yes)'] },
      pending: { title: 'Pending', repo: 'its own', edges: [], gates: [] },
      'after-row': { title: 'After', repo: 'its own', edges: ['after cross'], gates: [] },
      'needs-days': { title: 'Needs', repo: 'its own', edges: ['needs after-row 3d'], gates: [] },
    })
    const [source] = await world.db.sql`SELECT DISTINCT source FROM factory.edge_events WHERE source LIKE 'file:%'`
    expect(source?.source).toBe('file:c1')

    // the row lib has not filed holds its Issue, named, and the chain draws the wait to the row
    const pending = await filedIssue('app', 'pending')
    const [pendingEdge] = await world.db
      .sql`SELECT target, kind, op, reason FROM factory.edge_events WHERE issue_id = ${pending}`
    expect(pendingEdge).toMatchObject({
      target: 'lib:later',
      kind: 'after',
      op: 'added',
      reason: 'row lib:later has no Issue yet',
    })
    for (const key of ['cross', 'after-row', 'needs-days', 'dated', 'owner-gated', 'pending'])
      await world.send(await filedIssue('app', key), 'settled', 'settled', {})
    const chain = await readChain(world.db.sql, world.clock.now())
    const after = await filedIssue('app', 'after-row')
    expect(chain.blocking[after]).toEqual([await filedIssue('app', 'cross')])
    expect(chain.blocking[await filedIssue('app', 'needs-days')]).toEqual([after])
    expect(chain.blocking[pending]).toEqual(['row:lib:later'])
    const ownerGated = await filedIssue('app', 'owner-gated')
    const gated = chain.nodes.find((n) => n.id === ownerGated)
    expect(gated?.gates).toEqual([{ kind: 'owner', ref: 'Ship the beta?', passed: false }])
    const needs = needsModel(await readNeeds(world.db.sql, world.clock.now()), { redact: false })
    expect(needs.items.find((item) => item.issue === ownerGated)?.gate).toEqual({
      question: 'Ship the beta?',
      default: 'yes',
      answers: [
        {
          answer: 'yes',
          does: 'the beta ships',
          command: expect.stringMatching(/^factory gate answer gate_\d+ --answer 'yes'$/),
        },
        {
          answer: 'no',
          does: 'it waits',
          command: expect.stringMatching(/^factory gate answer gate_\d+ --answer 'no'$/),
        },
      ],
    })
    const queue = value(await queueView(world.deps)).queue
    expect(queue.find((q) => q.issue === pending)?.reason).toMatchObject({
      kind: 'chain',
      message: 'waits for lib:later to be filed (row lib:later has no Issue yet)',
    })

    // lib's row files: the pending edge becomes an edge to its Issue, and the Issue waits for it like any other
    await ship(await filedIssue('lib', 'first'))
    value(await planningPass(world.deps))
    const later = await filedIssue('lib', 'later')
    const edges = await world.db.sql`SELECT after_issue, kind FROM factory.planning_edges WHERE issue_id = ${pending}`
    expect(edges).toEqual([{ after_issue: later, kind: 'after' }])
    const [resolved] = await world.db.sql`
      SELECT reason FROM factory.edge_events WHERE issue_id = ${pending} AND target = 'lib:later' AND op = 'removed'`
    expect(resolved?.reason).toBe(`lib:later filed as ${later}`)
    expect(value(await queueView(world.deps)).queue.find((q) => q.issue === pending)?.reason?.message).toBe(
      `waits for Issue ${issueNumber(later)} to close`,
    )
    // the history still replays to the table
    value(await world.deps.uow.run(async ({ planning }) => ok(await planning.edgeEvents())))
  })

  test('the same rows under ready in a twin repo reach the same Issues, each filed as it became filable', async () => {
    world.source.add('app', { project: PROJECT('app', '{"plan":{"filing":"merge"}}'), folder: folder('c1', SIX) })
    world.source.add('twin', { project: PROJECT('twin'), folder: folder('c1', SIX) })
    world.source.add('lib', { project: PROJECT('lib'), plan: LIB })
    const batches: string[][] = []
    const twinFiled = async () => {
      const filed = value(await planningPass(world.deps))
        .filed.filter((f) => f.project === 'twin')
        .map((f) => f.row)
      batches.push(filed)
    }
    await twinFiled()
    await ship(await filedIssue('twin', 'cross'))
    await twinFiled()
    await ship(await filedIssue('twin', 'after-row'))
    await twinFiled()
    world.clock.set(new Date('2026-11-10T12:00:01Z'))
    await twinFiled()
    await ship(await filedIssue('lib', 'first'))
    await twinFiled()
    await ship(await filedIssue('lib', 'later'))
    await twinFiled()
    expect(batches).toEqual([['cross', 'owner-gated'], ['after-row'], [], ['dated', 'needs-days'], [], ['pending']])
    expect(await rowSheets('twin')).toEqual(await rowSheets('app'))
  })

  test('a cycle files none of its rows and names them; a row behind it files, held by the row', async () => {
    world.source.add('app', {
      project: PROJECT('app', '{"plan":{"filing":"merge"}}'),
      folder: folder('c1', {
        'docs/plan/loop/plan.md': '---\nproduct: app\ntitle: loop\n---\n',
        'docs/plan/loop/a.yaml': rowFile('A', 'after: [b]'),
        'docs/plan/loop/b.yaml': rowFile('B', 'needs: [a]'),
        'docs/plan/loop/c.yaml': rowFile('C', 'after: [a]'),
        'docs/plan/loop/d.yaml': rowFile('D', 'after: [ghost]'),
      }),
    })
    const pass = value(await planningPass(world.deps))
    expect(pass.filed.map((f) => f.row)).toEqual(['c', 'd'])
    expect(pass.errors).toEqual(['app: cycle: app:a -> app:b -> app:a'])
    const rows = (await states())[0]?.plan?.rows
    expect(rows?.filter((r) => r.state === 'waiting').map((r) => [r.key, r.reason])).toEqual([
      ['a', 'cycle: app:a -> app:b -> app:a'],
      ['b', 'cycle: app:a -> app:b -> app:a'],
    ])
    // an unknown reference files the row with an edge that holds it, and says so (fail closed)
    const d = await filedIssue('app', 'd')
    await world.send(d, 'settled', 'settled', {})
    await world.send(await filedIssue('app', 'c'), 'settled', 'settled', {})
    const queue = value(await queueView(world.deps)).queue
    expect(queue.find((q) => q.issue === d)?.reason?.message).toBe(
      'waits for app:ghost to be filed (no plan names row app:ghost)',
    )
    expect(queue.find((q) => q.issue === issueId(1))?.reason?.message).toBe(
      'waits for app:a to be filed (row app:a has no Issue yet)',
    )
  })

  test('flipping the setting twice files no row twice; ready files the rest by the old path', async () => {
    const rows = {
      'docs/plan/flip/plan.md': '---\nproduct: app\ntitle: flip\n---\n',
      'docs/plan/flip/x.yaml': rowFile('X'),
      'docs/plan/flip/y.yaml': rowFile('Y', 'after: [x]'),
      'docs/plan/flip/z.yaml': rowFile('Z', 'after: [y]'),
    }
    world.source.add('app', { project: PROJECT('app'), folder: folder('c1', rows) })
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['x'])
    world.source.set('app', { project: PROJECT('app', '{"plan":{"filing":"merge"}}') })
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['y', 'z'])
    world.source.set('app', { project: PROJECT('app') })
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    world.source.set('app', { project: PROJECT('app', '{"plan":{"filing":"merge"}}') })
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    expect(await issues()).toEqual(['issue_1:settling', 'issue_2:settling', 'issue_3:settling'])
    const filed = await world.db.sql`SELECT row_key FROM factory.planning_filed_rows ORDER BY row_key`
    expect(filed.map((f: { row_key: string }) => f.row_key)).toEqual(['x', 'y', 'z'])
  })
})

describe('one derivation for the whole pass', () => {
  /** The world's deps with each derivation (`planIssues`) and each history read counted; the hooks run before the call goes on. */
  const watched = (
    hooks: { onDerive?: (n: number) => Promise<void>; onLock?: (derived: number) => Promise<void> } = {},
  ) => {
    const count = { derived: 0, histories: 0 }
    const uow: typeof world.deps.uow = {
      ...world.deps.uow,
      run: (work) =>
        world.deps.uow.run((stores) =>
          work({
            ...stores,
            work: {
              ...stores.work,
              history: (id) => {
                count.histories++
                return stores.work.history(id)
              },
            },
            reads: {
              ...stores.reads,
              planIssues: async (adopted) => {
                count.derived++
                await hooks.onDerive?.(count.derived)
                return stores.reads.planIssues(adopted)
              },
            },
            capacity: {
              ...stores.capacity,
              lock: async () => {
                await hooks.onLock?.(count.derived)
                return stores.capacity.lock()
              },
            },
          }),
        ),
    }
    return { count, deps: { ...world.deps, uow } }
  }
  const notesOf = async (id: IssueId) => {
    const found: { text: string }[] = await world.db.sql`
      SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${id} AND kind = 'noted' ORDER BY version`
    return found.map((e) => e.text)
  }
  const MERGE = PROJECT('app', '{"plan":{"filing":"merge"}}')
  const WAITS = folder('c1', {
    'docs/plan/build/plan.md': '---\nproduct: app\ntitle: build\n---\n',
    'docs/plan/build/one.yaml': rowFile('One'),
    'docs/plan/build/two.yaml': rowFile('Two'),
    'docs/plan/build/pending.yaml': rowFile('Pending', 'after: [lib:later]'),
  })
  const later = (sha: string, extra: object) => plan(sha, [row('later', extra)])
  const edgesOf = async (issue: IssueId) => {
    const found: { after_issue: string }[] = await world.db
      .sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${issue}`
    return found.map((e) => e.after_issue)
  }

  test('a pass with nothing due, a live pending edge and three open filed rows derives once and reads no history', async () => {
    world.source.add('app', { project: MERGE, folder: WAITS })
    world.source.add('lib', { project: PROJECT('lib'), plan: later('l1', { not_before: '2027-01-01' }) })
    expect(value(await planningPass(world.deps)).filed).toHaveLength(3)
    const { count, deps } = watched()
    expect(value(await planningPass(deps))).toMatchObject({ filed: [], errors: [] })
    expect(count).toEqual({ derived: 1, histories: 0 })
    const live = value(await world.deps.uow.run(async ({ planning }) => ok(await planning.pendingEdges())))
    expect(live.map((e) => e.target)).toEqual(['lib:later'])
  })

  test('facts a sync changes while a due row waits for the lock are told as they are then, never the old ones', async () => {
    const told = (sha: string, why: string, ...more: object[]) => plan(sha, [row('open', { facts: { why } }), ...more])
    world.source.add('app', { project: PROJECT('app'), plan: told('p1', 'one') })
    value(await planningPass(world.deps))
    world.source.set('app', { plan: told('p2', 'two', row('due')) })
    let synced = false
    const { deps } = watched({
      onLock: async (derived) => {
        if (derived === 0 || synced) return
        synced = true
        world.source.set('app', { plan: told('p3', 'three', row('due')) })
        value(await syncProjects(world.deps, { fetch: false }))
      },
    })
    expect(value(await planningPass(deps))).toMatchObject({ filed: [{ row: 'due' }], errors: [] })
    expect(synced).toBe(true)
    expect(await notesOf(await filedIssue('app', 'open'))).toEqual([
      'Plan row open.\nwhy: one',
      'Plan row open changed.\nwhy: three',
    ])
  })

  test('a second derivation that fails is an error; the steps that need no views still run', async () => {
    const told = (sha: string, why: string, ...more: object[]) => plan(sha, [row('open', { facts: { why } }), ...more])
    world.source.add('app', { project: PROJECT('app'), plan: told('p1', 'one') })
    value(await planningPass(world.deps))
    const blocker = await world.queued({ repo: 'app' })
    const dependent = await world.queued({ repo: 'app' })
    value(await addAfter(world.deps, { issue: dependent, after: [blocker], actor: 'owner' }))
    await world.send(blocker, 'cancelled', 'cancelled', { reason: 'not needed' }, 'owner')
    world.source.set('app', { plan: told('p2', 'two', row('due')) })
    // 1: the due rows, 2: inside `fileRow`, 3: after the filing loop
    const { deps } = watched({
      onDerive: async (n) => {
        if (n !== 3) return
        await world.db.sql.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = 1`
          await tx`SELECT pg_sleep(1)`
        })
      },
    })
    const pass = value(await planningPass(deps))
    expect(pass.errors).toEqual(['plan rows: the database did not answer in time'])
    expect(pass).toMatchObject({ filed: [{ row: 'due' }], satisfied: 1 })
    const open = await filedIssue('app', 'open')
    expect(await notesOf(open)).toHaveLength(1)
    value(await planningPass(world.deps))
    expect(await notesOf(open)).toHaveLength(2)
  })

  test('a pending edge whose row names another Issue by the time of the lock stays pending for the next pass', async () => {
    const one = await world.queued({ repo: 'lib' })
    const two = await world.queued({ repo: 'lib' })
    world.source.add('app', { project: MERGE, folder: WAITS })
    world.source.add('lib', { project: PROJECT('lib'), plan: later('l1', { not_before: '2027-01-01' }) })
    value(await planningPass(world.deps))
    world.source.set('lib', { plan: later('l2', { issue: issueNumber(one) }) })
    let synced = false
    const { deps } = watched({
      onLock: async (derived) => {
        if (derived === 0 || synced) return
        synced = true
        world.source.set('lib', { plan: later('l3', { issue: issueNumber(two) }) })
        value(await syncProjects(world.deps, { fetch: false }))
      },
    })
    expect(value(await planningPass(deps)).errors).toEqual([])
    expect(synced).toBe(true)
    const pending = await filedIssue('app', 'pending')
    expect(await edgesOf(pending)).toEqual([])
    value(await planningPass(world.deps))
    expect(await edgesOf(pending)).toEqual([two])
  })
})

describe('a later plan', () => {
  const planMd = (...lines: string[]) => ['---', 'product: app', 'title: ui', ...lines, '---', ''].join('\n')
  const files = (commit: string, ...later: string[]) => ({
    folder: folder(commit, {
      'docs/plan/ui/plan.md': planMd('name: New UI', ...later),
      'docs/plan/ui/page.yaml': rowFile('Page'),
      'docs/plan/live/plan.md': planMd(),
      'docs/plan/live/after-page.yaml': rowFile('After page', 'after: [page]'),
    }),
  })
  const MERGE = PROJECT('app', '{"plan":{"filing":"merge"}}')
  const rowOf = async (key: string) => (await states())[0]?.plan?.rows.find((r) => r.key === key)
  const statusEvents = async () => {
    const found: { kind: string; actor: string; reason: string }[] = await world.db
      .sql`SELECT kind, actor, reason FROM factory.plan_events WHERE plan_id = 'app/ui' ORDER BY id`
    return found.map((e) => `${e.kind} ${e.actor}: ${e.reason}`)
  }

  test('files no row and says why; a wait for its row says to promote it; the block gone, the row files', async () => {
    world.source.add('app', { project: MERGE, ...files('c1', 'later: { when: the gate passes }') })
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['after-page'])
    expect(value(await planningPass(world.deps)).filed).toEqual([])
    expect(await rowOf('page')).toMatchObject({
      state: 'waiting',
      issue: null,
      reason: 'plan app/ui is later: its rows are not filed',
    })
    const waiting = await filedIssue('app', 'after-page')
    await world.send(waiting, 'settled', 'settled', {})
    const reasonOf = async () =>
      value(await queueView(world.deps)).queue.find((entry) => entry.issue === waiting)?.reason?.message
    expect(await reasonOf()).toBe(
      'waits for app:page to be filed (row app:page has no Issue yet) (New UI is later: promote it)',
    )
    // the sentence names the plan, the cause refers to it by its id
    expect(value(await queueView(world.deps)).queue.find((entry) => entry.issue === waiting)?.reason).toMatchObject({
      later: 'app/ui',
    })

    world.source.set('app', files('c2'))
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['page'])
    expect(await reasonOf()).toBe(`waits for Issue ${issueNumber(await filedIssue('app', 'page'))} to close`)
  })

  test('a wait for a work repo’s later plan names the plan by its id, never by its words', async () => {
    world.source.add('app', {
      project: PROJECT('app', '{"plan":{"filing":"merge"},"work":true}'),
      ...files('c1', 'later: {}'),
    })
    value(await planningPass(world.deps))
    const waiting = await filedIssue('app', 'after-page')
    await world.send(waiting, 'settled', 'settled', {})
    const reason = value(await queueView(world.deps)).queue.find((entry) => entry.issue === waiting)?.reason
    expect(reason?.message).toContain('(app/ui is later: promote it)')
  })

  test('a pause from before the block ends once, as the factory, so the promoted plan runs', async () => {
    world.source.add('app', { project: PROJECT('app') })
    value(await syncProjects(world.deps, { fetch: false }))
    await world.db.sql`
      INSERT INTO factory.plan_events (plan_id, kind, actor, reason, at)
      VALUES ('app/ui', 'paused', 'owner', 'not now', ${world.clock.now()})`
    world.source.set('app', files('c1abcdef99', 'later: {}'))
    value(await planningPass(world.deps))
    value(await planningPass(world.deps))
    const once = ['paused owner: not now', 'resumed factory: moved to later in plan.md at c1abcde']
    expect(await statusEvents()).toEqual(once)
    world.source.set('app', files('c2'))
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['page'])
    expect(await statusEvents()).toEqual(once)
  })

  test('a plan its `after` plans released keeps the pause the owner sets on it', async () => {
    world.source.add('app', { project: PROJECT('app'), ...files('c1', 'later: { after: [app/built] }') })
    const built = { 'docs/plan/built/plan.md': planMd() }
    const { folder: ui } = files('c1', 'later: { after: [app/built] }')
    world.source.set('app', { folder: { commit: 'c1', files: [...ui.files, ...folder('c1', built).files] } })
    expect(value(await planningPass(world.deps)).filed.map((f) => f.row)).toEqual(['page'])
    await world.db.sql`
      INSERT INTO factory.plan_events (plan_id, kind, actor, reason, at)
      VALUES ('app/ui', 'paused', 'owner', 'not now', ${world.clock.now()})`
    value(await planningPass(world.deps))
    expect(await statusEvents()).toEqual(['paused owner: not now'])
  })
})

describe('a row file changed after its Issue was filed', () => {
  const MERGE = PROJECT('app', '{"plan":{"filing":"merge"}}')
  const planMd = { 'docs/plan/edit/plan.md': '---\nproduct: app\ntitle: edit\n---\n' }
  const at = (key: string) => `docs/plan/edit/${key}.yaml`
  const sources = (commit: string, rows: Record<string, string>) => ({
    folder: folder(commit, {
      ...planMd,
      ...Object.fromEntries(Object.entries(rows).map(([key, text]) => [at(key), text])),
    }),
  })
  const land = async (commit: string, rows: Record<string, string>) => {
    world.source.set('app', sources(commit, rows))
    return value(await planningPass(world.deps))
  }
  const start = async (rows: Record<string, string>) => {
    world.source.add('app', { project: MERGE, ...sources('c1', rows) })
    value(await planningPass(world.deps))
  }
  const lead = async (issue: IssueId) => {
    await world.send(issue, 'settled', 'settled', {})
    await world.send(issue, 'admitted', 'admitted', {})
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
  }
  const events = async (issue: IssueId, ...kinds: string[]) => {
    const found: { kind: string; actor: string; payload: Record<string, unknown> }[] = await world.db.sql`
      SELECT kind, actor, payload FROM factory.issue_events
      WHERE issue_id = ${issue} AND result = 'applied' AND kind IN ${world.db.sql(kinds)} ORDER BY version`
    return found
  }
  const edgesOf = async (issue: IssueId) => {
    const found: { after_issue: string; kind: string }[] = await world.db
      .sql`SELECT after_issue, kind FROM factory.planning_edges WHERE issue_id = ${issue} ORDER BY after_issue, kind`
    return found.map((e) => `${e.kind} ${e.after_issue}`)
  }

  test('before the lead starts it amends the title, the changed facts and the seat; the key is not read as reused', async () => {
    await start({ a: rowFile('A') })
    const a = await filedIssue('app', 'a')
    const pass = await land('c2', {
      a: 'title: A again\nfacts: { why: another, decided: yes }\nseat: { role: deep, why: hard }\n',
    })
    expect(pass.errors).toEqual([])
    const [amended, ...more] = await events(a, 'amended')
    expect(more).toEqual([])
    expect(amended?.actor).toBe('plan:c2')
    expect(amended?.payload.changed).toEqual([
      { name: 'why', value: 'another' },
      { name: 'decided', value: 'yes' },
    ])
    expect((await events(a, 'seated')).map((e) => [e.actor, e.payload.tier])).toEqual([['plan:c2', 'opus']])
    const [issue] = await world.db.sql`SELECT title, state FROM factory.issues WHERE id = ${a}`
    expect(issue?.title).toBe('A again')
    // the amend holds the new facts, so no note of changed facts follows
    expect((await events(a, 'noted')).length).toBe(1)
    await world.send(a, 'cancelled', 'cancelled', { reason: 'stop' }, 'owner')
    expect((await states())[0]?.plan?.rows[0]).toMatchObject({ key: 'a', state: 'done', issue: a })
  })

  test('a row name with no words is no name, filed or changed', async () => {
    await start({ a: rowFile('A', "name: 'fix(api):'") })
    const a = await filedIssue('app', 'a')
    expect((await land('c2', { a: rowFile('A', "name: 'chore:'") })).errors).toEqual([])
    expect((await events(a, 'named')).length).toBe(0)
  })

  test('a row gives its Issue a name, and a changed name reaches even a started Issue', async () => {
    await start({ a: rowFile('A', 'name: Mail saves') })
    const a = await filedIssue('app', 'a')
    const name = async () => (await world.db.sql`SELECT name FROM factory.issues WHERE id = ${a}`)[0]?.name
    expect(await name()).toBe('Mail saves')
    await lead(a)
    expect((await land('c2', { a: rowFile('A', 'name: Mail saves twice') })).errors).toEqual([])
    expect(await name()).toBe('Mail saves twice')
    expect((await events(a, 'named')).map((e) => e.actor)).toEqual(['plan:c2'])
  })

  test('an owner gate whose date has passed when its row is filed stays open for a day', async () => {
    await start({ a: rowFile('A', "gates: [{ owner: 'Ship the beta?', default: 'no', by: '2020-01-01' }]") })
    const [gate] = await world.db.sql`
      SELECT due, answered_at FROM factory.planning_gates WHERE issue_id = ${await filedIssue('app', 'a')}`
    expect(gate).toEqual({ due: new Date(world.clock.now().getTime() + 86_400_000), answered_at: null })
  })

  test('an owner gate restated with answers takes them and keeps the answer it was given', async () => {
    await start({ a: rowFile('A', "gates: [{ owner: 'Ship the beta?' }]") })
    const a = await filedIssue('app', 'a')
    await world.db.sql`
      UPDATE factory.planning_gates SET outcome = 'no', answered_by = 'owner', answered_at = now(), passed_at = now()
      WHERE issue_id = ${a}`
    const pass = await land('c2', {
      a: rowFile(
        'A',
        "gates: [{ owner: 'Ship the beta?', answers: [{ answer: 'no', does: it waits }], default: 'no' }]",
      ),
    })
    expect(pass.errors).toEqual([])
    const gates = await world.db
      .sql`SELECT outcome, default_answer, answers FROM factory.planning_gates WHERE issue_id = ${a}`
    expect([...gates]).toEqual([{ outcome: 'no', default_answer: 'no', answers: [{ answer: 'no', does: 'it waits' }] }])
  })

  test('a gate a row gains reaches its unstarted Issue once; a gate it loses is named and not carried; a started lead keeps its filed gate', async () => {
    await start({ a: rowFile('A'), b: rowFile('B') })
    const a = await filedIssue('app', 'a')
    const b = await filedIssue('app', 'b')
    const checkpointOf = async (issue: IssueId) =>
      (await world.db.sql`SELECT checkpoint FROM factory.issues WHERE id = ${issue}`)[0]?.checkpoint
    const gained = await land('c2', { a: rowFile('A', 'checkpoint: gate'), b: rowFile('B') })
    expect(gained.errors).toEqual([])
    expect(await checkpointOf(a)).toBe('gate')
    expect((await events(a, 'amended')).map((e) => e.payload.checkpoint)).toEqual(['gate'])
    expect(value(await planningPass(world.deps)).errors).toEqual([])
    expect((await events(a, 'amended')).length).toBe(1)
    const lowered = await land('c3', { a: rowFile('A'), b: rowFile('B') })
    expect(lowered.errors).toEqual([
      `app:a: the gate was taken off in c3, not carried over: ${a} keeps the gate it was filed with`,
    ])
    expect(await checkpointOf(a)).toBe('gate')
    expect((await events(a, 'amended')).length).toBe(1)
    await lead(b)
    const started = await land('c4', { a: rowFile('A'), b: rowFile('B', 'checkpoint: gate') })
    expect(started.errors).toEqual([`app:b: its lead has started, so the changed checkpoint of ${b} are ignored`])
    expect(await checkpointOf(b)).toBeNull()
    expect(await events(b, 'amended')).toEqual([])
  })

  test('a changed seat that names no role warns and leaves the rest of the sync alone', async () => {
    await start({ a: rowFile('A') })
    const a = await filedIssue('app', 'a')
    const pass = await land('c2', { a: rowFile('A2', 'seat: { role: nobody }') })
    expect(pass.errors).toEqual(['app:a: the seat is not changed: no role "nobody"'])
    expect((await events(a, 'amended')).length).toBe(1)
  })

  test('after the lead started it notes the changed facts, and a changed wait is ignored with a warning', async () => {
    await start({ a: rowFile('A'), b: rowFile('B') })
    const b = await filedIssue('app', 'b')
    await lead(b)
    const pass = await land('c2', { a: rowFile('A'), b: 'title: B\nfacts: { why: newer }\nafter: [a]\n' })
    expect(pass.errors).toEqual([`app:b: its lead has started, so the changed waits of ${b} are ignored`])
    expect(await events(b, 'amended')).toEqual([])
    expect((await events(b, 'noted')).at(-1)?.payload.text).toBe('Plan row b changed.\nwhy: newer')
    expect(await edgesOf(b)).toEqual([])
    expect(value(await planningPass(world.deps)).errors).toEqual([])
  })

  test('a changed after line adds and removes its edge; a relaxed edge survives a commit that edits only the facts', async () => {
    await start({ a: rowFile('A'), b: rowFile('B'), c: rowFile('C', 'needs: [a]') })
    const [a, b, c] = await Promise.all(['a', 'b', 'c'].map((key) => filedIssue('app', key)))
    if (!a || !b || !c) throw new Error('not filed')
    value(
      await world.deps.uow.run(async ({ planning }) =>
        ok(await planning.relaxEdge({ issue: c, after: a, at: world.clock.now(), actor: 'team:queue-manager' })),
      ),
    )
    await land('c2', { a: rowFile('A'), b: rowFile('B'), c: 'title: C\nfacts: { why: more }\nneeds: [a]\n' })
    expect(await edgesOf(c)).toEqual([`after ${a}`])
    await land('c3', {
      a: rowFile('A'),
      b: rowFile('B'),
      c: 'title: C\nfacts: { why: more }\nneeds: [a]\nafter: [b]\n',
    })
    expect(await edgesOf(c)).toEqual([`after ${a}`, `after ${b}`])
    // the needs line goes: so does what the verb made of it
    await land('c4', { a: rowFile('A'), b: rowFile('B'), c: 'title: C\nfacts: { why: more }\nafter: [b]\n' })
    expect(await edgesOf(c)).toEqual([`after ${b}`])
    const [last] = await world.db.sql`
      SELECT source, actor, op FROM factory.edge_events WHERE issue_id = ${c} ORDER BY id DESC LIMIT 1`
    expect(last).toEqual({ source: 'file:c4', actor: 'plan:c4', op: 'removed' })
    value(await world.deps.uow.run(async ({ planning }) => ok(await planning.edgeEvents())))
  })

  test('a deleted file cancels an unstarted Issue and notes a started one', async () => {
    await start({ a: rowFile('A'), b: rowFile('B') })
    const [a, b] = [await filedIssue('app', 'a'), await filedIssue('app', 'b')]
    await lead(b)
    const pass = await land('c2', {})
    expect(pass.errors).toEqual([])
    expect((await events(a, 'cancelled')).map((e) => [e.actor, e.payload.reason])).toEqual([
      ['factory', 'removed from plan'],
    ])
    expect(await events(b, 'cancelled')).toEqual([])
    expect((await events(b, 'noted')).at(-1)?.payload.text).toStartWith('Plan row b is removed from the plan')
    expect(value(await planningPass(world.deps)).filed).toEqual([])
  })

  test('a row moved to done/ is not deleted', async () => {
    await start({ a: rowFile('A') })
    const a = await filedIssue('app', 'a')
    await land('c2', { 'done/a': `title: A\nissue: ${issueNumber(a)}\noutcome: done\nfacts: { why: A }\n` })
    expect(await events(a, 'cancelled', 'amended')).toEqual([])
  })

  test('two rows that swap their wait in one commit swap the edge', async () => {
    await start({ a: rowFile('A'), b: rowFile('B', 'after: [a]') })
    const [a, b] = [await filedIssue('app', 'a'), await filedIssue('app', 'b')]
    const pass = await land('c2', { a: rowFile('A', 'after: [b]'), b: rowFile('B') })
    expect(pass.errors).toEqual([])
    expect([await edgesOf(a), await edgesOf(b)]).toEqual([[`after ${b}`], []])
  })

  test('a deletion seen while docs/plan.yaml does not parse is applied once it reads again', async () => {
    await start({ a: rowFile('A') })
    const a = await filedIssue('app', 'a')
    world.source.set('app', { plan: { state: 'unreadable', sha: 'p1', message: 'broken' }, ...sources('c2', {}) })
    value(await planningPass(world.deps))
    expect(await events(a, 'cancelled')).toEqual([])
    world.source.set('app', { plan: { state: 'absent' } })
    value(await planningPass(world.deps))
    expect((await events(a, 'cancelled')).length).toBe(1)
  })

  test('under ready, an unfiled row that waited for a split row waits for both replacements', async () => {
    world.source.add('app', {
      project: PROJECT('app'),
      ...sources('c1', { x: rowFile('X'), d: rowFile('D', 'after: [x]') }),
    })
    value(await planningPass(world.deps))
    world.source.set('app', {
      ...sources('c2', {
        x1: rowFile('X1', 'supersedes: [x]'),
        x2: rowFile('X2', 'supersedes: [x]'),
        d: rowFile('D', 'after: [x]'),
      }),
    })
    value(await planningPass(world.deps))
    const rows = (await states())[0]?.plan?.rows
    expect(rows?.find((r) => r.key === 'd')?.reason).toBe('after app:x1, app:x2')
  })

  test('a split leaves the dependents of the old row waiting for both new rows', async () => {
    await start({ x: rowFile('X'), d: rowFile('D', 'needs: [x]') })
    const [x, d] = [await filedIssue('app', 'x'), await filedIssue('app', 'd')]
    const pass = await land('c2', {
      x1: rowFile('X1', 'supersedes: [x]'),
      x2: rowFile('X2', 'supersedes: [x]'),
      d: rowFile('D', 'needs: [x]'),
    })
    expect(pass.errors).toEqual([])
    const [x1, x2] = [await filedIssue('app', 'x1'), await filedIssue('app', 'x2')]
    expect(await edgesOf(d)).toEqual([`needs ${x1}`, `needs ${x2}`])
    expect((await events(x, 'cancelled')).length).toBe(1)
    await world.send(d, 'settled', 'settled', {})
    const chain = await readChain(world.db.sql, world.clock.now())
    expect(chain.blocking[d]?.toSorted()).toEqual([x1, x2].toSorted())
  })
})
