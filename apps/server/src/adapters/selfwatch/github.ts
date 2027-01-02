import { failedTests, storedCiName, testedShaOf } from '@software-factory/contract'
import * as z from 'zod'
import type {
  CiJobs,
  CiJobStats,
  CiLedgerAttempt,
  CiLedgerRun,
  CiLedgerRuns,
  CiLive,
  CiPublished,
  CiReds,
  CiRunTime,
  CiTimes,
} from '../../domains/improve/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { githubReader, type GithubReaderOptions } from '../github/reader.ts'
import { JOB_RATE_LIMITED, readLog } from '../intake/github-job.ts'

const RUNS_PAGE_SIZE = 30

const GithubRepo = z.looseObject({ default_branch: z.string().min(1) })

const WorkflowRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      name: z.string().nullish(),
      head_sha: z.string(),
      status: z.string().nullish(),
      conclusion: z.string().nullish(),
      html_url: z.string(),
      created_at: z.string(),
    }),
  ),
})

/** The reader's options: `locate` names the repo's main checkout, inside the allowed roots. */
export type GithubCiOptions = GithubReaderOptions & Required<Pick<GithubReaderOptions, 'locate'>>

/** A workflow run in one of these statuses is not finished: GitHub's `completed` is the only end. */
const FINISHED = 'completed'

/**
 * Whether any workflow run of a branch is queued or in progress (the newest page of runs, any status). Reads only; the
 * errors are `githubReader`'s, and a branch with no run is a plain no.
 */
export function githubCiLive(options: GithubCiOptions): CiLive {
  const { api, read, slugOf } = githubReader(options)

  return {
    async running(repo, branch) {
      const found = await slugOf(repo)
      if (!found.ok) return found
      const runs = await read(
        `${api}/repos/${found.value}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=${RUNS_PAGE_SIZE}`,
        WorkflowRuns,
      )
      if (!runs.ok) return runs
      return ok(runs.value.workflow_runs.some((run) => run.status && run.status !== FINISHED))
    },
  }
}

const TIMES_PAGE_SIZE = 100
/** At most this many pages of runs are read for a repo: 300 runs of the window. */
const TIMES_MAX_PAGES = 3
/** The CI ledger's pages of runs a pass reads: GitHub lists at most 1000 runs a query (10 pages); a steady pass reads one. */
const LEDGER_MAX_PAGES = 10
const MINUTE_MS = 60_000

const TimedRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      event: z.string(),
      head_branch: z.string().nullish(),
      conclusion: z.string().nullish(),
      run_attempt: z.number().int().nullish(),
      run_started_at: z.string().nullish(),
      updated_at: z.string(),
    }),
  ),
})

/**
 * How long the repo's finished CI runs took since a date: pushes to the default branch and pull request runs, ended
 * green or red (a cancelled or skipped run says nothing about the duration). A run is `flaky` when it ended green on a
 * rerun. Reads only, newest first, at most three pages; errors are `githubReader`'s.
 */
export function githubCiTimes(options: GithubCiOptions): CiTimes {
  const { api, read, slugOf } = githubReader(options)

  return async (repo, since) => {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const info = await read(`${api}/repos/${found.value}`, GithubRepo)
    if (!info.ok) return info
    const runs: CiRunTime[] = []
    let truncated = false
    for (let page = 1; page <= TIMES_MAX_PAGES; page++) {
      const answer = await read(
        `${api}/repos/${found.value}/actions/runs?status=completed&created=%3E%3D${since.toISOString().slice(0, 10)}&per_page=${TIMES_PAGE_SIZE}&page=${page}`,
        TimedRuns,
      )
      if (!answer.ok) return answer
      for (const run of answer.value.workflow_runs) {
        const conclusion = run.conclusion
        if ((conclusion !== 'success' && conclusion !== 'failure') || !run.run_started_at) continue
        const kind =
          run.event === 'push' && run.head_branch === info.value.default_branch
            ? 'default'
            : run.event === 'pull_request' || run.event === 'pull_request_target'
              ? 'pr'
              : null
        const ms = Date.parse(run.updated_at) - Date.parse(run.run_started_at)
        if (!kind || !Number.isFinite(ms) || ms < 0) continue
        runs.push({
          kind,
          minutes: ms / MINUTE_MS,
          conclusion,
          flaky: conclusion === 'success' && (run.run_attempt ?? 1) > 1,
        })
      }
      if (answer.value.workflow_runs.length < TIMES_PAGE_SIZE) break
      truncated = page === TIMES_MAX_PAGES
    }
    return ok({ runs, truncated })
  }
}

const LedgerRun = z.looseObject({
  id: z.number().int(),
  name: z.string().nullish(),
  path: z.string().nullish(),
  display_title: z.string().nullish(),
  event: z.string(),
  head_branch: z.string().nullish(),
  head_sha: z.string(),
  conclusion: z.string().nullish(),
  run_attempt: z.number().int().nullish(),
  created_at: z.string(),
  run_started_at: z.string().nullish(),
  updated_at: z.string(),
})

const LedgerRuns = z.looseObject({ workflow_runs: z.array(LedgerRun) })

/** The workflow file a run ran, `ci.yml` of `.github/workflows/ci.yml` (a path may carry the ref after `@`); null when GitHub gives none. */
const workflowFileOf = (path: string | null | undefined): string | null =>
  path?.replace(/@.*$/, '').split('/').pop() || null

/** A finished run as the ledger keeps it; null for one with no end or no start, or a time that does not read. */
function ledgerRunOf(run: z.infer<typeof LedgerRun>, fallbackAttempt = 1): CiLedgerRun | null {
  if (!run.conclusion || !run.run_started_at) return null
  const attempt = run.run_attempt ?? fallbackAttempt
  const startedAt = new Date(run.run_started_at)
  const finishedAt = new Date(run.updated_at)
  const queuedAt = attempt > 1 ? startedAt : new Date(run.created_at)
  if ([queuedAt, startedAt, finishedAt].some((d) => Number.isNaN(d.getTime()))) return null
  // the clock of one run is one clock: a run that ends before it starts, or starts before it was queued, is clamped
  return {
    runId: run.id,
    workflow: run.name?.trim() || 'workflow',
    workflowFile: workflowFileOf(run.path),
    event: run.event,
    headBranch: run.head_branch ?? null,
    headSha: run.head_sha,
    testedSha: testedShaOf(run),
    runAttempt: attempt,
    queuedAt: queuedAt > startedAt ? startedAt : queuedAt,
    startedAt,
    finishedAt: finishedAt < startedAt ? startedAt : finishedAt,
    conclusion: run.conclusion,
  }
}

/**
 * The finished workflow runs of the repo created since a date, newest first, at most 10 pages (1000 runs, GitHub's cap a query), for the CI
 * ledger: every conclusion (a cancelled run held its head's pull request waiting too), with when it was queued, started
 * and finished. Each run is its latest attempt; the earlier ones are `githubCiAttempt`'s. A rerun is queued at its latest
 * attempt's start, not at the first attempt's creation. Reads only; errors are `githubReader`'s.
 */
export function githubCiLedger(options: GithubCiOptions): CiLedgerRuns {
  const { api, read, slugOf } = githubReader(options)

  return async (repo, since) => {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const runs: CiLedgerRun[] = []
    for (let page = 1; page <= LEDGER_MAX_PAGES; page++) {
      const answer = await read(
        `${api}/repos/${found.value}/actions/runs?status=completed&created=%3E%3D${since.toISOString().slice(0, 10)}&per_page=${TIMES_PAGE_SIZE}&page=${page}`,
        LedgerRuns,
      )
      if (!answer.ok) return answer
      for (const run of answer.value.workflow_runs) {
        const mapped = ledgerRunOf(run)
        if (mapped) runs.push(mapped)
      }
      if (answer.value.workflow_runs.length < TIMES_PAGE_SIZE) break
    }
    return ok(runs)
  }
}

/**
 * One earlier attempt of a run, for the CI ledger: the run as it stood at that attempt, with that attempt's start and end
 * and conclusion. Reads only; errors are `githubReader`'s, and an attempt GitHub no longer shows is `refused`.
 */
export function githubCiAttempt(options: GithubCiOptions): CiLedgerAttempt {
  const { api, read, slugOf } = githubReader(options)

  return async (repo, runId, attempt) => {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const answer = await read(`${api}/repos/${found.value}/actions/runs/${runId}/attempts/${attempt}`, LedgerRun)
    if (!answer.ok) return answer
    return ok(ledgerRunOf(answer.value, attempt))
  }
}

const JOBS_PAGE_SIZE = 100
/** A run has at most this many jobs read: 300 is far past any matrix. */
const JOBS_MAX_PAGES = 3
/** The stand-in job of a default-branch run that rests on its head's green run. */
const STAND_IN_JOB = 'proven'
/** A hosted macOS label (`macos-15`, `macos-latest-large`): these jobs have a limit of their own. */
const MACOS_LABEL = /^macos-/i
const SECOND_MS = 1000

const RunJobs = z.looseObject({
  jobs: z.array(
    z.looseObject({
      name: z.string(),
      conclusion: z.string().nullish(),
      created_at: z.string().nullish(),
      started_at: z.string().nullish(),
      completed_at: z.string().nullish(),
      runner_name: z.string().nullish(),
      labels: z.array(z.string()).nullish(),
      steps: z.array(z.looseObject({ name: z.string(), conclusion: z.string().nullish() })).nullish(),
    }),
  ),
})

const DEPLOY_NAME = /^deploy\b/i

/**
 * Whether a run's own deploy was left out: the steps named for one decide where there are any (a job that skips them still
 * succeeds), else the jobs named for one.
 */
function deployedNothing(jobs: z.infer<typeof RunJobs>['jobs']): boolean {
  const steps = jobs.flatMap((job) => job.steps ?? []).filter((step) => DEPLOY_NAME.test(step.name))
  const named = steps.length > 0 ? steps : jobs.filter((job) => DEPLOY_NAME.test(job.name))
  return named.some((part) => part.conclusion === 'skipped') && !named.some((part) => part.conclusion === 'success')
}

const RELEASES_PAGE_SIZE = 100
const RELEASES_MAX_PAGES = 5
const Releases = z.array(z.looseObject({ published_at: z.string().nullish() }))

/** The releases GitHub holds for a repo, page by page until one older than `since`. A draft has no publish time. */
export function githubCiPublished(options: GithubCiOptions): CiPublished {
  const { api, read, slugOf } = githubReader(options)

  return async (repo, since) => {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const at: Date[] = []
    for (let page = 1; page <= RELEASES_MAX_PAGES; page++) {
      const answer = await read(
        `${api}/repos/${found.value}/releases?per_page=${RELEASES_PAGE_SIZE}&page=${page}`,
        Releases,
      )
      if (!answer.ok) return answer
      for (const release of answer.value) if (release.published_at) at.push(new Date(release.published_at))
      if (answer.value.length < RELEASES_PAGE_SIZE) return ok({ at, from: null })
      if (at.some((published) => published < since)) break
    }
    return ok({ at, from: at.reduce((a, b) => (a < b ? a : b), new Date()) })
  }
}

/**
 * What the jobs of one workflow run say, for the CI ledger: the jobs that ran (on a runner, not skipped), their minutes,
 * the first start, the longest wait of one job from created to started, whether one ran on a self-hosted runner, and
 * whether the only job that ran is the stand-in `proven`. The latest attempt's jobs. Reads only; errors are
 * `githubReader`'s, and a run GitHub no longer shows is `refused`.
 */
export function githubCiJobs(options: GithubCiOptions): CiJobs {
  const { api, read, slugOf } = githubReader(options)

  return async (repo, runId) => {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const listed: z.infer<typeof RunJobs>['jobs'] = []
    for (let page = 1; page <= JOBS_MAX_PAGES; page++) {
      const answer = await read(
        `${api}/repos/${found.value}/actions/runs/${runId}/jobs?filter=latest&per_page=${JOBS_PAGE_SIZE}&page=${page}`,
        RunJobs,
      )
      if (!answer.ok) return answer
      listed.push(...answer.value.jobs)
      if (answer.value.jobs.length < JOBS_PAGE_SIZE) break
    }
    const jobs = listed.filter((j) => j.runner_name && j.started_at && j.completed_at && j.conclusion !== 'skipped')
    let minutes = 0
    let first: Date | null = null
    let longest: number | null = null
    const spans: CiJobStats['spans'] = []
    let slowest: CiJobStats['slowestJob'] = null
    const jobTimes: CiJobStats['jobTimes'] = []
    for (const job of jobs) {
      const started = new Date(job.started_at ?? '')
      const completed = new Date(job.completed_at ?? '')
      if (Number.isNaN(started.getTime()) || Number.isNaN(completed.getTime())) continue
      const own = Math.max(0, completed.getTime() - started.getTime()) / MINUTE_MS
      minutes += own
      jobTimes.push({ name: job.name, minutes: own })
      if (slowest === null || own > slowest.minutes) slowest = { name: job.name, minutes: own }
      const ended = completed < started ? started : completed
      spans.push(job.labels?.some((label) => MACOS_LABEL.test(label)) ? [started, ended, 'macos'] : [started, ended])
      if (!first || started < first) first = started
      const created = job.created_at ? new Date(job.created_at) : started
      const wait = Math.max(0, started.getTime() - (Number.isNaN(created.getTime()) ? started : created).getTime())
      longest = Math.max(longest ?? 0, wait / SECOND_MS)
    }
    const stats: CiJobStats = {
      jobs: jobs.length,
      jobMinutes: minutes,
      firstStartedAt: first,
      spans,
      longestWaitSeconds: longest,
      selfHosted: jobs.some((j) => j.labels?.includes('self-hosted')),
      stoodIn: jobs.length === 1 && jobs[0]?.name === STAND_IN_JOB,
      jobTimes,
      slowestJob: slowest,
      deployedNothing: deployedNothing(listed),
    }
    return ok(stats)
  }
}

const AttemptJobs = z.looseObject({
  jobs: z.array(z.looseObject({ id: z.number().int(), name: z.string(), conclusion: z.string().nullish() })),
})

/** A log is read to its end, at most 4 MiB of it kept. */
const LOG_TIMEOUT_MS = 30_000
/** What GitHub answers for a run or a log it no longer has. */
const GONE = [404, 410]

/**
 * The failed jobs of one attempt of a run and the tests each one's log names, for the CI ledger. Reads only; errors are
 * `githubReader`'s, but a run or a log GitHub no longer has is `gone`.
 */
export function githubCiReds(options: GithubCiOptions): CiReds & { unfinishedJobs: CiReds['failedJobs'] } {
  const { api, read, slugOf } = githubReader(options)
  const access = { fetch: options.fetch ?? fetch, token: options.token, timeoutMs: LOG_TIMEOUT_MS }

  async function jobsOf(repo: string, runId: number, attempt: number, wanted: (conclusion: string) => boolean) {
    const found = await slugOf(repo)
    if (!found.ok) return found
    const failed: { id: number; name: string }[] = []
    for (let page = 1; page <= JOBS_MAX_PAGES; page++) {
      const answer = await read(
        `${api}/repos/${found.value}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=${JOBS_PAGE_SIZE}&page=${page}`,
        AttemptJobs,
      )
      if (!answer.ok) {
        const gone = GONE.some((status) => answer.error.detail === `github ${status}`)
        return gone ? err(portError('gone', answer.error.detail)) : answer
      }
      for (const job of answer.value.jobs)
        if (wanted(job.conclusion ?? '')) failed.push({ id: job.id, name: storedCiName(job.name) })
      if (answer.value.jobs.length < JOBS_PAGE_SIZE) break
    }
    return ok(failed)
  }

  return {
    failedJobs: (repo, runId, attempt) => jobsOf(repo, runId, attempt, (conclusion) => conclusion === 'failure'),
    // cancelled, timed out and the like: the job did not pass and no test of it says why
    unfinishedJobs: (repo, runId, attempt) =>
      jobsOf(repo, runId, attempt, (conclusion) => !['failure', 'success', 'skipped', 'neutral'].includes(conclusion)),
    async failedTests(repo, jobId) {
      const found = await slugOf(repo)
      if (!found.ok) return found
      const log = await readLog(access, `${api}/repos/${found.value}/actions/jobs/${jobId}/logs`)
      if (log.ok)
        return ok(failedTests(log.text).map((t) => ({ file: storedCiName(t.file), name: storedCiName(t.name) })))
      if (log.status !== undefined && GONE.includes(log.status)) return err(portError('gone', log.why))
      return err(portError(log.why === JOB_RATE_LIMITED || log.why === 'timeout' ? 'timeout' : 'unreadable', log.why))
    },
  }
}
