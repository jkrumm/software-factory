import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gitProjectSource } from '../../src/adapters/planning/git-projects.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { runProcess, type Run } from '../../src/adapters/process.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { startWorld, value, type World } from './support.ts'

let world: World
let root: string
beforeAll(async () => {
  world = await startWorld()
  root = await realpath(await mkdtemp('/tmp/factory-roadmap-'))
})
afterAll(async () => {
  await world.stop()
  await rm(root, { recursive: true, force: true })
})

const file = (outcome: string) =>
  `---\nname: Own\noutcome: ${outcome}\nwindow: {from: '2027-01', to: '2027-03'}\nplans: [sample/a, other/b]\n---\nWhy.\n`

const git = async (cwd: string, ...args: string[]) => {
  const proc = Bun.spawn(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    stdout: 'ignore',
    stderr: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })
  const [err, code] = await Promise.all([proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
}

test('the sync keeps one row per initiative file of docs/roadmap', async () => {
  const repo = join(root, 'sample')
  const commit = async (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(repo, name, '..'), { recursive: true })
      await writeFile(join(repo, name), text)
    }
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-qm', 'change')
  }
  await mkdir(repo, { recursive: true })
  await git(repo, 'init', '-q', '-b', 'main')
  await commit({
    'project.yaml': 'apiVersion: factory/v2\nname: sample\n',
    'docs/roadmap/own.md': file('It runs.'),
    'docs/roadmap/x/y.md': file('Nested.'),
  })

  const calls: string[][] = []
  const run: Run = (cmd, timeoutMs, options) => {
    calls.push([...cmd])
    return runProcess(cmd, timeoutMs, options)
  }
  /** a new source each time: no blob text is kept from the sync before */
  const sync = async () => {
    calls.length = 0
    const source = gitProjectSource({ roots: [root], timeoutMs: 20_000, run })
    value(await syncProjects({ ...world.deps, source }, { fetch: false }))
    return postgresPlanningStore(world.db.sql).initiatives()
  }
  const blobsRead = () => calls.filter((cmd) => cmd.includes('cat-file') && cmd.includes('blob')).length

  const stored = await sync()
  expect(stored).toMatchObject([
    {
      id: 'sample/own',
      project: 'sample',
      slug: 'own',
      name: 'Own',
      outcome: 'It runs.',
      window: { from: '2027-01', to: '2027-03' },
      plans: ['sample/a', 'other/b'],
      parseError: null,
    },
  ])
  expect(stored).toHaveLength(1)

  // only project.yaml is read again
  expect(await sync()).toEqual(stored)
  expect(blobsRead()).toBe(1)

  await commit({ 'docs/roadmap/own.md': 'no frontmatter\n', 'docs/roadmap/new.md': 'none either\n' })
  const broken = await sync()
  expect(broken).toMatchObject([
    { id: 'sample/new', name: null, outcome: null, window: null, plans: null },
    { id: 'sample/own', name: 'Own', outcome: 'It runs.', plans: ['sample/a', 'other/b'] },
  ])
  expect(broken.map((one) => one.parseError)).toEqual([
    expect.stringContaining('frontmatter'),
    expect.stringContaining('frontmatter'),
  ])

  await rm(join(repo, 'docs/roadmap'), { recursive: true })
  await commit({})
  expect(await sync()).toEqual([])
})
