import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { fileNewIssue, type NewIssueDeps, type NewIssueInput } from '../../src/app/issue-new.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, value, type World } from './support.ts'

let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
})

/** `ext-*` repos are admitted by the allowlist alone; the rest sit under a source root. */
function filing(): (input: Partial<NewIssueInput> & { repo: string }) => ReturnType<typeof fileNewIssue> {
  const deps = {
    ...world.deps,
    locate: async (repo: string) => ok(`/src/${repo}`),
    setup: { allowOnly: async (real: string) => real.startsWith('/src/ext-'), projectsDir: '/host/projects' },
    blobs: undefined,
    consoleUrl: 'http://console.test',
  } as unknown as NewIssueDeps
  return (input) => fileNewIssue(deps, { title: 'a change', source: 'request', after: [], actor: 'owner', ...input })
}

type Filed = { id: string; repo: string; title: string }
const issues = async (): Promise<Filed[]> =>
  (await world.db.sql`
    SELECT i.id, e.payload->>'repo' AS repo, e.payload->>'title' AS title
    FROM factory.issues i JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' ORDER BY e.at, e.id`) as Filed[]
const edges = async () =>
  (await world.db.sql`SELECT issue_id, after_issue FROM factory.planning_edges ORDER BY issue_id`) as {
    issue_id: string
    after_issue: string
  }[]

describe('a work repo with no host file', () => {
  test('the first two Issues wait after one setup Issue; a third files no second', async () => {
    const file = filing()
    const first = value(await file({ repo: 'ext-team', title: 'one' }))
    const second = value(await file({ repo: 'ext-team', title: 'two' }))
    const third = value(await file({ repo: 'ext-team', title: 'three' }))

    const all = await issues()
    const setups = all.filter((i) => i.title.startsWith('Write the host project file'))
    expect(setups).toHaveLength(1)
    expect(all).toHaveLength(4)
    const setup = setups[0]?.id ?? ''
    expect(setups[0]?.repo).toBe('ext-team')
    expect((await edges()).map((e) => [e.issue_id, e.after_issue])).toEqual(
      [first, second, third].map((r) => [r.issue.id, setup]),
    )
    // the setup lead's brief names the file, and the limits it keeps
    const [note] = await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${setup} AND kind = 'noted'`
    expect(note?.text).toContain('/host/projects/ext-team.yaml')
    expect(note?.text).toContain('Never write `merge` or `accounts`')
  })

  test('a repo with a host file, and one under a root, get no setup Issue', async () => {
    world.source.add('ext-hosted', {
      hostFile: { state: 'text', sha: 'h', value: { apiVersion: 'factory/v2', name: 'ext-hosted' } },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const file = filing()
    value(await file({ repo: 'ext-hosted' }))
    value(await file({ repo: 'rooted' }))
    expect(await issues()).toHaveLength(2)
    expect(await edges()).toEqual([])
  })

  test('an Issue that waits for nothing (alone), and an incident, file no setup Issue', async () => {
    value(await filing()({ repo: 'ext-team', alone: true }))
    value(await filing()({ repo: 'ext-team', source: 'alert' }))
    expect(await issues()).toHaveLength(2)
    expect(await edges()).toEqual([])
  })

  test('the brief names the host file by the repo directory, not by the Issue repo text', async () => {
    const deps = {
      ...world.deps,
      locate: async (repo: string) => ok(repo),
      setup: { allowOnly: async () => true, projectsDir: '/host/projects' },
      blobs: undefined,
      consoleUrl: 'http://console.test',
    } as unknown as NewIssueDeps
    const filed = value(
      await fileNewIssue(deps, { repo: '/work/ext-team', title: 'x', source: 'request', after: [], actor: 'owner' }),
    )
    const [edge] = await world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${filed.issue.id}`
    const [note] = await world.db
      .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${edge?.after_issue} AND kind = 'noted'`
    expect(note?.text).toContain('/host/projects/ext-team.yaml')
    expect(note?.text).not.toContain('//work')
  })

  test('a setup Issue closed without a file releases the waiting Issue; a later filing adds no new setup', async () => {
    const file = filing()
    const waiting = value(await file({ repo: 'ext-team' })).issue.id
    const setup = (await edges())[0]?.after_issue ?? ''
    expect(setup).not.toBe('')
    await world.send(setup as never, 'cancelled', 'cancelled', { reason: 'no file' }, 'owner')
    expect(value(await planningPass(world.deps)).satisfied).toBe(1)
    const [edge] = await world.db
      .sql`SELECT satisfied_at IS NOT NULL AS done FROM factory.planning_edges WHERE issue_id = ${waiting}`
    expect(edge?.done).toBe(true)

    value(await file({ repo: 'ext-team', title: 'later' }))
    expect(await issues()).toHaveLength(3)
    expect(await edges()).toHaveLength(1)
  })
})
