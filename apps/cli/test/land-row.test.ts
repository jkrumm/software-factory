import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanRowView } from '@software-factory/contract'
import { parse } from 'yaml'
import { isRowMove } from '../src/land-row.ts'
import {
  BRANCH,
  COVERED,
  calls,
  git,
  land,
  masterOf,
  origin,
  shipReads,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` moves the landed Issue's row file to `done/` (land-row.ts), on the scratch repo of land-support.ts. */
setDefaultTimeout(60_000)
useLandWorld()

const OPEN = 'docs/plan/demo/a.yaml'
const DONE = 'docs/plan/demo/done/a.yaml'
const MOVE = 'docs: move row a to done'

const view = (over: Partial<PlanRowView>): PlanRowView => ({
  key: 'a',
  title: 'A row',
  kind: null,
  state: 'open',
  issue: 'issue_7',
  reason: null,
  outcome: null,
  closed: null,
  target: 'app',
  after: [],
  what: null,
  plan: 'demo',
  path: OPEN,
  error: null,
  ...over,
})

/** Master holds the row file, the branch sits on it, and the server's plan names it as `over` says. */
async function row(over: Partial<PlanRowView> = {}): Promise<void> {
  await git(work, 'checkout', '--quiet', 'master')
  await git(work, 'pull', '--quiet', 'origin', 'master')
  await mkdir(join(work, 'docs/plan/demo'), { recursive: true })
  await writeFile(join(work, OPEN), 'title: A row\nfacts:\n  why: because\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'docs(plan): the row')
  await git(work, 'push', '--quiet', 'origin', 'master')
  await git(work, 'checkout', '--quiet', BRANCH)
  await git(work, 'rebase', '--quiet', 'master')
  await git(work, 'push', '--quiet', '--force', 'origin', 'HEAD')
  const plan = { project: 'app', sha: null, error: null, warnings: [], pruned: 0, chunks: {}, rows: [view(over)] }
  await writeFile(join(state, 'plan-show'), JSON.stringify(plan))
}

const moves = async (range: string) =>
  (await git(work, 'log', '--format=%s', range)).split('\n').filter((subject) => subject === MOVE)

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

  test('moves to done/ with issue and outcome inside the squashed commit, and the ship reads it as reviewed', async () => {
    await row()
    await writeFile(join(state, 'squash'), '')
    const result = await land().done
    expect(result.err).toContain(`land: row: moved ${OPEN} to done/ (issue_7), committed`)
    expect(result.code).toBe(0)
    const after = await masterOf()
    const stat = await git(origin, 'show', '--stat=200', '--no-renames', '--format=', after)
    for (const path of ['feature.txt', OPEN, DONE]) expect(stat).toContain(path)
    const moved = parse(await git(origin, 'show', `${after}:${DONE}`)) as Record<string, unknown>
    expect(moved).toMatchObject({ title: 'A row', issue: 7, outcome: 'done', facts: { why: 'because' } })
    expect(await calls()).toContain('factory plan check docs/plan\n')

    const base = await git(work, 'rev-parse', `${after}^`)
    const reviewed = `${base}..${await git(work, 'rev-parse', 'HEAD')}`
    const read = await shipReads({ base, head: after, reviewed, stale: () => true })
    expect(read.status).toBe('covered')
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
