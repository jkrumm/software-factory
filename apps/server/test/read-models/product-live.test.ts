import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { productsPlain } from '../../../cli/src/plain-forms.ts'
import { postgresProductLiveStore } from '../../src/adapters/postgres/product-live-store.ts'
import { readProductsLive } from '../../src/read/product-live.ts'
import { shipped } from '../support/live-ships.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
const NOW = new Date('2026-12-20T12:00:00Z')
const FILE = { products: [{ name: 'Pair', repos: ['app', 'lib', 'work-app'] }] }

beforeAll(async () => {
  db = await startMigratedCluster()
  for (const name of ['app', 'lib', 'lone', 'work-app']) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, ${name === 'work-app' ? 'defaults' : 'file'}, '{}'::jsonb)`
  }
  await shipped(db.sql, 'issue_1', 'app', NOW, { sha: 'a1' })
  const store = postgresProductLiveStore(db.sql)
  const row = { ref: null, commit: 'a1', since: NOW, waitingSince: null, checkedAt: NOW }
  await store.put({ ...row, repo: 'app', issue: 'issue_1', behind: 3, bumps: 1, problem: null })
  await store.put({ ...row, repo: 'work-app', issue: null, behind: 1, bumps: 0, problem: null })
  await store.put({
    ...row,
    repo: 'lib',
    commit: null,
    since: null,
    issue: null,
    behind: null,
    bumps: null,
    problem: 'no',
  })
})

afterAll(async () => {
  await db?.stop()
})

test('per product, each repo with its change and count; a work repo is left out', async () => {
  const { products } = await readProductsLive(db.sql, FILE)
  expect(products.map((p) => [p.product, p.repos.map((r) => r.repo)])).toEqual([
    ['Pair', ['app', 'lib']],
    ['lone', ['lone']],
  ])
  expect(products[0]?.repos[0]).toMatchObject({
    known: true,
    behind: 3,
    bumps: 1,
    change: { issue: 'issue_1', title: 'Scan the inbox' },
  })
  expect(products[0]?.repos[1]).toMatchObject({ known: false, behind: null, problem: 'no' })
  expect(products[1]?.repos[0]).toMatchObject({ known: false, problem: 'not checked yet' })
  expect(productsPlain({ products }).split('\n')[0]).toContain('3 behind')
})
