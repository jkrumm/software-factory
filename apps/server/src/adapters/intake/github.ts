import { join } from 'node:path'
import { cleanText, MAX_TITLE_CHARS, storable } from '@software-factory/contract'
import * as z from 'zod'
import type { Received, RepoSignals, Triaged } from '../../domains/intake/model.ts'
import type { IntakeSink, ProjectSignals, Writeback } from '../../domains/intake/ports.ts'
import { fingerprintOf, workflowSubject } from '../../domains/intake/rules.ts'
import type { Clock } from '../../kernel/clock.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { conclusionVerdict, isFinishedRun, shardFamilyOf, statusVerdict } from '../../kernel/checks.ts'
import { reportLine } from '../../kernel/telemetry.ts'
import { githubGet, GithubHttpError, githubHeaders, rateLimited } from '../github/checks.ts'
import { type CheckRunItem, commitChecks, type CommitChecksDeps } from '../github/commit-checks.ts'
import { type JobEvidence, JOB_RATE_LIMITED, jobRef, readJobEvidence, runRef } from './github-job.ts'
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
const MAX_CHECK_NAME_CHARS = 200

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
  /** where a read or write GitHub answered 5xx is written; `log` when only that is injected */
  warn?: (line: string) => void
  /** not read here; accepted so the three pollers share one shape */
  clock?: Clock
  /** `FACTORY_GITHUB_BACKLOG`: the first pass after a start also files every older open issue (once per process) */
  backlog?: boolean
  /** whether the pass waits because the shared budget is nearly spent (`githubMeter`) */
  low?: () => boolean
  /** the stored verdict of a red batch run (`commitChecks`) */
  verdictOf?: CommitChecksDeps['verdictOf']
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

const PULLS_PAGE_SIZE = 100
const Pulls = z.array(z.looseObject({ head: z.looseObject({ ref: z.string() }) }))

const Comments = z.array(z.looseObject({ body: z.string().nullish() }))

const statusOf = (error: unknown): number | string => (error instanceof GithubHttpError ? error.status : 'error')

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
  /** what a red batch run's verdict says of it */
  words?: string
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
        ...(check.words ? [check.words] : []),
      ].join('\n'),
      link: check.url,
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
export function githubPoller(deps: GithubPollerDeps): {
  enabled: boolean
  pass(): Promise<void>
  /** why the checks of `<owner>/<repo>` were not read whole the last time they were due; null where they were */
  unread(repo: string): string | null
} {
  const log = deps.log ?? ((line: string) => console.error(line))
  const warn = deps.warn ?? deps.log ?? ((line: string) => reportLine('warn', line, 'github.upstream_fault'))
  let limited = false
  /** GitHub's own 5xx, its rate limit and a lost network are warnings: a later pass reads again and nothing here can fix it. */
  const failed = (error: unknown, line: string): void => {
    // GitHub's rate limit ends by itself: one warning, and the pass asks nothing more
    if (error instanceof GithubHttpError && error.limited) {
      if (!limited) warn(`${line}, GitHub's rate limit: the pass stops`)
      limited = true
      return
    }
    const status = statusOf(error)
    if (status === 'error' && error instanceof GithubHttpError) warn(line)
    else if (typeof status === 'number' && status >= 500) warn(line)
    else log(line)
  }
  /** per repo, why the last read of its checks was not whole */
  const unreadRepos = new Map<string, string>()
  /** why the last pass stopped before it had read every repo's checks */
  let cut: string | null = null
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
    }).catch(() => {
      // no answer at all: the same kind `githubGet` gives a read
      throw new GithubHttpError('error')
    })

  /** One 200 JSON answer in the shape asked for; anything else throws a GithubHttpError. */
  async function read<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    // after a rate-limit answer the pass asks nothing more: every later read fails the same way, unsent
    if (limited) throw new GithubHttpError(403, true)
    const done = await githubGet(doFetch, deps.token, url, schema, HTTP_TIMEOUT_MS)
    if (done.ok) return done.value
    throw new GithubHttpError(done.failure === 'timeout' ? 'error' : done.failure, done.limited)
  }

  const commitReads = commitChecks({
    api,
    read,
    log: (repo, line) => log(`github intake: ${repo} ${line}`),
    ...(deps.verdictOf ? { verdictOf: deps.verdictOf } : {}),
  })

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
      failed(error, `github intake: ${repo} pull requests ${statusOf(error)}, the leads are not told`)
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
      failed(error, `github intake: ${repo} issues ${statusOf(error)}`)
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
  async function evidenceOf(
    repo: string,
    checks: Check[],
    open: ReadonlyMap<string, unknown>,
  ): Promise<Map<Check, JobEvidence>> {
    const before = jobsRead.get(repo)
    const kept = new Map<string, JobEvidence>()
    const found = new Map<Check, JobEvidence>()
    for (const check of checks) {
      const ref = check.state === 'down' && check.kind === 'check_run' ? jobRef(check.url) : null
      if (!ref) continue
      const name = checkName(check.name)
      const key = `${check.sha}:${name}`
      let evidence = before?.get(key)
      if (!evidence && !limited && !open.has(`${repo}:${name}`)) {
        evidence = await readJobEvidence({
          api,
          repo,
          ref,
          token: deps.token,
          fetch: doFetch,
          timeoutMs: HTTP_TIMEOUT_MS,
        })
        if (evidence.log.startsWith('not read:')) {
          const line = `github intake: ${repo} job ${ref.job} log ${evidence.log}`
          if (evidence.log.endsWith(JOB_RATE_LIMITED)) {
            failed(new GithubHttpError(403, true), line)
            continue
          }
          if (/(?: github (?:5\d\d|error|timeout)|: (?:error|timeout))$/.test(evidence.log)) warn(line)
          else log(line)
        }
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
          failed(error, `github intake: ${repo} run ${run} workflow ${statusOf(error)}`)
          workflow = `run-${run}`
        }
      }
      // the fallback is kept too: a run's late job joins its earlier ones
      kept.set(run, workflow)
      found.set(check, workflow)
    }
    // a fallback for a refused read is not the run's workflow
    if (!limited) workflowsRead.set(repo, kept)
    return found
  }

  async function headChecks(repo: string, branch: string, at: (step: string) => void) {
    const { runs } = await commitReads.runsOf(repo, branch, at)
    const { statuses, statusSha } = await commitReads.statusesOf(repo, branch, at)
    return { runs, statuses, statusSha }
  }

  /** What `healFromBranch` did with the open subjects the head had no conclusion for. */
  interface Healed {
    /** false where a read failed, so a heal may be missing */
    whole: boolean
    /** the names the head still runs whose newest concluded word on the branch is green */
    green: Set<string>
  }

  /**
   * A check of a workflow nobody pushes to runs on the sha it was dispatched at, and a release's own commits skip CI, so
   * the head never carries it again; on a busy branch a new commit lands before the head's own run concludes. For an open
   * subject the head has no conclusion for, the newest
   * run of each workflow on the branch speaks, by its finished jobs even while the run is open: green in some and red in none reads `up`, a red keeps it down.
   * Where none of them ran a job of the name, the newest run of each workflow that did speaks instead.
   * Where the head still runs the name, a green heals only from the commit of the red or a later one (a re-run of the red
   * head must not be healed by the run before it), and the shards of its family the head still runs are read back too.
   * A failed read logs a line and leaves the subject as it was.
   */
  async function healFromBranch(
    repo: string,
    branch: string,
    head: Awaited<ReturnType<typeof headChecks>>,
    checks: Map<string, Check>,
    open: ReadonlyMap<string, string | null>,
  ): Promise<Healed> {
    const concluded = new Set(
      [
        ...head.runs.filter((item) => isFinishedRun(item) && conclusionVerdict(item.conclusion)),
        ...head.statuses.filter((s) => statusVerdict(s.state)).map((s) => ({ name: s.context })),
      ].map((item) => checkName(item.name)),
    )
    // a finished check run that says nothing of the code (skipped, cancelled, neutral) is not running on the head
    const running = new Set(
      [
        ...head.runs.filter((item) => !isFinishedRun(item)).map((item) => item.name),
        ...head.statuses.filter((s) => !statusVerdict(s.state)).map((s) => s.context),
      ]
        .map(checkName)
        .filter((name) => !concluded.has(name)),
    )
    const healed: Healed = { whole: true, green: new Set() }
    const prefix = `${repo}:`
    const absent = new Set([...open.keys()].filter((s) => s.startsWith(prefix)).map((s) => s.slice(prefix.length)))
    for (const name of concluded) absent.delete(name)
    if (absent.size === 0) return healed
    const families = new Set([...absent].filter((name) => running.has(name)).map(shardFamilyOf))
    families.delete(null)
    for (const name of running) if (families.has(shardFamilyOf(name))) absent.add(name)
    const failedRead = (error: unknown, step: string): Healed => {
      failed(error, `github intake: ${repo} ${step} ${statusOf(error)}`)
      return { whole: false, green: healed.green }
    }
    let jobs: Awaited<ReturnType<typeof commitReads.branchJobsOf>>
    try {
      jobs = await commitReads.branchJobsOf(repo, branch, absent, checkName)
    } catch (error) {
      return failedRead(error, 'branch-runs')
    }
    if (!jobs) return { ...healed, whole: false }
    /** the names a started run speaks for: it may have tested a commit before the red one */
    const started = new Set<string>()
    for (const name of absent) {
      const same = jobs.filter((job) => job.status === 'completed' && checkName(job.name) === name)
      const verdicts = same.map((job) => conclusionVerdict(job.conclusion))
      if (verdicts.includes('red')) continue
      const green = same.find((job) => conclusionVerdict(job.conclusion) === 'green')
      if (!green) continue
      if (green.started) started.add(name)
      checks.set(name, {
        name: green.name,
        sha: green.head_sha,
        state: 'up',
        kind: 'check_run',
        result: green.conclusion ?? '',
        url: green.html_url ?? null,
        ...(green.workflow_name ? { workflowName: green.workflow_name } : {}),
      })
    }
    healed.whole = await healStatusFromBranch(repo, branch, { absent, running }, jobs, checks)
    // no entry of a running name is the head's own: each came from the branch
    for (const name of absent) {
      const up = running.has(name) || started.has(name) ? checks.get(name) : undefined
      if (!up) continue
      if (running.has(name)) healed.green.add(name)
      const subject = `${prefix}${name}`
      if (!open.has(subject)) continue
      const red = open.get(subject)
      try {
        if (red && (await commitReads.atOrAfter(repo, up.sha, red))) continue
      } catch (error) {
        checks.delete(name)
        return failedRead(error, 'compare')
      }
      checks.delete(name)
    }
    return healed
  }

  /**
   * A commit status the head does not carry: the newest of the branch's recent commits that carries its context speaks,
   * green heals it, and red or pending keeps it down. A check run carrying it keeps it down and never heals it: check runs
   * heal from the Actions jobs alone. A name a run on the branch has a job for is that job's to say. A name the head still
   * runs is passed over where it has not concluded. False where a read failed.
   */
  async function healStatusFromBranch(
    repo: string,
    branch: string,
    { absent, running }: { absent: Set<string>; running: Set<string> },
    jobs: CheckRunItem[],
    checks: Map<string, Check>,
  ): Promise<boolean> {
    const named = new Set(jobs.map((job) => checkName(job.name)))
    const unsaid = new Set([...absent].filter((name) => !named.has(name)))
    if (unsaid.size === 0) return true
    let commits: string[]
    try {
      commits = await commitReads.recentCommitsOf(repo, branch)
    } catch (error) {
      failed(error, `github intake: ${repo} branch-commits ${statusOf(error)}`)
      return false
    }
    for (const sha of commits) {
      if (unsaid.size === 0) return true
      const runs = await commitReads.runsOf(repo, sha).then(
        (read) => read.runs,
        (error: unknown) => {
          failed(error, `github intake: ${repo} branch-checks ${statusOf(error)}`)
          return null
        },
      )
      if (!runs) return false
      // a check run of the name ends the walk for it, whatever its state: it keeps the subject down and never heals it
      for (const run of runs)
        if (isFinishedRun(run) || !running.has(checkName(run.name))) unsaid.delete(checkName(run.name))
      const statuses = await commitReads.statusesOf(repo, sha).then(
        (read) => read.statuses,
        (error: unknown) => {
          failed(error, `github intake: ${repo} branch-statuses ${statusOf(error)}`)
          return null
        },
      )
      if (!statuses) return false
      for (const status of statuses) {
        const name = checkName(status.context)
        if (running.has(name) && !statusVerdict(status.state)) continue
        if (!unsaid.delete(name)) continue
        if (statusVerdict(status.state) !== 'green') continue
        checks.set(name, {
          name: status.context,
          sha,
          state: 'up',
          kind: 'status',
          result: status.state,
          url: status.target_url ?? null,
        })
      }
    }
    return true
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
        const verdict = isFinishedRun(item) ? conclusionVerdict(item.conclusion) : undefined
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
      step = 'full-run'
      // the full tests run on one commit in about ten: what they found red there stands until the head says otherwise
      const full = await commitReads.redFullRun(repo, branch, checkName)
      // where the head is the tested commit, its red jobs are already among the head's own checks
      const own = (full?.jobs ?? []).filter((job) => checks.get(job.name)?.url === job.html_url)
      for (const job of own) {
        const check = checks.get(job.name)
        if (check?.state === 'down' && full?.words) checks.set(job.name, { ...check, words: full.words })
      }
      const fullReds = (full?.jobs ?? []).filter((job) => !checks.has(job.name))
      for (const job of fullReds) {
        checks.set(job.name, {
          name: job.name,
          sha: full?.sha ?? '',
          state: 'down',
          kind: 'check_run',
          result: job.conclusion ?? '',
          url: job.html_url ?? null,
          ...(job.workflow_name ? { workflowName: job.workflow_name } : {}),
          // the incident carries the change the batch's verdict names
          ...(full?.words ? { words: full.words } : {}),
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
      step = 'branch-runs'
      const healed = await healFromBranch(repo, branch, head, checks, open)
      step = 'episodes'
      const unsettledOf = (settled: ReadonlySet<string>) =>
        new Set(
          [
            ...head.runs.filter((item) =>
              isFinishedRun(item) ? conclusionVerdict(item.conclusion) === 'red' : !settled.has(checkName(item.name)),
            ),
            ...fullReds,
          ].map((item) => shardFamilyOf(item.name)),
        )
      const onHead = unsettledOf(new Set())
      // a green read back for a name the head still runs is judged with its family's last conclusions
      const onBranch = unsettledOf(healed.green)
      const recovered = (check: Check): boolean => {
        const family = shardFamilyOf(check.name)
        const unsettled = healed.green.has(checkName(check.name)) ? onBranch : onHead
        return open.has(`${repo}:${checkName(check.name)}`) && (family === null || !unsettled.has(family))
      }
      const sent = [...checks.values()]
        .filter((check) => check.state === 'down' || recovered(check))
        .toSorted((a, b) => Number(a.state === 'up') - Number(b.state === 'up'))
      step = 'jobs'
      const evidence = await evidenceOf(repo, sent, open)
      step = 'workflows'
      const workflows = await workflowsOf(repo, sent)
      // nothing is filed from a refused read: a filed subject is never read again, so the next pass files it whole
      if (limited) return []
      if (healed.whole) unreadRepos.delete(repo)
      else unreadRepos.set(repo, 'a read of its branch failed')
      return sent.map((check) => checkReceived(project, repo, branch, check, evidence.get(check), workflows.get(check)))
    } catch (error) {
      failed(error, `github intake: ${repo} ${step} ${statusOf(error)}`)
      unreadRepos.set(repo, `the ${step} read failed (${statusOf(error)})`)
      return []
    }
  }

  /** The `checks` subjects of one repo with an Issue that is not closed or a `down` waiting to settle, with the red's commit. */
  async function openChecks(repo: string): Promise<Map<string, string | null>> {
    const subjects = await deps.sink.subjects('checks', `${repo}:`)
    if (!subjects.ok) {
      log(`github intake: ${repo} open checks unknown (${subjects.error.kind})`)
      return new Map()
    }
    return new Map(subjects.value.filter((s) => s.open).map((s) => [s.subject, s.downSha ?? null]))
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
        failed(error, `github backlog: ${repo} page ${page} ${statusOf(error)}, incomplete`)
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
      if (limited) return false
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
      if (limited) return false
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
      if (limited) return
      const checks = project.sources.includes('checks')
      if (project.work || (!project.github && !checks)) continue
      const remote = await remoteOf(project.repo)
      if (!remote) {
        skippedHost = true
        continue
      }
      for (const received of await pollIssues(project, remote.owner, remote.name)) await file(received)
      if (!checks || limited) continue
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
    /** `false` when GitHub refuses; a status to retry throws, and so does a rate limit's 403. */
    const accepted = (response: Response): boolean => {
      if (rateLimited(response)) throw new GithubHttpError(response.status, true)
      if (CANNOT_WRITE.has(response.status)) return false
      if (response.status < 200 || response.status >= 300) throw new GithubHttpError(response.status)
      return true
    }
    const marker = markerOf(back.issueId)
    let marked = false
    for (let page = 1; page <= MAX_COMMENT_PAGES && !marked; page++) {
      const listed = await request(`${url}/comments?per_page=${COMMENTS_PAGE_SIZE}&page=${page}`)
      if (!accepted(listed)) return `refused-${listed.status}`
      const parsed = Comments.safeParse(await listed.json())
      if (!parsed.success) throw new GithubHttpError('unparsable')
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
      if (limited) return
      const found = /^([^/#]+)\/([^/#]+)#(\d+)$/.exec(back.subject)
      const [, owner, name, number] = found ?? []
      if (!owner || !name || !number || !plainName(owner) || !plainName(name)) continue
      const repo = `${owner}/${name}`
      let result: string
      try {
        result = await writeOne(back, repo, number)
      } catch (error) {
        failed(error, `github intake: write-back to ${repo} failed (${statusOf(error)})`)
        continue
      }
      if (result.startsWith('refused')) log(`github intake: write-back to ${repo} ${result}`)
      const recorded = await deps.sink.wroteBack(back.issueId, result)
      if (!recorded.ok) log(`github intake: write-back to ${repo} not recorded (${recorded.error.kind})`)
    }
  }

  let swept = !deps.backlog
  /** the wait for the budget is said once, until a pass finds budget again */
  let waiting = false
  return {
    enabled,
    async pass() {
      if (!enabled) return
      // a lead's land needs what is left more than a poll does; the issues and checks are there after the reset
      if (deps.low?.()) {
        if (!waiting) warn('github intake: waits, under 15 % of the GitHub budget is left')
        waiting = true
        cut = 'under 15 % of the GitHub budget is left'
        return
      }
      waiting = false
      limited = false
      const polled = await deps.projects.polled()
      if (polled.ok) {
        if (!swept) swept = await sweepBacklog(polled.value)
        await pollProjects(polled.value)
      } else log(`github intake: projects unknown (${polled.error.kind})`)
      cut = limited ? "GitHub's rate limit" : null
      if (!limited) await writeBack()
    },
    unread(repo) {
      return cut ?? (limited ? "GitHub's rate limit" : (unreadRepos.get(repo) ?? null))
    },
  }
}

function sentenceOf(back: Writeback): string {
  if (back.outcome !== 'done') return `Closed by the factory without a change: ${back.outcome}.`
  const first = cleanText((back.summary ?? '').split('\n')[0] ?? '').slice(0, MAX_SUMMARY_CHARS)
  return first ? `Done by the factory. ${first}` : 'Done by the factory.'
}
