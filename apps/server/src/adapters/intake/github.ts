import { join } from 'node:path'
import { cleanText, MAX_TITLE_CHARS, storable } from '@software-factory/contract'
import * as z from 'zod'
import type { Received, RepoSignals, Triaged } from '../../domains/intake/model.ts'
import type { IntakeSink, ProjectSignals, Writeback } from '../../domains/intake/ports.ts'
import { fingerprintOf, workflowSubject } from '../../domains/intake/rules.ts'
import type { Clock } from '../../kernel/clock.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { conclusionVerdict, shardFamilyOf, statusVerdict } from '../../kernel/checks.ts'
import { CheckRuns, CommitStatus, githubGet, githubHeaders } from '../github/checks.ts'
import { type JobEvidence, jobRef, readJobEvidence, runRef } from './github-job.ts'
import { GITHUB_API, parseRemote, plainName } from '../github/reader.ts'
import { helperEnv, runHelper, type RunProcess } from './process.ts'

const REMOTE_TIMEOUT_MS = 10_000
const HTTP_TIMEOUT_MS = 15_000
const MAX_BODY_CHARS = 4000
const PAGE_SIZE = 50
const MAX_WRITEBACKS = 20
const MAX_SUMMARY_CHARS = 300
const BACKLOG_PAGE_SIZE = 100
const MAX_BACKLOG_PAGES = 10
const COMMENTS_PAGE_SIZE = 100
const MAX_COMMENT_PAGES = 10
/** GitHub says "you cannot write here" (or the issue is gone): recorded, not retried every pass. */
const CANNOT_WRITE = new Set([403, 404, 410, 422])
/** The most one request reads; a head with more checks than this logs one line and the rest is unseen. */
const CHECKS_PAGE_SIZE = 100
const MAX_CHECK_NAME_CHARS = 200
const LOOP_MARKER = /<!-- factory-loop:([A-Za-z0-9._-]+) -->/

export interface GithubPollerDeps {
  sink: IntakeSink
  projects: ProjectSignals
  /** the directory a project's `repo` names are under */
  sourceRoot: string
  /** `FACTORY_GITHUB_TOKEN`; without it the source is off */
  token: string | null
  /** the API base; a test or scenario points it at a local fake */
  apiUrl?: string
  run?: RunProcess
  fetch?: typeof fetch
  log?: (line: string) => void
  /** not read here; accepted so the three pollers share one shape */
  clock?: Clock
  /** `FACTORY_GITHUB_BACKLOG`: the first pass after a start also files every older open issue (once per process) */
  backlog?: boolean
}

const Issues = z.array(
  z.looseObject({
    number: z.number().int(),
    title: z.string(),
    body: z.string().nullish(),
    html_url: z.string(),
    created_at: z.string(),
    labels: z.array(z.looseObject({ name: z.string() })),
    user: z.looseObject({ login: z.string() }).nullish(),
    pull_request: z.unknown().optional(),
  }),
)
type GithubIssue = z.output<typeof Issues>[number]

const WorkflowRun = z.looseObject({ workflow_id: z.number().int() })

const GithubRepo = z.looseObject({ default_branch: z.string().min(1) })

const GithubCommit = z.looseObject({ sha: z.string().min(1) })

const WorkflowRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      id: z.number().int(),
      workflow_id: z.number().int(),
      event: z.string(),
      status: z.string(),
      run_attempt: z.number().int().default(1),
    }),
  ),
})

/** A job of a workflow run says what its check run says, under the same name. */
const WorkflowJobs = z.looseObject({
  jobs: z.array(CheckRuns.shape.check_runs.element.extend({ workflow_name: z.string().nullish() })),
})
/** A check run, or an Actions job standing in for one: only the job names its workflow. */
type CheckRunItem = z.output<typeof WorkflowJobs>['jobs'][number]

const PULLS_PAGE_SIZE = 100
const Pulls = z.array(z.looseObject({ head: z.looseObject({ ref: z.string() }) }))

const Comments = z.array(z.looseObject({ body: z.string().nullish() }))

/** A request that did not give a usable answer: the status or the kind of failure, never a body. */
class HttpError extends Error {
  constructor(
    readonly status: number | string,
    readonly limited = false,
  ) {
    super(`github ${status}`)
  }
}

/** A 403 that is about what the token may read, not GitHub's rate limit. */
const forbidden = (error: unknown): boolean => error instanceof HttpError && error.status === 403 && !error.limited

const statusOf = (error: unknown): number | string => (error instanceof HttpError ? error.status : 'error')

interface Check {
  name: string
  sha: string
  state: 'down' | 'up'
  kind: 'check_run' | 'status'
  /** the run's conclusion or the status's state */
  result: string
  url: string | null
  /** the workflow's name, where the check was read as an Actions job */
  workflowName?: string
}

const markerOf = (issueId: string): string => `<!-- factory-issue:${issueId} -->`

/** A check's name is a third party's text: cleaned and clipped, and the same everywhere it is used as a key. */
const checkName = (name: string): string => cleanText(name.slice(0, MAX_CHECK_NAME_CHARS)) || 'unnamed'

function checkReceived(
  project: RepoSignals,
  repo: string,
  branch: string,
  check: Check,
  evidence: JobEvidence | undefined,
  workflow: string | undefined,
): Received {
  const name = checkName(check.name)
  const subject = `${repo}:${name}`
  const workflowName = check.workflowName ? checkName(check.workflowName) : undefined
  const title = cleanText(
    `${check.state === 'down' ? 'Failing' : 'Passing'} check "${name}" on ${repo} (${branch})`.slice(
      0,
      MAX_TITLE_CHARS,
    ),
  )
  return {
    signal: {
      source: 'checks',
      kind: 'alert',
      origin: 'github',
      trust: 'machine',
      repo: project.repo,
      fingerprint: `checks:${subject}`,
      title,
      text: [
        title,
        ...(workflowName ? [`Workflow: ${workflowName}`] : []),
        ...(evidence?.steps?.length ? [`Failed steps: ${evidence.steps.join('; ')}`] : []),
      ].join('\n'),
      link: check.url,
      madeBy: null,
      probe: false,
    },
    alert: {
      subject,
      event: `${check.state}@${check.sha}:${name}`,
      status: check.state,
      ...(workflow ? { workflow: `${repo}:${branch}:${workflow}` } : {}),
      facts: storable({
        check: name,
        kind: check.kind,
        result: check.result,
        sha: check.sha,
        branch,
        ...(workflowName ? { workflowName } : {}),
        ...(check.url ? { url: check.url } : {}),
        ...evidence,
      }),
    },
  }
}

/** The login GitHub gives an issue a workflow of the repo itself opened with its own token. */
const ACTIONS_BOT = 'github-actions[bot]'

/** How an issue came in: through the label, as the owner's own, or not at all (a stranger's, held). */
type Admitted = 'label' | 'author' | null

/**
 * One open issue as a signal. `admitted` is how the poller let it in (the label or the author query; null is a stranger's,
 * held). The backlog sweep passes `backlog` with no `admitted`: it writes nothing to GitHub, so the facts carry
 * `writeback: false` (and a promote of the held one honours that), and `trusted` (the label's and the owner's own issues)
 * decides the trust instead of `admitted`.
 */
function issueReceived(
  project: RepoSignals,
  repo: string,
  issue: GithubIssue,
  how: { event: string; admitted: Admitted; backlog?: { trusted: boolean } },
): Received {
  const { event, admitted, backlog } = how
  // An issue the repo's own Actions bot wrote is the repo's own machinery, not a stranger: trust machine.
  const bot = issue.user?.login.toLowerCase() === ACTIONS_BOT
  const trusted = bot || (backlog ? backlog.trusted : admitted !== null)
  const title = cleanText(issue.title.slice(0, MAX_TITLE_CHARS)) || `${repo}#${issue.number}`
  // One workflow's failures on different nights are one subject, so one investigation; each GitHub issue is its own event.
  const subject = bot ? workflowSubject(repo, title) : `${repo}#${issue.number}`
  const body = (issue.body ?? '').slice(0, MAX_BODY_CHARS)
  return {
    signal: {
      source: 'github',
      kind: 'request',
      origin: 'github',
      trust: trusted ? 'machine' : 'outside',
      repo: project.repo,
      fingerprint: bot ? fingerprintOf(repo, subject) : fingerprintOf(repo, title),
      title,
      text: String(storable(body)),
      link: issue.html_url,
      madeBy: LOOP_MARKER.exec(body)?.[1] ?? null,
      probe: false,
    },
    alert: {
      subject,
      event: bot ? `bot#${issue.number}` : event,
      status: 'event',
      facts: storable({
        url: issue.html_url,
        number: issue.number,
        ...(bot ? { bot: true } : {}),
        labels: issue.labels.map((label) => label.name),
        ...(issue.user ? { author: issue.user.login } : {}),
        body,
        ...(admitted && !bot ? { admitted } : {}),
        ...(backlog ? { backlog: true } : {}),
        // the write-back answers one GitHub issue by its number; a workflow's subject spans many
        writeback: admitted !== null && !bot,
      }),
    },
  }
}

/**
 * The GitHub source: per project with `signals.github` the label query, the author query and the open issues of
 * strangers (held), per project that hears `checks` the red checks of the default branch head; then the write-back of
 * closed Issues. The issue text is someone else's and is data:
 * the repo of a signal is the project's, never read from it, and nothing of it reaches a URL or a command.
 */
export function githubPoller(deps: GithubPollerDeps): { enabled: boolean; pass(): Promise<void> } {
  const log = deps.log ?? ((line: string) => console.error(line))
  const enabled = Boolean(deps.token)
  if (!enabled) log('github intake is off: FACTORY_GITHUB_TOKEN not set')
  const api = (deps.apiUrl ?? GITHUB_API).replace(/\/+$/, '')
  const doFetch = deps.fetch ?? fetch
  const run = deps.run ?? runHelper

  const request = (url: string, write?: { method: 'POST' | 'PATCH'; body: unknown }): Promise<Response> =>
    doFetch(url, {
      ...(write ? { method: write.method, body: JSON.stringify(write.body) } : {}),
      headers: { ...githubHeaders(deps.token), ...(write ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })

  /** One 200 JSON answer in the shape asked for; anything else throws an HttpError. */
  async function read<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    const done = await githubGet(doFetch, deps.token, url, schema, HTTP_TIMEOUT_MS)
    if (done.ok) return done.value
    throw new HttpError(done.failure === 'timeout' ? 'error' : done.failure, done.limited)
  }

  async function file(received: Received): Promise<Triaged | undefined> {
    const answer = await deps.sink.receive(received)
    if (answer.ok) return answer.value
    log(`github intake: ${received.alert?.subject ?? received.signal.source} not filed (${answer.error.kind})`)
    return undefined
  }

  /**
   * A failing check filed as a new Issue (not a re-poll, not an amendment): the leads with an open pull request hear that
   * the default branch is red. A pull request list that cannot be read means no note this time.
   */
  async function warnPulls(repo: string, project: RepoSignals, received: Received, answer: Triaged): Promise<void> {
    const { alert } = received
    if (alert?.status !== 'down' || answer.outcome !== 'filed' || answer.detail !== 'new' || !answer.issue) return
    const facts = (alert.facts ?? {}) as { check?: unknown; branch?: unknown }
    let pulls: string[]
    try {
      const open = await read(`${api}/repos/${repo}/pulls?state=open&per_page=${PULLS_PAGE_SIZE}`, Pulls)
      if (open.length >= PULLS_PAGE_SIZE) log(`github intake: ${repo} a full page of pull requests, more may be unseen`)
      pulls = open.map((pull) => pull.head.ref)
    } catch (error) {
      log(`github intake: ${repo} pull requests ${statusOf(error)}, the leads are not told`)
      return
    }
    if (pulls.length === 0) return
    const told = await deps.sink.noteRedBranch({
      issue: answer.issue,
      repo: project.repo,
      branch: typeof facts.branch === 'string' ? facts.branch : 'the default branch',
      check: typeof facts.check === 'string' ? facts.check : alert.subject,
      link: received.signal.link,
      pulls,
    })
    if (!told.ok) log(`github intake: ${repo} the leads were not told (${told.error.kind})`)
  }

  async function remoteOf(repo: string): Promise<{ owner: string; name: string } | undefined> {
    try {
      const done = await run(
        ['git', '-C', join(deps.sourceRoot, repo), 'remote', 'get-url', 'origin'],
        REMOTE_TIMEOUT_MS,
        helperEnv({ GIT_TERMINAL_PROMPT: '0' }),
      )
      return done.exit === 0 ? parseRemote(done.stdout.trim()) : undefined
    } catch {
      return undefined
    }
  }

  /** One page of issues; a failure is one line without the token or the body, and an empty list. */
  async function listIssues(url: string, repo: string, fullPage: string | null): Promise<GithubIssue[]> {
    try {
      const issues = await read(url, Issues)
      if (fullPage && issues.length >= PAGE_SIZE) log(`github intake: ${repo} ${fullPage}`)
      return issues
    } catch (error) {
      log(`github intake: ${repo} issues ${statusOf(error)}`)
      return []
    }
  }

  /**
   * One project's issues. The label query admits any author; in author mode a second query admits the owner's own new
   * issues; a third reads the rest of the open issues and hands them over as held. One GitHub issue is one subject
   * however it came in, and the label wins.
   */
  async function pollIssues(project: RepoSignals, owner: string, name: string): Promise<Received[]> {
    const github = project.github
    if (!github) return []
    const repo = `${owner}/${name}`
    const base = `${api}/repos/${repo}/issues`
    const seen = new Set<number>()
    const found: Received[] = []
    const sinceAt = github.since ? new Date(github.since) : null
    const authorMode =
      github.author && sinceAt && !Number.isNaN(sinceAt.getTime()) ? { author: github.author, since: sinceAt } : null
    const author = authorMode?.author.toLowerCase()
    // The owner's own issue is `author` whichever query found it; only those are closed on GitHub by the write-back.
    const admittedOf = (issue: GithubIssue): Admitted =>
      author !== undefined && issue.user?.login.toLowerCase() === author ? 'author' : 'label'
    const add = (issue: GithubIssue, event: 'labeled' | 'opened' | 'seen', admitted: Admitted) => {
      seen.add(issue.number)
      found.push(issueReceived(project, repo, issue, { event, admitted }))
    }

    const labelled = await listIssues(
      `${base}?labels=${encodeURIComponent(github.label)}&state=open&per_page=${PAGE_SIZE}&sort=created&direction=asc`,
      repo,
      'a full page, newer labelled issues may be unseen',
    )
    for (const issue of labelled) {
      if (issue.pull_request === undefined && !seen.has(issue.number)) add(issue, 'labeled', admittedOf(issue))
    }

    if (authorMode) {
      const { since } = authorMode
      const own = await listIssues(
        `${base}?creator=${encodeURIComponent(authorMode.author)}&state=open&since=${since.toISOString()}&per_page=${PAGE_SIZE}&sort=created&direction=desc`,
        repo,
        'a full page, older issues of the author may be unseen',
      )
      for (const issue of own) {
        const created = Date.parse(issue.created_at)
        if (issue.pull_request !== undefined || seen.has(issue.number)) continue
        if (Number.isNaN(created) || created < since.getTime()) continue
        if (issue.user?.login.toLowerCase() !== author) continue
        add(issue, 'opened', 'author')
      }
    }

    const everyone = await listIssues(
      `${base}?state=open&per_page=${PAGE_SIZE}&sort=created&direction=desc`,
      repo,
      null,
    )
    const label = github.label.toLowerCase()
    for (const issue of everyone) {
      if (issue.pull_request !== undefined || seen.has(issue.number)) continue
      // A labelled issue the label query did not return (its page was full, or it failed) is not a stranger's.
      if (issue.labels.some((l) => l.name.toLowerCase() === label)) continue
      // The owner's own issues come in through the author query only: the ones before its cut-over are neither filed nor held.
      if (author !== undefined && issue.user?.login.toLowerCase() === author) continue
      add(issue, 'seen', null)
    }
    return found
  }

  /** per repo, what was read of the head's red jobs, by sha and check name: each job is read once per process */
  const jobsRead = new Map<string, Map<string, JobEvidence>>()

  /**
   * What each red Actions job of the head says, read when its `down` is first seen: not for a subject that is open already,
   * and not again while the head stays red under a closed Issue.
   */
  async function evidenceOf(repo: string, checks: Check[], open: Set<string>): Promise<Map<Check, JobEvidence>> {
    const before = jobsRead.get(repo)
    const kept = new Map<string, JobEvidence>()
    const found = new Map<Check, JobEvidence>()
    for (const check of checks) {
      const ref = check.state === 'down' && check.kind === 'check_run' ? jobRef(check.url) : null
      if (!ref) continue
      const name = checkName(check.name)
      const key = `${check.sha}:${name}`
      let evidence = before?.get(key)
      if (!evidence && !open.has(`${repo}:${name}`)) {
        evidence = await readJobEvidence({
          api,
          repo,
          ref,
          token: deps.token,
          fetch: doFetch,
          timeoutMs: HTTP_TIMEOUT_MS,
        })
        if (evidence.log.startsWith('not read:')) log(`github intake: ${repo} job ${ref.job} log ${evidence.log}`)
      }
      if (!evidence) continue
      kept.set(key, evidence)
      found.set(check, evidence)
    }
    jobsRead.set(repo, kept)
    return found
  }

  /** per repo, the workflow of each run with a red job on the head, by run id */
  const workflowsRead = new Map<string, Map<string, string>>()

  /**
   * The workflow each red Actions check ran in, one read per run and the same answer for all of a run's checks: a check
   * run of a job, or a commit status that links a run of this repo. A run that cannot be read stands for itself, so its
   * checks still join each other. No other check has one.
   */
  async function workflowsOf(repo: string, checks: Check[]): Promise<Map<Check, string>> {
    const before = workflowsRead.get(repo)
    const kept = new Map<string, string>()
    const found = new Map<Check, string>()
    for (const check of checks) {
      if (check.state !== 'down') continue
      const run = check.kind === 'check_run' ? jobRef(check.url)?.run : runRef(check.url, repo)
      if (!run) continue
      let workflow = kept.get(run) ?? before?.get(run)
      if (!workflow) {
        try {
          workflow = String((await read(`${api}/repos/${repo}/actions/runs/${run}`, WorkflowRun)).workflow_id)
        } catch (error) {
          log(`github intake: ${repo} run ${run} workflow ${statusOf(error)}`)
          workflow = `run-${run}`
        }
      }
      // the fallback is kept too: a run's late job joins its earlier ones
      kept.set(run, workflow)
      found.set(check, workflow)
    }
    workflowsRead.set(repo, kept)
    return found
  }

  /** One page of a workflow run's jobs, of its latest attempt. */
  async function jobsOf(repo: string, runId: number): Promise<CheckRunItem[]> {
    const { jobs } = await read(
      `${api}/repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowJobs,
    )
    if (jobs.length >= CHECKS_PAGE_SIZE) log(`github intake: ${repo} a full page of jobs, more may be unseen`)
    return jobs
  }

  /** per repo, the jobs of each completed run of the head, by run and attempt: they change no more */
  const runJobs = new Map<string, Map<string, CheckRunItem[]>>()

  /**
   * The head's check runs as its Actions jobs, for a repo whose check runs the token may not read (a fine-grained token on
   * a private repo). The newest run of each workflow and event speaks; the jobs come oldest run first, so of two with one
   * name, pollChecks keeps the red one: another workflow's green does not heal it. A check that is not Actions' own is
   * unseen here.
   */
  async function actionsCheckRuns(repo: string, branch: string): Promise<CheckRunItem[]> {
    const { sha } = await read(`${api}/repos/${repo}/commits/${encodeURIComponent(branch)}`, GithubCommit)
    const listed = await read(
      `${api}/repos/${repo}/actions/runs?head_sha=${sha}&per_page=${CHECKS_PAGE_SIZE}`,
      WorkflowRuns,
    )
    if (listed.workflow_runs.length >= CHECKS_PAGE_SIZE) {
      log(`github intake: ${repo} a full page of workflow runs, more may be unseen`)
    }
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

  /**
   * Per process: the repos whose check runs (a fine-grained token on a private repo) or commit statuses the token may not
   * read. A refusal is not asked again; a restart asks.
   */
  const noCheckRuns = new Set<string>()
  const noStatuses = new Set<string>()

  /** The head's check runs, or its Actions jobs where the token may not read them. */
  async function checkRunsOf(repo: string, branch: string, at: (step: string) => void): Promise<CheckRunItem[]> {
    if (!noCheckRuns.has(repo)) {
      at('check-runs')
      const url = `${api}/repos/${repo}/commits/${encodeURIComponent(branch)}/check-runs`
      try {
        return (await read(`${url}?filter=latest&per_page=${CHECKS_PAGE_SIZE}`, CheckRuns)).check_runs
      } catch (error) {
        if (!forbidden(error)) throw error
      }
    }
    at('actions')
    const jobs = await actionsCheckRuns(repo, branch)
    // kept only once the Actions jobs answered: a token that reads neither is asked again, and logged, every pass
    noCheckRuns.add(repo)
    return jobs
  }

  /** The head's commit statuses; none where the token may not read them, said once. */
  async function statusesOf(repo: string, branch: string, at: (step: string) => void) {
    const none: { statuses: z.output<typeof CommitStatus>['statuses']; statusSha: string } = {
      statuses: [],
      statusSha: '',
    }
    if (noStatuses.has(repo)) return none
    at('status')
    const url = `${api}/repos/${repo}/commits/${encodeURIComponent(branch)}/status`
    try {
      const combined = await read(`${url}?per_page=${CHECKS_PAGE_SIZE}`, CommitStatus)
      return { statuses: combined.statuses, statusSha: combined.sha }
    } catch (error) {
      if (!forbidden(error)) throw error
      noStatuses.add(repo)
      log(`github intake: ${repo} status 403, its commit statuses are unseen until a restart`)
      return none
    }
  }

  async function headChecks(repo: string, branch: string, at: (step: string) => void) {
    const runs = await checkRunsOf(repo, branch, at)
    const { statuses, statusSha } = await statusesOf(repo, branch, at)
    // the Actions jobs are many runs' pages, and each full one is said where it is read
    const fullRuns = !noCheckRuns.has(repo) && runs.length >= CHECKS_PAGE_SIZE
    if (fullRuns || statuses.length >= CHECKS_PAGE_SIZE) {
      log(`github intake: ${repo} a full page of checks, more may be unseen`)
    }
    return { runs, statuses, statusSha }
  }

  /**
   * The default branch head's checks. A check run or commit status is a stateful subject `<owner>/<repo>:<name>`: red is
   * `down`, green is `up`, running, neutral, skipped and cancelled say nothing. A green check is sent only while its
   * subject is open, so a healthy repo costs nothing; a matrix shard's green waits while a shard of its family is red or
   * still running. The reds come first: an Issue hears of a new one before a green that could heal it. A failure is one
   * line and no signals.
   */
  async function pollChecks(project: RepoSignals, owner: string, name: string): Promise<Received[]> {
    const repo = `${owner}/${name}`
    let step = 'repo'
    try {
      const info = await read(`${api}/repos/${repo}`, GithubRepo)
      const branch = info.default_branch
      const head = await headChecks(repo, branch, (next) => {
        step = next
      })

      const checks = new Map<string, Check>()
      for (const item of head.runs) {
        const verdict = item.status === 'completed' ? conclusionVerdict(item.conclusion) : undefined
        if (!verdict) continue
        const state = verdict === 'red' ? 'down' : 'up'
        // two workflows may run a job of one name: another workflow's green never replaces a red of that name
        if (checks.get(item.name)?.state === 'down' && state === 'up') continue
        checks.set(item.name, {
          name: item.name,
          sha: item.head_sha,
          state,
          kind: 'check_run',
          result: item.conclusion ?? '',
          url: item.html_url ?? null,
          ...(item.workflow_name ? { workflowName: item.workflow_name } : {}),
        })
      }
      for (const status of head.statuses) {
        const verdict = statusVerdict(status.state)
        if (!verdict) continue
        const state = verdict === 'red' ? 'down' : 'up'
        // a status under a check run's name is skipped, except a red status over a green check run
        const prior = checks.get(status.context)
        if (prior && !(prior.state === 'up' && state === 'down')) continue
        checks.set(status.context, {
          name: status.context,
          sha: head.statusSha,
          state,
          kind: 'status',
          result: status.state,
          url: status.target_url ?? null,
        })
      }

      step = 'episodes'
      const open = await openChecks(repo)
      const unsettled = new Set(
        head.runs
          .filter((item) => item.status !== 'completed' || conclusionVerdict(item.conclusion) === 'red')
          .map((item) => shardFamilyOf(item.name)),
      )
      const recovered = (check: Check): boolean => {
        const family = shardFamilyOf(check.name)
        return open.has(`${repo}:${checkName(check.name)}`) && (family === null || !unsettled.has(family))
      }
      const sent = [...checks.values()]
        .filter((check) => check.state === 'down' || recovered(check))
        .toSorted((a, b) => Number(a.state === 'up') - Number(b.state === 'up'))
      step = 'jobs'
      const evidence = await evidenceOf(repo, sent, open)
      step = 'workflows'
      const workflows = await workflowsOf(repo, sent)
      return sent.map((check) => checkReceived(project, repo, branch, check, evidence.get(check), workflows.get(check)))
    } catch (error) {
      log(`github intake: ${repo} ${step} ${statusOf(error)}`)
      return []
    }
  }

  /** The `checks` subjects of one repo with an Issue that is not closed or a `down` waiting to settle. */
  async function openChecks(repo: string): Promise<Set<string>> {
    const subjects = await deps.sink.subjects('checks', `${repo}:`)
    if (!subjects.ok) {
      log(`github intake: ${repo} open checks unknown (${subjects.error.kind})`)
      return new Set()
    }
    return new Set(subjects.value.filter((s) => s.open).map((s) => s.subject))
  }

  /**
   * Every open issue of one project, oldest first, pull requests left out. `complete` is false when a page failed: the
   * issues already read are still filed, and the sweep runs again on the next pass (idempotent).
   */
  async function backlogOf(repo: string): Promise<{ issues: GithubIssue[]; complete: boolean }> {
    const all: GithubIssue[] = []
    for (let page = 1; page <= MAX_BACKLOG_PAGES; page++) {
      let issues: GithubIssue[]
      try {
        issues = await read(
          `${api}/repos/${repo}/issues?state=open&per_page=${BACKLOG_PAGE_SIZE}&page=${page}&sort=created&direction=asc`,
          Issues,
        )
      } catch (error) {
        log(`github backlog: ${repo} page ${page} ${statusOf(error)}, incomplete`)
        return { issues: all, complete: false }
      }
      all.push(...issues.filter((issue) => issue.pull_request === undefined))
      if (issues.length < BACKLOG_PAGE_SIZE) return { issues: all, complete: true }
    }
    log(`github backlog: ${repo} more than ${MAX_BACKLOG_PAGES * BACKLOG_PAGE_SIZE} open issues, the newest are unseen`)
    return { issues: all, complete: true }
  }

  /**
   * The older open issues: each goes through intake as any issue of the poller does (triage amends or joins open Issues,
   * an outsider's is held), and one line per issue says what became of it. Nothing is written to GitHub. Returns false
   * when a repo could not be read whole.
   */
  async function sweepBacklog(projects: readonly RepoSignals[]): Promise<boolean> {
    let complete = true
    for (const project of projects) {
      throwIfStopping()
      if (project.work || !project.github) continue
      const remote = await remoteOf(project.repo)
      if (!remote) {
        log(`github backlog: ${project.repo} has no github.com origin, skipped`)
        continue
      }
      const repo = `${remote.owner}/${remote.name}`
      const label = project.github.label.toLowerCase()
      const author = project.github.author?.toLowerCase()
      const found = await backlogOf(repo)
      complete &&= found.complete
      log(`github backlog: ${repo} ${found.issues.length} open`)
      for (const issue of found.issues) {
        const trusted =
          issue.labels.some((l) => l.name.toLowerCase() === label) ||
          (author !== undefined && issue.user?.login.toLowerCase() === author)
        const received = issueReceived(project, repo, issue, {
          event: trusted ? 'backlog' : 'seen',
          admitted: null,
          backlog: { trusted },
        })
        const answer = await deps.sink.receive(received)
        log(
          answer.ok
            ? `github backlog: ${repo}#${issue.number} ${answer.value.outcome}/${answer.value.detail} ${answer.value.issue ?? answer.value.signal ?? '-'}`
            : `github backlog: ${repo}#${issue.number} not filed (${answer.error.kind})`,
        )
      }
    }
    return complete
  }

  async function pollProjects(projects: readonly RepoSignals[]): Promise<void> {
    let skippedHost = false
    for (const project of projects) {
      // A work repo hears the owner only (NL18): nothing of it is read. The stop is checked between repos.
      throwIfStopping()
      const checks = project.sources.includes('checks')
      if (project.work || (!project.github && !checks)) continue
      const remote = await remoteOf(project.repo)
      if (!remote) {
        skippedHost = true
        continue
      }
      for (const received of await pollIssues(project, remote.owner, remote.name)) await file(received)
      if (!checks) continue
      const slug = `${remote.owner}/${remote.name}`
      for (const received of await pollChecks(project, remote.owner, remote.name)) {
        const answer = await file(received)
        if (answer) await warnPulls(slug, project, received, answer)
      }
    }
    if (skippedHost) log('github intake: a project has no github.com origin and is skipped')
  }

  /** `written`, `already` (the marker was there) or `refused-<status>`; anything to retry throws. */
  async function writeOne(back: Writeback, repo: string, number: string): Promise<string> {
    const url = `${api}/repos/${repo}/issues/${number}`
    /** `false` when GitHub refuses; a status to retry throws. */
    const accepted = (response: Response): boolean => {
      if (CANNOT_WRITE.has(response.status)) return false
      if (response.status < 200 || response.status >= 300) throw new HttpError(response.status)
      return true
    }
    const marker = markerOf(back.issueId)
    let marked = false
    for (let page = 1; page <= MAX_COMMENT_PAGES && !marked; page++) {
      const listed = await request(`${url}/comments?per_page=${COMMENTS_PAGE_SIZE}&page=${page}`)
      if (!accepted(listed)) return `refused-${listed.status}`
      const parsed = Comments.safeParse(await listed.json())
      if (!parsed.success) throw new HttpError('unparsable')
      marked = parsed.data.some((comment) => comment.body?.includes(marker))
      if (parsed.data.length < COMMENTS_PAGE_SIZE) break
    }
    let result = 'already'
    if (!marked) {
      const posted = await request(`${url}/comments`, {
        method: 'POST',
        body: { body: `${marker}\n${sentenceOf(back)}` },
      })
      if (!accepted(posted)) return `refused-${posted.status}`
      result = 'written'
    }
    if (back.outcome === 'done' && back.admitted === 'author') {
      const closed = await request(url, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } })
      if (!accepted(closed)) return `refused-${closed.status}`
    }
    return result
  }

  /**
   * Tells GitHub what became of an Issue the intake filed: one comment under a marker on every one and, when the work is
   * done and the issue was admitted as the owner's own, the GitHub issue closed. Closing a stranger's issue is the
   * owner's call. The comment is plain and carries no internal id beyond the marker, no host and not the full summary:
   * the repo may be public. A refusal is recorded and not retried; a network error or a 5xx is retried next pass.
   */
  async function writeBack(): Promise<void> {
    const pending = await deps.sink.pendingWritebacks(MAX_WRITEBACKS)
    if (!pending.ok) {
      log(`github intake: write-backs unknown (${pending.error.kind})`)
      return
    }
    for (const back of pending.value) {
      throwIfStopping()
      const found = /^([^/#]+)\/([^/#]+)#(\d+)$/.exec(back.subject)
      const [, owner, name, number] = found ?? []
      if (!owner || !name || !number || !plainName(owner) || !plainName(name)) continue
      const repo = `${owner}/${name}`
      let result: string
      try {
        result = await writeOne(back, repo, number)
      } catch (error) {
        log(`github intake: write-back to ${repo} failed (${statusOf(error)})`)
        continue
      }
      if (result.startsWith('refused')) log(`github intake: write-back to ${repo} ${result}`)
      const recorded = await deps.sink.wroteBack(back.issueId, result)
      if (!recorded.ok) log(`github intake: write-back to ${repo} not recorded (${recorded.error.kind})`)
    }
  }

  let swept = !deps.backlog
  return {
    enabled,
    async pass() {
      if (!enabled) return
      const polled = await deps.projects.polled()
      if (polled.ok) {
        if (!swept) swept = await sweepBacklog(polled.value)
        await pollProjects(polled.value)
      } else log(`github intake: projects unknown (${polled.error.kind})`)
      await writeBack()
    },
  }
}

function sentenceOf(back: Writeback): string {
  if (back.outcome !== 'done') return `Closed by the factory without a change: ${back.outcome}.`
  const first = cleanText((back.summary ?? '').split('\n')[0] ?? '').slice(0, MAX_SUMMARY_CHARS)
  return first ? `Done by the factory. ${first}` : 'Done by the factory.'
}
