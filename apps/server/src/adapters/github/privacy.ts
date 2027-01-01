import * as z from 'zod'
import { exec, type Tools } from '../hygiene/git.ts'
import { type GithubRepo, githubRepoOf } from '../hygiene/probes/github-repo.ts'
import { gitIn } from '../process.ts'
import { githubGet } from './checks.ts'
import { GITHUB_API } from './reader.ts'

const LOOKUP_TIMEOUT_MS = 30_000
const GIT_TIMEOUT_MS = 10_000
const KNOWN_FOR_MS = 24 * 60 * 60_000
/** an answer that did not come is asked again sooner than one that did */
const UNKNOWN_FOR_MS = 10 * 60_000

/** Whether the repo is private; undefined when it cannot be established. Injected so tests never touch the network. */
export type PrivacyLookup = (query: { tools: Tools; path: string; repo: GithubRepo }) => Promise<boolean | undefined>

/**
 * `gh repo view` when gh is signed in; else the unauthenticated API (200 answers, public) and, for a 404, a private
 * repo only when git itself reaches the remote with its own credentials.
 */
export const githubPrivacy: PrivacyLookup = async ({ tools, path, repo }) => {
  const slug = `${repo.owner}/${repo.repo}`
  const viaGh = await exec([tools.gh, 'repo', 'view', slug, '--json', 'isPrivate'], LOOKUP_TIMEOUT_MS, path).catch(
    () => undefined,
  )
  if (viaGh?.exitCode === 0) {
    try {
      const value = (JSON.parse(viaGh.stdout) as { isPrivate?: unknown }).isPrivate
      if (typeof value === 'boolean') return value
    } catch {
      // not JSON: fall through to the API
    }
  }
  const answer = await githubGet(fetch, null, `${GITHUB_API}/repos/${slug}`, z.looseObject({}), LOOKUP_TIMEOUT_MS)
  if (answer.ok) return false
  if (answer.failure !== 404) return undefined
  const reach = await exec([tools.git, 'ls-remote', '--exit-code', 'origin', 'HEAD'], LOOKUP_TIMEOUT_MS, path).catch(
    () => undefined,
  )
  return reach?.exitCode === 0 ? true : undefined
}

/** `githubPrivacy` of a checkout's `origin`; an origin that is not on GitHub or does not answer is unknown. */
export const originPrivacy =
  (tools: Tools) =>
  async (path: string): Promise<boolean | undefined> => {
    const origin = await gitIn(path, ['remote', 'get-url', 'origin'], { timeoutMs: GIT_TIMEOUT_MS })
    const repo = origin.exitCode === 0 ? githubRepoOf(origin.stdout.trim()) : undefined
    return repo ? githubPrivacy({ tools, path, repo }) : undefined
  }

/** Whether a checkout's repo is private, looked up at most once a day; undefined is unknown. */
export interface RepoPrivacy {
  /** the last answer at once: a missing or old one starts a lookup that nothing waits for */
  cached: (path: string) => boolean | undefined
  /** the answer of the last day, else a lookup */
  read: (path: string) => Promise<boolean | undefined>
}

export function repoPrivacy(
  lookup: (path: string) => Promise<boolean | undefined>,
  now: () => number = Date.now,
): RepoPrivacy {
  const answers = new Map<string, { isPrivate: boolean | undefined; at: number; ttl: number }>()
  const running = new Map<string, Promise<boolean | undefined>>()
  const young = (path: string): boolean => {
    const answer = answers.get(path)
    return !!answer && now() - answer.at < answer.ttl
  }
  const ask = (path: string): Promise<boolean | undefined> => {
    const under = running.get(path)
    if (under) return under
    const asked = lookup(path)
      // a lookup that fails is the unknown answer, never a private repo
      .catch(() => undefined)
      .then((found) => {
        // a lookup that could not answer keeps the last answer that could: a failed refresh is no change of who reads the repo
        const isPrivate = found ?? answers.get(path)?.isPrivate
        answers.set(path, { isPrivate, at: now(), ttl: found === undefined ? UNKNOWN_FOR_MS : KNOWN_FOR_MS })
        running.delete(path)
        return isPrivate
      })
    running.set(path, asked)
    return asked
  }
  return {
    cached: (path) => {
      if (!young(path)) void ask(path)
      return answers.get(path)?.isPrivate
    },
    read: async (path) => (young(path) ? answers.get(path)?.isPrivate : ask(path)),
  }
}
