import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBasaltSources } from '../../src/adapters/basalt/sources.ts'
import { ok } from '../../src/kernel/result.ts'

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

describe('a library read of a repo that publishes two packages', () => {
  let dir: string
  let sources: ReturnType<typeof createBasaltSources>

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'factory-basalt-lag-'))
    await git(dir, 'init', '-q', '-b', 'main')
    const commit = async (message: string) => {
      await git(dir, 'commit', '-q', '--allow-empty', '-m', message)
    }
    await commit('basalt-server 1.7.0')
    await git(dir, 'tag', 'basalt-server@1.7.0')
    await commit('server fix')
    await mkdir(join(dir, 'packages/server'), { recursive: true })
    await writeFile(join(dir, 'packages/server/a.ts'), 'a')
    await git(dir, 'add', '.')
    await commit('server code')
    await commit('basalt-config 1.1.2')
    await git(dir, 'tag', 'basalt-config@1.1.2')
    await commit('server feat')
    await mkdir(join(dir, 'packages/basalt-config'), { recursive: true })
    await writeFile(join(dir, 'packages/basalt-config/a.json'), '{}')
    await git(dir, 'add', '.')
    await commit('config fix')
    await git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    sources = createBasaltSources({ repos: { locate: async () => ok(dir) } })
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test("basalt-server counts the commits under its directory past basalt-server@1.7.0, and none of basalt-config's", async () => {
    const read = await sources.library('basalt-server', 'basalt-server')
    expect(read).toEqual(ok({ tag: 'basalt-server@1.7.0', commitsPast: 1, fragments: 0, countsSinceTag: true }))
  })

  test("unreleased holds only the commits under the package's directory", async () => {
    const server = await sources.unreleased('basalt-server', 'basalt-server')
    expect(server.ok && server.value).toHaveLength(1)
    const config = await sources.unreleased('basalt-server', 'basalt-config')
    expect(config.ok && config.value).toHaveLength(1)
  })

  test("a library with no tag of its own reads no tag, not another package's", async () => {
    const read = await sources.library('basalt-server', 'basalt-ui')
    expect(read).toEqual(ok({ tag: null, commitsPast: 0, fragments: 0, countsSinceTag: true }))
  })

  test('basalt-config counts its commits from its own newest tag', async () => {
    const read = await sources.library('basalt-server', 'basalt-config')
    expect(read).toEqual(ok({ tag: 'basalt-config@1.1.2', commitsPast: 1, fragments: 0, countsSinceTag: true }))
  })
})

const fragment = (project: string | null, body: string) =>
  `${project === null ? '' : `project: ${project}\n`}kind: Added\nbody: ${body}\n`

describe('the changie fragments a library read counts', () => {
  const dirs: string[] = []

  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  })

  /** A repo on origin's default branch: each step writes its files, commits them, and tags when it names a tag. */
  const repoWith = async (steps: { files?: Record<string, string>; renames?: [string, string][]; tag?: string }[]) => {
    const dir = await mkdtemp(join(tmpdir(), 'factory-basalt-fragments-'))
    dirs.push(dir)
    await git(dir, 'init', '-q', '-b', 'main')
    for (const [index, step] of steps.entries()) {
      for (const [path, text] of Object.entries(step.files ?? {})) {
        await mkdir(join(dir, dirname(path)), { recursive: true })
        await writeFile(join(dir, path), text)
      }
      for (const [from, to] of step.renames ?? []) {
        await mkdir(join(dir, dirname(to)), { recursive: true })
        await git(dir, 'mv', from, to)
      }
      await git(dir, 'add', '-A')
      await git(dir, 'commit', '-q', '--allow-empty', '-m', `step ${index}`)
      if (step.tag) await git(dir, 'tag', step.tag)
    }
    await git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    return createBasaltSources({ repos: { locate: async () => ok(dir) } })
  }

  const unreleased = (name: string) => `.changes/unreleased/Added-${name}.yaml`

  test('a fragment committed before the tag is not counted, one after it is', async () => {
    const sources = await repoWith([
      {
        files: {
          [unreleased('1')]: fragment('basalt-server', 'one'),
          [unreleased('2')]: fragment('basalt-server', 'two'),
          [unreleased('3')]: fragment('basalt-server', 'three'),
        },
        tag: 'basalt-server@1.0.0',
      },
      { files: { [unreleased('4')]: fragment('basalt-server', 'four') } },
    ])
    const read = await sources.library('basalt-server', 'basalt-server')
    expect(read).toEqual(ok({ tag: 'basalt-server@1.0.0', commitsPast: 0, fragments: 1, countsSinceTag: true }))
  })

  test('after the tag, each library counts its own fragments past its own tag', async () => {
    const sources = await repoWith([
      { files: { [unreleased('1')]: fragment('basalt-server', 'one') }, tag: 'basalt-server@1.0.0' },
      { files: { [unreleased('2')]: fragment('basalt-config', 'config') }, tag: 'basalt-config@1.0.0' },
      {
        files: {
          [unreleased('3')]: fragment('basalt-server', 'server'),
          [unreleased('4')]: fragment('basalt-config', 'config again'),
        },
      },
    ])
    expect(await sources.library('basalt-server', 'basalt-server')).toEqual(
      ok({ tag: 'basalt-server@1.0.0', commitsPast: 0, fragments: 1, countsSinceTag: true }),
    )
    expect(await sources.library('basalt-server', 'basalt-config')).toEqual(
      ok({ tag: 'basalt-config@1.0.0', commitsPast: 0, fragments: 1, countsSinceTag: true }),
    )
  })

  test('a repo with no tag counts every fragment of its project and every fragment naming none', async () => {
    const sources = await repoWith([
      {
        files: {
          [unreleased('1')]: fragment('basalt-server', 'server'),
          [unreleased('2')]: fragment('basalt-config', 'config'),
          [unreleased('3')]: fragment(null, 'single project'),
        },
      },
    ])
    expect(await sources.library('basalt-server', 'basalt-config')).toEqual(
      ok({ tag: null, commitsPast: 0, fragments: 2, countsSinceTag: true }),
    )
  })

  test('a fragment renamed after the tag is counted under its new name', async () => {
    const sources = await repoWith([
      { files: { [unreleased('1')]: fragment('basalt-server', 'one') }, tag: 'basalt-server@1.0.0' },
      { renames: [[unreleased('1'), unreleased('1-fixed')]] },
    ])
    expect(await sources.library('basalt-server', 'basalt-server')).toEqual(
      ok({ tag: 'basalt-server@1.0.0', commitsPast: 0, fragments: 1, countsSinceTag: true }),
    )
  })

  test("a fragment in a nested package's changie dir is counted past the tag like a root one", async () => {
    const sources = await repoWith([
      {
        files: { 'packages/server/.changes/unreleased/Added-1.yaml': fragment('basalt-server', 'one') },
        tag: 'basalt-server@1.0.0',
      },
      { files: { 'packages/server/.changes/unreleased/Added-2.yaml': fragment('basalt-server', 'two') } },
    ])
    expect(await sources.library('basalt-server', 'basalt-server')).toEqual(
      ok({ tag: 'basalt-server@1.0.0', commitsPast: 1, fragments: 1, countsSinceTag: true }),
    )
  })
})
