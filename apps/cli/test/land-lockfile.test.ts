import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dir, land, masterMoves, onMaster, state, useLandWorld, work } from './land-support.ts'

/** The check on a rebased head installs the locked dependencies first, so a dependency bump is judged at the version it locks (Issue 6680). */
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

describe('factory land of a rebase that moves a lockfile', () => {
  test('the locked install runs on the rebased head when the repo has a lockfile', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    // the default branch moves its lockfile after the branch was cut, so the land rebases over the bump
    await masterMoves('bun.lock', 'basalt-ui 3.21.0\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('bun install --frozen-lockfile\n')
  })

  test('a lockfile node_modules was installed from runs no install', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await masterMoves('bun.lock', 'basalt-ui 3.21.0\n')
    await fakeBun()
    const digest = createHash('sha256').update('basalt-ui 3.21.0\n').digest('hex')
    mkdirSync(join(work, 'node_modules'), { recursive: true })
    await writeFile(join(work, 'node_modules', '.factory-lockfile'), digest)
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('')
  })

  test('a repo with no lockfile runs no install', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await fakeBun()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await installs()).toBe('')
  })
})
