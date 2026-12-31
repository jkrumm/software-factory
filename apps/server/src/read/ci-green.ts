/**
 * The runs a repo's green time and jobs are read from, for CI by product: its pull request runs, and for a repo with none
 * (it pushes straight to its default branch) its push runs to that branch; tag and branch pushes, schedules and dispatches
 * are not a push to master. A push starts its workflows side by side, so one push stands for the longest green run of its
 * commit (`greenRunsOf`): its time, its slowest job and its jobs are that run's, never a mix of two workflows.
 */

const DEFAULT_BRANCHES = new Set(['master', 'main'])

export const isPr = (event: string): boolean => event === 'pull_request' || event === 'pull_request_target'

interface Run {
  event: string
  head_branch: string | null
}

export function greenBasis<T extends Run>(runs: readonly T[], choosing: readonly Run[] = runs): T[] {
  return choosing.some((run) => isPr(run.event))
    ? runs.filter((run) => isPr(run.event))
    : runs.filter((run) => run.event === 'push' && run.head_branch !== null && DEFAULT_BRANCHES.has(run.head_branch))
}

interface Outcome extends Run {
  repo: string
  head_sha: string
  minutes: number
  conclusion: string
  newest: boolean
  stood_in: boolean
}

/** The runs a green figure counts: each green run once, and of the push runs each commit's longest. */
export function greenRunsOf<T extends Outcome>(runs: readonly T[]): T[] {
  const green = runs.filter((run) => run.newest && run.conclusion === 'success' && !run.stood_in)
  const pushes = Map.groupBy(
    green.filter((run) => run.event === 'push'),
    // one row may hold several repos, and a fork or a mirror shares its commits
    (run) => `${run.repo} ${run.head_sha}`,
  )
  return [
    ...green.filter((run) => run.event !== 'push'),
    ...[...pushes.values()].map((own) => own.reduce((a, b) => (b.minutes > a.minutes ? b : a))),
  ]
}
