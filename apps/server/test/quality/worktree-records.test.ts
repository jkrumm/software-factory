import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gitBranches } from '../../src/adapters/git/branches.ts'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import { withCheckout } from '../../src/adapters/hygiene/checkout.ts'
import { fixStale } from '../../src/adapters/hygiene/fixes/stale.ts'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { inScratchWorktree } from '../../src/adapters/quality/git.ts'
import { ok } from '../../src/kernel/result.ts'

/** The record `git worktree add` has made and not locked yet: a `git worktree prune` beside it deletes it. */
const ADDING = 'half-made'

let base: string
beforeAll(() => {
  base = realpathSync(mkdtempSync('/tmp/factory-records-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']
  const done = Bun.spawnSync(['git', ...identity, ...args], { cwd })
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString()}`)
  return done.stdout.toString().trim()
}

/** A clone of a bare origin, with an add in progress beside whatever the test does. */
function repo(): { dir: string; work: string; records: () => string[] } {
  const dir = mkdtempSync(join(base, 'r-'))
  const work = join(dir, 'work')
  git(dir, 'init', '-q', '--bare', '-b', 'master', 'origin.git')
  git(dir, 'clone', '-q', 'origin.git', 'work')
  // git's own auto maintenance prunes too, detached after a fetch or commit: off, so only the server's removals are seen
  git(work, 'config', 'maintenance.auto', 'false')
  git(work, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(work, 'push', '-q', 'origin', 'HEAD:master')
  git(work, 'remote', 'set-head', 'origin', 'master')
  mkdirSync(join(work, '.git/worktrees', ADDING), { recursive: true })
  return { dir, work, records: () => readdirSync(join(work, '.git/worktrees')).sort() }
}

/** A worktree whose directory somebody removed: its record is left. */
function gone(work: string, path: string, ...args: string[]): void {
  git(work, 'worktree', 'add', '-q', path, ...args)
  rmSync(path, { recursive: true })
}

describe('a worktree record the server removes is its own, never one an add is making', () => {
  test('the attempt worktree: made, restored after its directory went, removed', async () => {
    const { work, records } = repo()
    const trees = gitWorktrees()
    const made = await trees.create({ repo: work, branch: 'factory/1-1' })
    if (!made.ok) throw new Error(made.error.detail)
    const { path } = made.value
    rmSync(path, { recursive: true })
    expect(await trees.restore({ repo: work, branch: 'factory/1-1', path })).toEqual(ok({ restored: true }))
    expect(records()).toContain(ADDING)
    rmSync(path, { recursive: true })
    const removed = await trees.remove({ repo: work, branch: 'factory/1-1', path, issue: 1, attempt: 1, shipped: [] })
    expect(removed).toEqual(ok({ removed: true }))
    expect(records()).toEqual([ADDING])
  })

  test('a setup that did not finish is discarded', async () => {
    const { work, records } = repo()
    gone(work, join(work, '.claude/worktrees/factory-2-1'), '-b', 'factory/2-1')
    const made = await gitWorktrees().create({ repo: work, branch: 'factory/2-1' })
    expect(made.ok).toBe(true)
    expect(records()).toContain(ADDING)
    expect(records()).toHaveLength(2)
  })

  test("a closed Issue's branches", async () => {
    const { dir, work, records } = repo()
    gone(work, join(dir, 'tree'), '-b', 'factory/3-1')
    const cleaned = await gitBranches({ token: null, apiUrl: 'http://127.0.0.1:1' }).clean({
      repo: work,
      issue: 3,
      closed: 'dropped',
      shipped: [],
    })
    expect(cleaned).toEqual(ok({ deleted: ['factory/3-1'], kept: [] }))
    expect(records()).toEqual([ADDING])
  })

  test('a hygiene checkout, and one a killed pass left under its directory', async () => {
    const { dir, work, records } = repo()
    const workDir = join(dir, 'data')
    gone(work, join(workDir, 'hygiene', 'killed'), '--detach')
    const used = await withCheckout(
      defaultTools(),
      { locate: async () => ok(work) },
      workDir,
      'p',
      null,
      async ({ path }) => path,
    )
    if (!used.ok) throw new Error(used.error.detail)
    expect(existsSync(used.value)).toBe(false)
    expect(records()).toEqual([ADDING])
  })

  test('the stale fix', async () => {
    const { dir, work, records } = repo()
    gone(work, join(dir, 'tree'), '-b', 'left')
    const checkout = { path: work, ref: git(work, 'rev-parse', 'HEAD'), source: work }
    const fixed = await fixStale(defaultTools(), checkout, new Set(['stale:worktrees']))
    expect(fixed).toMatchObject([{ key: 'stale:worktrees', outcome: 'fixed' }])
    expect(records()).toEqual([ADDING])
  })

  test('a scratch worktree, also one git refuses to remove', async () => {
    const { work, records } = repo()
    const ran = await inScratchWorktree(work, 'HEAD', async (path) => {
      // without its `.git` file `git worktree remove` refuses the tree
      writeFileSync(join(path, 'a'), 'a')
      rmSync(join(path, '.git'))
      return true
    })
    expect(ran).toBe(true)
    expect(records()).toEqual([ADDING])
  })
})
