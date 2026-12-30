import { afterEach, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { endHost, git, home, startHost, step, worktree, write } from './fake-host.ts'

/** The git a step host runs itself, real, over the scripts and the push of whole steps: it is told where the repository is. */
beforeEach(startHost)
afterEach(endHost)

const repo = (...path: string[]): string => join(home, 'factory-steps/p.git', ...path)
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
const contents = (dir: string): string[] => files(dir).map((path) => `${path} ${readFileSync(path, 'latin1')}`)
/** A box's release is not waited for: its refs go shortly after the run. */
const endedRefs = async (): Promise<void> => {
  for (let tries = 0; tries < 100 && files(repo('refs/steps')).length > 0; tries += 1) await Bun.sleep(100)
  expect(files(repo('refs/steps'))).toEqual([])
}
/** Hooks of a repository that write their own name to `to` in the home. */
const hooks = (dir: string, to: string): void => {
  mkdirSync(join(dir, 'hooks'), { recursive: true })
  for (const name of ['post-checkout', 'post-receive'])
    writeFileSync(join(dir, 'hooks', name), `#!/bin/sh\necho ${name} >> "${home}/${to}"\n`, { mode: 0o755 })
}
const ran = (from: string): string[] => {
  const path = join(home, from)
  if (!existsSync(path)) return []
  const names = readFileSync(path, 'utf8').trim().split('\n')
  rmSync(path)
  return [...new Set(names)].sort()
}

test('every git of the host works on the repository it names, whatever its files say', async () => {
  const ownContainer = { box: false }
  expect((await step('true', ownContainer)).run.exitCode).toBe(0)
  const other = join(home, 'other.git')
  git(home, 'init', '-q', '--bare', other)
  hooks(repo(), 'own')
  hooks(other, 'others')
  const before = contents(other)
  // a repository made ready before the packing was turned off
  const config = readFileSync(repo('config'), 'utf8')
  writeFileSync(repo('config'), config.replace(/\[gc\]\n\s*auto = 0\n/, ''))
  expect(readFileSync(repo('config'), 'utf8')).not.toBe(config)
  const point = (): void => {
    writeFileSync(repo('commondir'), `${other}\n`)
    writeFileSync(repo('worktrees/1/commondir'), `${other}\n`)
    writeFileSync(join(home, 'factory-steps/p/1/.git'), `gitdir: ${other}\n`)
  }

  // the slot's copy kept
  point()
  write('a.txt', 'two\n')
  expect((await step('true', ownContainer)).run.exitCode).toBe(0)
  expect(readFileSync(join(home, 'factory-steps/p/1/a.txt'), 'utf8')).toBe('two\n')
  expect(readFileSync(repo('config'), 'utf8')).toMatch(/\[gc\]\n\s*auto = 0\n/)
  expect(ran('own')).toEqual(['post-checkout', 'post-receive'])
  expect(files(repo('refs/steps'))).toEqual([])

  // and made again
  rmSync(join(home, 'factory-steps/p/1'), { recursive: true })
  expect((await step('true', ownContainer)).run.exitCode).toBe(0)
  expect(readFileSync(join(home, 'factory-steps/p/1/a.txt'), 'utf8')).toBe('two\n')
  expect(ran('own')).toEqual(['post-checkout', 'post-receive'])

  // a warm box started, then used again with a push
  expect((await step('cat a.txt')).run).toMatchObject({ exitCode: 0, output: ['two'], phases: { box: 'started' } })
  write('a.txt', 'three\n')
  git(worktree, 'commit', '-qam', 'three')
  const warm = await step('cat a.txt; git log -1 --format=%s HEAD^')
  expect(warm.run).toMatchObject({ exitCode: 0, output: ['three', 'three'], phases: { box: 'reused' } })
  expect(ran('own')).toEqual(['post-checkout', 'post-receive'])

  expect(ran('others')).toEqual([])
  expect(contents(other)).toEqual(before)

  // the same of the words themselves: only the `init` of a repository that is not there yet has nothing to name
  const scripts = readFileSync(join(home, 'scripts'), 'utf8')
  const gits = [...scripts.matchAll(/(?<![\w./-])git(?:-receive-pack)? (?!init -q --bare )/g)]
  const bare = gits.filter(
    ({ index }) => !/GIT_COMMON_DIR=\S+ GIT_DIR=\S+ (?:GIT_WORK_TREE=\S+ )?$/.test(scripts.slice(0, index)),
  )
  expect(gits.length).toBeGreaterThan(20)
  expect(bare.map(({ index }) => scripts.slice(index - 80, index + 80))).toEqual([])
}, 120_000)

// what `make check-fast` last passed on (scripts/unit-since.sh): a commit no branch reaches, so only the push brings it
test.each([false, true])(
  'the green tree of the worktree reaches the step and is removed, box: %p',
  async (box) => {
    const green = git(worktree, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'green').trim()
    git(worktree, 'update-ref', 'refs/worktree/factory-green', green)
    // by exit code: the fake's own container hands no output back, and without a box it runs no script at all: there only
    // the removal of the refs is tested
    expect((await step(`test "$(git cat-file -t ${green})" = commit`, { box })).run.exitCode).toBe(0)
    await endedRefs()
  },
  120_000,
)

test('a container has the config read-only and hooks of its own', async () => {
  await step('true', { box: false })
  await step('true')
  const at = join(home, 'factory-steps/p.git')
  const runs = readFileSync(join(home, 'asked'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('run ') && line.includes(`-v ${at}:${at}`))
  // the install and the step, the box's install and the box
  expect(runs).toHaveLength(4)
  for (const run of runs) {
    expect(run).toContain(`-v ${at}/config:${at}/config:ro -v ${at}/commondir:${at}/commondir:ro`)
    expect(run).toContain(`--tmpfs ${at}/hooks:mode=1777,exec`)
  }
}, 60_000)
