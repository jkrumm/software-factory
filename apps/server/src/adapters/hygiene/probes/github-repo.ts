export interface GithubRepo {
  owner: string
  repo: string
}

/** `owner/repo` of a github.com remote (https or ssh), else undefined. */
export function githubRepoOf(remote: string): GithubRepo | undefined {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
    remote.trim(),
  )
  return match?.[1] && match[2] ? { owner: match[1], repo: match[2] } : undefined
}
