import { afterAll, beforeAll, expect, test } from 'bun:test'
import { OTHER_WORK, type WaitCause } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { readWaitNames } from '../../src/read/wait-cause.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES
    ('app', '/src/app', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
})
afterAll(() => db.stop())

test('a plan or unfiled row of a project that is not open names nothing where names are withheld', async () => {
  const names = await readWaitNames(db.sql, { productsFile: '/nowhere', ids: [], names: false })
  const ref = (kind: 'plan' | 'change', id: string) => ({ kind, id, short: id, title: id, product: 'app' })
  const cause: WaitCause = {
    kind: 'later_plan',
    on: [
      ref('plan', 'app/next'),
      ref('plan', 'secret/next'),
      ref('change', 'secret:key'),
      { ...ref('change', 'pr:#12'), kind: 'gate' },
      { ...ref('change', 'pr:https://example.com/secret/1'), kind: 'gate' },
    ],
    until: null,
    by: 'you',
  }
  expect(names.mask(cause).on.map((on) => on.short)).toEqual(['app/next', OTHER_WORK, OTHER_WORK, 'pr:#12', OTHER_WORK])
})
