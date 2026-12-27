// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import { isRowMove } from '../src/land-row.ts'
import { BRANCH, COVERED, git, land, origin, state, useLandWorld, work } from './land-support.ts'
import { OPEN, DONE, MOVE, row, moves } from './land-row-support.ts'

/** `factory land` moves the landed Issue's row file to `done/` (land-row.ts), on the scratch repo of land-support.ts. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land: the row of the landed Issue', () => {
  test('recognizes both current and previously written row-move commits', () => {
    expect(isRowMove(MOVE)).toBe(true)
    expect(isRowMove('docs(plan): move row a to done')).toBe(true)
    expect(isRowMove('docs(other): move row a to done')).toBe(false)
  })

  test('lands a row when the commit hook only allows no scope or a JK-number scope', async () => {
    await row()
    const hook = join(work, '.git/hooks/commit-msg')
    await writeFile(
      hook,
      '#!/bin/sh\nif grep -Eq "^[a-z]+\\([^)]*\\):" "$1" && ! grep -Eq "^[a-z]+\\(JK-[0-9]+\\):" "$1"; then exit 1; fi\n',
    )
    await chmod(hook, 0o755)
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain(`land: row: moved ${OPEN} to done/ (issue_7), committed`)
    expect(await moves('origin/master')).toEqual([MOVE])
    expect(existsSync(join(work, OPEN))).toBe(false)
    const moved = parse(await git(origin, 'show', `master:${DONE}`)) as Record<string, unknown>
    expect(moved).toMatchObject({ issue: 7, outcome: 'done' })
  })

  for (const [name, over] of [
    ['an Issue with no row', { issue: 'issue_9' }],
    ['a row of another repo', { target: 'other' }],
    ['a row already in done/', { path: DONE }],
  ] as const)
    test(`${name} changes no file`, async () => {
      await row(over)
      const result = await land().done
      expect(result.code).toBe(0)
      expect(result.err).not.toContain('land: row:')
      expect(await moves('origin/master')).toEqual([])
      expect(existsSync(join(work, OPEN))).toBe(true)
      expect(existsSync(join(work, DONE))).toBe(false)
    })

  for (const [name, rule, moved] of [
    ['moves a row file the base brought only with the rebase', '', 1],
    ['leaves it where that rebase made a record of the head', 'merge-regenerate:\n\t@true\n', 0],
  ] as const)
    test(name, async () => {
      await writeFile(join(work, 'Makefile'), rule || 'check:\n\t@true\n')
      await git(work, 'commit', '--quiet', '-am', 'chore: rules')
      const branch = await git(work, 'rev-parse', 'HEAD')
      await row()
      // the branch as it was: master holds the row file, the branch does not yet
      await git(work, 'reset', '--quiet', '--hard', branch)
      await git(work, 'push', '--quiet', '--force', 'origin', 'HEAD')
      const result = await land().done
      expect(result.code).toBe(0)
      expect(await moves('origin/master')).toHaveLength(moved)
    })

  test('--partial leaves the row open and names the line; the last land moves it', async () => {
    await row()
    const first = await land(['--partial', 'the last batch moves every file']).done
    expect(first.code).toBe(0)
    expect(first.err).toContain('land: row: not moved, not met yet: the last batch moves every file')
    expect(await moves('origin/master')).toEqual([])
    expect(await git(origin, 'show', `master:${OPEN}`)).toContain('title: A row')

    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await writeFile(join(work, 'more.txt'), 'last batch\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'feat: the last batch')
    const last = await land().done
    expect(last.code).toBe(0)
    expect(await moves('origin/master')).toEqual([MOVE])
  })

  test('a rerun after a refusal keeps --partial though the flag is gone', async () => {
    await row()
    await writeFile(join(state, 'covered'), '{"covered":false,"commits":[],"uncovered":["aaaaaaaa"]}')
    expect((await land(['--partial', 'batch 2']).done).code).toBe(1)
    await writeFile(join(state, 'covered'), COVERED)
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: row: not moved, not met yet: batch 2')
    expect(await moves('origin/master')).toEqual([])
    expect(existsSync(join(work, OPEN))).toBe(true)
  })

  /** A `--partial` run refused at the review, then the range merged without this land, then one more commit. */
  const mergedOutside = async (mergedAt: string) => {
    await row()
    await writeFile(join(state, 'covered'), '{"covered":false,"commits":[],"uncovered":["aaaaaaaa"]}')
    expect((await land(['--partial', 'batch 2']).done).code).toBe(1)
    await writeFile(join(state, 'covered'), COVERED)
    const head = await git(work, 'rev-parse', 'HEAD')
    await git(work, 'push', '--quiet', 'origin', `${head}:master`)
    await writeFile(join(state, 'merged-head'), head)
    await writeFile(join(state, 'merged'), head)
    await writeFile(join(state, 'merged-at'), mergedAt)
    await writeFile(join(work, 'more.txt'), 'last batch\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'feat: the last batch')
  }

  for (const [name, mergedAt, moved] of [
    ['a --partial hold older than a merge made outside the land is dropped', '2999-01-01T00:00:00Z', 1],
    ['a --partial hold newer than that merge is the next range and stays', '2000-01-01T00:00:00Z', 0],
  ] as const)
    test(name, async () => {
      await mergedOutside(mergedAt)
      const last = await land().done
      expect(last.code).toBe(0)
      expect(await moves('origin/master')).toHaveLength(moved)
    })

  test('--partial holds from a run refused before it started', async () => {
    await row()
    await writeFile(join(work, 'feature.txt'), 'uncommitted\n')
    expect((await land(['--partial', 'batch 2']).done).code).toBe(1)
    await git(work, 'checkout', '--quiet', '--', 'feature.txt')
    expect((await land().done).code).toBe(0)
    expect(await moves('origin/master')).toEqual([])
  })

  test('a rerun after a refusal moves nothing again', async () => {
    await row()
    await writeFile(join(state, 'covered'), '{"covered":false,"commits":[],"uncovered":["aaaaaaaa"]}')
    expect((await land().done).code).toBe(1)
    await writeFile(join(state, 'covered'), COVERED)
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).not.toContain('land: row:')
    expect(await moves('origin/master')).toHaveLength(1)
  })

  /** The lead moves a row file to done/ itself, on its branch, with no key added. */
  const movedByHand = async () => {
    await mkdir(join(work, 'docs/plan/demo/done'), { recursive: true })
    await git(work, 'mv', OPEN, DONE)
    await git(work, 'commit', '--quiet', '-m', MOVE)
  }

  test('a row moved to done/ by hand gets its issue and outcome before the push', async () => {
    await row()
    await movedByHand()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain(`land: row: added issue and outcome to ${DONE} (issue_7), committed`)
    const moved = parse(await git(origin, 'show', `master:${DONE}`)) as Record<string, unknown>
    expect(moved).toMatchObject({ title: 'A row', issue: 7, outcome: 'done' })
  })

  test("a hand move of another Issue's row that fails plan check is not pushed", async () => {
    await row({ issue: 'issue_9' })
    await movedByHand()
    await writeFile(join(state, 'plan-check-fails'), '')
    const before = await git(origin, 'rev-parse', BRANCH)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(`land: plan: refused: factory plan check ${DONE} failed`)
    expect(await git(origin, 'rev-parse', BRANCH)).toBe(before)
  })

  test('a move plan check refuses is undone and the land goes on', async () => {
    await row()
    await writeFile(join(state, 'plan-check-fails'), '')
    const result = await land().done
    expect(result.err).toContain('land: row: the row a stays: factory plan check failed on the moved folder')
    expect(result.code).toBe(0)
    expect(await git(work, 'status', '--porcelain')).toBe('')
    expect(existsSync(join(work, OPEN))).toBe(true)
    expect(existsSync(join(work, DONE))).toBe(false)
  })
})
