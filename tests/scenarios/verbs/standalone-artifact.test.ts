import { afterAll, beforeAll, expect, test } from 'bun:test'
import { route } from '../harness.ts'
import { startVerbsWorld, type VerbsWorld } from './support.ts'

/**
 * A Report no Issue owns (`artifact new`), linked to the Issues it concerns: filed, replayed, linked, revised, annotated,
 * answered and given a verdict with no Issue and no attempt, through the real CLI against the real server.
 */
let v: VerbsWorld
let report = ''

const artifactOf = (out: { json: Record<string, unknown> | null }) =>
  out.json?.artifact as {
    id: string
    issueId: string | null
    repo: string | null
    links: string[]
    retiredAt: string | null
    revisions: unknown[]
  }

beforeAll(async () => {
  v = await startVerbsWorld()
})

afterAll(async () => {
  await v.stop()
})

test('issue new answers id beside issue', async () => {
  const filed = await v.run(['issue', 'new', '--repo', 'example', '--title', 'A build', '--alone'])
  expect(filed.json).toMatchObject({ issue: 'issue_1', id: 'issue_1', filed: true })
})

test('artifact new stores a Report with no Issue under the project, and the same content again is the same Report', async () => {
  const args = [
    'artifact',
    'new',
    '--repo',
    'example',
    '--title',
    'The orb review',
    '--content',
    '<h1>Orb</h1><p>Do it.</p>',
    '--content-format',
    'html',
  ]
  const made = await v.run(args, 'agent')
  expect(made.code).toBe(0)
  expect(made.json).toMatchObject({ result: 'applied', verdict: null, issue: null })
  const artifact = artifactOf(made)
  expect(artifact.issueId).toBeNull()
  expect(artifact.repo).toMatch(/example$/)
  expect(artifact.links).toEqual([])
  report = artifact.id

  const again = await v.run(args, 'agent')
  expect(again.json).toMatchObject({ result: 'replayed' })
  expect(artifactOf(again).id).toBe(report)
  const [count] = await v.w.world.db.sql`SELECT count(*)::int AS n FROM factory.artifacts WHERE issue_id IS NULL`
  expect(count).toMatchObject({ n: 1 })
})

test('a repo outside the roots, a Spec, a missing title and an unknown Issue are refused and store nothing', async () => {
  const outside = await v.run(['artifact', 'new', '--repo', '/etc', '--title', 't', '--content', 'x'])
  expect(outside.error?.code).toBe('repo_outside_roots')
  const spec = await v.run(['artifact', 'new', '--repo', 'example', '--kind', 'spec', '--title', 't', '--content', 'x'])
  expect(spec.code).not.toBe(0)
  const untitled = await v.run(['artifact', 'new', '--repo', 'example', '--content', 'x'])
  expect(untitled.error?.code).toBe('missing_field')
  const unknown = await v.run([
    'artifact',
    'new',
    '--repo',
    'example',
    '--title',
    'u',
    '--content',
    'x',
    '--issue',
    '99',
  ])
  expect(unknown.code).not.toBe(0)
  const [count] = await v.w.world.db.sql`SELECT count(*)::int AS n FROM factory.artifacts`
  expect(count).toMatchObject({ n: 1 })
})

test('artifact link adds an Issue; the artifact lists under it, and the Issue page shows it as linked', async () => {
  const linked = await v.run(['artifact', 'link', report, '--issue', '1'], 'agent')
  expect(linked.code).toBe(0)
  expect(linked.json).toMatchObject({ result: 'applied' })
  expect(artifactOf(linked).links).toEqual(['issue_1'])
  const again = await v.run(['artifact', 'link', report, '--issue', 'issue_1'], 'agent')
  expect(again.json).toMatchObject({ result: 'replayed' })

  const listed = await v.run(['artifact', 'list', '--issue', '1'])
  const listedIds = ((listed.json?.artifacts ?? []) as { id: string }[]).map((a) => a.id)
  expect(listedIds).toEqual([report])

  const missing = await v.run(['artifact', 'link', report, '--issue', '99'], 'agent')
  expect(missing.code).not.toBe(0)

  const shown = await v.run(['issue', 'show', 'issue_1'])
  expect(shown.json?.artifacts).toMatchObject([{ id: report, kind: 'report', linked: true }])
})

test('revise, annotate, reply and verdict need no Issue and no attempt', async () => {
  const revised = await v.run(['artifact', 'revise', report, '--content', '<h1>Orb</h1><p>Do it better.</p>'], 'agent')
  expect(revised.code).toBe(0)
  expect(artifactOf(revised).revisions).toHaveLength(2)

  const annotated = await v.run(['artifact', 'annotate', report, '--quote', 'Do it better.', '--comment', 'which way?'])
  expect(annotated.code).toBe(0)
  const [row] = await v.w.world.db.sql`SELECT id FROM factory.annotations WHERE artifact_id = ${report}`
  const replied = await v.run(
    ['artifact', 'annotation-reply', report, String(row?.id), '--disposition', 'applied', '--note', 'done'],
    'agent',
  )
  expect(replied.code).toBe(0)

  const verdict = await v.run(['artifact', 'verdict', report, '--verdict', 'looks_good'])
  expect(verdict.code).toBe(0)
  expect(verdict.json).toMatchObject({ issue: null })
})

test('the list says whether the owning Issue is closed and what its repo is; a standalone Report has neither', async () => {
  const listed = ((await v.run(['artifact', 'list'])).json?.artifacts ?? []) as {
    id: string
    issueId: string | null
    issueClosed: boolean | null
    issueRepo: string | null
  }[]
  const standalone = listed.find((a) => a.id === report)
  expect(standalone).toMatchObject({ issueClosed: null, issueRepo: null })
  await v.w.world.db.sql`INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
    VALUES ('artifact_owned', 'k-owned', 'issue_1', 'spec', 'An owned spec', 'markdown', 'lead', now())`
  const owned = (((await v.run(['artifact', 'list'])).json?.artifacts ?? []) as typeof listed).find(
    (a) => a.id === 'artifact_owned',
  )
  expect(owned).toMatchObject({ issueClosed: false, issueRepo: expect.stringMatching(/example$/) })
  await v.w.world.db.sql`DELETE FROM factory.artifacts WHERE id = 'artifact_owned'`
})

test('retire hides a Report from the list, its address still works, restore brings it back', async () => {
  const retired = await v.run(['artifact', 'retire', report], 'agent')
  expect(retired.code).toBe(0)
  expect(retired.json).toMatchObject({ result: 'applied' })
  expect(artifactOf(retired).retiredAt).not.toBeNull()
  const again = await v.run(['artifact', 'retire', report], 'agent')
  expect(again.json).toMatchObject({ result: 'replayed' })

  const idsOf = (out: { json: Record<string, unknown> | null }) =>
    ((out.json?.artifacts ?? []) as { id: string }[]).map((a) => a.id)
  expect(idsOf(await v.run(['artifact', 'list']))).toEqual([])
  expect(idsOf(await v.run(['artifact', 'list', '--issue', '1']))).toEqual([])
  expect(idsOf(await v.run(['artifact', 'list', '--retired', 'true']))).toEqual([report])
  const shown = await v.run(['artifact', 'show', report])
  expect(shown.code).toBe(0)

  const restored = await route(v.w.server, 'POST', `/v1/artifacts/${report}/restore`, 'agent')
  expect(restored.json).toMatchObject({ result: 'applied' })
  expect(artifactOf(restored).retiredAt).toBeNull()
  expect(idsOf(await v.run(['artifact', 'list']))).toEqual([report])
  expect((await route(v.w.server, 'POST', `/v1/artifacts/${report}/restore`, 'agent')).json).toMatchObject({
    result: 'replayed',
  })
})

test('only a Report can be retired, and an unknown artifact is refused', async () => {
  expect((await v.run(['artifact', 'retire', 'artifact_999'], 'agent')).code).not.toBe(0)
  const [spec] = await v.w.world.db.sql`SELECT id FROM factory.artifacts WHERE kind <> 'report' LIMIT 1`
  if (spec) expect((await v.run(['artifact', 'retire', String(spec.id)], 'agent')).code).not.toBe(0)
})

type Written = {
  id: string
  links: string[]
  writer: { session: string } | null
  plans: { plan: string; how: string }[]
  revisions: { writer: { session: string } | null }[]
}
const writtenOf = (out: { json: Record<string, unknown> | null }) => out.json?.artifact as Written
const as = (session: string) => ({ CLAUDE_CODE_SESSION_ID: session })
const newReport = (title: string, ...more: string[]) => [
  'artifact',
  'new',
  '--repo',
  'example',
  '--title',
  title,
  '--content',
  title,
  ...more,
]

test('every revision keeps the session that wrote it, and a call without one names no writer', async () => {
  const made = await v.run(newReport('Writers'), 'agent', as('session-a'))
  const id = writtenOf(made).id
  await v.run(['artifact', 'revise', id, '--content', 'two'], 'agent', as('session-b'))
  await v.run(['artifact', 'revise', id, '--content', 'three'], 'agent')
  const shown = writtenOf(await v.run(['artifact', 'show', id]))
  expect(shown.revisions.map((r) => r.writer)).toEqual([{ session: 'session-a' }, { session: 'session-b' }, null])
  expect(shown.writer).toBeNull()

  const read = writtenOf(await v.run(['artifact', 'show', id], 'read'))
  expect(read.revisions.map((r) => r.writer)).toEqual([null, null, null])
  expect(read.plans).toEqual([])
})

test('--plan is stored as stated; one the server does not know is stored and noticed', async () => {
  await v.w.world.db.sql`INSERT INTO factory.plans (id, project, plan, blob, commit, synced_at)
    VALUES ('example/known', 'example', 'known', 'b', 'c', now())`
  const known = await v.run(newReport('Planned', '--plan', 'example/known'), 'agent')
  expect(writtenOf(known).plans).toEqual([{ plan: 'example/known', how: 'stated' }])
  expect(known.err).not.toContain('no plan')

  const unknown = await v.run(newReport('Unplanned', '--plan', 'example/known', '--plan', 'example/none'), 'agent')
  expect(unknown.code).toBe(0)
  expect(unknown.err).toContain('no plan example/none is known')
  const shown = writtenOf(await v.run(['artifact', 'show', writtenOf(unknown).id]))
  expect(shown.plans.map((p) => p.plan)).toEqual(['example/known', 'example/none'])

  const malformed = await v.run(newReport('Bad', '--plan', 'nothing'), 'agent')
  expect(malformed.code).not.toBe(0)
})

test("a lead's Report without --issue is linked to the lead's own Issue, by either name of its session", async () => {
  await v.w.world.db
    .sql`INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
    VALUES ('hook-1', 'lead-1-1', 'issue_1', 1, 'session_started', now(), now(), ${{ claudeSessionId: 'claude-lead' }})`
  const byClaude = await v.run(newReport('From the lead'), 'agent', as('claude-lead'))
  expect(writtenOf(byClaude).links).toEqual(['issue_1'])
  const byKey = await v.run(newReport('From its key'), 'agent', { FACTORY_SESSION: 'lead-1-1' })
  expect(writtenOf(byKey).links).toEqual(['issue_1'])
  const other = await v.run(newReport('From nobody'), 'agent', as('someone-else'))
  expect(writtenOf(other).links).toEqual([])
})

test('a landing is kept with its session, also when a sync read the row before', async () => {
  await v.run(['project', 'sync'], 'agent', as('planner'))
  const landed = await v.run(['project', 'sync', '--landed', 'example/known/step'], 'agent', as('planner'))
  expect(landed.code).toBe(0)
  await v.run(['project', 'sync', '--landed', 'example/known/other'], 'agent')
  // a second checkout of a directory name is the project `<name>~<hash>`
  const suffixed = await v.run(newReport('Suffixed', '--plan', 'example~1a2b/known'), 'agent')
  expect(suffixed.code).toBe(0)
  expect((await v.run(['project', 'sync', '--landed', 'example~1a2b/known/step'], 'agent')).code).toBe(0)
  const rows = await v.w.world.db.sql`SELECT plan, key, session FROM factory.plan_landings`
  expect([...rows]).toEqual([{ plan: 'example/known', key: 'step', session: 'planner' }])
})

test('artifact show says the tool and machine of the writing session, as the usage data knows them', async () => {
  const { sql } = v.w.world.db
  await sql`CREATE SCHEMA IF NOT EXISTS usage`
  await sql`CREATE TABLE usage.sessions (source_session_id text, source text, machine text)`
  await sql`INSERT INTO usage.sessions VALUES ('session-c', 'claude-code', 'a machine')`
  const made = await v.run(newReport('Measured'), 'agent', as('session-c'))
  const shown = writtenOf(await v.run(['artifact', 'show', writtenOf(made).id]))
  expect(shown.writer).toEqual({ session: 'session-c', tool: 'claude-code', machine: 'a machine' } as never)
})
