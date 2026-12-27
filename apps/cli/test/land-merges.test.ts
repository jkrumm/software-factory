// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BRANCH, git, land, masterMoves, masterOf, onMaster, useLandWorld, work } from './land-support.ts'

/** `factory land` of a branch that holds a merge commit (land-support.ts). */
setDefaultTimeout(60_000)
useLandWorld()

/** Merges a history with no common ancestor into the branch, as an import of a repository does. Returns its tip. */
async function importHistory(): Promise<string> {
  await git(work, 'checkout', '--quiet', '--orphan', 'imported')
  await git(work, 'rm', '--quiet', '-rf', '.')
  for (const name of ['one', 'two']) {
    await writeFile(join(work, `imported-${name}.txt`), `${name}\n`)
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', `feat: imported ${name}`)
  }
  const tip = await git(work, 'rev-parse', 'HEAD')
  await git(work, 'checkout', '--quiet', BRANCH)
  await git(work, 'merge', '--quiet', '--no-ff', '--allow-unrelated-histories', '-m', 'chore: import', 'imported')
  return tip
}

describe('factory land with a merge commit', () => {
  test('a merge of unrelated history stays a merge on a moved base', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    const imported = await importHistory()
    await masterMoves('later.txt', 'later\n')
    const moved = await masterOf()

    const result = await land().done

    expect(result.code).toBe(0)
    const landed = await masterOf()
    expect((await git(work, 'rev-list', '--parents', '-1', landed)).split(' ').slice(2)).toEqual([imported])
    // the branch's own commit is replayed on the moved base, the imported commits are the same ones
    expect(await git(work, 'log', '--first-parent', '--format=%s', `${moved}..${landed}`)).toBe(
      'chore: import\nfeat: the feature',
    )
    expect(await git(work, 'show', `${landed}:imported-two.txt`)).toBe('two')
  })

  test('a merge of the base beside it is kept too', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await masterMoves('first.txt', 'first\n')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'merge', '--quiet', '--no-ff', '-m', 'chore: sync', 'origin/master')
    await importHistory()
    await masterMoves('later.txt', 'later\n')

    const result = await land().done

    expect(result.code).toBe(0)
    expect(await git(work, 'log', '--first-parent', '--merges', '--format=%s', '-2', await masterOf())).toBe(
      'chore: import\nchore: sync',
    )
  })

  test('a merge that holds content of its own is not made anew without it', async () => {
    await importHistory()
    await writeFile(join(work, 'own.txt'), 'own\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '--amend', '--no-edit')
    const before = await git(work, 'rev-parse', 'HEAD')

    const result = await land().done

    expect(result.code).toBe(1)
    expect(result.err).toContain('a merge commit holds content of its own')
    expect(result.err).toContain('git rebase --rebase-merges origin/master')
    expect(await git(work, 'rev-parse', 'HEAD')).toBe(before)
  })

  test('a merge of the base into the branch is flattened, as a plain rebase does', async () => {
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'merge', '--quiet', '--no-ff', '-m', 'chore: sync', 'origin/master')
    await masterMoves('later.txt', 'later\n')

    const result = await land().done

    expect(result.code).toBe(0)
    expect(await git(work, 'rev-list', '--merges', '--count', 'HEAD')).toBe('0')
  })
})
