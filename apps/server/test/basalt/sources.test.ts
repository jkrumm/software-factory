import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    await commit('basalt-config 1.1.2')
    await git(dir, 'tag', 'basalt-config@1.1.2')
    await commit('server feat')
    await git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    await git(dir, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    sources = createBasaltSources({ repos: { locate: async () => ok(dir) } })
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('basalt-server counts its commits from basalt-server@1.7.0, past a later basalt-config tag', async () => {
    const read = await sources.library('basalt-server', 'basalt-server')
    expect(read).toEqual(ok({ tag: 'basalt-server@1.7.0', commitsPast: 3, fragments: 0 }))
  })

  test("a library with no tag of its own reads no tag, not another package's", async () => {
    const read = await sources.library('basalt-server', 'basalt-ui')
    expect(read).toEqual(ok({ tag: null, commitsPast: 0, fragments: 0 }))
  })

  test('basalt-config counts its commits from its own newest tag', async () => {
    const read = await sources.library('basalt-server', 'basalt-config')
    expect(read).toEqual(ok({ tag: 'basalt-config@1.1.2', commitsPast: 1, fragments: 0 }))
  })
})
