import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { startLead } from '../../src/app/leads-start.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

let w: World
beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
})

async function started(): Promise<IssueId> {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  return issue
}

async function followedIssues(): Promise<string[]> {
  const result = await w.deps.uow.run(async ({ leads }) => ok(await leads.followed()))
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value.map((attempt) => attempt.issueId)
}

test('followed returns the attempt of an open Issue and not the one of a closed Issue', async () => {
  const working = await started()
  const closed = await started()
  await w.db
    .sql`UPDATE factory.issues SET state = 'closed', outcome = 'dropped', closed_at = now() WHERE id = ${closed}`

  expect(await followedIssues()).toEqual([working])
})

test('followed leaves out an attempt that is marked gone, on an open Issue', async () => {
  const working = await started()
  const gone = await started()
  const result = await w.deps.uow.run(async ({ leads }) => {
    await leads.markGone(gone, 1, new Date(w.clock.now()))
    return ok(undefined)
  })
  expect(result.ok).toBe(true)

  expect(await followedIssues()).toEqual([working])
})
