import { githubRepoOf } from '@software-factory/contract'
import type { RepoWeb } from '../../read/what-it-left.ts'
import { gitIn } from '../process.ts'

const TIMEOUT_MS = 5_000

/**
 * The address of a repo on the web, from its checkout's `origin`. Kept once found: a repo does not move under a running
 * server. Null where git cannot say or the origin is not on github.com, which shows a pull request without its link.
 */
export function gitRepoWeb(): RepoWeb {
  const found = new Map<string, string>()
  return async (repo) => {
    const known = found.get(repo)
    if (known !== undefined) return known
    try {
      const done = await gitIn(repo, ['remote', 'get-url', 'origin'], { timeoutMs: TIMEOUT_MS, group: true })
      const web = done.exitCode === 0 ? githubRepoOf(done.stdout) : null
      if (web !== null) found.set(repo, web)
      return web
    } catch {
      return null
    }
  }
}
