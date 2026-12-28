import { existsSync, realpathSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { type GitOptions, gitIn } from './process.ts'

/** A path as git wrote it down: the real path of the nearest directory that is there, then the rest as given. */
export function realTreePath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(realTreePath(parent), basename(path))
  }
}
/**
 * Removes the repo's records of removed worktrees that `mine` names by their directory. Never `git worktree prune`:
 * `git worktree add` makes `worktrees/<n>` before it locks it, and a prune deletes a record that has neither lock nor
 * `gitdir` yet, one an add beside it is making. A record without `gitdir`, a locked one and one whose tree is there stay.
 * Best effort: nothing here throws.
 */
async function forget(repo: string, mine: (tree: string) => boolean, options: GitOptions): Promise<void> {
  const common = await gitIn(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'], options).catch(
    () => undefined,
  )
  if (common?.exitCode !== 0 || !common.stdout.trim()) return
  const records = join(common.stdout.trim(), 'worktrees')
  for (const name of await readdir(records).catch(() => [])) {
    const record = join(records, name)
    const link = (await readFile(join(record, 'gitdir'), 'utf8').catch(() => '')).trim()
    if (!link) continue
    // `gitdir` names the tree's `.git` file. The lock is read after it: an add writes the lock first and takes it last.
    const dotGit = resolve(record, link)
    if (!mine(realTreePath(dirname(dotGit))) || existsSync(join(record, 'locked')) || existsSync(dotGit)) continue
    await rm(record, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** The record of the worktree at `path`, once its tree is gone. */
export function forgetWorktree(repo: string, path: string, options: GitOptions = {}): Promise<void> {
  const wanted = realTreePath(path)
  return forget(repo, (tree) => tree === wanted, options)
}

/** The records of the worktrees below `dir` whose trees are gone. */
export function forgetWorktreesUnder(repo: string, dir: string, options: GitOptions = {}): Promise<void> {
  const wanted = `${realTreePath(dir)}${sep}`
  return forget(repo, (tree) => tree.startsWith(wanted), options)
}
