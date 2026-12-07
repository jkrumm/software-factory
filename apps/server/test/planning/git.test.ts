import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gitProjectSource } from '../../src/adapters/planning/git-projects.ts'
import { MAX_PROJECT_BYTES } from '@software-factory/contract/project'
import { value } from './support.ts'

let root: string
let realRoot: string

const git = async (cwd: string, ...args: string[]) => {
  const proc = Bun.spawn(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })
  const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
  return out
}

/** A repo with its files committed on `main`. */
async function repo(name: string, files: Record<string, string>, branch = 'main'): Promise<string> {
  const path = join(root, name)
  await mkdir(path, { recursive: true })
  await git(path, 'init', '-q', '-b', branch)
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(path, file, '..'), { recursive: true })
    await writeFile(join(path, file), text)
  }
  await git(path, 'add', '-A')
  await git(path, 'commit', '-q', '-m', 'init')
  return path
}

beforeAll(async () => {
  root = await mkdtemp('/tmp/factory-roots-')
  realRoot = await realpath(root)
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const source = () => gitProjectSource({ roots: [root], timeoutMs: 20_000 })

describe('the git source', () => {
  test('reads project.yaml and docs/plan.yaml from the default branch, not from the working tree', async () => {
    const path = await repo('app', {
      'project.yaml': 'apiVersion: factory/v2\nname: app\nleads: 2\n',
      'docs/plan.yaml': 'version: 1\nrows:\n  - { key: a, title: A, facts: { why: y } }\n',
    })
    await writeFile(join(path, 'project.yaml'), 'apiVersion: factory/v2\nname: app\nleads: 5\n')
    await git(path, 'checkout', '-q', '-b', 'feature')
    const read = value(await source().read({ directory: 'app', path }, { fetch: false }))
    expect(read.branch).toBe('main')
    expect(read.project).toMatchObject({ state: 'text', value: { name: 'app', leads: 2 } })
    expect(read.plan).toMatchObject({ state: 'text', value: { version: 1 } })
  })

  test('project.yaml is ahead only of an older release of its own repo', async () => {
    // one level down, so `discover` over the shared root does not list it
    const path = await repo('releases/self', { 'project.yaml': 'apiVersion: factory/v2\nname: self\n' })
    const first = (await git(path, 'rev-parse', 'HEAD')).trim()
    await writeFile(join(path, 'project.yaml'), 'apiVersion: factory/v2\nname: self\nleads: 2\n')
    await git(path, 'commit', '-q', '-am', 'a new key')
    const second = (await git(path, 'rev-parse', 'HEAD')).trim()
    const ahead = async (release: string) => {
      const built = gitProjectSource({ roots: [root], timeoutMs: 20_000, release })
      return value(await built.read({ directory: 'self', path }, { fetch: false })).projectAheadOfRelease ?? false
    }
    expect(await ahead(first)).toBe(true)
    expect(await ahead(second)).toBe(false)
    // another repo's commit, and a server with no sha of its own, even where a branch has that name
    await git(path, 'branch', 'dev', first)
    expect(await ahead('0'.repeat(40))).toBe(false)
    expect(await ahead('dev')).toBe(false)
  })

  test('no files is absent; a file that is not YAML, is a symlink or is too large is unreadable with the reason', async () => {
    const empty = await repo('empty', { 'README.md': 'hi' })
    expect(value(await source().read({ directory: 'empty', path: empty }, { fetch: false }))).toMatchObject({
      project: { state: 'absent' },
      plan: { state: 'absent' },
    })
    const bad = await repo('bad', {
      'project.yaml': 'a: 1\na: 2\n',
      'docs/plan.yaml': 'x'.repeat(10),
    })
    const read = value(await source().read({ directory: 'bad', path: bad }, { fetch: false }))
    expect(read.project).toMatchObject({ state: 'unreadable', message: expect.stringContaining('DUPLICATE_KEY') })
    const big = await repo('big', { 'project.yaml': `# ${'x'.repeat(MAX_PROJECT_BYTES)}\n` })
    expect(value(await source().read({ directory: 'big', path: big }, { fetch: false })).project).toMatchObject({
      state: 'unreadable',
      message: expect.stringContaining('larger than'),
    })
    const linked = await repo('linked', { 'real.yaml': 'apiVersion: factory/v2\nname: linked\n' })
    await symlink('real.yaml', join(linked, 'project.yaml'))
    await git(linked, 'add', '-A')
    await git(linked, 'commit', '-q', '-m', 'link')
    expect(value(await source().read({ directory: 'linked', path: linked }, { fetch: false })).project).toMatchObject({
      state: 'unreadable',
      message: 'project.yaml is not a regular file',
    })
  })

  test('the default branch is master when there is no main; a repo with neither cannot be read', async () => {
    const old = await repo('old', { 'project.yaml': 'apiVersion: factory/v2\nname: old\n' }, 'master')
    expect(value(await source().read({ directory: 'old', path: old }, { fetch: false })).branch).toBe('master')
    const odd = await repo('odd', { x: '1' }, 'trunk')
    expect(await source().read({ directory: 'odd', path: odd }, { fetch: false })).toMatchObject({
      ok: false,
      error: { kind: 'gone', detail: expect.stringContaining('no default branch') },
    })
  })

  test('discover finds the repos under the roots that carry a project.yaml; resolve maps a name, a path or a worktree to its repo', async () => {
    const found = value(await source().discover())
    expect(found.map((r) => r.directory).sort()).toEqual(['app', 'bad', 'big', 'linked', 'old'])
    expect(found.find((r) => r.directory === 'app')?.path).toBe(join(realRoot, 'app'))
    expect(value(await source().resolve('app'))).toEqual({ directory: 'app', path: join(realRoot, 'app') })
    expect(value(await source().resolve(join(root, 'app', '.claude', 'worktrees', 'x')))).toBeNull()
    await mkdir(join(root, 'app', '.claude', 'worktrees', 'x'), { recursive: true })
    expect(value(await source().resolve(join(root, 'app', '.claude', 'worktrees', 'x')))).toEqual({
      directory: 'app',
      path: join(realRoot, 'app'),
    })
    expect(value(await source().resolve('nothing'))).toBeNull()
    expect(value(await source().resolve('/etc'))).toBeNull()
  })
})

describe('a branch’s own project file', () => {
  test('is read from origin/<branch> as last fetched; a branch or a file origin lacks is absent', async () => {
    const path = await repo('based', { 'project.yaml': 'apiVersion: factory/v2\nname: based\nleads: 3\n' })
    await git(path, 'update-ref', 'refs/remotes/origin/v1', 'HEAD')
    await writeFile(join(path, 'project.yaml'), 'apiVersion: factory/v2\nname: based\nleads: 5\n')
    await git(path, 'commit', '-q', '-am', 'local only')
    const at = { directory: 'based', path }
    expect(value(await source().projectOn(at, 'v1'))).toMatchObject({ state: 'text', value: { leads: 3 } })
    expect(value(await source().projectOn(at, 'v2'))).toEqual({ state: 'absent' })
  })
})

describe('a host-local project file', () => {
  test('is read beside the committed one, found by discover for a repo with none, and unreadable when it is not a file', async () => {
    const own = await realpath(await mkdtemp('/tmp/factory-local-'))
    const projects = join(own, 'projects')
    try {
      await mkdir(join(own, 'roots'), { recursive: true })
      await mkdir(projects, { recursive: true })
      const make = async (name: string, files: Record<string, string>) => {
        const path = join(own, 'roots', name)
        await mkdir(path, { recursive: true })
        await git(path, 'init', '-q', '-b', 'main')
        await writeFile(join(path, 'README.md'), 'hi')
        for (const [file, text] of Object.entries(files)) await writeFile(join(path, file), text)
        await git(path, 'add', '-A')
        await git(path, 'commit', '-q', '-m', 'init')
        return { directory: name, path }
      }
      const team = await make('team', {})
      const both = await make('both', { 'project.yaml': 'apiVersion: factory/v2\nname: both\n' })
      const plain = await make('plain', {})
      await writeFile(join(projects, 'team.yaml'), 'apiVersion: factory/v2\nname: team\nship: [{ via: pr }]\n')
      await writeFile(join(projects, 'both.yaml'), 'apiVersion: factory/v2\nname: both\nleads: 2\n')
      const local = gitProjectSource({ roots: [join(own, 'roots')], projectsDir: projects, timeoutMs: 20_000 })
      expect(value(await local.discover()).map((r) => r.directory)).toEqual(['both', 'team'])
      expect(value(await local.read(team, { fetch: false }))).toMatchObject({
        project: { state: 'absent' },
        hostFile: { state: 'text', value: { name: 'team', ship: [{ via: 'pr' }] } },
      })
      expect(value(await local.read(both, { fetch: false }))).toMatchObject({
        project: { state: 'text' },
        hostFile: { state: 'text', value: { leads: 2 } },
      })
      expect(value(await local.read(plain, { fetch: false })).hostFile).toEqual({ state: 'absent' })
      await mkdir(join(projects, 'plain.yaml'))
      expect(value(await local.read(plain, { fetch: false })).hostFile).toMatchObject({
        state: 'unreadable',
        message: 'plain.yaml is not a regular file',
      })
      await rm(join(projects, 'plain.yaml'), { recursive: true })
      await writeFile(join(projects, 'plain.yaml'), 'a: 1\na: 2\n')
      expect(value(await local.read(plain, { fetch: false })).hostFile).toMatchObject({
        state: 'unreadable',
        message: expect.stringContaining('DUPLICATE_KEY'),
      })
      const none = gitProjectSource({ roots: [join(own, 'roots')], timeoutMs: 20_000 })
      expect(value(await none.discover()).map((r) => r.directory)).toEqual(['both'])
      expect(value(await none.read(team, { fetch: false })).hostFile).toEqual({ state: 'absent' })
    } finally {
      await rm(own, { recursive: true, force: true })
    }
  })
})

describe('the plan folder', () => {
  test('lists the folder at the branch commit and reads only the blobs not known', async () => {
    const path = await repo('folders/app', {
      'docs/plan/change/plan.md': 'x',
      'docs/plan/change/a.yaml': 'title: A\n',
      'docs/plan/change/done/b.yaml': 'title: B\n',
      'docs/plan/change/notes.md': 'not a plan file',
      'docs/plan/change/big.yaml': 'x'.repeat(70_000),
    })
    await symlink('a.yaml', join(path, 'docs/plan/change/link.yaml'))
    await git(path, 'add', '-A')
    await git(path, 'commit', '-q', '-m', 'a link')
    const ref = { directory: 'app', path }
    const first = value(await source().read(ref, { fetch: false })).folder
    expect(first?.commit).toBe((await git(path, 'rev-parse', 'HEAD')).trim())
    expect(first?.files.map((file) => [file.path.slice('docs/plan/change/'.length), file.state])).toEqual([
      ['a.yaml', 'text'],
      ['big.yaml', 'unreadable'],
      ['done/b.yaml', 'text'],
      ['link.yaml', 'unreadable'],
      ['plan.md', 'text'],
    ])
    const known = new Map(first?.files.map((file) => [file.path, file.blob]))
    const again = value(await source().read(ref, { fetch: false, known })).folder
    expect(again?.files.every((file) => file.state === 'unchanged')).toBe(true)
  })
})

describe('an allowed repo outside the roots', () => {
  test('discover and resolve see it and its worktrees, and no sibling of it', async () => {
    const outside = await mkdtemp('/tmp/factory-allow-')
    try {
      const real = await realpath(outside)
      const files = { 'project.yaml': 'apiVersion: factory/v2\nname: x\nleads: 1\n' }
      for (const name of ['workrepo', 'product']) {
        const path = join(outside, name)
        await mkdir(path, { recursive: true })
        await git(path, 'init', '-q', '-b', 'main')
        await writeFile(join(path, 'project.yaml'), files['project.yaml'])
        await git(path, 'add', '-A')
        await git(path, 'commit', '-q', '-m', 'init')
      }
      const allowed = gitProjectSource({ roots: [root], allow: [join(outside, 'workrepo')], timeoutMs: 20_000 })
      expect(value(await allowed.discover()).map((r) => r.directory)).toContain('workrepo')
      expect(value(await allowed.discover()).map((r) => r.directory)).not.toContain('product')
      const workrepo = { directory: 'workrepo', path: join(real, 'workrepo') }
      expect(value(await allowed.resolve('workrepo'))).toEqual(workrepo)
      expect(value(await allowed.resolve(join(outside, 'workrepo')))).toEqual(workrepo)
      await mkdir(join(outside, 'workrepo', '.claude', 'worktrees', 'x'), { recursive: true })
      expect(value(await allowed.resolve(join(outside, 'workrepo', '.claude', 'worktrees', 'x')))).toEqual(workrepo)
      expect(value(await allowed.resolve(join(outside, 'product')))).toBeNull()
      expect(value(await source().resolve(join(outside, 'workrepo')))).toBeNull()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})

describe('a linked worktree', () => {
  test('beside its repo is not a project: discover lists the repo once, resolve and present refuse the worktree', async () => {
    const own = await realpath(await mkdtemp('/tmp/factory-worktree-'))
    try {
      const path = join(own, 'app')
      await mkdir(path, { recursive: true })
      await git(path, 'init', '-q', '-b', 'main')
      await writeFile(join(path, 'project.yaml'), 'apiVersion: factory/v2\nname: app\n')
      await git(path, 'add', '-A')
      await git(path, 'commit', '-q', '-m', 'init')
      const worktree = join(own, 'app-plan-tune')
      await git(path, 'worktree', 'add', '-q', '-b', 'tune', worktree)
      const beside = gitProjectSource({ roots: [own], timeoutMs: 20_000 })
      expect(value(await beside.discover()).map((r) => r.directory)).toEqual(['app'])
      expect(value(await beside.resolve('app-plan-tune'))).toBeNull()
      expect(value(await beside.resolve(worktree))).toBeNull()
      expect(value(await beside.resolve('app'))).toEqual({ directory: 'app', path })
      expect(await beside.present(path)).toBe(true)
      expect(await beside.present(worktree)).toBe(false)
      expect(await beside.present(join(own, 'gone'))).toBe(false)
    } finally {
      await rm(own, { recursive: true, force: true })
    }
  })
})
