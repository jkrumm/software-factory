import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  HOST_WAIT_WORDS,
  PLAN_CONTEXT_BYTES,
  PLAN_CONTEXT_ROWS,
  PlanContext,
  ProjectPlanModel,
  type ChainNode,
  type PulseHold,
} from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import type { PlanningApi } from '../../src/api/planning.ts'
import { bytesOf, planContextOf, readPlanContext, type PlanContextFacts } from '../../src/read/plan-context.ts'
import { seatsOf } from '../../src/read/plan-context-record.ts'
import { rootsOf } from '../../src/read/holds.ts'
import type { Project } from '../../src/read/project-page.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/**
 * `GET /v1/planning/context`'s packet: a repo with a drained hold, a waiting row and three open Issues gets each in it, a
 * hold nobody set says so, and a 200-row repo stays inside its entries and bytes. The facts are seeded in a real Postgres.
 */
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)

const stored: Project['stored'] = {
  work: false,
  leads: 3,
  lanes: { apple: { leads: 1 } },
  slots: { run: '45m' },
  checks: { fast: 'make check-fast', full: 'make check', ci: true },
  ship: [{ via: 'pr' }],
  ciWorkflow: 'ci.yml',
  doctor: null,
  signals: { github: {} },
  deploy: { mode: 'make', hold: '30m', targets: [{ name: 'prod', verify: 'make verify' }], probes: [] },
  hygiene: { check: true, skip: [], probes: [] },
}
const projectOf = (name: string): Project => ({
  name,
  repo: `/src/${name}`,
  source: 'file',
  stored,
  raw: { ...stored, budgets: { fast: '4m' } },
  error: null,
  branch: 'master',
  syncedAt: ago(1),
  work: false,
})

const rowOf = (
  key: string,
  state: 'filable' | 'waiting' | 'open',
  extra: Partial<ProjectPlanModel['rows'][number]> = {},
) => ({
  key,
  title: `Row ${key}`,
  short: `Row ${key}`,
  kind: 'feature',
  state,
  issue: null,
  reason: state === 'waiting' ? 'waits for an Issue' : null,
  outcome: null,
  closed: null,
  target: 'app',
  after: [],
  what: `the part ${key} owns`,
  plan: null,
  path: 'docs/plan.yaml',
  error: null,
  ...extra,
})
const planOf = (name: string, rows: ProjectPlanModel['rows']): ProjectPlanModel =>
  ProjectPlanModel.parse({ project: name, sha: 'abc', error: null, warnings: [], pruned: 0, chunks: {}, rows })

describe('over the database', () => {
  let db: TestCluster
  beforeAll(async () => {
    db = await startMigratedCluster()
  })
  beforeEach(() => resetMigrated(db.sql))
  afterAll(() => db.stop())

  let keys = 0
  async function issue(id: string, repo: string, state: string, at: Date, title = id) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${repo}, ${state}, 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_${++keys}`}, ${id}, ${`k_${keys}`}, 'filed', ${JSON.stringify({ repo, title, kind: 'feature', origin: 'you' })}::text::jsonb,
        'factory', ${at}, 'applied', 1, NULL, ${state})`
  }

  /** The repo of the issue: a drain by `setBy` on `app`, a held Issue with an Issue and two rows behind it, a date row and a due row. */
  async function seed(setBy: 'owner' | null) {
    const { sql } = db
    const plan = {
      version: 1,
      rows: [
        { key: 'held', title: 'Held row' },
        { key: 'next', title: 'Next row', after: ['held'] },
        { key: 'later', title: 'Later row', after: ['next'] },
        { key: 'dated', title: 'Dated row', not_before: '2027-01-01' },
        { key: 'due', title: 'Due row' },
      ],
    }
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
      VALUES ('app', '/src/app', 'file', ${JSON.stringify({ ...stored, budgets: { fast: '4m' } })}::text::jsonb, ${JSON.stringify(plan)}::text::jsonb, 'master', ${ago(1)})`
    await issue('issue_1', 'app', 'queued', ago(30), 'Held by the drain')
    await issue('issue_2', 'app', 'queued', ago(20), 'Runs after the held one')
    await issue('issue_3', 'app', 'working', ago(2), 'In work')
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'held', 'issue_1', ${ago(30)})`
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at) VALUES ('issue_2', 'issue_1', ${ago(20)})`
    await sql`INSERT INTO factory.capacity_queue_states (project, state, prio, set_at, set_by, reason)
      VALUES ('app', 'drain', 0, ${ago(24 * 14)}, ${setBy}, ${setBy === null ? null : 'migration'})`
    // CI: run 1 green; run 2 red on its first attempt and green on its second (two runs, one failure); another repo's run is not counted
    const run = (
      repo: string,
      id: number,
      attempt: number,
      conclusion: string,
      file = 'ci.yml',
      event = 'pull_request',
    ) =>
      sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at, finished_at, conclusion, workflow_file)
        VALUES (${repo}, ${id}, 'CI', ${event}, 'b', ${`sha${id}`}, ${attempt}, ${ago(30)}, ${ago(30)}, ${ago(29)}, ${conclusion}, ${file})`
    await run('app', 1, 1, 'success')
    await run('app', 2, 1, 'failure')
    await run('app', 2, 2, 'success')
    await run('other', 9, 1, 'success')
    // another workflow's run and a push run are not the merge price's CI
    await run('app', 3, 1, 'failure', 'lint.yml')
    await run('app', 4, 1, 'failure', 'ci.yml', 'push')
    const window = (exitCode: number) =>
      sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
        VALUES ('app', ${ago(30)}, ${ago(29.9)}, ${ago(29.8)}, ${exitCode})`
    await window(0)
    await window(1)
    return planOf('app', [
      rowOf('held', 'open', { issue: 'issue_1' }),
      rowOf('next', 'waiting', { after: ['held'], reason: 'waits for issue_1' }),
      rowOf('later', 'waiting', { after: ['next'], reason: 'waits for next' }),
      rowOf('dated', 'waiting', { reason: 'not before 2027-01-01' }),
      rowOf('due', 'filable'),
    ])
  }

  const queue = new Map([
    ['issue_1', { kind: 'drain' as const, message: 'draining', opensAt: null }],
    ['issue_2', { kind: 'chain' as const, message: 'waits for an Issue', opensAt: null }],
  ])
  const read = async (plan: ProjectPlanModel, name = 'app') =>
    readPlanContext(db.sql, { now: NOW, name, queue, plan: () => plan })

  /** `rb` (open) and `brain`, whose plan holds a row that files into `rb` and one that files into `app`; `brain` is a work project when asked. */
  async function seedForeign(brainWork: boolean): Promise<(project: Project) => ProjectPlanModel> {
    const insert = (name: string, work: boolean, rows: unknown[]) =>
      db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
        VALUES (${name}, ${`/src/${name}`}, 'file', ${JSON.stringify({ ...stored, work, budgets: { fast: '4m' } })}::text::jsonb,
          ${JSON.stringify({ version: 1, rows })}::text::jsonb, 'master', ${ago(1)})`
    await insert('rb', false, [])
    await insert('brain', brainWork, [
      { key: 'pg-es2-pilot-rb', title: 'Pilot', repo: 'rb' },
      { key: 'elsewhere', title: 'Elsewhere', repo: 'app' },
    ])
    return (project) => {
      if (project.name === 'brain')
        return planOf('brain', [
          rowOf('pg-es2-pilot-rb', 'waiting', { target: 'rb', reason: 'waits for issue_9' }),
          rowOf('elsewhere', 'filable', { target: 'app' }),
        ])
      return planOf(project.name, project.name === 'rb' ? [rowOf('own', 'filable', { target: 'rb' })] : [])
    }
  }

  test("another project's row that files into this repo is in its packet, marked with its plan", async () => {
    const plan = await seedForeign(false)
    const context = PlanContext.parse(await readPlanContext(db.sql, { now: NOW, name: 'rb', plan }))
    expect(context.work.rows.waiting.items).toMatchObject([
      { plan: 'brain', key: 'pg-es2-pilot-rb', state: 'waiting', reason: 'waits for issue_9' },
    ])
    expect(context.work.rows.filable.items.map((row) => [row.plan, row.key])).toEqual([['rb', 'own']])
  })

  test('a later plan is one later item with its initiative, and its rows are no duplicate hint', async () => {
    await seedRepo('app', 'pr')
    await db.sql`INSERT INTO factory.plans (id, project, plan, title, name, later, blob, commit, synced_at)
      VALUES ('app/next', 'app', 'next', 'Next', 'Next steps', '{"window": {"from": "2027-07"}}'::jsonb, 'b', 'c', ${NOW})`
    await db.sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, plans, blob, commit, synced_at)
      VALUES ('app/aim', 'app', 'aim', 'Aim', 'It is done', ARRAY['app/next'], 'b', 'c', ${NOW})`
    const what = 'apps/server/src/read/a.ts apps/server/src/read/b.ts'
    const rows = [
      rowOf('now-a', 'filable', { what, target: 'app' }),
      rowOf('soon-a', 'waiting', { what, target: 'app', plan: 'next' }),
      rowOf('soon-b', 'waiting', { what, target: 'app', plan: 'next' }),
    ]
    const context = PlanContext.parse(
      await readPlanContext(db.sql, { now: NOW, name: 'app', plan: () => planOf('app', rows) }),
    )
    expect(context.work.overlaps.items).toEqual([])
    expect(context.work.rows.waiting.items.map((row) => row.key)).toEqual(['soon-a', 'soon-b'])
    expect(context.later.items).toMatchObject([
      { plan: 'app/next', name: 'Next steps', window: { from: '2027-07', to: null }, initiative: 'app/aim' },
    ])
    expect(context.initiatives.items).toMatchObject([{ id: 'app/aim', plans: ['app/next'] }])
  })

  test("a work project's rows stay out of the read token's packet", async () => {
    const plan = await seedForeign(true)
    const context = await readPlanContext(db.sql, { now: NOW, name: 'rb', plan, redact: true })
    expect(context?.work.rows.waiting.items).toEqual([])
  })

  async function seedRepo(name: string, ship: 'pr' | 'push') {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
      VALUES (${name}, ${`/src/${name}`}, 'file', ${JSON.stringify({ ...stored, ship: [{ via: ship }], budgets: { fast: '4m' } })}::text::jsonb, ${JSON.stringify({ version: 1, rows: [] })}::text::jsonb, 'master', ${ago(1)})`
  }
  async function ciRun(
    repo: string,
    id: number,
    at: Date,
    conclusion = 'success',
    file = 'ci.yml',
    event = 'pull_request',
  ) {
    await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, run_attempt, queued_at, started_at, finished_at, conclusion, workflow_file)
      VALUES (${repo}, ${id}, 'CI', ${event}, 'b', ${`sha${id}`}, 1, ${at}, ${at}, ${at}, ${conclusion}, ${file})`
  }
  async function mergeWindow(project: string, at: Date, exitCode: number) {
    await db.sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
      VALUES (${project}, ${at}, ${at}, ${at}, ${exitCode})`
  }
  async function closedAs(repo: string, id: string, outcome: string, at: Date) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, ${repo}, 'closed', ${outcome}, 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_${++keys}`}, ${id}, ${`k_${keys}`}, 'closed', '{}'::jsonb, 'factory', ${at}, 'applied', 1, 'working', 'closed')`
  }
  const mergePriceOf = async (name: string) =>
    PlanContext.parse(await readPlanContext(db.sql, { now: NOW, name, plan: () => planOf(name, []) })).mergePrice

  test('the merge price reads the last 3 days when they hold 10 merges, and the places count in force', async () => {
    await seedRepo('lone', 'pr')
    await db.sql`INSERT INTO factory.repo_places (project, places, checked_at, stepped_at, reason) VALUES ('lone', 2, ${ago(1)}, ${ago(1)}, 'test')`
    for (let i = 0; i < 10; i++) {
      await mergeWindow('lone', ago(6 + i), 0)
      await ciRun('lone', 100 + i, ago(6 + i))
    }
    // a merge and a run older than the 3 days, a lint run and a push run: none is in the price
    await mergeWindow('lone', ago(24 * 5), 0)
    await ciRun('lone', 200, ago(24 * 5))
    await ciRun('lone', 201, ago(6), 'success', 'lint.yml')
    await ciRun('lone', 202, ago(6), 'success', 'ci.yml', 'push')
    const mergePrice = await mergePriceOf('lone')
    expect(mergePrice.places).toBe(2)
    expect(mergePrice.ci).toEqual({ days: 3, runs: 10, failedRuns: 0, merges: 10, runsPerMerge: 1 })
    expect(mergePrice.window).toMatchObject({ days: 3, windows: 10, merges: 10 })
  })

  test('the merge price reads 14 days when the last 3 hold fewer than 10 merges', async () => {
    await seedRepo('lone', 'pr')
    for (const hours of [6, 30, 50]) {
      await mergeWindow('lone', ago(hours), 0)
      await ciRun('lone', 10 + hours, ago(hours))
    }
    await mergeWindow('lone', ago(24 * 5), 1)
    await ciRun('lone', 300, ago(24 * 5), 'failure')
    const mergePrice = await mergePriceOf('lone')
    expect(mergePrice.ci).toEqual({ days: 14, runs: 4, failedRuns: 1, merges: 3, runsPerMerge: 1.3 })
    expect(mergePrice.window).toMatchObject({ days: 14, windows: 4, merges: 3 })
  })

  test('ahead counts the queued and working Issues; landed per day counts the Issues closed done in the 3 days', async () => {
    await seedRepo('lone', 'pr')
    await issue('issue_701', 'lone', 'queued', ago(10))
    await issue('issue_702', 'lone', 'queued', ago(9))
    await issue('issue_703', 'lone', 'working', ago(8))
    await issue('issue_704', 'lone', 'working', ago(7))
    for (let i = 0; i < 6; i++) await closedAs('lone', `issue_${620 + i}`, 'done', ago(2 + i))
    await closedAs('lone', 'issue_640', 'done', ago(24 * 5))
    await closedAs('lone', 'issue_650', 'cancelled', ago(3))
    const mergePrice = await mergePriceOf('lone')
    expect(mergePrice).toMatchObject({ ahead: 4, landedPerDay: 2, daysAhead: 2 })
  })

  test("the merge price counts the repo's one CI workflow file when it is not ci.yml", async () => {
    await seedRepo('solo', 'pr')
    for (let i = 0; i < 2; i++) await ciRun('solo', 400 + i, ago(6 + i), 'success', 'build.yml')
    const mergePrice = await mergePriceOf('solo')
    expect(mergePrice.ci).toMatchObject({ runs: 2, failedRuns: 0, merges: 0, runsPerMerge: null })
  })

  test('a push repo with no places count and no landing reads null places, no landing rate and no days ahead', async () => {
    await seedRepo('pushy', 'push')
    await issue('issue_711', 'pushy', 'queued', ago(5))
    await issue('issue_712', 'pushy', 'queued', ago(4))
    const mergePrice = await mergePriceOf('pushy')
    expect(mergePrice).toMatchObject({ places: null, ahead: 2, landedPerDay: 0, daysAhead: null })
  })

  test('a drained hold, a waiting row and three open Issues are each in the packet', async () => {
    const context = PlanContext.parse(await read(await seed('owner')))
    expect(context.project).toMatchObject({ name: 'app', leads: 3, ship: ['pr'], deploy: { mode: 'make' } })
    expect(context.mergePrice).toMatchObject({
      shipVia: 'pr',
      fastCheck: 'check-fast',
      fastBudgetMs: 240_000,
      slotRunMinutes: 45,
      lanes: { apple: 1 },
      // two runs counted once each, the failed first attempt of one of them; one merge of the two windows
      ci: { days: 14, runs: 2, failedRuns: 1, merges: 1, runsPerMerge: 2 },
    })
    expect(context.work.issues).toMatchObject({ open: 3, byState: { queued: 2, working: 1 } })
    expect(context.work.issues.oldestWait).toMatchObject({ issue: 'issue_1' })
    expect(context.work.issues.list.items.map((i) => i.issue)).toEqual(['issue_1', 'issue_2', 'issue_3'])
    // the root of issue_2's wait and of the row two steps behind it is the drained Issue
    expect(context.work.issues.list.items[1]?.roots).toMatchObject([{ id: 'issue_1', kind: 'issue' }])
    const rows = Object.fromEntries(context.work.rows.waiting.items.map((row) => [row.key, row]))
    expect(rows.later?.roots).toMatchObject([{ id: 'issue_1', kind: 'issue' }])
    expect(rows.dated?.roots).toMatchObject([{ id: 'app:dated', kind: 'row', why: 'date' }])
    expect(context.work.rows.filable.items.map((row) => row.key)).toEqual(['due'])
    expect(context.work.rows.byState).toEqual({ open: 1, waiting: 3, filable: 1 })
    expect(context.holds.items).toHaveLength(1)
    expect(context.holds.items[0]).toMatchObject({
      kind: 'drain',
      subject: 'project app',
      setBy: 'owner',
      reason: 'migration',
      until: null,
      held: { total: 1, items: ['issue_1'] },
      // issue_2 and the rows next and later wait behind issue_1
      behind: { issues: 1, rows: 2, roots: [{ id: 'issue_1', issues: 1, rows: 2 }] },
    })
    expect(context.holds.items[0]?.endsBy).toContain('factory queue set run --project app')
  })

  let versions = 100
  const event = (issueId: string, kind: string, at: Date, payload: object, actor = 'factory') =>
    db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_${++keys}`}, ${issueId}, ${`k_${keys}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, ${actor}, ${at}, 'applied', ${++versions}, 'working', 'working')`

  test('the record: seats, a handover, a red step, a follow-up and the Decided and Idea lines of the repo', async () => {
    const plan = await seed('owner')
    await issue('issue_4', 'app', 'queued', ago(10), 'The owner adds this after the ship')
    await issue('issue_9', 'other', 'working', ago(10), 'Another repo')
    await event('issue_3', 'lead_started', ago(40), {
      attempt: 1,
      seat: { tier: 'haiku', effort: 'high', role: 'light', rule: 'small' },
    })
    await event('issue_3', 'moved_up', ago(39), { attempt: 1, why: 'out of depth' })
    await event('issue_3', 'stalled', ago(39), { attempt: 1, depth: true, detail: 'a choice is open. '.repeat(40) })
    await event('issue_9', 'lead_started', ago(40), { attempt: 1, seat: { tier: 'opus', effort: 'high' } })
    await event('issue_9', 'stalled', ago(39), { attempt: 1, depth: true, detail: 'another repo' })
    await event('issue_3', 'shipped', ago(15), {
      decided: ['One list. Revert: split it'],
      idea: ['A filter. Why: asked'],
    })
    await db.sql`INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      VALUES (${ago(5)}, 'app check', '/src/app', 1000, 0, 1), (${ago(4)}, 'app check', '/src/app', 1000, 0, 0)`

    const context = PlanContext.parse(await read(plan))
    expect(context.seats).toMatchObject({ days: 14, issues: 1, lightShare: 1, lightMovedUp: 1, lightMovedUpShare: 1 })
    expect(context.seats.seats.map((s) => [s.seat, s.issues])).toEqual([
      ['light', 1],
      ['lead', 0],
      ['opus', 0],
      ['other', 0],
    ])
    expect(context.handovers).toMatchObject({ total: 1, cut: 0, items: [{ issue: 'issue_3', seat: 'light' }] })
    expect(context.handovers.items[0]?.reason).toHaveLength(300)
    expect(context.redSteps).toEqual([{ step: 'app check', red: 1, flaky: 0 }])
    expect(context.fixFollow).toEqual({ days: 14, ships: 0, due72h: 0, followed72h: 0, share72h: null })
    expect(context.followUps).toMatchObject({
      ships: 1,
      list: { total: 1, items: [{ issue: 'issue_4', act: 'filed', followed: 'issue_3', hoursSinceShip: 5 }] },
    })
    expect(context.decided).toMatchObject({
      total: 1,
      items: [{ issue: 'issue_3', text: 'One list. Revert: split it' }],
    })
    expect(context.ideas).toMatchObject({ total: 1, items: [{ issue: 'issue_3', text: 'A filter. Why: asked' }] })
  })

  test('a repo with no record has empty lists, never absent ones', async () => {
    const context = PlanContext.parse(await read(await seed('owner')))
    const empty = { total: 0, cut: 0, items: [] }
    expect(context).toMatchObject({
      seats: { issues: 0, lightShare: null },
      handovers: empty,
      redSteps: [],
      followUps: { list: empty },
      decided: empty,
      ideas: empty,
    })
  })

  test('200 handovers and 400 Decided lines stay under the bytes, with the cut counted', async () => {
    const plan = await seed('owner')
    for (let i = 100; i < 300; i++) {
      const id = `issue_${i}`
      await issue(id, 'app', 'working', ago(48), `A long title ${'x'.repeat(200)}`)
      await event(id, 'stalled', ago(30), { attempt: 1, depth: true, detail: 'why '.repeat(200) })
      await event(id, 'shipped', ago(20), {
        decided: [`A choice ${'y'.repeat(400)}. Revert: undo`, `Another ${'z'.repeat(400)}. Revert: undo`],
      })
    }
    const context = PlanContext.parse(await read(plan))
    expect(bytesOf(context)).toBeLessThanOrEqual(PLAN_CONTEXT_BYTES)
    expect(context.handovers.total).toBe(200)
    expect(context.handovers.cut).toBe(200 - context.handovers.items.length)
    expect(context.handovers.items.length).toBeGreaterThan(0)
    expect(context.decided.total).toBe(400)
    expect(context.decided.cut).toBe(400 - context.decided.items.length)
    expect(context.decided.items.length).toBeGreaterThan(0)
  })

  test('a drain nobody is recorded as having set says so', async () => {
    const context = await read(await seed(null))
    expect(context?.holds.items[0]).toMatchObject({ kind: 'drain', setBy: null, until: null })
  })

  test('no project of that name, and a work project for the read token, are not found', async () => {
    const plan = await seed('owner')
    expect(await read(plan, 'nobody')).toBeNull()
    await db.sql`UPDATE factory.planning_projects SET project = '{"work":true}'::jsonb`
    expect(await readPlanContext(db.sql, { now: NOW, name: 'app', queue, plan: () => plan, redact: true })).toBeNull()
  })

  test('the route: the owner reads a project, the read token finds no work project, a missing repo is refused', async () => {
    await seed('owner')
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project, plan, branch, synced_at)
      VALUES ('work-app', '/src/work-app', 'file', '{"work":true}'::jsonb, NULL, 'main', ${ago(1)})`
    const state = (name: string, work: boolean) => ({
      project: { name, source: 'file', project: { work }, plan: { rows: [] } },
      plan: { sha: 'abc', error: null, warnings: [], pruned: 0, rows: [] },
    })
    const planning = {
      projects: async () => ({ ok: true, value: [state('app', false), state('work-app', true)] }),
    } as unknown as PlanningApi
    const tokens = { owner: 'owner-token-0123456789', read: 'read-token-0123456789' }
    const app = createApp({
      tokens,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      planning,
      readModels: { sql: db.sql, now: () => NOW, queueReasons: async () => queue },
    })
    const get = (path: string, token: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${token}` } }))
    const owner = await get('/v1/planning/context?repo=app', tokens.owner)
    expect(owner.status).toBe(200)
    expect(PlanContext.parse(await owner.json())).toMatchObject({
      project: { name: 'app' },
      work: { issues: { open: 3 } },
    })
    expect((await get('/v1/planning/context?repo=app', tokens.read)).status).toBe(200)
    expect((await get('/v1/planning/context?repo=work-app', tokens.owner)).status).toBe(200)
    expect((await get('/v1/planning/context?repo=work-app', tokens.read)).status).toBe(404)
    expect((await get('/v1/planning/context?repo=nobody', tokens.owner)).status).toBe(404)
    expect((await get('/v1/planning/context', tokens.owner)).status).toBe(422)
  })

  test('the closes per day: an Issue closed at the window start is day 0, one closed just before now day 6, one before the window none', async () => {
    const plan = await seed('owner')
    const before = PlanContext.parse(await read(plan)).queue.closesPerDay
    const day = 86_400_000
    const closed = async (id: string, at: Date) => {
      await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'app', 'closed', 'done', 2)`
      await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
        VALUES (${`ev_${++keys}`}, ${id}, ${`k_${keys}`}, 'closed', '{}'::jsonb, 'factory', ${at}, 'applied', 2, 'queued', 'closed')`
    }
    await closed('issue_901', new Date(NOW.getTime() - 7 * day))
    await closed('issue_902', new Date(NOW.getTime() - 1_000))
    await closed('issue_903', new Date(NOW.getTime() - 8 * day))
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, from_state, to_state)
      VALUES (${`ev_${++keys}`}, 'issue_901', ${`k_${keys}`}, 'amended', '{}'::jsonb, 'owner', ${new Date(NOW.getTime() - 2_000)}, 'applied', 3, 'closed', 'closed')`
    const after = PlanContext.parse(await read(plan)).queue.closesPerDay
    expect(after.map((n, i) => n - (before[i] ?? 0))).toEqual([1, 0, 0, 0, 0, 0, 1])
  })

  test('the repo by its path is the project', async () => {
    const context = await read(await seed('owner'), '/src/app')
    expect(context?.project.name).toBe('app')
  })
})

describe('the size of a packet', () => {
  const node = (id: string, over: Partial<ChainNode> = {}): ChainNode => ({
    id,
    kind: 'issue',
    repo: 'app',
    title: `An Issue with a long title ${'x'.repeat(300)}`,
    short: `An Issue with a long title ${'x'.repeat(300)}`,
    state: 'queued',
    planned: null,
    stands: { count: 'notStarted', reason: 'drain' },
    issueKind: 'feature',
    since: ago(48).toISOString(),
    waitReason: null,
    notBefore: null,
    seat: null,
    ...over,
  })
  const long = 'a very long reason '.repeat(60)

  test('200 rows over 100 Issues and 40 holds stay under the bytes and the entries, with the cut counted', () => {
    const issues = Array.from({ length: 100 }, (_, i) => node(`issue_${i + 1}`))
    const rowNodes = Array.from({ length: 200 }, (_, i) =>
      node(`row:app:r${i}`, { kind: 'row', planned: 'issue', state: 'waiting', stands: null, repo: 'app' }),
    )
    // every row waits behind issue_1 and every Issue after the first behind the one before it
    const edges = [
      ...rowNodes.map((n) => ({ from: n.id, to: 'issue_1', closed: false })),
      ...issues.slice(1).map((n, i) => ({ from: n.id, to: `issue_${i + 1}`, closed: false })),
    ]
    const holds: PulseHold[] = Array.from({ length: 40 }, (_, i) => ({
      issue: `issue_${i + 1}`,
      kind: 'drain' as const,
      since: ago(24 * 20).toISOString(),
      setBy: 'owner' as const,
      reason: long,
      project: 'app',
      release: 'factory queue set run --project app',
      // distinct ends make distinct holds
      until: new Date(NOW.getTime() + (i + 1) * 3_600_000).toISOString(),
      after: null,
    }))
    const rows = rowNodes.map((n, i) =>
      rowOf(`r${i}`, i % 2 === 0 ? 'filable' : 'waiting', {
        reason: long,
        title: n.title,
        what: long,
        after: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
      }),
    )
    const facts: PlanContextFacts = {
      now: NOW,
      project: projectOf('app'),
      plan: planOf('app', rows),
      foreign: [],
      later: new Set(),
      laterPlans: [],
      initiatives: [],
      chain: { nodes: [...issues, ...rowNodes], edges },
      holds,
      projects: [{ name: 'app', repo: '/src/app' }],
      ci: { runs: 0, failedRuns: 0 },
      window: null,
      days: 14,
      places: null,
      landed: 0,
      closes: [0, 0, 0, 0, 0, 0, 0],
      record: {
        seats: seatsOf([], null),
        handovers: { total: 0, items: [] },
        redSteps: [],
        fixFollow: { days: 14, ships: 0, due72h: 0, followed72h: 0, share72h: null },
        followUps: { summary: { ships: 0, followUps: 0, per100Ships: null, onPlanRows: 0 }, entries: [] },
        decided: { total: 0, entries: [] },
        ideas: { total: 0, entries: [] },
      },
    }
    const context = planContextOf(facts)
    expect(PlanContext.parse(context)).toEqual(context)
    expect(bytesOf(context)).toBeLessThanOrEqual(PLAN_CONTEXT_BYTES)
    const entries =
      context.work.issues.list.items.length +
      context.work.rows.filable.items.length +
      context.work.rows.waiting.items.length +
      context.holds.items.length +
      context.holds.items.reduce((sum, hold) => sum + hold.held.items.length, 0)
    expect(entries).toBeLessThanOrEqual(PLAN_CONTEXT_ROWS)
    // what was left out is counted, per list
    expect(context.work.issues.list).toMatchObject({ total: 100 })
    expect(context.work.issues.list.cut).toBe(100 - context.work.issues.list.items.length)
    expect(context.work.rows.filable.total).toBe(100)
    expect(context.work.rows.waiting.cut).toBe(100 - context.work.rows.waiting.items.length)
    expect(context.holds.total).toBe(40)
    expect(context.holds.cut).toBe(40 - context.holds.items.length)
    expect(context.work.issues.list.items.length).toBeGreaterThan(0)
  })

  test('rootsOf stops at the nodes that wait for nothing open', () => {
    const roots = rootsOf({
      edges: [
        { from: 'c', to: 'b', closed: false },
        { from: 'b', to: 'a', closed: false },
        { from: 'b', to: 'z', closed: true },
        { from: 'c', to: 'y', closed: false },
      ],
    })
    expect(roots('c')).toEqual(['a', 'y'])
    expect(roots('a')).toEqual([])
  })
})

describe('likely duplicate chains', () => {
  test("a later plan's row is no duplicate hint", () => {
    const what = 'src/effect/index.ts'
    const context = planContextOf({
      now: NOW,
      project: projectOf('app'),
      plan: planOf('app', [rowOf('ag-entry', 'waiting', { what, target: 'lib' })]),
      foreign: [{ plan: 'brain', row: rowOf('be-standard', 'filable', { what, target: 'lib', plan: 'next' }) }],
      later: new Set(['brain/next']),
      laterPlans: [],
      initiatives: [],
      chain: { nodes: [], edges: [] },
      holds: [],
      projects: [{ name: 'app', repo: '/src/app' }],
      ci: { runs: 0, failedRuns: 0 },
      window: null,
      days: 14,
      places: null,
      landed: 0,
      closes: [0, 0, 0, 0, 0, 0, 0],
      record: {
        seats: seatsOf([], null),
        handovers: { total: 0, items: [] },
        redSteps: [],
        fixFollow: { days: 14, ships: 0, due72h: 0, followed72h: 0, share72h: null },
        followUps: { summary: { ships: 0, followUps: 0, per100Ships: null, onPlanRows: 0 }, entries: [] },
        decided: { total: 0, entries: [] },
        ideas: { total: 0, entries: [] },
      },
    })
    expect(context.work.overlaps.items).toEqual([])
  })

  test("another plan's row of another repo stays off the work lists and is read for overlaps", () => {
    const what = 'src/effect/index.ts'
    const context = planContextOf({
      now: NOW,
      project: projectOf('app'),
      plan: planOf('app', [rowOf('ag-entry', 'waiting', { what, target: 'lib' })]),
      foreign: [{ plan: 'brain', row: rowOf('be-standard', 'filable', { what, target: 'lib' }) }],
      later: new Set(),
      laterPlans: [],
      initiatives: [],
      chain: { nodes: [], edges: [] },
      holds: [],
      projects: [{ name: 'app', repo: '/src/app' }],
      ci: { runs: 0, failedRuns: 0 },
      window: null,
      days: 14,
      places: null,
      landed: 0,
      closes: [0, 0, 0, 0, 0, 0, 0],
      record: {
        seats: seatsOf([], null),
        handovers: { total: 0, items: [] },
        redSteps: [],
        fixFollow: { days: 14, ships: 0, due72h: 0, followed72h: 0, share72h: null },
        followUps: { summary: { ships: 0, followUps: 0, per100Ships: null, onPlanRows: 0 }, entries: [] },
        decided: { total: 0, entries: [] },
        ideas: { total: 0, entries: [] },
      },
    })
    expect(PlanContext.parse(context)).toEqual(context)
    expect(context.work.rows.filable.total).toBe(0)
    const names = (...items: string[]) => ({ total: items.length, cut: 0, items })
    expect(context.work.overlaps.items).toEqual([
      { repo: 'lib', left: names('app:ag-entry'), right: names('brain:be-standard'), paths: names(what) },
    ])
  })
})

describe('the queue', () => {
  const host = (id: string, repo: string): ChainNode => ({
    id,
    kind: 'issue',
    repo,
    title: id,
    short: id,
    state: 'queued',
    planned: null,
    stands: { count: 'notStarted', reason: [...HOST_WAIT_WORDS][0] ?? '' },
    issueKind: 'feature',
    since: ago(5).toISOString(),
    waitReason: null,
    notBefore: null,
    seat: null,
  })

  test('the Issues the host holds back, by repo, and the closes of each day', () => {
    const drained: ChainNode = { ...host('issue_4', 'app'), stands: { count: 'notStarted', reason: 'drain' } }
    const closed: ChainNode = { ...host('issue_5', 'app'), state: 'closed', stands: null }
    const facts: PlanContextFacts = {
      now: NOW,
      project: projectOf('app'),
      plan: planOf('app', []),
      foreign: [],
      later: new Set(),
      laterPlans: [],
      initiatives: [],
      chain: {
        nodes: [host('issue_1', 'app'), host('issue_2', 'app'), host('issue_3', 'web'), drained, closed],
        edges: [],
      },
      holds: [],
      projects: [{ name: 'app', repo: '/src/app' }],
      ci: { runs: 0, failedRuns: 0 },
      window: null,
      days: 14,
      places: null,
      landed: 0,
      closes: [0, 1, 0, 2, 0, 0, 3],
      record: {
        seats: seatsOf([], null),
        handovers: { total: 0, items: [] },
        redSteps: [],
        fixFollow: { days: 14, ships: 0, due72h: 0, followed72h: 0, share72h: null },
        followUps: { summary: { ships: 0, followUps: 0, per100Ships: null, onPlanRows: 0 }, entries: [] },
        decided: { total: 0, entries: [] },
        ideas: { total: 0, entries: [] },
      },
    }
    const context = planContextOf(facts)
    expect(PlanContext.parse(context)).toEqual(context)
    expect(context.queue.waitingOnHost).toEqual({
      issues: 3,
      repos: {
        total: 2,
        cut: 0,
        items: [
          { repo: 'app', issues: 2 },
          { repo: 'web', issues: 1 },
        ],
      },
    })
    expect(context.queue.closeDays).toBe(7)
    expect(context.queue.closesPerDay).toEqual([0, 1, 0, 2, 0, 0, 3])
  })
})
