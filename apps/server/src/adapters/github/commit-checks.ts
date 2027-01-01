import {
  batchListQuery,
  batchWorkflowOf,
  type BatchVerdictModel,
  CAUSE_CI_WORKFLOW,
  CAUSE_JOB,
  FULL_CI_WORKFLOW,
  isBatchRun,
  runIdIn,
  testedShaOf,
} from '@software-factory/contract'
import * as z from 'zod'
import { conclusionVerdict } from '../../kernel/checks.ts'
import { CheckRuns, CommitStatus, forbidden, GithubHttpError } from './checks.ts'

/** The most one request reads; a commit with more checks than this logs a line and the rest is unseen. */
const CHECKS_PAGE_SIZE = 100
/** the commits behind the head read for a commit status the head does not carry */
const RECENT_COMMITS = 10
/** the runs of any status of a workflow read back for a job its newest run did not run */
const BRANCH_RUNS = 30
/** the newest full runs asked for: a day has fewer */
const FULL_RUNS = 30
/** How long the list of full runs answers: one look at many commits asks once, and a repo with no such workflow hourly. */
const FULL_RUNS_KEPT_MS = 20_000
const NO_FULL_RUNS_KEPT_MS = 3_600_000
/** How long the workflow a repo's project file names is kept. */
const WORKFLOW_KEPT_MS = 3_600_000
const FULL_SHA = /^[0-9a-f]{40}$/
const FULL_CHECKS_PAGE = 'a full page of checks, more may be unseen'
/** How long a red full run waits for the server to take it up before it is read as it is. */
const VERDICT_HOLD_MS = 10 * 60_000
/** The longest a red full run reads as still running: the loop gives up at 90 minutes, and no error of it hides a red longer. */
const VERDICT_WAIT_MS = 2 * 60 * 60_000

const GithubCommit = z.looseObject({ sha: z.string().min(1) })

const WorkflowList = z.looseObject({
  workflows: z.array(z.looseObject({ id: z.number().int(), path: z.string().optional() })),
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
      display_title: z.string().nullish(),
      conclusion: z.string().nullish(),
      updated_at: z.string().optional(),
    }),
  ),
})

const FileContent = z.looseObject({ content: z.string(), encoding: z.string() })

const Compared = z.looseObject({ status: z.string() })
const ComparedCommits = Compared.extend({ commits: z.array(GithubCommit).default([]) })

/** The events by which a hand or a clock starts a run. */
const HAND_OR_CLOCK_EVENTS = new Set(['workflow_dispatch', 'repository_dispatch', 'schedule'])

/** A job of a workflow run says what its check run says, under the same name. */
const WorkflowJobs = z.looseObject({
  jobs: z.array(
    CheckRuns.shape.check_runs.element.extend({
      workflow_name: z.string().nullish(),
      /** set here, never by GitHub: the job's run was started by hand or by the server, on any commit */
      started: z.boolean().optional(),
    }),
  ),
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
  /** the stored verdict of a commit's full run (`factory.batch_verdicts`); absent: a red run is read as GitHub has it */
  verdictOf?: (repo: string, sha: string) => Promise<BatchVerdictModel>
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
    // GitHub files a cause run under the branch's tip, whatever commit it tests: its job is no check of any
    return jobs.filter((job) => job.name !== CAUSE_JOB)
  }

  /** What the server says of a red full run; `pending` too while it may still take the run up. */
  async function verdictFor(repo: string, run: ListedRun): Promise<BatchVerdictModel | null> {
    const verdict = await deps.verdictOf?.(repo, run.head_sha)
    if (!verdict) return null
    const age = run.updated_at === undefined ? Number.POSITIVE_INFINITY : Date.now() - Date.parse(run.updated_at)
    if (verdict.state === 'none' && age < VERDICT_HOLD_MS) return { state: 'pending', words: '' }
    return verdict.state === 'pending' && age >= VERDICT_WAIT_MS ? { state: 'none', words: '' } : verdict
  }

  /**
   * A full run's jobs as the verdict has them: a flaky run's red jobs are green, and an undecided one's are still running.
   * `keepRed`: where a red only blocks an older green from healing, an undecided job stays red.
   */
  async function judgedJobs(
    repo: string,
    run: ListedRun,
    jobs: CheckRunItem[],
    keepRed = false,
  ): Promise<CheckRunItem[]> {
    const red = (job: CheckRunItem) => conclusionVerdict(job.conclusion) === 'red'
    if (!jobs.some(red)) return jobs
    const state = (await verdictFor(repo, run))?.state
    if (state === 'flaky') return jobs.map((job) => (red(job) ? { ...job, conclusion: 'success' } : job))
    if (state !== 'pending' || keepRed) return jobs
    return jobs.map((job) => (red(job) ? { ...job, status: 'in_progress', conclusion: null } : job))
  }

  /** One page of a workflow's runs on a branch, newest first; `status` narrows them (`completed`). */
  async function workflowRuns(repo: string, workflowId: number, branch: string, status?: string) {
    const narrowed = status ? `&status=${status}` : ''
    const listed = await read(
      `${api}/repos/${repo}/actions/workflows/${workflowId}/runs?branch=${encodeURIComponent(branch)}${narrowed}&per_page=${BRANCH_RUNS}`,
      WorkflowRuns,
    )
    return listed.workflow_runs.map((run) => ({ ...run, head_sha: testedShaOf(run) }))
  }

  /** A full run: its title names the commit it tested, which may be older than another run's. Any other started run tested the commit it is filed under. */
  const namesCommit = (run: ListedRun): boolean => testedShaOf({ ...run, head_sha: '' }) !== ''

  type ListedRun = z.output<typeof WorkflowRuns>['workflow_runs'][number]
  const fullRuns = new Map<string, { until: number; runs: ListedRun[] }>()
  /** per repo, the jobs of its completed full runs, by run and attempt: they change no more */
  const fullJobs = new Map<string, Map<string, CheckRunItem[]>>()

  const workflowNames = new Map<string, { until: number; workflow: string }>()

  /** The batch workflow the project.yaml of the repo's default branch names; full.yml where it names none or is not read. */
  async function batchWorkflow(repo: string): Promise<string> {
    const known = workflowNames.get(repo)
    if (known && known.until > Date.now()) return known.workflow
    let workflow = FULL_CI_WORKFLOW
    try {
      const { content, encoding } = await read(`${api}/repos/${repo}/contents/project.yaml`, FileContent)
      if (encoding === 'base64') workflow = batchWorkflowOf(Buffer.from(content, 'base64').toString()) ?? workflow
    } catch (error) {
      const absent = error instanceof GithubHttpError && error.status === 404
      if (!absent && !forbidden(error)) throw error
    }
    workflowNames.set(repo, { until: Date.now() + WORKFLOW_KEPT_MS, workflow })
    return workflow
  }

  /** The newest full runs (the batch workflow's), `head_sha` the commit each tested (empty where its title names none); none in a repo without that workflow. */
  async function fullRunsOf(repo: string): Promise<ListedRun[]> {
    const known = fullRuns.get(repo)
    if (known && known.until > Date.now()) return known.runs
    let runs: ListedRun[] = []
    let keptMs = FULL_RUNS_KEPT_MS
    const workflow = await batchWorkflow(repo)
    try {
      const listed = await read(
        `${api}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=${FULL_RUNS}${batchListQuery(workflow)}`,
        WorkflowRuns,
      )
      runs = listed.workflow_runs
        .filter((run) => isBatchRun(workflow, { event: run.event, title: run.display_title }))
        .map((run) => ({ ...run, head_sha: testedShaOf({ ...run, head_sha: '' }) }))
    } catch (error) {
      const absent = error instanceof GithubHttpError && error.status === 404
      if (!absent && !forbidden(error)) throw error
      if (!absent) log(repo, `the runs of ${workflow} may not be read, they are unseen`)
      keptMs = NO_FULL_RUNS_KEPT_MS
    }
    fullRuns.set(repo, { until: Date.now() + keptMs, runs })
    return runs
  }

  /** The jobs of a full run, filed under the commit it tested. */
  async function fullJobsOf(repo: string, run: ListedRun): Promise<CheckRunItem[]> {
    const kept = fullJobs.get(repo) ?? new Map<string, CheckRunItem[]>()
    fullJobs.set(repo, kept)
    const attempt = `${run.id}:${run.run_attempt}`
    const jobs =
      kept.get(attempt) ??
      (await jobsOf(repo, run.id)).map((job) => ({ ...job, head_sha: run.head_sha, started: true }))
    if (run.status === 'completed') kept.set(attempt, jobs)
    const listed = new Set((fullRuns.get(repo)?.runs ?? []).map((one) => `${one.id}:${one.run_attempt}`))
    for (const old of kept.keys()) if (!listed.has(old)) kept.delete(old)
    return jobs
  }

  /**
   * Without what a hand or a clock started on the commit (a full run, a scheduled job), which proves nothing of it.
   */
  async function startedWithLanding(repo: string, sha: string, runs: CheckRunItem[]): Promise<CheckRunItem[]> {
    const listed = await read(
      `${api}/repos/${repo}/actions/runs?head_sha=${sha}&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowRuns,
    )
    const apart = new Set(
      listed.workflow_runs.filter((run) => HAND_OR_CLOCK_EVENTS.has(run.event)).map((run) => String(run.id)),
    )
    return runs.filter((item) => !apart.has(runIdIn(item.html_url) ?? ''))
  }

  /**
   * The checks that tested the commit, of those GitHub files under it: a full run started while the commit was the branch's
   * tip is filed there and may have tested another one, and the full run of this commit may be filed under a later tip.
   */
  async function onTested(repo: string, ref: string, runs: CheckRunItem[], ownOnly = false): Promise<CheckRunItem[]> {
    const full = ownOnly ? [] : await fullRunsOf(repo)
    if (!ownOnly && full.length === 0) return runs
    const sha = FULL_SHA.test(ref)
      ? ref
      : (await read(`${api}/repos/${repo}/commits/${encodeURIComponent(ref)}`, GithubCommit)).sha
    if (ownOnly) return startedWithLanding(repo, sha, runs)
    const ofRun = new Map(full.map((run) => [String(run.id), run]))
    const other = runs.filter((item) => !ofRun.has(runIdIn(item.html_url) ?? ''))
    const own = full.find((run) => run.head_sha === sha && run.conclusion !== 'cancelled')
    return own ? [...other, ...(await judgedJobs(repo, own, await fullJobsOf(repo, own)))] : other
  }

  /** The green jobs of the branch's runs that tested one of the commits; an open run speaks by the jobs it has finished. */
  async function passedOn(repo: string, branch: string, commits: ReadonlySet<string>): Promise<CheckRunItem[]> {
    if (commits.size === 0) return []
    const listed = await read(
      `${api}/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowRuns,
    )
    const before = laterJobs.get(repo)
    const kept = new Map<string, CheckRunItem[]>()
    const passed: CheckRunItem[] = []
    for (const run of listed.workflow_runs) {
      if (!commits.has(testedShaOf(run))) continue
      const attempt = `${run.id}:${run.run_attempt}`
      const jobs = before?.get(attempt) ?? (await jobsOf(repo, run.id))
      if (run.status === 'completed') kept.set(attempt, jobs)
      passed.push(...jobs.filter((job) => job.status === 'completed' && conclusionVerdict(job.conclusion) === 'green'))
    }
    laterJobs.set(repo, kept)
    return passed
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

  /** per repo, the jobs of each completed run on a commit after the red full run's, by run and attempt */
  const laterJobs = new Map<string, Map<string, CheckRunItem[]>>()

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
      const jobsOnce = async (run: ListedRun): Promise<CheckRunItem[]> => {
        const attempt = `${run.id}:${run.run_attempt}`
        const jobs =
          before?.get(attempt) ??
          (await jobsOf(repo, run.id)).map((job) =>
            namesCommit(run) ? { ...job, head_sha: run.head_sha, started: true } : job,
          )
        if (run.status === 'completed') kept.set(attempt, jobs)
        return namesCommit(run) ? judgedJobs(repo, run, jobs, true) : jobs
      }
      const spokenFor = (jobs: CheckRunItem[], wanted: ReadonlySet<string>): CheckRunItem[] =>
        jobs.filter(
          (job) => job.status === 'completed' && conclusionVerdict(job.conclusion) && wanted.has(nameOf(job.name)),
        )
      const histories = []
      for (const { id, path } of workflows.workflows) {
        // its runs hold no check: reading back through them would only cost the budget
        if (path?.endsWith(`/${CAUSE_CI_WORKFLOW}`)) continue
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
      /** leaves out what a hand or a clock started (a full run, a scheduled job) */
      ownOnly = false,
    ): Promise<{ runs: CheckRunItem[]; fromActions: boolean }> {
      if (!noCheckRuns.has(repo)) {
        at('check-runs')
        const url = `${api}/repos/${repo}/commits/${encodeURIComponent(ref)}/check-runs`
        try {
          const listed = await read(`${url}?filter=latest&per_page=${CHECKS_PAGE_SIZE}`, CheckRuns)
          if (listed.check_runs.length >= CHECKS_PAGE_SIZE) log(repo, FULL_CHECKS_PAGE)
          const checks = listed.check_runs.filter((item) => item.name !== CAUSE_JOB)
          return { runs: await onTested(repo, ref, checks, ownOnly), fromActions: false }
        } catch (error) {
          if (!forbidden(error)) throw error
        }
      }
      at('actions')
      const jobs = await actionsJobs(repo, ref)
      // kept only once the Actions jobs answered: a token that reads neither is asked again every time
      noCheckRuns.add(repo)
      return { runs: await onTested(repo, ref, jobs, ownOnly), fromActions: true }
    },

    /**
     * The red jobs of the newest full run that ended, and the commit it tested, less those a run on a later commit of the
     * branch already passed: an older red never undoes a newer green. Null: it was not red, or the branch does not hold its
     * commit. A failed read throws.
     */
    async redFullRun(
      repo: string,
      branch: string,
      nameOf: (jobName: string) => string,
    ): Promise<{ sha: string; jobs: CheckRunItem[]; words: string } | null> {
      const last = (await fullRunsOf(repo)).find(
        (run) => run.status === 'completed' && run.head_sha !== '' && conclusionVerdict(run.conclusion),
      )
      if (!last || conclusionVerdict(last.conclusion) !== 'red') return null
      const judged = await judgedJobs(repo, last, await fullJobsOf(repo, last))
      const jobs = judged.filter((job) => conclusionVerdict(job.conclusion) === 'red')
      if (jobs.length === 0) return null
      const compared = await read(
        `${api}/repos/${repo}/compare/${last.head_sha}...${encodeURIComponent(branch)}?per_page=${CHECKS_PAGE_SIZE}`,
        ComparedCommits,
      )
      if (compared.status !== 'ahead' && compared.status !== 'identical') return null
      const passed = await passedOn(repo, branch, new Set(compared.commits.map((commit) => commit.sha)))
      const passedNames = new Set(passed.map((job) => nameOf(job.name)))
      const words = (await verdictFor(repo, last))?.words ?? ''
      return { sha: last.head_sha, jobs: jobs.filter((job) => !passedNames.has(nameOf(job.name))), words }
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
