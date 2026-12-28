// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { calls, git, land, masterOf, origin, state, useLandWorld, work } from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land on a branch whose pull request is merged', () => {
  /** A branch of two commits on one file, squash-merged: replaying them on the squash would conflict. */
  async function squashLanded(): Promise<string> {
    await writeFile(join(state, 'squash'), '')
    await writeFile(join(work, 'feature.txt'), 'two\n')
    await git(work, 'commit', '--quiet', '-am', 'feat: more of the feature')
    expect((await land().done).code).toBe(0)
    return git(work, 'rev-parse', 'HEAD')
  }

  async function fixForward(): Promise<void> {
    await writeFile(join(work, 'fix.txt'), 'fix\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'fix: forward')
  }

  const addedSince = async (from: string) => git(origin, 'log', '--format=%s', `${from}..master`)

  test('nothing new: HEAD at the merged head, or reset to the default branch, is already merged', async () => {
    await squashLanded()
    const landed = await masterOf()
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: pr: #7 is already merged')
    await git(work, 'fetch', '--quiet', 'origin')
    await git(work, 'reset', '--quiet', '--hard', 'origin/master')
    const reset = await land().done
    expect(reset.code).toBe(0)
    expect(reset.err).toContain('land: pr: #7 is already merged')
    expect(await masterOf()).toBe(landed)
    expect(await calls()).not.toContain('gh pr create')
  })

  test('a commit on top of the merged head lands alone through the next pull request', async () => {
    const mergedHead = await squashLanded()
    const landed = await masterOf()
    await fixForward()
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: #7 is merged; the commits it did not land take a new pull request')
    expect(result.err).toContain('land: pr: opened #8')
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await addedSince(landed)).toStartWith('squash of ')
    expect(await git(work, 'log', '--format=%s', `${landed}..HEAD`)).toBe('fix: forward')
    const heads = (await readFile(join(work, '.git', 'factory-landed', '7'), 'utf8')).trim().split('\n')
    expect(heads).toEqual([mergedHead, await git(work, 'rev-parse', 'HEAD')])
  })

  test('a commit on a branch reset to the default branch lands through the next pull request', async () => {
    await squashLanded()
    const landed = await masterOf()
    await git(work, 'fetch', '--quiet', 'origin')
    await git(work, 'reset', '--quiet', '--hard', 'origin/master')
    await fixForward()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await masterOf()).not.toBe(landed)
  })

  test('without a squash, a commit on top of the merged head lands too', async () => {
    expect((await land().done).code).toBe(0)
    await fixForward()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('--pr naming the merged pull request is refused while HEAD has commits it did not land', async () => {
    await squashLanded()
    const landed = await masterOf()
    await fixForward()
    const result = await land(['--pr', '7']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: #7 is already merged, and HEAD has commits it did not land')
    expect(await masterOf()).toBe(landed)
  })

  test('the next range is reviewed on its own thread, even when the first run did not count its merge', async () => {
    await squashLanded()
    await rm(join(work, '.git', 'factory-landed'), { recursive: true })
    await fixForward()
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-ship2 --min standard,/)
  })

  test('a next pull request gh will not open is named as that, not as a closed one', async () => {
    await squashLanded()
    await fixForward()
    await writeFile(join(state, 'create-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('gh pr create --fill --base master failed: GraphQL: something went wrong')
    expect(result.err).not.toContain('gh pr reopen')
  })

  test('a merged head that cannot be read is refused, never guessed around', async () => {
    await squashLanded()
    const landed = await masterOf()
    await fixForward()
    await writeFile(join(state, 'merged-head'), 'f'.repeat(40))
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: #7 is merged, and what HEAD has beyond its head fffffff')
    expect(result.err).toContain('land: next: git fetch origin refs/pull/7/head')
    expect(await masterOf()).toBe(landed)
  })

  test('a copy of the landed change under another sha is dropped by the rebase: already merged', async () => {
    await writeFile(join(state, 'squash'), '')
    expect((await land().done).code).toBe(0)
    await git(work, 'commit', '--quiet', '--amend', '-m', 'feat: the feature, reworded')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: #7 is already merged')
    expect(await calls()).not.toContain('gh pr create')
  })
})
