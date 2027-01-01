import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { repoNameOfHubOrigin } from '@software-factory/project-lint/repo-name'

const REPO_NAME = /^[A-Za-z0-9._-]{1,64}$/

const valid = (name: string): string | null => (REPO_NAME.test(name) ? name : null)

/**
 * The origin of the main checkout, read from its own config file (no discovery, no `GIT_DIR`): empty where it has none,
 * null where git could not read it, so a clone is never named by its directory on a failed read.
 */
function originOf(main: string): string | null {
  try {
    const args = ['config', '--file', join(main, '.git', 'config'), '--get', 'remote.origin.url']
    return execFileSync('git', args, { encoding: 'utf8', timeout: 5000, stdio: 'pipe' }).trim()
  } catch (error) {
    // exit 1 is git's "no such key", which a missing config file answers too
    return (error as { status?: number }).status === 1 ? '' : null
  }
}

/** The repo a main checkout is: what its hub origin names, else its directory. Null where its config cannot be read. */
export function repoNameOfMain(main: string): string | null {
  const origin = originOf(main)
  return origin === null ? null : (repoNameOfHubOrigin(origin) ?? basename(main))
}

function signalNameOfMain(main: string): string | null {
  const name = repoNameOfMain(main)
  return name === null ? null : valid(name)
}

/** The repo of the checkout in `dir` itself: undefined when `dir` holds no `.git`, null when it holds one that names no repo. */
function nameAt(dir: string): string | null | undefined {
  const dotGit = join(dir, '.git')
  let isDirectory: boolean
  try {
    isDirectory = statSync(dotGit).isDirectory()
  } catch {
    return undefined
  }
  if (isDirectory) return signalNameOfMain(dir)
  // A worktree's `.git` is a file pointing into the main checkout: `gitdir: <main>/.git/worktrees/<name>`.
  try {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
    if (!pointer) return null
    const target = resolve(dir, pointer)
    const at = target.lastIndexOf(`${sep}.git${sep}worktrees${sep}`)
    return at === -1 ? null : signalNameOfMain(target.slice(0, at))
  } catch {
    return null
  }
}

/**
 * The repo a working directory belongs to: the name of its main checkout (its directory's, or what its hub origin names),
 * so a worktree is named by its repo wherever it sits. Null when no checkout is found or its name is not one a signal's `--from agent:<repo>` can carry.
 */
export const repoNameOfCheckout = (cwd: string): string | null => checkoutNameOf(cwd) ?? null

/** As `repoNameOfCheckout`, telling apart no checkout (undefined) from one that names no repo (null). */
export function checkoutNameOf(cwd: string): string | null | undefined {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const name = nameAt(dir)
    if (name !== undefined) return name
    if (dirname(dir) === dir) return undefined
  }
}
