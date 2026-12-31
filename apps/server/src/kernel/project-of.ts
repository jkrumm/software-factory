/**
 * The project a repo text (a project name, a path, a worktree below a path) belongs to: the longest repo wins. The one
 * rule planning, capacity and the project reads share.
 */
export function projectOf<P extends { name: string; repo: string }>(
  projects: readonly P[],
  repo: string,
): P | undefined {
  const byName = projects.find((p) => p.name === repo)
  if (byName) return byName
  return projects
    .filter((p) => repo === p.repo || repo.startsWith(`${p.repo}/`))
    .sort((a, b) => b.repo.length - a.repo.length)[0]
}

/**
 * What an Issue's `repo` and the CI ledger's say for this project: the directory's name under the source root, which is
 * what intake files Issues with and what a lead locates a repo by. A second directory of a name has a project name no
 * directory carries, so they hold the absolute path.
 */
export const repoTextOf = (project: { name: string; repo: string }): string =>
  project.name.includes('~') ? project.repo : project.name
