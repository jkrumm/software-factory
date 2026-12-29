import type { SQL } from 'bun'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { defaultProject } from '@software-factory/contract/project'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { slateOf } from '../../src/app/planning-slate.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { plainSentence, readArtifactPlans } from '../../src/read/artifact-plans.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

let cluster: TestCluster
let sql: SQL

beforeAll(async () => {
  cluster = await startMigratedCluster()
  sql = cluster.sql
})
afterAll(async () => {
  await cluster.stop()
})

const NOW = new Date('2026-12-26T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000)
const id = (name: string) => `artifact_${name}` as ArtifactId

const step = (plan: string, key: string, open: boolean) =>
  postgresPlanningStore(sql).savePlanRow({
    project: 'app',
    key,
    plan,
    path: `docs/plan/${plan}/${open ? '' : 'done/'}${key}.yaml`,
    open,
    blob: 'b',
    commit: 'c',
    head: { title: key },
    facts: null,
    paths: [],
    parseError: null,
    syncedAt: NOW,
  })

const file = async (name: string, plans: string[], days = 3) => {
  const store = postgresCheckpointStore(sql)
  await store.insertArtifact({
    id: id(name),
    key: `k-${name}` as Key,
    issueId: null,
    repo: 'app',
    kind: 'report',
    title: `Study ${name}`,
    format: 'markdown',
    author: 'lead',
    createdAt: daysAgo(days),
  })
  await store.addArtifactPlans(
    id(name),
    plans.map((plan) => ({ plan, how: 'stated' as const })),
    daysAgo(days),
  )
}

const unread: unknown[] = []
const read = (name: string, options = async () => ({ now: NOW, productsFile: {}, slate: slateOf })) =>
  readArtifactPlans(sql, id(name), options, (error) => unread.push(error))

beforeEach(async () => {
  unread.length = 0
  await resetMigrated(sql)
  await postgresPlanningStore(sql).saveProject({
    name: 'app',
    repo: '/src/app',
    source: 'file',
    project: defaultProject('app'),
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: NOW,
  })
  await step('see', 'see-a', false)
  await step('see', 'see-b', true)
  await step('gone', 'gone-a', false)
})

describe('how the plans of a document stand', () => {
  test('two plans, one open and one over, each with its counts and sentence', async () => {
    await file('both', ['app/see', 'app/gone'])

    const { plans, newer } = await read('both')

    expect(newer).toBeNull()
    expect(plans.map((plan) => [plan.plan, plan.built, plan.total])).toEqual([
      ['app/gone', 1, 1],
      ['app/see', 1, 2],
    ])
    expect(plans[0]).toMatchObject({ state: 'over', sentence: expect.stringMatching(/^(Over since|All 1 shipped)/) })
    expect(plans[1]?.sentence).toContain('1 of 2 shipped')
    expect(unread).toEqual([])
  })

  test('a document of no plan has no line, and a newer one of the same kind at its plan is named', async () => {
    await file('loose', [])
    await file('old', ['app/see'], 9)
    await file('new', ['app/see'], 1)

    expect(await read('loose')).toEqual({ plans: [], newer: null })
    expect((await read('old')).newer).toEqual({ id: 'artifact_new', title: 'Study new' })
    expect((await read('new')).newer).toBeNull()
  })

  test('a plan that cannot be read stays on the answer with no state, and the failure is said', async () => {
    await file('see', ['app/see'])

    const { plans } = await read('see', () => Promise.reject(new Error('no queue')))

    expect(plans).toMatchObject([{ plan: 'app/see', name: 'see', state: null, sentence: null }])
    expect(unread).toHaveLength(1)
  })

  test("one stored step count is no plan's once there are two, and restating the plans forgets it", async () => {
    await file('counted', ['app/see'])
    const steps = () =>
      sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv, plan_steps)
        VALUES (${id('counted')}, 1, 'Study', '', ''::tsvector, 10)`
    await steps()
    expect((await read('counted')).plans[0]?.writtenFor).toBe(10)

    await postgresCheckpointStore(sql).addArtifactPlans(id('counted'), [{ plan: 'app/gone', how: 'stated' }], NOW)
    expect((await read('counted')).plans.map((plan) => plan.writtenFor)).toEqual([null, null])

    await postgresCheckpointStore(sql).restateArtifactPlans(id('counted'), ['app/gone'], NOW)
    expect((await read('counted')).plans[0]?.writtenFor).toBeNull()
  })

  test('the step count stays with the same plan and goes when the placing pass moves the document', async () => {
    await file('moved', ['app/see'])
    const store = postgresCheckpointStore(sql)
    await sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv, plan_steps)
      VALUES (${id('moved')}, 1, 'Study', '', ''::tsvector, 10)`

    await store.restateArtifactPlans(id('moved'), ['app/see'], NOW)
    expect((await read('moved')).plans[0]?.writtenFor).toBe(10)

    // a found plan, as the pass stores it: the stated one is gone first, as if the Issue had filed it elsewhere
    await sql`UPDATE factory.artifact_plans SET how = 'issue' WHERE artifact_id = ${id('moved')}`
    await store.placeArtifact(id('moved'), { plans: [{ plan: 'app/gone', how: 'issue' }], product: null }, NOW, null)
    expect((await read('moved')).plans).toMatchObject([{ plan: 'app/gone', writtenFor: null }])
  })

  test('a plan stated by hand takes the place of the ones it had', async () => {
    await file('moved', ['app/see'])

    await postgresCheckpointStore(sql).restateArtifactPlans(id('moved'), ['app/gone'], NOW)

    expect((await read('moved')).plans.map((plan) => plan.plan)).toEqual(['app/gone'])
  })
})

test("a stopped row's reason and the plan paths a later plan waits for stay off the page", () => {
  const said = (state: 'waiting' | 'later', holder: 'stopped' | 'plan', sentence: string) =>
    plainSentence({ now: { state, holder, sentence }, built: 3, buildTotal: 5 } as Parameters<typeof plainSentence>[0])

  expect(said('waiting', 'stopped', 'Stopped: ledger note.')).toBe('3 of 5 shipped. The rest is stopped.')
  expect(said('later', 'plan', 'Starts after app/first.')).toBe('Later, after another plan. 3 of 5 shipped.')
})
