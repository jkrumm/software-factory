import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AskRaised, DecisionView, ErrandReply, PassReply } from '@software-factory/contract'
import { admitted, fileIssue, tick } from '../flow.ts'
import { factory, mustRoute, refoldRows, type ServerProcess, type World } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * A checkpoint that stayed in front of the owner past `FACTORY_CHECKPOINT_RECHECK_MS` (the 6 h default here) is looked at
 * once more, against the real server and Postgres with the fake agw. Time moves by back-dating the facts in their own
 * tables, the Issue's events with them, so what happens after is a new event.
 */
let lab: Lab
let world: World
let server: ServerProcess
let dir: string
let issues = 0

const PROJECTS = ['closed', 'waiting'].map((name) => `example-recheck-${name}`)

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-recheck-')
  lab = await startLab({
    leads: true,
    repos: Object.fromEntries(PROJECTS.map((name) => [name, { project: `apiVersion: factory/v2\nname: ${name}\n` }])),
    env: { FACTORY_DATA_DIR: join(dir, 'data') },
  })
  world = lab.world
  server = lab.server
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
  await rm(dir, { recursive: true, force: true })
})

async function workingIssue(repo: string): Promise<string> {
  const issue = await fileIssue(lab, { repo, title: `recheck scenario issue ${++issues}` })
  await admitted(lab, issue)
  await tick(lab)
  return issue
}

async function cli(...args: string[]) {
  const run = await factory(world, [...args, '--format', 'json'], { FACTORY_URL: server.url })
  return { ...run, json: run.out.trim() ? (JSON.parse(run.out) as unknown) : null }
}

const body = (value: unknown): string[] => ['--body', JSON.stringify(value)]

async function ok<T>(parse: (json: unknown) => T, ...args: string[]): Promise<T> {
  const run = await cli(...args)
  if (run.code !== 0) throw new Error(`factory ${args.join(' ')} exited ${run.code}: ${run.err}`)
  return parse(run.json)
}

const pass = async () => PassReply.parse(await mustRoute(server, 'POST', '/v1/checkpoints/pass'))

const FORM = (question: string) => ({
  attempt: 1,
  class: 'direction',
  hold: 'this test answers it',
  whyYours: 'What the server logs is what its users can ask support about.',
  question,
  recommendation: 'pino',
  checked: 'Read the package sizes and the Bun notes.',
  options: [
    { label: 'pino', leadsTo: 'JSON lines on stdout', reversible: true, cost: 'one dependency, fast' },
    { label: 'winston', leadsTo: 'transports to files', reversible: true, cost: 'heavier, more transports' },
  ],
  noAnswer: { consequence: 'The lead logs with console until someone answers.' },
})

/** Asks a Decision with no default and lets the pass bring it to the owner. */
async function atOwner(repo: string, question: string): Promise<{ issueId: string; id: string }> {
  const issueId = await workingIssue(repo)
  const asked = await ok((json) => AskRaised.parse(json), 'issue', 'ask', issueId, ...body(FORM(question)))
  const passed = await pass()
  expect(passed.decisions).toContainEqual({ decision: asked.decision.id, status: 'open', settledBy: null })
  return { issueId, id: asked.decision.id }
}

/** Everything about an Issue and its checkpoints happened `hours` hours ago. */
async function backdate(issueId: string, hours: number): Promise<void> {
  const { sql } = world.db
  const ago = `${hours} hours`
  await sql`UPDATE factory.issue_events SET at = at - ${ago}::interval WHERE issue_id = ${issueId}`
  await refoldRows(sql)
  await sql`UPDATE factory.decisions SET asked_at = asked_at - ${ago}::interval WHERE issue_id = ${issueId}`
  await sql`
    UPDATE factory.decision_steps SET at = at - ${ago}::interval
    WHERE at IS NOT NULL AND decision_id IN (SELECT id FROM factory.decisions WHERE issue_id = ${issueId})`
  await sql`
    UPDATE factory.errands SET raised_at = raised_at - ${ago}::interval,
      reached_owner_at = reached_owner_at - ${ago}::interval
    WHERE issue_id = ${issueId}`
}

async function rechecks(
  checkpoint: string,
): Promise<{ outcome: string; by: string; reason: string; version: number }[]> {
  const rows: { outcome: string; by: string; reason: string; through_version: number }[] = await world.db.sql`
    SELECT outcome, by, reason, through_version FROM factory.checkpoint_rechecks
    WHERE checkpoint_id = ${checkpoint} ORDER BY through_version`
  return rows.map((row) => ({ outcome: row.outcome, by: row.by, reason: row.reason, version: row.through_version }))
}

/** The change stream's rows for a checkpoint's looks: what "Since you were here" reads. */
async function rechecked(checkpoint: string): Promise<{ kind: string; outcome: string }[]> {
  const rows: { kind: string; detail: Record<string, string> | string }[] = await world.db.sql`
    SELECT kind, detail FROM factory.changes WHERE subject = 'rechecked' ORDER BY seq`
  return rows
    .map((row) => ({ kind: row.kind, detail: typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail }))
    .filter((row) => row.detail[row.kind] === checkpoint)
    .map((row) => ({ kind: row.kind, outcome: row.detail.outcome as string }))
}

test('a stale Decision and a stale Errand whose Issue is closed are withdrawn with the reason, before the settle steps', async () => {
  const decided = await atOwner('example-recheck-closed', 'Which cache layer for the session store?')
  const errandIssue = await workingIssue('example-recheck-closed')
  const raised = await ok(
    (json) => ErrandReply.parse(json),
    'errand',
    'raise',
    errandIssue,
    ...body({
      attempt: 1,
      summary: 'Approve the build in the portal',
      detail: 'Release > Build 42 > Approve',
      need: 'hands',
      host: 'portal',
      tried: 'looked for an API route: none',
    }),
  )
  expect((await pass()).errands).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])

  // the Issues close after 7 hours at the owner; the recheck pass runs first, so it owns the reason
  await backdate(decided.issueId, 7)
  await backdate(errandIssue, 7)
  await cli('issue', 'cancel', decided.issueId, '--reason', 'not needed')
  await cli('issue', 'cancel', errandIssue, '--reason', 'not needed')
  const passed = await pass()
  expect(passed.rechecks).toEqual(
    expect.arrayContaining([
      { checkpoint: decided.id, kind: 'decision', outcome: 'withdrawn' },
      { checkpoint: raised.errand.id, kind: 'errand', outcome: 'withdrawn' },
    ]),
  )
  const shown = await ok((json) => DecisionView.parse(json), 'decision', 'show', decided.id)
  expect(shown).toMatchObject({ status: 'withdrawn', withdrawnReason: 'the Issue is closed' })
  const [done]: { done_note: string | null }[] = await world.db.sql`
    SELECT done_note FROM factory.errands WHERE id = ${raised.errand.id}`
  expect(done?.done_note).toBe('No longer needed: the Issue is closed')

  expect(await rechecks(decided.id)).toMatchObject([
    { outcome: 'withdrawn', by: 'factory', reason: 'the Issue is closed' },
  ])
  expect(await rechecks(raised.errand.id)).toMatchObject([{ outcome: 'withdrawn', by: 'factory' }])
  expect(await rechecked(decided.id)).toEqual([{ kind: 'decision', outcome: 'withdrawn' }])
  expect(await rechecked(raised.errand.id)).toEqual([{ kind: 'errand', outcome: 'withdrawn' }])
  // and a further pass finds nothing to do
  expect((await pass()).rechecks).toEqual([])
})

test('a stale Decision its Issue still waits for stays with the owner: a new event settles and records nothing', async () => {
  const { issueId, id } = await atOwner('example-recheck-waiting', 'Which retention for the export files?')
  await backdate(issueId, 7)
  await ok((json) => json, 'issue', 'note', issueId, 'The export files are tiny: thirty days is plenty, take pino.')
  const passed = await pass()
  expect(passed.rechecks).toEqual([])
  expect(passed.decisions).toEqual([{ decision: id, status: 'open', settledBy: null }])
  expect(await ok((json) => DecisionView.parse(json), 'decision', 'show', id)).toMatchObject({ status: 'open' })
  expect(await rechecks(id)).toEqual([])
  expect(await rechecked(id)).toEqual([])
  // no Decision asks agw, at its first look or later: the only call of this file is the first test's Errand screen
  const asked = (await world.calls()).filter((call) => call.tool === 'agw').map((call) => call.args[0])
  expect(asked).toEqual(['factory-errand'])
})
