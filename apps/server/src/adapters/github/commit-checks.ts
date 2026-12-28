import * as z from 'zod'
import { conclusionVerdict } from '../../kernel/checks.ts'
import { CheckRuns, CommitStatus, forbidden } from './checks.ts'

/** The most one request reads; a commit with more checks than this logs a line and the rest is unseen. */
const CHECKS_PAGE_SIZE = 100
/** the commits behind the head read for a commit status the head does not carry */
const RECENT_COMMITS = 10
/** the runs of any status of a workflow read back for a job its newest run did not run */
const BRANCH_RUNS = 30
const FULL_SHA = /^[0-9a-f]{40}$/
const FULL_CHECKS_PAGE = 'a full page of checks, more may be unseen'

const GithubCommit = z.looseObject({ sha: z.string().min(1) })

const WorkflowList = z.looseObject({
  workflows: z.array(z.looseObject({ id: z.number().int() })),
})

const WorkflowRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      workflow_id: z.number().int(),
      event: z.string(),
      status: z.string(),
      run_attempt: z.number().int().default(1),
      head_sha: z.string().default(''),
    }),
  ),
})

const Compared = z.looseObject({ status: z.string() })

/** A job of a workflow run says what its check run says, under the same name. */
const WorkflowJobs = z.looseObject({
  jobs: z.array(CheckRuns.shape.check_runs.element.extend({ workflow_name: z.string().nullish() })),
})

/** A check run, or an Actions job standing in for one: only the job names its workflow. */
export type CheckRunItem = z.output<typeof WorkflowJobs>['jobs'][number]
export type CommitStatusItem = z.output<typeof CommitStatus>['statuses'][number]

export interface CommitChecksDeps {
  /** the API base, without a trailing slash */
  api: string
  /** one 200 JSON answer in the shape asked for; anything else throws a `GithubHttpError` */
  read: <T>(url: string, schema: z.ZodType<T>) => Promise<T>
  /** hears of a full page of any of the answers and of refused commit statuses */
  log?: (repo: string, line: string) => void
}

/**
 * The checks of one commit as a fine-grained token can read them, shared by intake and the quality CI read: on a private
 * repo it may not read check runs, and the commit's Actions jobs stand in for them. A check that is not Actions' own is
 * unseen there. A refusal (a 403 that is no rate limit) is remembered for the life of the reader and not asked again.
 */
export function commitChecks(deps: CommitChecksDeps) {
  const { api, read } = deps
  const log = deps.log ?? (() => {})
  const noCheckRuns = new Set<string>()
  const noStatuses = new Set<string>()
  /** per repo, the jobs of each completed run of the commit last read, by run and attempt: they change no more */
  const runJobs = new Map<string, Map<string, CheckRunItem[]>>()

  /** One page of a workflow run's jobs, of its latest attempt. */
  async function jobsOf(repo: string, runId: number): Promise<CheckRunItem[]> {
    const { jobs } = await read(
      `${api}/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowJobs,
    )
    if (jobs.length >= CHECKS_PAGE_SIZE) log(repo, 'a full page of jobs, more may be unseen')
    return jobs
  }

  /** One page of a workflow's runs on a branch, newest first; `status` narrows them (`completed`). */
  async function workflowRuns(repo: string, workflowId: number, branch: string, status?: string) {
    const narrowed = status ? `&status=${status}` : ''
    const listed = await read(
      `${api}/repos/${repo}/actions/workflows/${workflowId}/runs?branch=${encodeURIComponent(branch)}${narrowed}&per_page=${BRANCH_RUNS}`,
      WorkflowRuns,
    )
    return listed.workflow_runs
  }

  /**
   * The newest run of each workflow and event speaks; the jobs come oldest run first, so of two with one name, a reader
   * that keeps the red one is not healed by another workflow's green.
   */
  async function actionsJobs(repo: string, ref: string): Promise<CheckRunItem[]> {
    const sha = FULL_SHA.test(ref)
      ? ref
      : (await read(`${api}/repos/${repo}/commits/${encodeURIComponent(ref)}`, GithubCommit)).sha
    const listed = await read(
      `${api}/repos/${repo}/actions/runs?head_sha=${sha}&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowRuns,
    )
    if (listed.workflow_runs.length >= CHECKS_PAGE_SIZE) log(repo, 'a full page of workflow runs, more may be unseen')
    // GitHub lists the newest run first
    const newest = new Map<string, (typeof listed.workflow_runs)[number]>()
    for (const run of listed.workflow_runs) {
      const of = `${run.workflow_id}:${run.event}`
      if (!newest.has(of)) newest.set(of, run)
    }
    const before = runJobs.get(repo)
    const kept = new Map<string, CheckRunItem[]>()
    const found: CheckRunItem[] = []
    for (const run of [...newest.values()].reverse()) {
      const attempt = `${run.id}:${run.run_attempt}`
      const jobs = before?.get(attempt) ?? (await jobsOf(repo, run.id))
      if (run.status === 'completed') kept.set(attempt, jobs)
      found.push(...jobs)
    }
    runJobs.set(repo, kept)
    return found
  }

  /** per repo, the jobs of each completed default-branch run last read, by run and attempt */
  const branchJobs = new Map<string, Map<string, CheckRunItem[]>>()

  return {
    /** A run's jobs when one page holds them all; null for a full page, which may hide a red one. */
    async wholeJobsOf(repo: string, runId: number): Promise<CheckRunItem[] | null> {
      const jobs = await jobsOf(repo, runId)
      return jobs.length < CHECKS_PAGE_SIZE ? jobs : null
    },
    workflowRuns,

    /**
     * The jobs of the newest run of each workflow on a branch, wherever the branch head stands now: a workflow
     * only dispatched by hand has no run on the head. A run still open speaks by the jobs it has finished (a job is judged
     * by its own conclusion, not its run's state); a job still running or queued says nothing. For each of `names` none of those has a verdict for (a push proven
     * by its pull request skips the matrix), each workflow's older runs are read back, and the verdicts of the newest that
     * ran a job of the name are added. Asked per workflow, so a busy branch (over a page of runs) still answers for each.
     * Always Actions jobs, so a token that may not read check runs sees the same; a completed run's jobs are read once, an
     * open run's again on every pass.
     * A full page of workflows is no whole answer (a workflow beyond it may have the name red): none.
     */
    async branchJobsOf(
      repo: string,
      branch: string,
      names: ReadonlySet<string>,
      nameOf: (jobName: string) => string,
    ): Promise<CheckRunItem[] | null> {
      const workflows = await read(`${api}/repos/${repo}/actions/workflows?per_page=${CHECKS_PAGE_SIZE}`, WorkflowList)
      if (workflows.workflows.length >= CHECKS_PAGE_SIZE) {
        log(repo, 'a full page of workflows, no check is healed from them')
        return null
      }
      const before = branchJobs.get(repo)
      const kept = new Map<string, CheckRunItem[]>()
      const jobsOnce = async (run: { id: number; run_attempt: number; status: string }): Promise<CheckRunItem[]> => {
        const attempt = `${run.id}:${run.run_attempt}`
        const jobs = before?.get(attempt) ?? (await jobsOf(repo, run.id))
        if (run.status === 'completed') kept.set(attempt, jobs)
        return jobs
      }
      const spokenFor = (jobs: CheckRunItem[], wanted: ReadonlySet<string>): CheckRunItem[] =>
        jobs.filter(
          (job) => job.status === 'completed' && conclusionVerdict(job.conclusion) && wanted.has(nameOf(job.name)),
        )
      const histories = []
      for (const { id } of workflows.workflows) {
        // GitHub lists the newest run first
        const [newest, ...older] = await workflowRuns(repo, id, branch)
        if (newest) histories.push({ newest, older })
      }
      // a run id grows with time: the newest run's jobs come first, so the green healFromBranch takes is the newest one
      histories.sort((a, b) => b.newest.id - a.newest.id)
      const found: CheckRunItem[] = []
      // a job of an open run that has not finished says nothing, and names nothing a commit status could be named by
      for (const { newest } of histories)
        found.push(...(await jobsOnce(newest)).filter((job) => job.status === 'completed'))
      const unsaid = new Set(names)
      for (const job of spokenFor(found, names)) unsaid.delete(nameOf(job.name))
      for (const { older } of histories) {
        const wanted = new Set(unsaid)
        for (const run of older) {
          if (wanted.size === 0) break
          const spoken = spokenFor(await jobsOnce(run), wanted)
          found.push(...spoken)
          for (const job of spoken) wanted.delete(nameOf(job.name))
        }
      }
      branchJobs.set(repo, kept)
      return found
    },

    /** The shas of the branch's most recent commits, newest first: the head, then the commits behind it. A failed read throws. */
    async recentCommitsOf(repo: string, branch: string): Promise<string[]> {
      const listed = await read(
        `${api}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${RECENT_COMMITS}`,
        z.array(GithubCommit),
      )
      return listed.map((commit) => commit.sha)
    },

    /** Whether `later` is `sha` itself or holds it in its history. A failed read throws. */
    async atOrAfter(repo: string, later: string, sha: string): Promise<boolean> {
      if (later === sha) return true
      const url = `${api}/repos/${repo}/compare/${encodeURIComponent(sha)}...${encodeURIComponent(later)}?per_page=1`
      const { status } = await read(url, Compared)
      // identical: `later` is a name (a branch) or a short sha of `sha` itself
      return status === 'ahead' || status === 'identical'
    },

    /** The commit's check runs, or its Actions jobs where the token may not read them. `at` names the step being read. */
    async runsOf(
      repo: string,
      ref: string,
      at: (step: string) => void = () => {},
    ): Promise<{ runs: CheckRunItem[]; fromActions: boolean }> {
      if (!noCheckRuns.has(repo)) {
        at('check-runs')
        const url = `${api}/repos/${repo}/commits/${encodeURIComponent(ref)}/check-runs`
        try {
          const listed = await read(`${url}?filter=latest&per_page=${CHECKS_PAGE_SIZE}`, CheckRuns)
          if (listed.check_runs.length >= CHECKS_PAGE_SIZE) log(repo, FULL_CHECKS_PAGE)
          return { runs: listed.check_runs, fromActions: false }
        } catch (error) {
          if (!forbidden(error)) throw error
        }
      }
      at('actions')
      const jobs = await actionsJobs(repo, ref)
      // kept only once the Actions jobs answered: a token that reads neither is asked again every time
      noCheckRuns.add(repo)
      return { runs: jobs, fromActions: true }
    },

    /** The commit's statuses; none, and `refused`, where the token may not read them (said once). */
    async statusesOf(
      repo: string,
      ref: string,
      at: (step: string) => void = () => {},
    ): Promise<{ statuses: CommitStatusItem[]; statusSha: string; refused: boolean }> {
      const none = { statuses: [], statusSha: '', refused: true }
      if (noStatuses.has(repo)) return none
      at('status')
      const url = `${api}/repos/${repo}/commits/${encodeURIComponent(ref)}/status`
      try {
        const combined = await read(`${url}?per_page=${CHECKS_PAGE_SIZE}`, CommitStatus)
        if (combined.statuses.length >= CHECKS_PAGE_SIZE) log(repo, FULL_CHECKS_PAGE)
        return { statuses: combined.statuses, statusSha: combined.sha, refused: false }
      } catch (error) {
        if (!forbidden(error)) throw error
        noStatuses.add(repo)
        log(repo, 'status 403, its commit statuses are unseen until a restart')
        return none
      }
    },
  }
}
