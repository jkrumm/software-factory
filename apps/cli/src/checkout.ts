import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

const REPO_NAME = /^[A-Za-z0-9._-]{1,64}$/

const valid = (name: string): string | null => (REPO_NAME.test(name) ? name : null)

/** The repo of the checkout in `dir` itself: undefined when `dir` holds no `.git`, null when it holds one that names no repo. */
function nameAt(dir: string): string | null | undefined {
  const dotGit = join(dir, '.git')
  let isDirectory: boolean
  try {
    isDirectory = statSync(dotGit).isDirectory()
  } catch {
    return undefined
  }
  if (isDirectory) return valid(basename(dir))
  // A worktree's `.git` is a file pointing into the main checkout: `gitdir: <main>/.git/worktrees/<name>`.
  try {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (!pointer) return null
    const target = resolve(dir, pointer)
    const at = target.lastIndexOf(`${sep}.git${sep}worktrees${sep}`)
    return at === -1 ? null : valid(basename(target.slice(0, at)))
  } catch {
    return null
  }
}

/**
 * The repo a working directory belongs to: the base name of its main checkout, so a worktree is named by its repo
 * wherever it sits. Null when no checkout is found or its name is not one a signal's `--from agent:<repo>` can carry.
 */
export function repoNameOfCheckout(cwd: string): string | null {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const name = nameAt(dir)
    if (name !== undefined) return name
    if (dirname(dir) === dir) return null
  }
}
