import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { startTestCluster } from '@software-factory/tests/pg'
import { gitProjectSource } from '../../src/adapters/planning/git-projects.ts'
import { passIssueRows } from '../../src/adapters/postgres/issue-rows.ts'
import { loadMigrations, migrate } from '../../src/adapters/postgres/migrate.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { fileIssue } from '../../src/app/issues.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import type { ProjectSource } from '../../src/domains/planning/ports.ts'
import type { InitiativeRecord, PlanRecord, PlanRowRecord } from '../../src/domains/planning/plan-tables.ts'
import { knownBlobs } from '../../src/domains/planning/folder.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { defaultProject } from '@software-factory/contract/project'
import { startWorld, value } from './support.ts'

const at = new Date('2026-12-06T10:00:00Z')
const later = new Date('2026-12-06T11:00:00Z')

const plan: PlanRecord = {
  id: 'sample/change',
  project: 'sample',
  plan: 'change',
  product: 'a product',
  title: 'A change',
  name: 'The change',
  about: ['sample'],
  outcome: 'A change is live.',
  appetite: { weeks: 2 },
  decided: ['rank lives in events'],
  chunks: { Launch: ['v1', 'cutover'] },
  notLookedAt: 'The import path.',
  release: 'together',
  later: { when: 'the home server is unboxed' },
  documents: ['artifact_1'],
  blob: 'blob-1',
  commit: 'commit-1',
  parseError: null,
  syncedAt: at,
}

const row: PlanRowRecord = {
  project: 'sample',
  key: 'ch-one',
  plan: 'change',
  path: 'docs/plans/change/ch-one.md',
  open: true,
  blob: 'row-blob-1',
  commit: 'commit-1',
  head: { title: 'one' },
  facts: { why: 'because' },
  paths: ['apps/server/a.ts', 'apps/server/b.ts'],
  parseError: null,
  syncedAt: at,
}

test('each plan table round-trips through the store port and an unchanged blob writes nothing', async () => {
  const db = await startTestCluster()
  try {
    await migrate(db.sql, await loadMigrations())
    const store = postgresPlanningStore(db.sql)

    expect(await store.savePlan(plan)).toBe(true)
    expect(await store.savePlan({ ...plan, commit: 'commit-2', syncedAt: later })).toBe(false)
    expect(await store.plans()).toEqual([plan])
    expect(await store.plans('other')).toEqual([])
    // a plan stored before its title was: the same blob, now with the title, is written
    expect(await store.savePlan({ ...plan, title: null })).toBe(true)
    expect(await store.savePlan(plan)).toBe(true)
    // a column the sync fills later: only `about` differs, and it is written
    expect(await store.savePlan({ ...plan, about: null })).toBe(true)
    expect(await store.savePlan(plan)).toBe(true)
    // only the later block differs
    expect(await store.savePlan({ ...plan, later: null })).toBe(true)
    expect(await store.savePlan(plan)).toBe(true)
    expect(await store.savePlan({ ...plan, blob: 'blob-2', product: 'another', syncedAt: later })).toBe(true)
    expect(await store.plans('sample')).toMatchObject([{ blob: 'blob-2', product: 'another', syncedAt: later }])

    const initiative: InitiativeRecord = {
      id: 'sample/own',
      project: 'sample',
      slug: 'own',
      name: 'Own',
      outcome: 'It runs.',
      window: { from: '2027-01' },
      plans: ['sample/change', 'other/b'],
      blob: 'blob-1',
      commit: 'commit-1',
      parseError: null,
      syncedAt: at,
    }
    expect(await store.saveInitiative(initiative)).toBe(true)
    expect(await store.saveInitiative({ ...initiative, commit: 'commit-2', syncedAt: later })).toBe(false)
    expect(await store.initiatives()).toEqual([initiative])
    expect(await store.initiatives('other')).toEqual([])
    expect(await store.saveInitiative({ ...initiative, plans: ['other/b', 'sample/change'] })).toBe(true)
    await store.removeInitiative(initiative.id)
    expect(await store.initiatives('sample')).toEqual([])

    await store.appendPlanEvent({
      plan: plan.id,
      kind: 'ranked',
      above: 'sample/older',
      actor: 'owner',
      reason: null,
      at,
    })
    await store.appendPlanEvent({
      plan: plan.id,
      kind: 'paused',
      above: null,
      actor: 'owner',
      reason: 'wait',
      at: later,
    })
    await store.appendPlanEvent({
      plan: 'sample/other',
      kind: 'closed',
      above: null,
      actor: 'factory',
      reason: null,
      at,
    })
    expect((await store.planEvents(plan.id)).map((event) => [event.kind, event.above, event.reason])).toEqual([
      ['ranked', 'sample/older', null],
      ['paused', null, 'wait'],
    ])
    expect(await store.planEvents()).toHaveLength(3)

    const broken: PlanRowRecord = {
      ...row,
      key: 'ch-two',
      path: 'docs/plans/change/ch-two.md',
      head: null,
      facts: null,
      paths: [],
      parseError: 'no head',
    }
    expect(await store.savePlanRow(row)).toBe(true)
    expect(await store.savePlanRow(broken)).toBe(true)
    expect(await store.savePlanRow({ ...row, commit: 'commit-2', syncedAt: later })).toBe(false)
    // the file moved to another plan or was closed with the same content: the row follows
    expect(await store.savePlanRow({ ...row, plan: 'moved', open: false })).toBe(true)
    expect(await store.savePlanRow(row)).toBe(true)
    expect(await store.planRows('sample')).toEqual([row, broken])
    expect(await store.planRows('sample', 'other')).toEqual([])
    const hits =
      await db.sql`SELECT key FROM factory.plan_rows WHERE paths @> ${db.sql.array(['apps/server/b.ts'], 'TEXT')}`
    expect(hits).toEqual([{ key: 'ch-one' }])
    expect(await store.savePlanRow({ ...row, blob: 'row-blob-2', open: false, paths: ['c.ts'] })).toBe(true)
    expect((await store.planRows('sample'))[0]).toMatchObject({ open: false, paths: ['c.ts'], blob: 'row-blob-2' })
    await store.removePlanRow(broken)
    expect(await store.planRows('sample')).toHaveLength(1)
    await store.removePlan(plan.id)
    expect(await store.plans()).toEqual([])

    const issue = issueRef()
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, 'sample', 'queued', 1)`
    const gate = {
      issue,
      kind: 'date' as const,
      ref: '2026-12-10',
      defaultAnswer: 'ship',
      due: later,
      source: 'file:abc',
      createdAt: at,
    }
    expect(await store.saveGate(gate)).toBe(true)
    expect(await store.saveGate(gate)).toBe(false)
    expect(await store.gates(issue)).toEqual([
      { ...gate, id: expect.any(Number), checkedAt: null, passedAt: null, defaultedAt: null },
    ])
    expect(await store.markGate({ issue, kind: 'date', ref: '2026-12-10', checkedAt: at })).toBe(true)
    expect(await store.markGate({ issue, kind: 'date', ref: '2026-12-10', passedAt: later })).toBe(true)
    expect((await store.gates())[0]).toMatchObject({ checkedAt: at, passedAt: later, defaultedAt: null })
    expect(await store.markGate({ issue, kind: 'pr', ref: 'none', checkedAt: at })).toBe(false)

    await store.recordFiledRow({ project: 'sample', key: 'ch-one', issue, at, plan: plan.id })
    expect(await db.sql`SELECT plan FROM factory.planning_filed_rows`).toEqual([{ plan: plan.id }])
  } finally {
    await db.stop()
  }
})

const issueRef = () => sequentialIds().next('issue')

test('a filed event with a plan rebuilds issues.plan in the replay', async () => {
  const db = await startTestCluster()
  try {
    await migrate(db.sql, await loadMigrations())
    const clock = fixedClock('2026-12-06T10:00:00Z')
    const ids = sequentialIds()
    const uow = postgresUnitOfWork(db.sql, (tx) => ({ work: postgresWorkStore(tx) }))
    const file = async (name: string, extra: { plan?: string }) => {
      const filed = {
        kind: 'filed' as const,
        payload: { repo: 'sample', title: name, kind: 'feature' as const, origin: 'you' as const, ...extra },
        actor: 'factory' as const,
      }
      const result = await fileIssue({ uow, clock, ids }, { key: key('filed', 'plan-test', name), event: filed })
      if (!result.ok) throw new Error(JSON.stringify(result.error))
      return result.value.issue
    }
    const planned = await file('planned', { plan: 'sample/change' })
    const free = await file('free', {})
    expect(planned.plan).toBe('sample/change')
    expect(free.plan).toBeUndefined()
    expect(await db.sql`SELECT id, plan FROM factory.issues ORDER BY id`).toEqual([
      { id: planned.id, plan: 'sample/change' },
      { id: free.id, plan: null },
    ])

    // a row written without the column (a release before it) is a mismatch the pass names and repairs from the event
    await db.sql`UPDATE factory.issues SET plan = NULL`
    const seen = await passIssueRows(db.sql, { repair: false, kept: true })
    expect(seen.mismatches).toEqual([{ id: planned.id, columns: ['plan'] }])
    expect(await passIssueRows(db.sql, { repair: true, kept: false })).toMatchObject({ written: 1 })
    expect(await db.sql`SELECT id, plan FROM factory.issues ORDER BY id`).toEqual([
      { id: planned.id, plan: 'sample/change' },
      { id: free.id, plan: null },
    ])
    expect(await passIssueRows(db.sql, { repair: false, kept: true })).toMatchObject({ mismatches: [], written: 0 })
  } finally {
    await db.stop()
  }
})

const git = async (cwd: string, ...args: string[]) => {
  const proc = Bun.spawn(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    stdout: 'ignore',
    stderr: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })
  const [error, code] = await Promise.all([proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${error}`)
}

/** Writes (a text) or deletes (null) each file and commits on `main`. */
async function commit(path: string, files: Record<string, string | null>): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    if (text === null) await rm(join(path, file))
    else {
      await mkdir(dirname(join(path, file)), { recursive: true })
      await writeFile(join(path, file), text)
    }
  }
  await git(path, 'add', '-A')
  await git(path, 'commit', '-q', '-m', 'change')
}

const rowFile = (title: string, extra = '') => `title: ${title}\n${extra}facts:\n  why: because\n`
const planMd = (product: string) =>
  `---\nproduct: ${product}\ntitle: The change\nchunks:\n  Launch: [one, two]\n---\nWhy.\n`
const legacy = (...keys: string[]) =>
  `version: 1\nrows:\n${keys.map((k) => `  - { key: ${k}, title: ${k}, facts: { why: y } }\n`).join('')}`

test('a sync stores a plan folder file by file, reads only changed blobs and refuses a key of both layouts', async () => {
  const world = await startWorld()
  const root = await realpath(await mkdtemp('/tmp/factory-folder-'))
  try {
    const path = join(root, 'app')
    await mkdir(path, { recursive: true })
    await git(path, 'init', '-q', '-b', 'main')
    await commit(path, {
      'project.yaml': 'apiVersion: factory/v2\nname: app\n',
      'docs/plan.yaml': legacy('old'),
      'docs/plan/change/plan.md': planMd('a product'),
      'docs/plan/change/one.yaml': rowFile('one', 'paths: [a.ts]\n'),
      'docs/plan/change/two.yaml': rowFile('two'),
      'docs/plan/change/done/zero.yaml': rowFile('zero', 'issue: 3\noutcome: done\n'),
    })
    const real = gitProjectSource({ roots: [root], timeoutMs: 20_000 })
    let blobsRead = 0
    const counting: ProjectSource = {
      ...real,
      async read(repo, options) {
        const read = await real.read(repo, options)
        if (read.ok) blobsRead += read.value.folder?.files.filter((file) => file.state !== 'unchanged').length ?? 0
        return read
      },
    }
    const deps = { ...world.deps, source: counting }
    const sync = async () => value(await syncProjects(deps, { fetch: false }))
    const store = postgresPlanningStore(world.db.sql)
    const rows = async () => new Map((await store.planRows('app')).map((found) => [found.key, found]))

    expect(await sync()).toMatchObject({ broken: [], errors: [] })
    expect(blobsRead).toBe(4)
    expect(await store.plans('app')).toMatchObject([
      {
        id: 'app/change',
        product: 'a product',
        title: 'The change',
        name: null,
        about: ['a product'],
        outcome: null,
        appetite: null,
        chunks: { Launch: ['one', 'two'] },
        parseError: null,
      },
    ])
    expect([...(await rows()).values()].map((found) => [found.key, found.plan, found.open, found.paths])).toEqual([
      ['one', 'change', true, ['a.ts']],
      ['two', 'change', true, []],
      ['zero', 'change', false, []],
    ])
    expect((await rows()).get('one')).toMatchObject({ head: { title: 'one' }, facts: { why: 'because' } })

    blobsRead = 0
    await sync()
    expect(blobsRead).toBe(0)

    await commit(path, {
      'docs/plan/change/plan.md': planMd('a product').replace(
        'title: The change\n',
        'title: The change\nname: Change\nabout: [app, dotfiles]\noutcome: The change is live.\n',
      ),
    })
    await sync()
    expect(await store.plans('app')).toMatchObject([
      { name: 'Change', about: ['app', 'dotfiles'], outcome: 'The change is live.', parseError: null },
    ])

    // a broken file marks its own row and keeps its last good copy; a broken plan.md does the same for its plan
    await commit(path, {
      'docs/plan/change/one.yaml': 'title: [\n',
      'docs/plan/change/two.yaml': rowFile('two, again'),
      'docs/plan/change/three.yaml': 'nonsense: true\n',
      'docs/plan/change/nul.yaml': 'title: "a\\0b"\nfacts: {}\n',
      'docs/plan/change/loop.yaml': 'title: loop\nfacts: &a\n  self: *a\n',
      'docs/plan/change/plan.md': 'no frontmatter\n',
    })
    expect(await sync()).toMatchObject({ broken: [], errors: [] })
    let found = await rows()
    expect(found.get('one')).toMatchObject({ head: { title: 'one' }, paths: ['a.ts'], open: true })
    expect(found.get('one')?.parseError).toContain('line')
    expect(found.get('two')).toMatchObject({ head: { title: 'two, again' }, parseError: null })
    expect(found.get('three')).toMatchObject({ head: null, facts: null })
    expect(found.get('three')?.parseError).toContain('title')
    expect(found.get('nul')?.parseError).toContain('NUL')
    expect(found.get('loop')).toMatchObject({ head: null, facts: null })
    expect(await store.plans('app')).toMatchObject([
      { product: 'a product', title: 'The change', chunks: { Launch: ['one', 'two'] } },
    ])
    expect((await store.plans('app'))[0]?.parseError).toContain('frontmatter')
    // only the broken files are read again: one, three, nul, loop and plan.md
    blobsRead = 0
    await sync()
    expect(blobsRead).toBe(5)

    // a deleted row file stays as a closed row; one key in two files marks that row until one is gone
    await commit(path, {
      'docs/plan/change/three.yaml': null,
      'docs/plan/change/nul.yaml': null,
      'docs/plan/change/loop.yaml': null,
      'docs/plan/other/two.yaml': rowFile('a second two'),
    })
    await sync()
    found = await rows()
    expect(found.get('three')).toMatchObject({ open: false })
    expect(found.get('two')).toMatchObject({ plan: 'change', head: { title: 'two, again' } })
    expect(found.get('two')?.parseError).toContain('docs/plan/other/two.yaml')
    await commit(path, { 'docs/plan/other/two.yaml': null })
    await sync()
    expect((await rows()).get('two')).toMatchObject({ parseError: null, open: true })

    // a key in both layouts: a plan error naming both files, and the last valid docs/plan.yaml stays in force
    await commit(path, { 'docs/plan.yaml': legacy('old', 'two', 'new') })
    const refused = await sync()
    expect(refused.broken).toMatchObject([{ project: 'app', file: 'docs/plan.yaml' }])
    expect(refused.broken[0]?.message).toContain('docs/plan.yaml')
    expect(refused.broken[0]?.message).toContain('docs/plan/change/two.yaml')
    const [stored] = await store.projects()
    expect(stored?.plan?.rows.map((r) => r.key)).toEqual(['old'])
    expect(stored?.planError?.message).toContain('docs/plan/change/two.yaml')

    // a new row file of a legacy key is not stored
    await commit(path, { 'docs/plan.yaml': legacy('old'), 'docs/plan/change/old.yaml': rowFile('old again') })
    expect((await sync()).broken).toHaveLength(1)
    expect((await rows()).has('old')).toBe(false)
    await commit(path, { 'docs/plan/change/old.yaml': null })
    expect((await sync()).broken).toEqual([])

    // the whole plan gone from the branch (a push that replaced the tree): a read failure, nothing stored changes
    const before = [await store.plans('app'), await rows(), await store.projects()]
    await commit(path, { 'project.yaml': null, 'docs/plan.yaml': null })
    await rm(join(path, 'docs/plan'), { recursive: true })
    await git(path, 'commit', '-q', '-am', 'tree replaced')
    const wiped = await sync()
    expect(wiped.errors).toHaveLength(1)
    expect(wiped.errors[0]).toContain('docs/plan is gone')
    expect([await store.plans('app'), await rows(), await store.projects()]).toEqual(before)
    await git(path, 'revert', '--no-edit', 'HEAD', 'HEAD~1')

    // the folder gone, docs/plan.yaml there: the plan goes, its rows stay closed
    await rm(join(path, 'docs/plan'), { recursive: true })
    await git(path, 'commit', '-q', '-am', 'no folder')
    await sync()
    expect(await store.plans('app')).toEqual([])
    expect([...(await rows()).values()].every((r) => !r.open)).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
    await world.stop()
  }
}, 60_000)

test('a plan stored without its title or about is read again once: its blob is not known', () => {
  expect(knownBlobs([plan], [])).toEqual(new Map([['docs/plan/change/plan.md', 'blob-1']]))
  expect(knownBlobs([{ ...plan, title: null }], [])).toEqual(new Map())
  expect(knownBlobs([{ ...plan, about: null }], [])).toEqual(new Map())
  expect(knownBlobs([{ ...plan, name: null }], [])).toEqual(new Map([['docs/plan/change/plan.md', 'blob-1']]))
})

test('the kept plan rows and projects follow every write, and an unchanged project is written at most once a minute', async () => {
  const db = await startTestCluster()
  try {
    await migrate(db.sql, await loadMigrations())
    const store = postgresPlanningStore(db.sql)
    expect(await store.planRows()).toEqual([])
    await store.savePlanRow(row)
    expect(await store.planRows()).toEqual([row])
    // the same time, another blob: only the content tells the two apart
    await store.savePlanRow({ ...row, blob: 'row-blob-2', facts: { why: 'since' } })
    expect(await store.planRows()).toMatchObject([{ blob: 'row-blob-2', facts: { why: 'since' } }])
    await store.removePlanRow({ project: 'sample', key: 'ch-one' })
    expect(await store.planRows()).toEqual([])

    const seed = {
      name: 'sample',
      repo: '/w/sample',
      source: 'defaults' as const,
      project: defaultProject('sample'),
      projectSha: null,
      projectError: null,
      projectWarnings: [],
      plan: null,
      planSha: null,
      planError: null,
      planWarnings: [],
      branch: 'main',
      syncedAt: at,
    }
    const after = (ms: number) => new Date(at.getTime() + ms)
    const written = async () => (await db.sql`SELECT xmin::text AS x, synced_at FROM factory.planning_projects`)[0]
    await store.saveProject(seed)
    const first = await written()
    await store.saveProject({ ...seed, syncedAt: after(10_000) })
    expect(await written()).toEqual(first)
    expect(await store.projects()).toMatchObject([{ projectWarnings: [], syncedAt: at }])
    await store.saveProject({ ...seed, projectWarnings: ['clamped'], syncedAt: after(20_000) })
    expect(await store.projects()).toMatchObject([{ projectWarnings: ['clamped'] }])
    await store.saveProject({ ...seed, projectWarnings: ['clamped'], syncedAt: after(90_000) })
    expect((await store.projects())[0]?.syncedAt).toEqual(after(90_000))
  } finally {
    await db.stop()
  }
})
