import { afterAll, beforeAll, expect, test } from 'bun:test'
import { PlanningPassAnswer } from '@software-factory/contract'
import { fileIssue, settle } from '../flow.ts'
import { refoldRows } from '../harness.ts'
import { type Lab, startLab } from './lab.ts'

/**
 * The sweep of the edges the factory added, run by the planning pass: an edge whose two Issues shipped no file in
 * common, or whose blocker waited on the owner for hours, is taken back with its reason. Edges stored with
 * `inferred_by` `queue: …` (the queue loop's, before it left) are swept like any other; a stated edge never is.
 */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: { sweep: { project: 'apiVersion: factory/v2\nname: sweep\nleads: 8\n' } },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const sql = () => lab.world.db.sql

const pass = async () => {
  const result = await lab.cli(['plan', 'pass'])
  expect(result.code).toBe(0)
  return PlanningPassAnswer.parse(result.json)
}

const queued = async (title: string, after: string[] = []): Promise<string> => {
  const issue = await fileIssue(lab, { repo: 'sweep', title })
  await settle(lab, issue, after)
  return issue
}

const edges = async (): Promise<string[]> =>
  (await sql()`SELECT issue_id, after_issue FROM factory.planning_edges ORDER BY issue_id, after_issue`).map(
    (e: { issue_id: string; after_issue: string }) => `${e.issue_id}>${e.after_issue}`,
  )

/** What an accepted ship leaves as evidence: the paths its commits touched. */
const shipped = async (issue: string, paths: string[]): Promise<void> => {
  const payload = JSON.stringify({ commits: [], landedAt: null, mergedAt: null, deploys: true, paths })
  await sql()`
    INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
    VALUES (${`evidence-${issue}`}, ${issue}, 1, ${`ship-${issue}`}, 'commits', now(), ${payload}::text::jsonb)`
}

/** An edge the factory added, as the queue loop or triage left it. */
const inferred = (issue: string, after: string, by = 'queue: the same files') =>
  sql()`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, inferred_by) VALUES (${issue}, ${after}, now(), ${by})`

const removals = () =>
  sql()`SELECT issue_id, after_issue, kind, reason, inferred_by FROM factory.queue_edge_removals ORDER BY issue_id` as Promise<
    { issue_id: string; after_issue: string; kind: string; reason: string; inferred_by: string }[]
  >

const notesOf = async (issue: string): Promise<string[]> =>
  (
    await sql()`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted' ORDER BY version`
  ).map((r: { text: string }) => r.text)

test('an inferred edge whose Issues touched no common file is taken back by the planning pass, with its reason', async () => {
  const a = await queued('Rework the pricing table')
  const b = await queued('Add the changelog page')
  await inferred(b, a)
  await shipped(a, ['apps/web/pricing.ts', 'docs/plan.yaml'])
  await shipped(b, ['apps/web/changelog.ts', 'docs/plan.yaml'])

  const ran = await pass()
  expect(ran.errors).toEqual([])
  expect(await edges()).toEqual([])
  const [removal] = await removals()
  expect(removal).toMatchObject({ issue_id: b, after_issue: a, kind: 'disjoint', inferred_by: 'queue: the same files' })
  expect(removal?.reason).toContain('disjoint')
  expect((await notesOf(b)).some((text) => text.includes('took back the edge') && text.includes('disjoint'))).toBe(true)
  // a second pass has nothing left to do
  expect((await pass()).errors).toEqual([])
  expect(await removals()).toHaveLength(1)
})

test('an edge whose Issues share a file is kept', async () => {
  const a = await queued('Change the checkout')
  const b = await queued('Also change the checkout')
  await inferred(b, a, 'triage: same checkout code')
  await shipped(a, ['apps/web/checkout.ts'])
  await shipped(b, ['apps/web/checkout.ts', 'apps/web/coupon.ts'])

  await pass()
  expect(await edges()).toContain(`${b}>${a}`)
  expect((await removals()).filter((r) => r.issue_id === b)).toEqual([])
})

test('evidence cut at the sample cap says nothing of the files: the edge stays', async () => {
  const a = await queued('Large change one')
  const b = await queued('Large change two')
  await inferred(b, a)
  await shipped(
    a,
    Array.from({ length: 100 }, (_, n) => `one/${n}.ts`),
  )
  await shipped(b, ['two/only.ts'])

  await pass()
  expect(await edges()).toContain(`${b}>${a}`)
  expect((await removals()).filter((r) => r.issue_id === b)).toEqual([])
})

test('an edge the owner or a filer stated is never taken back, whatever the files say', async () => {
  const a = await queued('The stated blocker')
  const b = await queued('Waits because it was told to', [a])
  await shipped(a, ['apps/web/a.ts'])
  await shipped(b, ['apps/web/b.ts'])
  await sql()`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id = ${a}`
  await sql()`UPDATE factory.issue_events SET at = at - interval '48 hours' WHERE issue_id = ${a}`
  await refoldRows(sql())

  await pass()
  expect(await edges()).toContain(`${b}>${a}`)
  expect((await removals()).filter((r) => r.issue_id === b)).toEqual([])
})

test('an edge behind a blocker that has waited on the owner for hours is taken back; one that waited briefly is kept', async () => {
  const a = await queued('Waits on a Decision')
  const b = await queued('Held behind it')
  const c = await queued('Waits on a Decision just now')
  const d = await queued('Held behind the second')
  await inferred(b, a)
  await inferred(d, c)
  await sql()`UPDATE factory.issues SET state = 'waiting', wait_reason = 'decision' WHERE id IN (${a}, ${c})`
  await sql()`UPDATE factory.issue_events SET at = at - interval '8 hours' WHERE issue_id = ${a}`
  await refoldRows(sql())

  await pass()
  const left = await edges()
  expect(left).not.toContain(`${b}>${a}`)
  expect(left).toContain(`${d}>${c}`)
  const removal = (await removals()).find((r) => r.issue_id === b)
  expect(removal).toMatchObject({ after_issue: a, kind: 'owner_wait' })
  expect(removal?.reason).toContain('waited on the owner')
})
