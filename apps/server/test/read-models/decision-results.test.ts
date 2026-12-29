import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { postgresInsightStore } from '../../src/adapters/postgres/insight-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { worthPass } from '../../src/app/loops/worth.ts'
import { readDecisionResults } from '../../src/read/decision-results.ts'
import { readInsights } from '../../src/read/insights.ts'
import { readWorthFacts } from '../../src/read/worth-facts.ts'
import { shipped } from '../support/live-ships.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/* The decisions and the daily pass over a real Postgres: one open project, one work project. */
let db: TestCluster
const NOW = new Date('2026-12-25T12:00:00Z')
const at = (day: string) => new Date(`${day}T12:00:00Z`)
const PRODUCTS = { products: [] }
let version = 0

const plan = async (project: string, name: string, decided: { date: string; words: string }[] | null) => {
  await db.sql`INSERT INTO factory.plans (id, project, plan, title, decided, blob, commit, synced_at)
    VALUES (${`${project}/${name}`}, ${project}, ${name}, ${`Plan ${name}`}, ${decided}, 'b', 'c', ${NOW})`
}

const row = async (project: string, planName: string, key: string, head: object) => {
  await db.sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
    VALUES (${project}, ${key}, ${planName}, ${`${key}.yaml`}, true, 'b', 'c', ${head}, ${NOW})`
}

const closed = async (id: string, repo: string, day: string, measured?: object[]) => {
  version += 1
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version, title, closed_at)
    VALUES (${id}, ${repo}, 'closed', 'done', 1, 't', ${at(day)})`
  if (measured) {
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${version}`}, ${id}, ${`key_${version}`}, 'closed', ${{ outcome: 'done', measured }}, 'owner',
        ${at(day)}, 'applied', ${version}, 'closed')`
  }
}

beforeAll(async () => {
  db = await startMigratedCluster()
  for (const [name, source] of [
    ['app', 'file'],
    ['work-app', 'defaults'],
  ] as const) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, ${source}, '{}'::jsonb)`
  }
  const words = [{ date: '2026-12-01', words: 'faster' }]
  await plan('app', 'measured', words)
  await plan('app', 'silent', words)
  await plan('app', 'old', [{ date: '2026-01-01', words: 'long ago' }])
  await plan('work-app', 'secret', words)

  const read = (needs: object[] | undefined, extra: object = {}) => ({
    title: 'Read it',
    measures: 'the figure',
    needs,
    ...extra,
  })
  const figure = (verdict: string) => [{ figure: 'minutes', now: '3', verdict }]
  await closed('issue_1', 'app', '2026-12-20')
  await closed('issue_2', 'app', '2026-12-05', figure('met'))
  await closed('issue_3', 'app', '2026-12-06', figure('missed'))
  await closed('issue_4', 'app', '2026-12-07', figure('unclear'))
  await closed('issue_5', 'app', '2026-11-01')
  await row('app', 'measured', 'build', { title: 'Build', issue: 1 })
  await row('app', 'measured', 'met', { ...read(undefined), issue: 2 })
  await row('app', 'measured', 'missed', { ...read(undefined), issue: 3 })
  await row('app', 'measured', 'unclear', { ...read(undefined), issue: 4 })
  // the build closed on the 20th: a week on is due, the day after it is not overdue yet
  await row('app', 'measured', 'due', read([{ row: 'build', days: 7 }]))
  // closed on 1 November with 28 days: 14 days past by now
  await closed('issue_6', 'app', '2026-11-01')
  await row('app', 'measured', 'base', { title: 'Old build', issue: 6 })
  await row('app', 'measured', 'overdue', read([{ row: 'base', days: 28 }]))
  await row('app', 'measured', 'waiting', read([{ row: 'nothing-yet', days: 1 }]))
  // the key was filed for another row whose Issue has closed: that Issue's figures are not this row's
  await closed('issue_7', 'app', '2026-12-09', figure('missed'))
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_other', 'issue_7', 'key_other', 'filed', ${{ repo: 'app', title: 'Something else' }}, 'owner',
      ${at('2026-12-01')}, 'applied', 100, 'filed')`
  await db.sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at, plan)
    VALUES ('app', 'reused', 'issue_7', ${at('2026-12-01')}, 'measured')`
  await row('app', 'measured', 'reused', read(undefined))
  await db.sql`UPDATE factory.plan_rows SET facts = ${{ why: 'another matter' }} WHERE key = 'reused'`
  // a build cancelled as shipped elsewhere releases the read behind it, as the planner does
  await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version, title, closed_at)
    VALUES ('issue_8', 'app', 'closed', 'cancelled', 1, 't', ${at('2026-12-20')})`
  await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_else', 'issue_8', 'key_else', 'cancelled', ${{ shippedElsewhere: true }}, 'owner', ${at('2026-12-20')},
      'applied', 101, 'closed')`
  await row('app', 'measured', 'elsewhere-build', { title: 'Build', issue: 8 })
  await row('app', 'measured', 'elsewhere', read([{ row: 'elsewhere-build', days: 7 }]))
  // a removed row file: the sync keeps the row, closed, and it is no row of the plan any more
  await row('app', 'measured', 'pruned', read(undefined, { gates: [{ date: '2026-12-01' }] }))
  await db.sql`UPDATE factory.plan_rows SET open = false WHERE key = 'pruned'`
  await row('app', 'silent', 'only-build', { title: 'Build' })
  await row('work-app', 'secret', 'read', read(undefined))
})

afterAll(async () => {
  await db?.stop()
})

const results = () => readDecisionResults(db.sql, { now: NOW, days: 90, productsFile: PRODUCTS })

test('met, missed, unclear, due, overdue, waiting; no figure named; a work repo and an old decision left out', async () => {
  const { plans, noFigureNamed } = await results()
  expect(plans.map((one) => one.plan)).toEqual(['app/measured'])
  expect(plans[0]).toMatchObject({ date: '2026-12-01', product: 'app', decided: [{ words: 'faster' }] })
  const measures = Object.fromEntries(
    (plans[0]?.measures ?? []).map((one) => [one.row, [one.state, one.due, one.figures[0]?.verdict]]),
  )
  expect(measures).toEqual({
    met: ['read', '2026-12-05', 'met'],
    missed: ['read', '2026-12-06', 'missed'],
    unclear: ['read', '2026-12-07', 'unclear'],
    due: ['due', '2026-12-27', undefined],
    overdue: ['never_read', '2026-11-29', undefined],
    waiting: ['waiting', null, undefined],
    reused: ['waiting', null, undefined],
    elsewhere: ['due', '2026-12-27', undefined],
  })
  expect(noFigureNamed).toEqual({ count: 1, plans: ['app/silent'] })
})

test('the daily pass opens what the record says, once, and not useful keeps it away', async () => {
  await db.sql`INSERT INTO factory.product_live (repo, behind, waiting_since, checked_at) VALUES ('app', 60, ${NOW}, ${NOW})`
  await db.sql`INSERT INTO factory.capacity_queue_states (project, state, set_at, set_by, paused)
    VALUES ('app', 'drain', ${at('2026-12-10')}, 'owner', true)`
  // one close after the pause shipped a commit; the others shipped nothing and count for nothing
  await shipped(db.sql, 'issue_1', 'app', at('2026-12-20'), { sha: 'a1' })
  // one security finding beside another does not make a security fix: it counts
  await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, security)
    VALUES ('issue_1', 'hygiene', 'app', 'deps', 'deps:a', ${NOW}, true), ('issue_1', 'hygiene', 'app', 'deps', 'deps:b', ${NOW}, false)`
  const uow = postgresUnitOfWork(db.sql, (tx) => ({ insights: postgresInsightStore(tx) }))
  const pass = () =>
    worthPass({
      uow,
      clock: { now: () => NOW },
      read: (now, days) => readWorthFacts(db.sql, { now, days, productsFile: PRODUCTS }),
    })
  const first = await pass()
  expect(first).toMatchObject({ ok: true, value: { opened: 3, standing: 0 } })
  const { insights } = await readInsights(db.sql, new Date(), (repo) => repo)
  expect(insights.map((one) => [one.rule, one.figure.value]).toSorted()).toEqual([
    ['decision-due', 2],
    ['not-live', 60],
    ['paused-changing', 1],
  ])
  expect(await pass()).toMatchObject({ ok: true, value: { opened: 0, standing: 3 } })

  const live = insights.find((one) => one.rule === 'not-live')?.id ?? 0
  const verb = () =>
    uow.run(async (stores) => ({ ok: true, value: await stores.insights.notUseful(live, NOW) }) as const)
  expect(await verb()).toEqual({ ok: true, value: 'ended' })
  expect(await verb()).toEqual({ ok: true, value: 'already' })
  const undo = (id: number) =>
    uow.run(async (stores) => ({ ok: true, value: await stores.insights.useful(id) }) as const)
  expect(await undo(live)).toEqual({ ok: true, value: 'reopened' })
  expect(await undo(live)).toEqual({ ok: true, value: 'already' })
  expect(await undo(999_999)).toEqual({ ok: true, value: null })
  expect(await verb()).toEqual({ ok: true, value: 'ended' })
  expect(await pass()).toMatchObject({ ok: true, value: { opened: 0, standing: 2 } })
  await db.sql`UPDATE factory.product_live SET behind = 90`
  expect(await pass()).toMatchObject({ ok: true, value: { opened: 1 } })
  expect(await undo(live)).toEqual({ ok: true, value: 'newer' })
})
