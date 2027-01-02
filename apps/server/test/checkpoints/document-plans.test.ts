import type { SQL } from 'bun'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { documentPlansPass } from '../../src/app/document-plans.ts'
import type { CheckpointStores } from '../../src/app/checkpoints.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import type { PlanRecord } from '../../src/domains/planning/plan-tables.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { readPlanDocuments } from '../../src/read/plan-documents.ts'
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
beforeEach(async () => {
  await resetMigrated(sql)
})

const at = (hour: number) => new Date(Date.UTC(2026, 11, 25, hour))
const id = (name: string) => `artifact_${name}` as ArtifactId

const plan = (name: string, documents: string[]): PlanRecord => ({
  id: `app/${name}`,
  project: 'app',
  plan: name,
  product: 'app',
  title: `The ${name} plan`,
  name: null,
  about: ['app'],
  outcome: null,
  appetite: null,
  decided: null,
  chunks: null,
  notLookedAt: null,
  release: null,
  later: null,
  documents,
  blob: 'blob',
  commit: 'commit',
  parseError: null,
  syncedAt: at(1),
})

const file = async (name: string, repo: string, title: string) => {
  const store = postgresCheckpointStore(sql)
  await store.insertArtifact({
    id: id(name),
    key: `k-${name}` as Key,
    issueId: null,
    repo,
    kind: 'report',
    title,
    format: 'markdown',
    author: 'lead',
    createdAt: at(2),
  })
}

const pass = (hour: number) =>
  documentPlansPass({
    uow: postgresUnitOfWork(sql, (tx) => ({ checkpoints: postgresCheckpointStore(tx) }) as CheckpointStores),
    clock: { now: () => at(hour) },
    productOf: async () => (repo) => `product of ${repo}`,
  })

const placedOf = async (name: string) => postgresCheckpointStore(sql).artifact(id(name))

describe('the pass that places documents', () => {
  test('places each once, again when a plan changes, and keeps a stated plan', async () => {
    const planning = postgresPlanningStore(sql)
    await planning.savePlan(plan('see', ['artifact_named', 'artifact_stated']))
    await file('named', 'app', 'Findings')
    await file('stated', 'app', 'More findings')
    await file('none', 'other', 'Else')
    await postgresCheckpointStore(sql).addArtifactPlans(id('stated'), [{ plan: 'app/hand', how: 'stated' }], at(2))

    expect(await pass(3)).toEqual({ ok: true, value: 3 })
    expect((await placedOf('named'))?.plans).toEqual([{ plan: 'app/see', how: 'named' }])
    expect((await placedOf('stated'))?.plans).toEqual([{ plan: 'app/hand', how: 'stated' }])
    expect(await placedOf('none')).toMatchObject({ plans: [], product: 'product of other' })
    expect(await pass(4)).toEqual({ ok: true, value: 0 })

    await planning.savePlan({ ...plan('see', []), blob: 'blob-2', syncedAt: at(5) })
    expect(await pass(6)).toEqual({ ok: true, value: 3 })
    expect(await placedOf('named')).toMatchObject({ plans: [], product: 'product of app' })
  })

  test('a plan lists its documents, and a work repo stays off the list of a reader that may not hear of it', async () => {
    await postgresPlanningStore(sql).savePlan(plan('see', ['artifact_a', 'artifact_w']))
    await file('a', 'app', 'Open words')
    await file('w', 'work-repo-1', 'Work words')
    await pass(3)

    const all = await readPlanDocuments(sql, { plans: ['app/see'] })
    expect(
      all
        .get('app/see')
        ?.map((one) => one.id)
        .sort(),
    ).toEqual([id('a'), id('w')])
    const open = await readPlanDocuments(sql, { plans: ['app/see'], open: [{ name: 'app', repo: '/src/app' }] })
    expect(open.get('app/see')).toEqual([
      { id: id('a'), title: 'Open words', kind: 'report', at: at(2).toISOString(), how: 'named' },
    ])
    const listed = await postgresCheckpointStore(sql).artifacts({ plan: 'app/see', limit: 10 })
    expect(listed.map((one) => one.id).sort()).toEqual([id('a'), id('w')])
  })
})
