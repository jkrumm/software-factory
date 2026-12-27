// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRANCH, calls, commitFile, git, land, masterOf, onMaster, origin, useLandWorld, work } from './land-support.ts'

/** `factory land` pushes the head it checked and nothing a hook or a check made of the branch afterwards. */
setDefaultTimeout(60_000)
useLandWorld()

const hook = async (repo: string, name: string, script: string): Promise<void> => {
  const path = join(repo, 'hooks', name)
  await writeFile(path, `#!/bin/sh\n${script}\n`)
  await chmod(path, 0o755)
}
/** A pre-push hook that commits onto the branch being pushed, as a test run by the hook did with the hook's `GIT_DIR`. */
const committingHook = () => hook(join(work, '.git'), 'pre-push', 'git commit --quiet --allow-empty -m notes')
const branchOf = () => git(origin, 'rev-parse', `refs/heads/${BRANCH}`)
const subjects = (ref: string) => git(origin, 'log', '--format=%s', ref)

describe('factory land of a head that moves', () => {
  test('a pre-push hook that commits: only the checked sha is pushed, and the land refuses before the merge', async () => {
    const master = await masterOf()
    await committingHook()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: push: refused: HEAD is')
    expect(result.err).toContain('it moved during the push')
    expect(await branchOf()).toBe(await git(work, 'rev-parse', 'HEAD~1'))
    expect(await subjects(BRANCH)).not.toContain('notes')
    expect(await masterOf()).toBe(master)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a repo that ships by push: the default branch takes the checked sha alone, and the land exits non-zero', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await committingHook()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('it moved during the push')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD~1'))
    expect(await subjects('master')).not.toContain('notes')
  })

  test('a check that commits onto the branch refuses before anything is pushed', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(join(work, 'Makefile'), 'check:\n\t@git commit --quiet --allow-empty -m notes\n')
    await commitFile('extra.txt', 'chore: a check that commits')
    // the branch moved, so the land rebases and runs the check on the rebased head
    await git(join(origin, '..', 'other'), 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await writeFile(join(origin, '..', 'other', 'more.txt'), 'more\n')
    await git(join(origin, '..', 'other'), 'add', '.')
    await git(join(origin, '..', 'other'), 'commit', '--quiet', '-m', 'chore: more')
    await git(join(origin, '..', 'other'), 'push', '--quiet', 'origin', 'master')
    const master = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('it moved before the push')
    expect(await masterOf()).toBe(master)
  })

  test('a remote head that differs from the pushed sha exits non-zero', async () => {
    await hook(origin, 'post-receive', `git update-ref refs/heads/${BRANCH} refs/heads/master`)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('something else moved it')
    expect(await calls()).not.toContain('gh pr merge')
  })
})
