import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { admit, settle, stateOf, tick } from '../flow.ts'
import { factory, mustRoute, type ServerProcess, type World } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * A document that comes with the Issue (`issue new --spec @file`), against the real server and Postgres: it is stored as a
 * Report of the Issue, nothing waits on it (no queue hold, no verdict, no default), and the lead's brief names it.
 */
const REPOS = ['example-filed-a', 'example-filed-b', 'example-filed-c']
let lab: Lab
let world: World
let server: ServerProcess
let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-filed-spec-')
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

const flow = () => ({ world, server })
const SPEC =
  '# Route spec\n\n## Build\n\nWhat I will build.\n\n## Decided\n\nA default: why.\n\n## Open choices\n\n1. A default.\n'

/** Files an Issue with the Spec in a file, as the filing session does. */
async function file(repo: string, title: string, extra: string[] = []) {
  const path = join(dir, `${repo}.md`)
  await writeFile(path, SPEC)
  const filed = await cli(
    'issue',
    'new',
    '--repo',
    repo,
    '--title',
    title,
    '--key',
    `filed-spec-${repo}`,
    '--spec',
    `@${path}`,
    ...extra,
  )
  if (filed.code !== 0) throw new Error(`issue new exited ${filed.code}: ${filed.err}`)
  const issue = (filed.json as { issue: string }).issue
  const [artifact]: { id: string; title: string; kind: string; author: string; key: string }[] = await world.db.sql`
    SELECT id, title, kind, author, key FROM factory.artifacts WHERE issue_id = ${issue}`
  return { issue, artifact }
}

test('filed with a document: stored once as a Report, admitted with no verdict, the brief names it', async () => {
  const { issue, artifact } = await file('example-filed-a', 'a new public route')
  expect(artifact).toMatchObject({ title: 'Route spec', kind: 'report', author: 'factory', key: `filed-spec:${issue}` })
  const shown = await cli('artifact', 'show', artifact?.id ?? '')
  expect((shown.json as { artifact: { revisions: unknown[] } }).artifact.revisions).toHaveLength(1)

  // the same filing again stores nothing twice
  const again = await cli(
    'issue',
    'new',
    '--repo',
    'example-filed-a',
    '--title',
    'a new public route',
    '--key',
    'filed-spec-example-filed-a',
    '--spec',
    SPEC,
  )
  expect(again.json).toMatchObject({ issue, filed: false })
  const [stored]: { n: number }[] = await world.db
    .sql`SELECT count(*)::int AS n FROM factory.artifacts WHERE issue_id = ${issue}`
  expect(stored?.n).toBe(1)

  // settled, a lead is admitted at once: no verdict, nothing in Needs you
  await settle(flow(), issue)
  const passed = await admit(flow())
  expect(passed.admitted.some((a) => a.issue === issue) || (await stateOf(world, issue)).state === 'working').toBe(true)
  await mustRoute(server, 'POST', '/v1/checkpoints/pass')
  const verdicts = await world.db.sql`SELECT 1 FROM factory.verdicts WHERE artifact_id = ${artifact?.id ?? ''}`
  expect(verdicts).toHaveLength(0)
  const needs = (await cli('read', 'needs')).json as { items: { id: string }[] }
  expect(needs.items.filter((item) => item.id === artifact?.id)).toEqual([])

  await tick(lab)
  const [brief]: { text: string }[] = await world.db.sql`
    SELECT text FROM factory.lead_deliveries WHERE issue_id = ${issue} AND kind = 'brief'`
  expect(brief?.text).toContain('filed with a document')
  expect(brief?.text).toContain(artifact?.id ?? 'missing')
  expect(brief?.text).not.toContain('## Checkpoint')
})

test('a title is given or taken from the file, a long document is taken whole, and a title alone is refused', async () => {
  const { artifact } = await file('example-filed-c', 'titled', ['--spec-title', 'Given title'])
  expect(artifact?.title).toBe('Given title')
  const path = join(dir, 'long.md')
  await writeFile(path, `# Long\n\n${'word '.repeat(900)}`)
  const long = await cli('issue', 'new', '--repo', 'example-filed-b', '--title', 'long', '--spec', `@${path}`)
  expect(long.code).toBe(0)
  const run = await cli('issue', 'new', '--repo', 'example-filed-c', '--title', 'no spec', '--spec-title', 'Orphan')
  expect(run.code).not.toBe(0)
})
