import { testedShaOf } from '@software-factory/contract'
import * as z from 'zod'
import {
  type CiLine,
  type CiRead,
  type CiState,
  ciStateOf,
  clearingCommit,
  standingOnHead,
} from '../../domains/quality/evidence.ts'
import type { Ci } from '../../domains/quality/ports.ts'
import type { WorkflowRun } from '../../domains/quality/workflows.ts'
import { conclusionVerdict, isFinishedRun, statusVerdict } from '../../kernel/checks.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { commitChecks, type CommitChecksDeps } from '../github/commit-checks.ts'
import { githubReader, type GithubReaderOptions } from '../github/reader.ts'

const PAGE_SIZE = 100
/** A ship names its commits, and a pull request is looked for through the first few only. */
const MAX_COMMITS_ASKED = 3
/** How far back from the branch's tip a red commit is looked for. */
const MAX_COMMIT_PAGES = 3
/**
 * How many later commits' CI is read: the oldest ones (the first runs after a red, where a CI that skips what it has
 * proven runs in full) and the newest (a red that stood for long).
 */
const OLDEST_ASKED = 20
const NEWEST_ASKED = 10
/** The whole search, which a ship waits for: past it the later commits count as unread, which refuses no ship (NL23). */
const CLEARANCE_MS = 20_000
/** How many of the newest green runs of a failed check's workflow are asked, beside the later commits' window. */
const PROVING_ASKED = 3

/** How many of a commit's unfinished jobs are asked for their steps. */
const MAX_JOBS_ASKED = 10
const JOB_URL = /\/actions\/runs\/\d+\/job\/(\d+)/

const Job = z.looseObject({
  status: z.string(),
  conclusion: z.string().nullish(),
  steps: z.array(z.looseObject({ name: z.string(), status: z.string(), conclusion: z.string().nullish() })).nullish(),
})

/**
 * The conclusion of a job GitHub still calls unfinished: its own, else what its steps say once every one has ended, the
 * closing "Complete job" among them. Null while a step runs or is to come.
 */
function endedJob({ status, conclusion, steps }: z.output<typeof Job>): string | null {
  if (status === 'completed') return conclusion ?? null
  if (conclusion) return conclusion
  if (!steps?.some((step) => step.name === 'Complete job') || steps.some((step) => step.status !== 'completed'))
    return null
  if (steps.some((step) => conclusionVerdict(step.conclusion) === 'red')) return 'failure'
  return steps.some((step) => step.conclusion === 'cancelled') ? 'cancelled' : 'success'
}

const RUN_URL = /\/actions\/runs\/(\d+)\//

const HeadRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({ id: z.number().int(), workflow_id: z.number().int(), conclusion: z.string().nullish() }),
  ),
})

const ProvingRuns = z.looseObject({
  workflow_runs: z.array(
    z.looseObject({
      head_sha: z.string().min(1),
      event: z.string().nullish(),
      display_title: z.string().nullish(),
      html_url: z.string().nullish(),
      head_commit: z.looseObject({ tree_id: z.string().min(1) }).nullish(),
    }),
  ),
})

/** A commit's checks as they judge it, and the workflows whose run of it was cancelled and not run again. */
interface Judged {
  lines: CiLine[]
  cancelled: number[]
}

const RunWorkflow = z.looseObject({ workflow_id: z.number().int(), event: z.string().optional() })

const Repository = z.looseObject({ default_branch: z.string().min(1) })

const Compared = z.looseObject({ status: z.string() })

const Branch = z.array(
  z.looseObject({ sha: z.string().min(1), parents: z.array(z.looseObject({ sha: z.string().min(1) })) }),
)

const Commit = z.looseObject({ parents: z.array(z.looseObject({ sha: z.string().min(1) })) })

/** One Actions run as GitHub lists it: in a commit's list of runs, or by its id. */
const ListedRun = z.looseObject({
  id: z.number().int().nullish(),
  path: z.string().min(1),
  status: z.string().nullish(),
  conclusion: z.string().nullish(),
  head_sha: z.string().min(1),
  event: z.string().nullish(),
  display_title: z.string().nullish(),
})

const Runs = z.looseObject({ workflow_runs: z.array(ListedRun) })

/** A run as the Ci port names it: its workflow's file without the ref it ran at, how it ended, its commit. */
function workflowRunOf(run: z.output<typeof ListedRun>): WorkflowRun {
  return {
    path: run.path.replace(/@.*$/, ''),
    status: run.status ?? 'unknown',
    conclusion: run.conclusion ?? null,
    sha: testedShaOf(run),
    ...(run.event ? { event: run.event } : {}),
    ...(typeof run.id === 'number' ? { id: run.id } : {}),
  }
}

const Tree = z.looseObject({ commit: z.looseObject({ tree: z.looseObject({ sha: z.string().min(1) }) }) })

const Pulls = z.array(
  z.looseObject({
    number: z.number().int(),
    html_url: z.string().nullish(),
    merged_at: z.string().nullish(),
    head: z.looseObject({ sha: z.string().min(1) }),
    base: z.looseObject({ ref: z.string().min(1) }).nullish(),
  }),
)

/** The reader's options, without `locate`: the repo is the checkout's path. */
export type GithubCiOptions = Omit<GithubReaderOptions, 'locate'> & {
  /** how long `clearedBy` may take */
  clearanceMs?: number
  log?: (line: string) => void
  /** the stored verdict of a red batch run (`commitChecks`) */
  verdictOf?: CommitChecksDeps['verdictOf']
}

/**
 * CI as GitHub's REST API has it, for the repo's `origin` (named by the raw `remote.origin.url`, so a rewrite of the
 * address for fetching does not hide it). Reads only; a missing token, an origin that is not github.com, a status other
 * than 200 or an unexpected body is an error result naming it, but where the token is refused the check runs the
 * commit's Actions jobs stand in (`commitChecks`); refused commit statuses stay an error. A check run or commit status
 * in a failure state is red, one not finished is running, and at least one success with none of the others is green.
 */
export function githubCi(options: GithubCiOptions): Ci {
  const { api, read, readOrThrow, asResult, slugOf } = githubReader(options)
  const log = options.log ?? ((line: string) => console.error(line))
  const commitReads = commitChecks({
    api,
    read: readOrThrow,
    log: (slug, line) => log(`github ci: ${slug} ${line}`),
    ...(options.verdictOf ? { verdictOf: options.verdictOf } : {}),
  })

  /** The commit's checks; `fromActions` says its check runs were refused, so only Actions' own jobs are among them. */
  async function checksOf(
    slug: string,
    sha: string,
    ownOnly = false,
  ): Promise<Result<Judged & { fromActions: boolean }, PortError>> {
    const answered = await asResult(async () => ({
      checks: await commitReads.runsOf(slug, sha, undefined, ownOnly),
      combined: await commitReads.statusesOf(slug, sha),
    }))
    if (!answered.ok) return answered
    const { checks, combined } = answered.value
    // intake goes on without them; here a red status unseen would read as green
    if (combined.refused) return err(portError('refused', 'github 403 (commit statuses)'))
    const lines: CiLine[] = [
      ...checks.runs.map((run) => ({
        name: run.name,
        status: isFinishedRun(run) ? 'completed' : run.status,
        conclusion: run.conclusion ?? null,
        url: run.html_url ?? null,
      })),
      ...combined.statuses.map((status) => {
        const verdict = statusVerdict(status.state)
        return {
          name: status.context,
          status: verdict ? 'completed' : 'pending',
          conclusion: verdict === 'green' ? 'success' : verdict === 'red' ? 'failure' : null,
          url: status.target_url ?? null,
        }
      }),
    ]
    const judged = await withoutCancelled(slug, sha, await byJobSteps(slug, lines))
    return judged.ok ? ok({ ...judged.value, fromActions: checks.fromActions }) : judged
  }

  /**
   * A cancelled run judges nothing: a job that runs after the others fails only because they were cancelled (an
   * aggregate job, after `factory land` cancels the run of a head it merged on a proof). Its jobs that did not pass
   * count as cancelled, and are dropped where a newer run of the same workflow replaced it. A run list that could not be
   * read is an error, since a red line may be a cancelled run's; a token that is refused it for good keeps every line,
   * so that a real red is never lost.
   */
  async function withoutCancelled(slug: string, sha: string, lines: CiLine[]): Promise<Result<Judged, PortError>> {
    const runOf = (line: CiLine) => Number(line.url?.match(RUN_URL)?.[1])
    const doubtful = (line: CiLine) => line.conclusion === 'cancelled' || conclusionVerdict(line.conclusion) === 'red'
    if (!lines.some((line) => doubtful(line) && runOf(line))) return ok({ lines, cancelled: [] })
    const listed = await read(
      `${api}/repos/${slug}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=${PAGE_SIZE}`,
      HeadRuns,
    )
    if (!listed.ok) {
      if (listed.error.kind !== 'refused') return listed
      log(`github ci: ${slug} the runs of ${sha} were not read: ${listed.error.detail}`)
      return ok({ lines, cancelled: [] })
    }
    const runs = listed.value.workflow_runs
    const replaced = new Set<number>()
    const dead = new Map<number, number>()
    for (const run of runs) {
      if (run.conclusion !== 'cancelled') continue
      const again = runs.some(
        (one) => one.workflow_id === run.workflow_id && one.id > run.id && one.conclusion !== 'cancelled',
      )
      if (again) replaced.add(run.id)
      else dead.set(run.id, run.workflow_id)
    }
    return ok({
      lines: lines
        .filter((line) => !replaced.has(runOf(line)))
        .map((line) =>
          dead.has(runOf(line)) && conclusionVerdict(line.conclusion) !== 'green'
            ? { ...line, status: 'completed', conclusion: 'cancelled' }
            : line,
        ),
      cancelled: [...new Set(dead.values())],
    })
  }

  /**
   * GitHub lags on a finished job and lists it `in_progress`, at times for an hour: such a job's steps say how it ended.
   * A job that cannot be read stays unfinished.
   */
  async function byJobSteps(slug: string, lines: CiLine[]): Promise<CiLine[]> {
    let asked = 0
    return Promise.all(
      lines.map(async (line) => {
        const id = line.status === 'in_progress' ? line.url?.match(JOB_URL)?.[1] : undefined
        if (!id || asked++ >= MAX_JOBS_ASKED) return line
        const job = await read(`${api}/repos/${slug}/actions/jobs/${id}`, Job)
        if (!job.ok) {
          log(`github ci: ${slug} job ${id} was not read: ${job.error.detail}`)
          return line
        }
        const conclusion = endedJob(job.value)
        return conclusion ? { ...line, status: 'completed', conclusion } : line
      }),
    )
  }

  async function judge(
    slug: string,
    sha: string,
    head?: string,
    ownOnly = false,
  ): Promise<Result<{ state: CiState; cancelled: number[] }, PortError>> {
    const checks = await checksOf(slug, sha, ownOnly)
    if (!checks.ok) return checks
    const { lines, fromActions, cancelled } = checks.value
    const ofHead = head ? await checksOf(slug, head) : null
    const stood = ofHead?.ok ? standingOnHead(lines, ofHead.value.lines) : null
    const byHead = stood ? { byHead: { proven: stood.proven, shown: lines.length } } : {}
    // "no check ran" would claim more than was read: another service's check runs are unseen here
    if (fromActions && lines.length === 0) {
      const reason = 'no Actions job or commit status (check runs were refused)'
      return ok({ state: { status: 'missing', url: null, reason, ...byHead }, cancelled })
    }
    return ok({ state: { ...ciStateOf(stood?.lines ?? lines), ...byHead }, cancelled })
  }

  async function stateOf(
    slug: string,
    sha: string,
    head?: string,
    ownOnly?: boolean,
  ): Promise<Result<CiState, PortError>> {
    const judged = await judge(slug, sha, head, ownOnly)
    return judged.ok ? ok(judged.value.state) : judged
  }

  /**
   * The green run that proved the tree of a head whose own run was cancelled: of each cancelled workflow, a successful
   * run among the newest on a commit with exactly that tree. Null where one of them has none.
   */
  async function provenByTree(
    slug: string,
    head: string,
    workflows: number[],
  ): Promise<Result<CiState | null, PortError>> {
    const commit = await read(`${api}/repos/${slug}/commits/${encodeURIComponent(head)}`, Tree)
    if (!commit.ok) return commit
    const tree = commit.value.commit.tree.sha
    let proof: CiState | null = null
    for (const workflow of workflows) {
      const listed = await read(
        `${api}/repos/${slug}/actions/workflows/${workflow}/runs?status=success&per_page=${PAGE_SIZE}`,
        ProvingRuns,
      )
      if (!listed.ok) return listed
      const run = listed.value.workflow_runs.find(
        // the tree listed is the branch tip's: a started run may have tested another commit
        (one) => one.head_commit?.tree_id === tree && testedShaOf(one) === one.head_sha,
      )
      if (!run) return ok(null)
      const reason = `the run on ${run.head_sha.slice(0, 7)}, same tree, proved it`
      proof = { status: 'green', url: run.html_url ?? null, reason }
    }
    return ok(proof)
  }

  /**
   * CI of a merged pull request's head. A head whose run was cancelled is read by the run that proved its tree, else by
   * the merged commit's own checks (a batch's proof is on a tree that holds later lands too).
   */
  async function headState(slug: string, head: string, mergedSha?: string | null): Promise<Result<CiState, PortError>> {
    const own = await judge(slug, head)
    if (!own.ok) return own
    const { state, cancelled } = own.value
    if (state.status !== 'missing' || cancelled.length === 0) return ok(state)
    const proof = await provenByTree(slug, head, cancelled)
    if (proof.ok && proof.value) return ok(proof.value)
    const merged = mergedSha ? await stateOf(slug, mergedSha) : null
    if (merged?.ok && merged.value.status !== 'missing') return merged
    // a read that failed is no verdict: the ship records `unknown` with it, never "nothing judged it"
    if (!proof.ok) return proof
    if (merged && !merged.ok) return merged
    return ok({ status: 'missing', url: null, reason: "the head's run was cancelled and no other run judged it" })
  }

  /** Whether two commits have the same tree; undefined where one of them could not be read. */
  async function sameTree(slug: string, one: string, other: string): Promise<boolean | undefined> {
    if (one === other) return true
    const [a, b] = await Promise.all(
      [one, other].map((sha) => read(`${api}/repos/${slug}/commits/${encodeURIComponent(sha)}`, Tree)),
    )
    return a?.ok && b?.ok ? a.value.commit.tree.sha === b.value.commit.tree.sha : undefined
  }

  /**
   * The commits of the newest successful runs, on the branch, of the workflows that ran a failed check: a scheduled or
   * dispatched workflow (a nightly) may prove a red far outside the window of later commits. Whether each contains the
   * red commit is the caller's to ask.
   */
  async function provingCommits(
    slug: string,
    sha: string,
    red: CiLine[],
    base?: string,
  ): Promise<{ found: string[]; unread: PortError | null }> {
    const ids = new Set<string>()
    for (const line of red) {
      const id = conclusionVerdict(line.conclusion) === 'red' ? line.url?.match(/\/actions\/runs\/(\d+)/)?.[1] : null
      if (id) ids.add(id)
    }
    const found = new Set<string>()
    let unread: PortError | null = null
    if (ids.size === 0) return { found: [], unread }
    let branch = base
    if (!branch) {
      const repository = await read(`${api}/repos/${slug}`, Repository)
      if (!repository.ok) return { found: [], unread: repository.error }
      branch = repository.value.default_branch
    }
    const workflows = new Map<number, Set<string>>()
    for (const id of ids) {
      const run = await read(`${api}/repos/${slug}/actions/runs/${id}`, RunWorkflow)
      if (!run.ok) {
        unread = run.error
        continue
      }
      const events = workflows.get(run.value.workflow_id) ?? new Set<string>()
      if (run.value.event) events.add(`&event=${encodeURIComponent(run.value.event)}`)
      workflows.set(run.value.workflow_id, events)
    }
    // of any event, then of each failed run's own: a check only a nightly or a dispatch runs is crowded out by short pushes
    for (const [workflow, events] of workflows) {
      for (const event of ['', ...events]) {
        const listed = await read(
          `${api}/repos/${slug}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&status=success&per_page=${PROVING_ASKED}${event}`,
          Runs,
        )
        if (!listed.ok) {
          unread = listed.error
          continue
        }
        for (const run of listed.value.workflow_runs) {
          const tested = testedShaOf(run)
          if (tested !== sha) found.add(tested)
        }
      }
    }
    return { found: [...found], unread }
  }

  /** Whether `later` holds `sha` in its history. */
  async function holds(slug: string, later: string, sha: string): Promise<Result<boolean, PortError>> {
    const compared = await read(
      `${api}/repos/${slug}/compare/${encodeURIComponent(sha)}...${encodeURIComponent(later)}?per_page=1`,
      Compared,
    )
    return compared.ok ? ok(compared.value.status === 'ahead') : compared
  }

  /**
   * The branch's commits that contain `sha`, oldest first: its first-parent chain from the tip down to `sha`, or to the
   * merge commit that brought it in. Empty when `sha` is not met in the pages read.
   */
  async function containing(slug: string, sha: string, base?: string): Promise<Result<string[], PortError>> {
    const parentsOf = new Map<string, string[]>()
    const chain: string[] = []
    let next: string | undefined
    const from = base ? `&sha=${encodeURIComponent(base)}` : ''
    for (let page = 1; page <= MAX_COMMIT_PAGES; page++) {
      const listed = await read(`${api}/repos/${slug}/commits?per_page=${PAGE_SIZE}&page=${page}${from}`, Branch)
      if (!listed.ok) return listed
      for (const commit of listed.value)
        parentsOf.set(
          commit.sha,
          commit.parents.map((parent) => parent.sha),
        )
      next ??= listed.value[0]?.sha
      while (next !== undefined) {
        if (next === sha) return ok(chain.reverse())
        const parents = parentsOf.get(next)
        if (!parents) break
        chain.push(next)
        if (parents.includes(sha)) return ok(chain.reverse())
        next = parents[0]
      }
      if (listed.value.length < PAGE_SIZE) break
    }
    return ok([])
  }

  return {
    async ofShip({ repo, commits, mergedSha }): Promise<Result<CiRead>> {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      for (const sha of commits.slice(0, MAX_COMMITS_ASKED)) {
        const pulls = await read(`${api}/repos/${slug.value}/commits/${encodeURIComponent(sha)}/pulls`, Pulls)
        if (!pulls.ok) return pulls
        const pull = pulls.value.find((one) => one.merged_at)
        if (!pull) continue
        const state = await headState(slug.value, pull.head.sha, mergedSha)
        if (!state.ok) return state
        const same = mergedSha ? await sameTree(slug.value, mergedSha, pull.head.sha) : undefined
        return ok({
          ...state.value,
          pr: pull.number,
          headSha: pull.head.sha,
          url: state.value.url ?? pull.html_url ?? null,
          ...(pull.base ? { base: pull.base.ref } : {}),
          ...(same === undefined ? {} : { sameTree: same }),
        })
      }
      return ok({
        status: 'missing',
        pr: null,
        headSha: null,
        url: null,
        reason: 'no merged pull request found for the named commits (a direct push)',
      })
    },

    async ofCommit({ repo, sha, head, ownOnly }): Promise<Result<CiState>> {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      return stateOf(slug.value, sha, head, ownOnly)
    },

    async workflowRuns({ repo, shas, runIds = [] }): Promise<Result<WorkflowRun[]>> {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      const found: WorkflowRun[] = []
      for (const sha of shas) {
        const listed = await read(
          `${api}/repos/${slug.value}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=${PAGE_SIZE}`,
          Runs,
        )
        if (!listed.ok) return listed
        if (listed.value.workflow_runs.length >= PAGE_SIZE)
          log(`github ci: ${slug.value} a full page of workflow runs, more may be unseen`)
        for (const run of listed.value.workflow_runs) found.push(workflowRunOf(run))
      }
      for (const id of runIds) {
        const one = await read(`${api}/repos/${slug.value}/actions/runs/${id}`, ListedRun)
        // a run the token may not see, or a number that is no run (GitHub answers 404 or 403), is no run; any other failure is unread
        if (!one.ok) {
          if (one.error.kind !== 'refused') return one
          log(`github ci: ${slug.value} run ${id} is not listed: ${one.error.detail}`)
          continue
        }
        found.push(workflowRunOf(one.value))
      }
      return ok(found)
    },

    async greenAfter({ repo, sha, path, event, base }): Promise<Result<WorkflowRun | null>> {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      let branch = base
      if (!branch) {
        const repository = await read(`${api}/repos/${slug.value}`, Repository)
        if (!repository.ok) return repository
        branch = repository.value.default_branch
      }
      const file = path.slice(path.lastIndexOf('/') + 1)
      // one event alone: beside a cancelled push run, a nightly or a dispatch may run another set of jobs
      const listed = await read(
        `${api}/repos/${slug.value}/actions/workflows/${encodeURIComponent(file)}/runs?branch=${encodeURIComponent(branch)}&event=${event}&status=success&per_page=${PROVING_ASKED}`,
        Runs,
      )
      if (!listed.ok) return listed
      for (const run of listed.value.workflow_runs.map(workflowRunOf)) {
        if (run.conclusion !== 'success') continue
        // a push run of `sha` itself was the head's and is cancelled; a hand-started one is filed under a later tip
        if (run.sha === sha) {
          if (event === 'push') continue
          return ok(run)
        }
        const held = await holds(slug.value, run.sha, sha)
        if (!held.ok) return held
        if (held.value) return ok(run)
      }
      return ok(null)
    },

    async ofParent({ repo, sha }): Promise<Result<CiState>> {
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      const commit = await read(`${api}/repos/${slug.value}/commits/${encodeURIComponent(sha)}`, Commit)
      if (!commit.ok) return commit
      const parent = commit.value.parents[0]
      if (!parent) return err(portError('refused', `${sha.slice(0, 7)} has no parent`))
      return stateOf(slug.value, parent.sha)
    },

    async clearedBy({ repo, sha, base }): Promise<Result<string | null>> {
      const until = Date.now() + (options.clearanceMs ?? CLEARANCE_MS)
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      const red = await checksOf(slug.value, sha)
      if (!red.ok) return red
      const read: { sha: string; lines: CiLine[] }[] = []
      const late = () => err(portError('timeout', 'the later commits were not all read in time'))
      /** Reads one later commit's CI; the commit that clears the red once one does. */
      const ask = async (candidate: string): Promise<Result<string | null, PortError>> => {
        if (Date.now() >= until) return late()
        const lines = await checksOf(slug.value, candidate)
        if (!lines.ok) return lines
        read.push({ sha: candidate, lines: lines.value.lines })
        return ok(clearingCommit(red.value.lines, read))
      }
      // first where the failed check's own workflow last succeeded: found however far the branch has moved
      // a read that fails here leaves the window to be searched, and is the answer only where that clears nothing
      const proving = await provingCommits(slug.value, sha, red.value.lines, base)
      let { unread } = proving
      for (const candidate of proving.found) {
        if (Date.now() >= until) return late()
        const held = await holds(slug.value, candidate, sha)
        if (held.ok && !held.value) continue
        const cleared = held.ok ? await ask(candidate) : held
        if (!cleared.ok) unread = cleared.error
        else if (cleared.value) return ok(cleared.value)
      }
      const later = await containing(slug.value, sha, base)
      if (!later.ok) return later
      const asked =
        later.value.length > OLDEST_ASKED + NEWEST_ASKED
          ? [...later.value.slice(0, OLDEST_ASKED), ...later.value.slice(-NEWEST_ASKED)]
          : later.value
      for (const candidate of asked) {
        if (read.some((one) => one.sha === candidate)) continue
        const cleared = await ask(candidate)
        if (!cleared.ok) unread = cleared.error
        else if (cleared.value) return cleared
      }
      return unread ? err(unread) : ok(null)
    },

    async coveredBy({ repo, sha, base }): Promise<Result<string | null>> {
      const until = Date.now() + (options.clearanceMs ?? CLEARANCE_MS)
      const slug = await slugOf(repo)
      if (!slug.ok) return slug
      const later = await containing(slug.value, sha, base)
      if (!later.ok) return later
      let unread: PortError | null = null
      for (const candidate of later.value.slice(0, OLDEST_ASKED)) {
        if (Date.now() >= until) return err(portError('timeout', 'the later commits were not all read in time'))
        const lines = await checksOf(slug.value, candidate)
        if (!lines.ok) unread = lines.error
        else if (ciStateOf(lines.value.lines).status === 'green') return ok(candidate)
      }
      return unread ? err(unread) : ok(null)
    },
  }
}
