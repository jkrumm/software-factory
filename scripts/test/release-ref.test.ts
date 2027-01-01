// scans: .github/workflows
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { GREEN_BRANCH, runsOnPush } from '../../packages/contract/src/landing.ts'
import { $ } from 'bun'

/** Which branch a deploy releases: `green` with `deploy.cadence`, else master (scripts/release-ref.sh). */
const ROOT = join(import.meta.dir, '..', '..')
const GIT = ['-c', 'user.email=t@example.com', '-c', 'user.name=t']
let work = ''
let n = 0

beforeAll(async () => {
  work = await mkdtemp('/tmp/factory-release-ref-')
})
afterAll(() => rm(work, { recursive: true, force: true }))

const git = async (dir: string, ...args: string[]) => (await $`git -C ${dir} ${GIT} ${args}`.quiet().text()).trim()

/** A clone whose master is one commit past `green` (where it has one). */
async function repo(input: { yaml: string; green: boolean }) {
  const origin = join(work, `origin-${++n}.git`)
  const clone = join(work, `clone-${n}`)
  await $`git init --quiet --bare -b master ${origin}`.quiet()
  await $`git clone --quiet ${origin} ${clone}`.quiet()
  await git(clone, 'checkout', '--quiet', '-b', 'master')
  await writeFile(join(clone, 'project.yaml'), input.yaml)
  await git(clone, 'add', 'project.yaml')
  await git(clone, 'commit', '--quiet', '-m', 'one')
  const green = await git(clone, 'rev-parse', 'HEAD')
  await git(clone, 'commit', '--quiet', '--allow-empty', '-m', 'two')
  await git(clone, 'push', '--quiet', 'origin', 'master', ...(input.green ? [`${green}:refs/heads/green`] : []))
  await git(clone, 'fetch', '--quiet', 'origin')
  return { clone, green, master: await git(clone, 'rev-parse', 'HEAD') }
}

const releaseRef = async (dir: string, how: 'local' | 'remote') => {
  const done =
    await $`bash -c 'source "$1"; release_ref "$2" "$3"' _ ${join(ROOT, 'scripts', 'release-ref.sh')} ${dir} ${how}`
      .quiet()
      .nothrow()
  return done.exitCode === 0 ? done.stdout.toString().trim() : `exit ${done.exitCode}`
}

const CADENCE = 'deploy:\n  mode: make\n  cadence: 2h\n'
const NONE = 'deploy:\n  mode: make\n'

describe('the released branch', () => {
  test('green with a cadence and the branch; master without either', async () => {
    const cases = [
      { yaml: CADENCE, green: true, want: 'green' },
      { yaml: CADENCE, green: false, want: 'master' },
      { yaml: NONE, green: true, want: 'master' },
    ]
    for (const { want, ...input } of cases) {
      const { clone } = await repo(input)
      expect([await releaseRef(clone, 'local'), await releaseRef(clone, 'remote')]).toEqual([want, want])
    }
  })

  test('a project.yaml or an origin that cannot be read is no answer', async () => {
    const broken = await repo({ yaml: 'deploy: [', green: true })
    expect(await releaseRef(broken.clone, 'remote')).toBe('exit 1')
    const gone = await repo({ yaml: CADENCE, green: true })
    await git(gone.clone, 'remote', 'set-url', 'origin', join(work, 'no-such.git'))
    expect(await releaseRef(gone.clone, 'remote')).toBe('exit 1')
  })

  /** `DRY_RUN=1 make deploy` from a repo that holds this tree's deploy scripts. */
  async function plan(yaml: string): Promise<{ out: string; green: string; master: string }> {
    const made = await repo({ yaml, green: true })
    await $`cp -R ${join(ROOT, 'scripts')} ${join(ROOT, 'deploy')} ${made.clone}`.quiet()
    // launchd's tools and the secrets shim: a plan reaches none of them, and Linux has neither launchctl nor plutil
    const bin = join(work, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    for (const tool of ['launchctl', 'plutil', 'secrets-run']) {
      await writeFile(join(bin, tool), '#!/bin/bash\nexit 0\n', { mode: 0o755 })
    }
    const done = await $`bash ${join(made.clone, 'scripts', 'deploy.sh')}`
      .env({
        ...process.env,
        DRY_RUN: '1',
        FACTORY_REF: '',
        HOME: work,
        FACTORY_ENV_FILE: join(work, 'no-env'),
        PATH: `${bin}:${process.env.PATH}`,
      })
      .quiet()
      .nothrow()
    return { ...made, out: `${done.stdout.toString()}${done.stderr.toString()}` }
  }

  test('DRY_RUN=1 make deploy plans the commit of green with a cadence, the newest master without', async () => {
    const held = await plan(CADENCE)
    expect(held.out).toContain(`would deploy ${held.green.slice(0, 12)}`)
    const newest = await plan(NONE)
    expect(newest.out).toContain(`would deploy ${newest.master.slice(0, 12)}`)
  })

  test('no workflow of this repo starts on a push to green', async () => {
    const dir = join(ROOT, '.github', 'workflows')
    for (const file of await readdir(dir)) {
      expect([file, runsOnPush(await Bun.file(join(dir, file)).text(), GREEN_BRANCH)]).toEqual([file, false])
    }
  })
})
