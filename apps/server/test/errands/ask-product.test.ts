import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { requestErrand, type CheckpointDeps } from '../../src/app/checkpoints.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { needsModel, needsOfProduct, readNeeds } from '../../src/read/needs.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** What a request says it is about: stored on the Errand, found by `--product`, and never an ask refused. */
let db: TestCluster
let deps: CheckpointDeps
const clock = fixedClock('2026-11-13T08:00:00Z')

beforeAll(async () => {
  db = await startMigratedCluster()
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  await db.sql`INSERT INTO factory.plans (id, project, plan, product, title, chunks, blob, commit, synced_at)
    VALUES ('app/inbox', 'app', 'inbox', 'app', 'Inbox', NULL, 'b', 'c', ${clock.now()})`
  deps = {
    uow: postgresUnitOfWork(db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
      errands: postgresErrandStore(tx),
      later: postgresLaterStore(tx),
    })),
    clock,
    ids: sequentialIds(),
  } as unknown as CheckpointDeps
})
afterAll(() => db.stop())

const request = async (raw: Record<string, unknown>) => {
  const made = await requestErrand(deps, { raw: { source: 'test-agent', need: 'hands', ...raw } })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  return made.value
}
const needs = async () => needsModel(await readNeeds(db.sql, clock.now()), { redact: false })

test('a request with --plan and no Issue is found by --product, one without either has no product and says so', async () => {
  const planned = await request({ text: 'Set up the passkey', plan: 'app/inbox' })
  expect(planned.notice).toBeUndefined()
  const bare = await request({ text: 'Plug in the disk' })
  expect(bare.notice).toContain('belongs to no product')
  const unknown = await request({ text: 'Turn the knob', repo: '/src/nowhere', plan: 'nowhere/x' })
  expect(unknown.notice).toBe('no project is named "nowhere" and no plan is "nowhere/x": the ask is taken all the same')

  const all = await needs()
  expect(needsOfProduct(all, 'app', []).items.map((item) => item.id)).toEqual([planned.errand.id])
  expect(all.items.find((item) => item.id === bare.errand.id)).toMatchObject({ product: null, plan: null })
  expect(all.items.find((item) => item.id === unknown.errand.id)).toMatchObject({ plan: 'nowhere/x' })
})

test('the read token sees no plan of a work project and no plan only the asker named; an unknown plan never overrides the repo', async () => {
  const typo = await request({ text: 'Turn the dial', repo: 'app', plan: 'inbox' })
  const words = await request({ text: 'Push the button', plan: 'app/the secret words' })
  const read = needsModel(await readNeeds(db.sql, clock.now()), { redact: true })
  for (const id of [typo.errand.id, words.errand.id])
    expect(read.items.find((item) => item.id === id)).toMatchObject({ plan: null, product: null })
  expect((await needs()).items.find((item) => item.id === typo.errand.id)?.product).toBe('app')
  const fixed = await request({ text: 'Turn the dial', repo: 'app', plan: 'app/inbox' })
  expect(fixed.notice).toBeUndefined()
  expect((await needs()).items.find((item) => item.id === typo.errand.id)?.plan).toBe('app/inbox')
})

test('an unknown plan of a known project keeps the named repo, and a plan of a work project is hidden', async () => {
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('mail', '/src/mail', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
  await db.sql`INSERT INTO factory.plans (id, project, plan, about, product, title, chunks, blob, commit, synced_at)
    VALUES ('secret/hidden', 'secret', 'hidden', '["app"]'::jsonb, 'secret', 'Hidden', NULL, 'b', 'c', ${clock.now()})`
  const typo = await request({ text: 'Open the lid', repo: 'mail', plan: 'app/typo' })
  const work = await request({ text: 'Close the lid', plan: 'secret/hidden' })
  expect((await needs()).items.find((item) => item.id === typo.errand.id)?.product).toBe('mail')
  const read = needsModel(await readNeeds(db.sql, clock.now()), { redact: true })
  expect(read.items.find((item) => item.id === work.errand.id)).toMatchObject({ plan: null, product: null })
})

test('a path inside a project is stored as that project', async () => {
  const made = await request({ text: 'Flip the breaker', repo: '/src/app/apps/server' })
  expect(made.notice).toBeUndefined()
  expect((await needs()).items.find((item) => item.id === made.errand.id)?.product).toBe('app')
})

test('the same request again with a name stores it on the Errand that has none', async () => {
  const first = await request({ text: 'Charge the sensor' })
  const again = await request({ text: 'Charge the sensor', repo: 'app' })
  expect(again).toMatchObject({ result: 'replayed', errand: { id: first.errand.id } })
  expect(again.notice).toBeUndefined()
  expect((await needs()).items.find((item) => item.id === first.errand.id)?.product).toBe('app')
})
