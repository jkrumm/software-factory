import { githubRepoOf } from '@software-factory/contract'
import * as z from 'zod'
import type { RepoVisibility } from '../../domains/leads/ports.ts'
import { gitIn } from '../process.ts'
import { githubGet } from './checks.ts'

const GIT_TIMEOUT_MS = 10_000
const GITHUB_TIMEOUT_MS = 30_000
const Visibility = z.looseObject({ private: z.boolean() })

/**
 * Whether the repo of a checkout's `origin` is public, off GitHub's answer for it. Anything but an answer is `unknown`,
 * a 404 too: it is what a private repo the token cannot see looks like.
 */
export function githubVisibility(options: {
  token: string | null
  apiUrl: string
  fetch?: typeof fetch
}): (repo: string) => Promise<RepoVisibility> {
  return async (repo) => {
    const origin = await gitIn(repo, ['remote', 'get-url', 'origin'], { timeoutMs: GIT_TIMEOUT_MS }).catch(() => null)
    const web = origin?.exitCode === 0 ? githubRepoOf(origin.stdout) : null
    if (!web) return 'unknown'
    const slug = web.slice('https://github.com/'.length)
    const answer = await githubGet(
      options.fetch ?? fetch,
      options.token,
      `${options.apiUrl}/repos/${slug}`,
      Visibility,
      GITHUB_TIMEOUT_MS,
    )
    if (!answer.ok) return 'unknown'
    return answer.value.private ? 'private' : 'public'
  }
}
