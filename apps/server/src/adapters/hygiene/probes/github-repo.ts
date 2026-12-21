import { githubRepoOf as githubAddressOf } from '@software-factory/contract'

export interface GithubRepo {
  owner: string
  repo: string
}

/** `owner/repo` of a github.com remote (https or ssh), else undefined. */
export function githubRepoOf(remote: string): GithubRepo | undefined {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(githubAddressOf(remote) ?? '')
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined
}
