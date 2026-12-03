import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ArtifactReply, PassReply } from '@software-factory/contract'
import { admitted, tick } from '../flow.ts'
import { factory, mustRoute, refoldRows, type ServerProcess, type World } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * The Spec checkpoint, against the real server and Postgres: only an owner gate cannot ship until its
 * lead has submitted a Spec, and that Spec is the lead's plan (Issue 2732): it waits for no one and pages no one. Time moves
 * by back-dating the facts in their own tables.
 */
/** A repo holds one lead at a time, so each Issue gets its own. */
const REPOS = ['example-spec-gate', 'example-spec-plain']
let lab: Lab
let world: World
let server: ServerProcess
let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-spec-checkpoint-')
  lab = await startLab({
    leads: true,
    repos: Object.fromEntries(REPOS.map((name) => [name, { project: `apiVersion: factory/v2\nname: ${name}\n` }])),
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

async function cli(...args: string[]) {
  const run = await factory(world, [...args, '--format', 'json'], { FACTORY_URL: server.url })
  return { ...run, json: run.out.trim() ? (JSON.parse(run.out) as unknown) : null }
}

async function ok<T>(parse: (json: unknown) => T, ...args: string[]): Promise<T> {
  const run = await cli(...args)
  if (run.code !== 0) throw new Error(`factory ${args.join(' ')} exited ${run.code}: ${run.err}`)
  return parse(run.json)
}

const body = (value: unknown): string[] => ['--body', JSON.stringify(value)]
const stateOf = async (issue: string): Promise<string> => {
  const [row]: { state: string }[] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${issue}`
  return row?.state ?? 'missing'
}

/** An Issue filed with the checkpoint, admitted, its lead working. */
async function flagged(repo: string, title: string, checkpoint: string | null): Promise<string> {
  const args = ['issue', 'new', '--repo', repo, '--title', title, '--key', `spec-gate-${title}`]
  if (checkpoint) args.push('--checkpoint', checkpoint)
  const filed = await cli(...args)
  expect(filed.code).toBe(0)
  const issue = (filed.json as { issue: string }).issue
  await admitted(lab, issue)
  await tick(lab)
  return issue
}

const SHIP = (call: string) => body({ attempt: 1, call, commits: ['a'.repeat(40)] })

test('an owner gate cannot ship without a Spec', async () => {
  const issue = await flagged('example-spec-gate', 'a product gate', 'gate')
  const refused = await cli('issue', 'ship', issue, ...SHIP('ship-1'))
  expect(refused.code).not.toBe(0)
  expect(refused.err).toContain('checkpoint `gate`')
  expect(refused.err).toContain('no Spec was submitted')
  expect(await stateOf(issue)).toBe('working')
})

test("an Issue filed with checkpoint spec is held to no Spec; a lead's own Spec is its plan and waits for no one", async () => {
  const issue = await flagged('example-spec-gate', 'a new public route', 'spec')
  const [filed]: { checkpoint: string | null }[] = await world.db.sql`
    SELECT payload->>'checkpoint' AS checkpoint FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'filed'`
  expect(filed?.checkpoint).toBe('spec')

  // no Spec is owed: the ship is judged on the commit it names
  const unflagged = await cli('issue', 'ship', issue, ...SHIP('ship-1'))
  expect(unflagged.err).not.toContain('no Spec was submitted')
  expect(await stateOf(issue)).toBe('working')

  // the lead hands over its plan and builds at once: the Issue keeps working, and the answer says so
  const submitted = await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'submit',
    issue,
    ...body({ attempt: 1, kind: 'spec', title: 'The route spec', content: '# Route\n\n## Build\n\n## Decided' }),
  )
  expect(submitted).toMatchObject({ result: 'applied', issue: null })
  expect(submitted.next).toContain('Recorded as your plan')
  expect(await stateOf(issue)).toBe('working')

  // nothing reaches the owner: no page, nothing in Needs you, and no default to take a day later
  const first = await pass()
  expect(first.specs).toEqual([])
  expect(first.pages.sent.filter((page) => page.includes('page:review'))).toEqual([])
  await backdate(issue, 25)
  expect((await pass()).reviews).toEqual([])
  expect(await stateOf(issue)).toBe('working')
  expect(await world.db.sql`SELECT 1 FROM factory.verdicts WHERE artifact_id = ${submitted.artifact.id}`).toHaveLength(
    0,
  )
  expect(await world.db.sql`SELECT 1 FROM factory.checkpoint_pages WHERE issue_id = ${issue}`).toHaveLength(0)
  const kinds: { kind: string }[] = await world.db.sql`
    SELECT kind FROM factory.issue_events WHERE issue_id = ${issue} AND result = 'applied'`
  expect(kinds.map((row) => row.kind)).not.toContain('submitted')
})

test('an Issue filed without the checkpoint is never held to a Spec', async () => {
  const issue = await flagged('example-spec-plain', 'a small fix', null)
  const run = await cli('issue', 'ship', issue, ...SHIP('ship-1'))
  expect(run.err).not.toContain('no Spec was submitted')
})

test('the checkpoint is a word the filer cannot misspell', async () => {
  const run = await cli(
    'issue',
    'new',
    '--repo',
    'example-spec-gate',
    '--title',
    'bad checkpoint',
    '--checkpoint',
    'concept',
  )
  expect(run.code).not.toBe(0)
})

async function pass() {
  return PassReply.parse(await mustRoute(server, 'POST', '/v1/checkpoints/pass'))
}

/** Everything about an Issue and its checkpoints happened `hours` hours ago. */
async function backdate(issueId: string, hours: number): Promise<void> {
  const { sql } = world.db
  const ago = `${hours} hours`
  await sql`UPDATE factory.issue_events SET at = at - ${ago}::interval WHERE issue_id = ${issueId}`
  await refoldRows(sql)
  await sql`
    UPDATE factory.artifact_revisions SET created_at = created_at - ${ago}::interval
    WHERE artifact_id IN (SELECT id FROM factory.artifacts WHERE issue_id = ${issueId})`
  await sql`UPDATE factory.artifacts SET created_at = created_at - ${ago}::interval WHERE issue_id = ${issueId}`
}
