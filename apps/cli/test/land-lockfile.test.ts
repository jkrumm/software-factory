// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { commitFile, dir, git, land, masterMoves, onMaster, state, useLandWorld, work } from './land-support.ts'

/** A check on a rebased head installs the locked dependencies a rebase that moved a lockfile owes it (Issue 6680). */
setDefaultTimeout(60_000)
useLandWorld()

/** A stand-in `bun` on PATH: its install is recorded and not run; every other command is the real runtime's. */
const fakeBun = async (): Promise<void> => {
  const path = join(dir, 'bin', 'bun')
  await writeFile(
    path,
    `#!/bin/sh\ncase "$1" in install) echo "bun $*" >> "$LAND_STATE/bun-calls" ;; *) exec "${process.execPath}" "$@" ;; esac\n`,
  )
  await chmod(path, 0o755)
}
const installs = async (): Promise<string> => {
  const file = join(state, 'bun-calls')
  return existsSync(file) ? readFile(file, 'utf8') : ''
}
/** The test slots the land asked for, by the names it gave them. */
const slots = async (): Promise<string[]> =>
  (await readFile(join(state, 'calls'), 'utf8')).split('\n').filter((call) => call.startsWith('factory slot run'))
const owedPath = async (): Promise<string> =>
  resolve(work, await git(work, 'rev-parse', '--git-path', 'factory-install-owed'))

describe('factory land of a rebase that moves a lockfile', () => {
  test('a rebase that moves the lockfile installs it before the check, in no test slot', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    // the default branch moves its lockfile after the branch was cut, so the land rebases over the bump
    await masterMoves('bun.lock', 'basalt-ui 3.21.0\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('bun install --frozen-lockfile\n')
    expect((await slots()).filter((call) => call.includes('install'))).toEqual([])
    expect(existsSync(await owedPath())).toBe(false)
  })

  test('a rebase that leaves the lockfile as it was runs no install', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    await commitFile('bun.lock', 'basalt-ui 3.20.0')
    await masterMoves('more.txt', 'more\n')
    const result = await land(['--no-ci']).done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('')
  })

  test('an install a stopped earlier run owed runs on the rerun, in push mode', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    await masterMoves('more.txt', 'more\n')
    // the rebase is already done: the rerun finds the branch on origin's master and rebases nothing
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await commitFile('bun.lock', 'basalt-ui 3.20.0')
    await writeFile(await owedPath(), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('bun install --frozen-lockfile\n')
    expect(existsSync(await owedPath())).toBe(false)
  })

  test('a repo with no lockfile clears the install a rebase owed', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    await masterMoves('more.txt', 'more\n')
    await writeFile(await owedPath(), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('')
    expect(existsSync(await owedPath())).toBe(false)
  })
})
