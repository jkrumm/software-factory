import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { type TestCluster } from '@software-factory/tests/pg'
import { composeUow } from '../../src/compose-store.ts'
import { finishErrand, requestErrand, turnBackErrand, type CheckpointDeps } from '../../src/app/checkpoints.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

/** Which open Errand a request joins: never one a close is ending, never a work repo's from an open repo. */
let db: TestCluster
let deps: CheckpointDeps
const clock = fixedClock('2026-11-13T08:00:00Z')

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())
beforeEach(async () => {
  await resetMigrated(db.sql)
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
  deps = { uow: composeUow(db.sql), clock, ids: sequentialIds() } as unknown as CheckpointDeps
})

const WORDS = { text: 'Unlock the vault', command: 'make unlock', need: 'hands', source: 'agent:app' }

const request = async (raw: Record<string, unknown> = {}, issue?: IssueId) => {
  const made = await requestErrand(deps, { raw: { ...WORDS, ...raw }, ...(issue ? { issue } : {}) })
  if (!made.ok) throw new Error(JSON.stringify(made.error))
  return made.value
}

async function leadIssue(): Promise<IssueId> {
  const filed = await fileIssue(deps, {
    key: key('filed', 'request-join'),
    event: { kind: 'filed', payload: { repo: 'app', title: 't', kind: 'bug', origin: 'you' }, actor: 'factory' },
  })
  if (!filed.ok) throw new Error(JSON.stringify(filed.error))
  return filed.value.issue.id
}

/** Runs `work` while a close of the Errand is written and not yet committed, and commits once `work` waits for its lock. */
async function whileClosing<T>(errandId: string, work: () => Promise<T>): Promise<T> {
  const locked = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  const close = db.sql.begin(async (tx) => {
    await tx`UPDATE factory.errands SET done_at = ${clock.now()}, done_note = 'did it', closed_kind = 'done',
      closed_by = 'owner' WHERE id = ${errandId}`
    locked.resolve()
    await commit.promise
  })
  await locked.promise
  let settled = false
  const running = work().finally(() => {
    settled = true
  })
  for (;;) {
    const [row] = await db.sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock'`
    if (settled || (row as { n: number }).n > 0) break
    await Bun.sleep(10)
  }
  commit.resolve()
  await close
  return running
}

test('a request with no Issue is not answered with an Errand a close is ending', async () => {
  const first = (await request()).errand
  const next = await whileClosing(first.id, () => request({ text: 'Unlock it for the backup' }))
  expect(next.result).toBe('applied')
  expect(next.errand.id).not.toBe(first.id)
})

for (const [name, raw] of [
  ['the same request again', {}],
  ['a request with the same command', { text: 'Unlock it for the backup' }],
] as const) {
  test(`${name} does not join an Errand a close is ending: it raises its own`, async () => {
    const issue = await leadIssue()
    const first = (await request()).errand
    const next = await whileClosing(first.id, () => request(raw, issue))
    expect(next.result).toBe('applied')
    expect(next.errand.id).not.toBe(first.id)
    const joins = await db.sql`SELECT errand_id FROM factory.errand_joins WHERE issue_id = ${issue}`
    expect([...joins]).toEqual([{ errand_id: next.errand.id }])
  })
}

test("an open repo's request with a work repo's turned-back command is refused without the note", async () => {
  const work = (await request({ text: 'Unlock the vault of the client', source: 'agent:elsewhere' })).errand
  const turned = await turnBackErrand(deps, { errandId: work.id, note: 'Never unlock the client vault', by: 'owner' })
  if (!turned.ok) throw new Error(JSON.stringify(turned.error))
  const open = await requestErrand(deps, { raw: { ...WORDS, source: 'agent:app' } })
  expect(open.ok).toBe(false)
  const refused = JSON.stringify(open)
  expect(refused).toContain('turned this same need back')
  expect(refused).not.toContain('Never unlock the client vault')
  expect(refused).not.toContain(work.id)
  // the work repo's own agent still reads his note
  const own = await requestErrand(deps, { raw: { ...WORDS, source: 'agent:elsewhere' } })
  expect(JSON.stringify(own)).toContain('Never unlock the client vault')
})

test("an open repo's request with a work repo's done command is raised, not quoted", async () => {
  const work = (await request({ text: 'Unlock the vault of the client', source: 'agent:elsewhere' })).errand
  const done = await finishErrand(deps, { errandId: work.id, note: 'Unlocked it by hand' })
  if (!done.ok) throw new Error(JSON.stringify(done.error))
  const open = await requestErrand(deps, { raw: { ...WORDS, source: 'agent:app' } })
  if (!open.ok) throw new Error(JSON.stringify(open.error))
  expect(open.value.result).toBe('applied')
  expect(open.value.errand.id).not.toBe(work.id)
  expect(JSON.stringify(open)).not.toContain('Unlocked it by hand')
})

test("an open repo's request with a work repo's command raises its own Errand", async () => {
  const work = (await request({ text: 'Unlock the vault of the client', source: 'agent:elsewhere' })).errand
  const open = await request()
  expect(open.result).toBe('applied')
  expect(open.errand.id).not.toBe(work.id)
  // the work repo's own, and a script with no asker, still join it
  expect((await request({ text: 'Again', source: 'agent:elsewhere' })).errand.id).toBe(work.id)
  expect((await request({ text: 'By hand', source: 'ask-human' })).errand.id).toBe(work.id)
})
