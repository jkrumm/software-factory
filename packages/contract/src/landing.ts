import { parse } from 'yaml'
import * as z from 'zod'

// The landing rules that the hygiene pass's pull request landing (server), `factory land` (cli), `make merge-guard` (scripts) and
// the brief's "has a merge guard" line each need. Pure, so each caller reads the same helper and tests pin it.

/**
 * Under a repo's common git directory: one file per Issue, a line per branch head `factory land` landed. The CLI writes
 * it; it reads it for the review thread, the server's ship for every landing of a branch landed more than once.
 */
export const LANDED_HEADS_DIR = 'factory-landed'

/** The Issue number a lead branch names (`factory/<issue>-<attempt>`), undefined for any other branch. */
export const issueOfBranch = (branch: string): string | undefined => /(?:^|\/)(\d+)-\d+$/.exec(branch)?.[1]

/** The attempt number a lead branch names (`factory/<issue>-<attempt>`), undefined for any other branch. */
export const attemptOfBranch = (branch: string): string | undefined => /(?:^|\/)\d+-(\d+)$/.exec(branch)?.[1]

/** A person on a forge: one forge names them `login`, another `username`. */
export interface ForgePerson {
  login?: string | null | undefined
  username?: string | null | undefined
}

const personName = (person: ForgePerson | null | undefined): string | null => person?.login ?? person?.username ?? null

/**
 * Where a pull request stands on approval, by the one rule the review poll (server) and `factory land` (cli) share: the
 * forge's own review decision when the repo requires a review; where it requires none the decision is empty, and an
 * approving review of someone but the author is the approval (a changes-requested one outranks it).
 */
export function reviewDecisionOf(pr: {
  reviewDecision?: string | null | undefined
  author?: ForgePerson | null | undefined
  reviews?: readonly { author?: ForgePerson | null | undefined; state?: string | null | undefined }[] | undefined
}): 'approved' | 'changes_requested' | 'review_required' | 'none' {
  const decided = pr.reviewDecision ?? ''
  if (decided === 'APPROVED') return 'approved'
  if (decided === 'CHANGES_REQUESTED') return 'changes_requested'
  if (decided === 'REVIEW_REQUIRED') return 'review_required'
  const author = personName(pr.author)
  const reviews = (pr.reviews ?? []).filter((review) => personName(review.author) !== author)
  if (reviews.some((review) => review.state === 'CHANGES_REQUESTED')) return 'changes_requested'
  return reviews.some((review) => review.state === 'APPROVED') ? 'approved' : 'none'
}

/** A check of a pull request as `gh pr checks --json name,bucket` lists it. */
export interface CheckRow {
  name?: string
  bucket?: string
}

/**
 * What a pull request's checks say: `none` is no CI at all (no check, or only skipped ones: a path or `if` filter), `red` a
 * failed or cancelled check, `green` every check passed or skipped with one that passed, else `pending`.
 */
export interface CiReading {
  state: 'none' | 'pending' | 'green' | 'red'
  failed: string[]
}

/** Reads the CI of a pull request by check bucket. */
export function readChecks(rows: readonly CheckRow[]): CiReading {
  if (!rows.length) return { state: 'none', failed: [] }
  const failed = rows.filter((row) => row.bucket === 'fail' || row.bucket === 'cancel').map((row) => row.name ?? '?')
  if (failed.length) return { state: 'red', failed }
  const done = rows.every((row) => row.bucket === 'pass' || row.bucket === 'skipping')
  if (done && !rows.some((row) => row.bucket === 'pass')) return { state: 'none', failed: [] }
  return { state: done ? 'green' : 'pending', failed: [] }
}

/** gh's words for a server error: the request may have been carried out all the same. */
const SERVER_ERROR = /HTTP 5\d\d|\b50[0-4]\b|gateway time-?out|bad gateway|internal server error|service unavailable/i

/** How many looks at a pull request for something GitHub can show late. */
export const SHOWN_READS = 5

/** How often the pull request is read after a failed `gh pr merge`: a server error can show the merge late. */
export const readsAfterFailedMerge = (said: string): number => (SERVER_ERROR.test(said) ? SHOWN_READS : 1)

/** Whether a pull request is merged at the head the caller asked to merge: only then does a failed merge call count. */
export const mergedAtHead = (
  view: { state?: string | undefined; headRefOid?: string | undefined } | null | undefined,
  head: string,
): boolean => view?.state === 'MERGED' && view.headRefOid === head

/** Green is read this many times in a row: a workflow that registers a moment after the first read must not be merged past. */
export const GREEN_READS = 2

/** The green streak after one more reading. */
export const nextGreens = (greens: number, reading: CiReading): number => (reading.state === 'green' ? greens + 1 : 0)

/** The merge methods in the order a repo's allowed one is chosen: squash, else rebase, else merge. */
export const MERGE_METHODS = ['squash', 'rebase', 'merge'] as const
export type MergeMethod = (typeof MERGE_METHODS)[number]

/** The `gh repo view --json` field that says whether a method is allowed. */
export const methodField = (method: MergeMethod): string =>
  method === 'merge' ? 'mergeCommitAllowed' : `${method}MergeAllowed`

/** The `--json` field list that `allowedMethod` reads. */
export const METHOD_FIELDS = MERGE_METHODS.map(methodField).join(',')

/** The first method the repo allows, undefined when none is (or the answer is not readable). */
export function allowedMethod(allowed: Record<string, unknown> | null | undefined): MergeMethod | undefined {
  if (!allowed) return undefined
  return MERGE_METHODS.find((method) => allowed[methodField(method)] === true)
}

/** The root files that configure semantic-release, which reads a release out of the commit subjects on the default branch. */
export const RELEASE_CONFIGS = [
  '.releaserc',
  '.releaserc.json',
  '.releaserc.yaml',
  '.releaserc.yml',
  '.releaserc.js',
  '.releaserc.cjs',
  '.releaserc.mjs',
  'release.config.js',
  'release.config.cjs',
  'release.config.mjs',
  'release.config.ts',
] as const

const TYPED_SUBJECT = /^[a-z]+(\([^)]*\))?!?: \S/

/**
 * The subject a squash of these commits keeps so the release still reads it: the first breaking one, else the first feat,
 * fix or perf, else the first typed one; undefined when no subject is `type: subject`.
 */
export function releaseSubject(subjects: readonly string[]): string | undefined {
  const typed = subjects.filter((subject) => TYPED_SUBJECT.test(subject))
  const of = (pattern: RegExp) => typed.find((subject) => pattern.test(subject))
  return of(/^[^:]*!:/) ?? of(/^feat\b/) ?? of(/^(fix|perf)\b/) ?? typed[0]
}

/** A subject that names no change: no `type: subject` and under ten characters (`x`, `wip`). A pull request of one such commit takes the Issue's title. */
export const isPlaceholderSubject = (subject: string): boolean =>
  !TYPED_SUBJECT.test(subject) && subject.trim().length < 10

/** A CI workflow file name in `.github/workflows` (`project.yaml` `ciWorkflow`, `MERGE_GUARD_WORKFLOW`), as land, the guard and the schema all read it. */
export const CI_WORKFLOW = /^[A-Za-z0-9][A-Za-z0-9._-]*\.ya?ml$/

/** The CI workflow of a repo that names none. */
export const DEFAULT_CI_WORKFLOW = 'ci.yml'

/**
 * The CI workflow of a repo, given the name its project file states (`ci.yml` when it states none) and the workflow files its
 * checkout holds: where `ci.yml` is named and the checkout holds no `ci.yml` but exactly one other workflow file, that file is the CI. Several
 * files and none `ci.yml` stay `ci.yml`: the refusal names what the head holds, and `ciWorkflow` settles which one is the CI.
 * Any other name is kept. Land and the hygiene guard both read it, so they judge the same run.
 */
export function ciWorkflowAmong(files: readonly string[], named: string = DEFAULT_CI_WORKFLOW): string {
  const found = files.filter((name) => CI_WORKFLOW.test(name))
  const [only] = found
  return named === DEFAULT_CI_WORKFLOW && !found.includes(DEFAULT_CI_WORKFLOW) && found.length === 1 && only
    ? only
    : named
}

/** The workflow that runs every test on one commit of the default branch (a batch run: `project.yaml` `batch`, loop `batch`). */
export const FULL_CI_WORKFLOW = 'full.yml'

/** The branch the server moves to the newest default-branch commit all tests passed on (a repo with a `batch` rule). */
export const GREEN_BRANCH = 'green'

/** The workflow that runs only the named tests on one commit, to name the change a red batch came from. */
export const CAUSE_CI_WORKFLOW = 'cause.yml'
/** The name of its one job: no check of a commit, though GitHub files the run under the branch's tip. */
export const CAUSE_JOB = 'cause run'
/** The one target that is no test file: the static checks, run for a red that names no test. */
export const STATIC_CHECKS = 'static'

/** The title a cause run gives itself: the commit it tests and the red batch commit it is run for. */
const CAUSE_RUN_TITLE = /^CI cause run of ([0-9a-f]{40}) for ([0-9a-f]{40})$/

export function causeRunOf(title: string | null | undefined): { sha: string; batch: string } | null {
  const [, sha, batch] = CAUSE_RUN_TITLE.exec(title ?? '') ?? []
  return sha && batch ? { sha, batch } : null
}

/**
 * The workflow of a `project.yaml`'s batch runs (`batch.workflow`, else full.yml); undefined where it declares no
 * `batch`. An unreadable file declares none, as the server syncs it.
 */
export function batchWorkflowOf(projectYaml: string): string | undefined {
  try {
    const batch = (parse(projectYaml) as { batch?: { workflow?: unknown } | null } | null)?.batch
    if (batch === undefined) return undefined
    const named = batch?.workflow
    return typeof named === 'string' && CI_WORKFLOW.test(named) ? named : FULL_CI_WORKFLOW
  } catch {
    return undefined
  }
}

/**
 * Whether a listed run of the batch workflow is a batch run. full.yml holds no other kind; any other workflow also runs
 * for other events, and there only a run started by hand or by the server whose title names its commit is one.
 */
export const isBatchRun = (
  workflow: string,
  run: { event?: string | null | undefined; title?: string | null | undefined },
): boolean => workflow === FULL_CI_WORKFLOW || (run.event === 'workflow_dispatch' && namesFullRun(run.title))

/** Narrows `gh run list` of the batch workflow to what can be a batch run, so pushes never fill its page. */
export const batchListArgs = (workflow: string): string[] =>
  workflow === FULL_CI_WORKFLOW ? [] : ['--event', 'workflow_dispatch']

/** The same narrowing for the REST list of a workflow's runs, as a query to append. */
export const batchListQuery = (workflow: string): string =>
  workflow === FULL_CI_WORKFLOW ? '' : '&event=workflow_dispatch'

/** A whole commit id: the only form a batch run is started with. */
export const COMMIT_SHA = /^[0-9a-f]{40}$/

/** The title a full run gives itself (`run-name`), in this repo's full.yml and in basalt-ui's ci.yml. */
const FULL_RUN_TITLE = /^CI full run of ([0-9a-f]{40})$/

/** Whether a run's title is a full run's, naming the commit it tests. */
export const namesFullRun = (title: string | null | undefined): boolean => FULL_RUN_TITLE.test(title ?? '')

/**
 * The commit a run tested. GitHub files a started run under the tip its branch had then, while it checks out the commit it
 * was given, which only its title names. The title of any other event is somebody's words (a pull request's), never read.
 */
export function testedShaOf(run: {
  event?: string | null | undefined
  head_sha: string
  display_title?: string | null | undefined
}): string {
  if (run.event !== 'workflow_dispatch') return run.head_sha
  return FULL_RUN_TITLE.exec(run.display_title ?? '')?.[1] ?? run.head_sha
}

/** The commit a run of `gh run list --json event,headSha,displayTitle` tested (`testedShaOf`). */
export const listedShaOf = (run: { event?: string; headSha?: string; displayTitle?: string }): string =>
  testedShaOf({ event: run.event, head_sha: run.headSha ?? '', display_title: run.displayTitle })

/**
 * The CLI words that ask the server whether a listed red run counts as green; undefined for a run that names no repository
 * or commit. `isFlaky` reads the answer.
 */
export function verdictArgs(run: {
  url?: string
  event?: string
  headSha?: string
  displayTitle?: string
}): string[] | undefined {
  const [, slug] = /github\.com\/([^/]+\/[^/]+)\/actions\/runs\//.exec(run.url ?? '') ?? []
  const sha = listedShaOf(run)
  if (!slug || !COMMIT_SHA.test(sha)) return undefined
  return ['read', 'batch-verdict', '--slug', slug, '--sha', sha, '--format', 'json']
}

/** Whether the server's answer calls the run flaky; undefined when it is no answer. */
export function isFlaky(answer: string): boolean | undefined {
  try {
    const parsed = BatchVerdictModel.safeParse(JSON.parse(answer))
    return parsed.success ? parsed.data.state === 'flaky' : undefined
  } catch {
    return undefined
  }
}

/** What `factory read batch-verdict` answers for a commit's full run. */
export const BatchVerdictModel = z
  .strictObject({
    /** `none`: no verdict is stored for the commit; `pending`: the failed tests are being run again */
    state: z.enum(['none', 'pending', 'flaky', 'red']),
    /** the verdict in one or two sentences; empty while there is none */
    words: z.string(),
  })
  .meta({ id: 'BatchVerdictModel' })
export type BatchVerdictModel = z.infer<typeof BatchVerdictModel>

export const BatchVerdictQuery = z.strictObject({
  /** the repository on GitHub, `owner/name` */
  slug: z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
})

/** A finished or running CI run of a branch, as `gh run list --json status,conclusion,url` lists it. */
export interface BranchRun {
  status?: string
  conclusion?: string
  url?: string
}

/** A workflow run read by id (`gh api repos/{owner}/{repo}/actions/runs/<id>`): the fields that say whether it is a head's CI run. */
export interface RunById {
  head_sha?: string
  path?: string
  status?: string
  conclusion?: string
  html_url?: string
}

/** The run id a check's details link names (`<host>/<owner>/<repo>/actions/runs/<id>/job/<id>`): every job of one run links to it. */
export const runIdIn = (link: string | null | undefined): string | undefined =>
  /\/actions\/runs\/(\d+)/.exec(link ?? '')?.[1]

/**
 * The distinct run ids the checks of a head link to, in the order given. `gh run list --commit` answers empty for a head
 * whose run exists during a GitHub Actions outage, while the head's own checks still name the run.
 */
export function runIdsIn(links: readonly (string | null | undefined)[]): string[] {
  return [...new Set(links.map(runIdIn).filter((id): id is string => id !== undefined))]
}

/**
 * The runs among those read by id that are the CI workflow's runs of exactly this head, as `gh run list --workflow
 * --commit` would list them: a run's workflow is its file path in `.github/workflows`, and its name may be any.
 */
export function ciRunsReadById(
  runs: readonly (RunById | null | undefined)[],
  head: string,
  workflow: string,
): BranchRun[] {
  const file = `.github/workflows/${workflow}`
  return runs.flatMap((run) =>
    run?.head_sha === head && run.path === file
      ? [{ status: run.status, conclusion: run.conclusion, url: run.html_url }]
      : [],
  )
}

/**
 * The run that says whether a branch is red: the newest finished one. A cancelled run was superseded and a skipped one
 * judged nothing, so neither counts; a run still running does not either. Undefined when no run says anything.
 */
export function lastJudgedRun(runs: readonly BranchRun[]): BranchRun | undefined {
  return runs.find(
    (run) => run.status === 'completed' && run.conclusion !== 'cancelled' && run.conclusion !== 'skipped',
  )
}

/** A job as `gh run view <id> --json jobs` lists it. */
export interface RunJob {
  conclusion?: string | null
  steps?: readonly unknown[] | null
}

/**
 * Whether a run that did not succeed judged nothing: every job that neither succeeded nor was skipped was cancelled before
 * its first step. A hosted runner that never takes a job ends the run `failure` that way. A job that failed, or one
 * cancelled after a step, keeps the run red; so do a run with no job (a startup failure) and jobs that cannot be read.
 */
export function neverRan(jobs: readonly RunJob[] | null | undefined): boolean {
  const open = (jobs ?? []).filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped')
  return open.length > 0 && open.every((job) => job.conclusion === 'cancelled' && job.steps?.length === 0)
}

/**
 * The run that makes the branch red (its last judged run is not a success), undefined when the branch is not red.
 * `passedOver` names a red run that judged nothing (`neverRan`): the one before it then says.
 */
export function redRun<R extends BranchRun>(
  runs: readonly R[],
  passedOver: (run: R) => boolean = () => false,
): R | undefined {
  for (const run of runs) {
    if (lastJudgedRun([run]) === undefined) continue
    if (run.conclusion === 'success') return undefined
    if (!passedOver(run)) return run
  }
  return undefined
}

/** How long a repo with a `batch` lands on a red full run, counted from the first red one of the streak. */
export const RED_BATCH_GRACE_MS = 2 * 60 * 60_000

/** What one red full run says: red, green (flaky), or nothing (`neverRan`). */
export type RunJudgement = 'red' | 'green' | 'skip'

/** The red streak of the full runs: its newest run, and whether its first one is past the grace. */
export interface BatchRed<R> {
  red: R
  past: boolean
}

type DatedRun = BranchRun & { updatedAt?: string | undefined }

/** The reads of `batchRed`, one yield per red run to judge, so a sync and an async caller share them. */
function* batchRedReads<R extends DatedRun>(
  runs: readonly R[],
  now: number,
): Generator<R, BatchRed<R> | undefined, RunJudgement> {
  let red: R | undefined
  for (const run of runs) {
    if (lastJudgedRun([run]) === undefined) continue
    if (run.conclusion === 'success') break
    const judged = yield run
    if (judged === 'skip') continue
    if (judged === 'green') break
    red ??= run
    // a run with no readable end is old: the grace is never given on a time nobody read
    if (!(now - Date.parse(run.updatedAt ?? '') < RED_BATCH_GRACE_MS)) return { red, past: true }
  }
  return red && { red, past: false }
}

/**
 * Whether the full runs (newest first) make the branch red, and for how long: the streak ends at the last green or flaky
 * run, and `past` says its first red run ended `RED_BATCH_GRACE_MS` or longer before `now`. Undefined: not red.
 */
export function batchRed<R extends DatedRun>(
  runs: readonly R[],
  now: number,
  judge: (run: R) => RunJudgement,
): BatchRed<R> | undefined {
  const reads = batchRedReads(runs, now)
  let step = reads.next()
  while (!step.done) step = reads.next(judge(step.value))
  return step.value
}

/** `batchRed` for a caller whose reads take time (`factory land`, the hygiene landing). */
export async function batchRedLater<R extends DatedRun>(
  runs: readonly R[],
  now: number,
  judge: (run: R) => Promise<RunJudgement>,
): Promise<BatchRed<R> | undefined> {
  const reads = batchRedReads(runs, now)
  let step = reads.next()
  while (!step.done) step = reads.next(await judge(step.value))
  return step.value
}

/** How many full runs are read: more than one streak of `RED_BATCH_GRACE_MS` can hold, one run at a time. */
export const FULL_RUNS_LISTED = 50

/** A run as `gh run list --json workflowName` lists it; a run whose workflow name is not read has none. */
export type NamedRun = BranchRun & { workflowName?: string | undefined }

/** A workflow's name as GitHub words a run of it: its `name:`, else its path in the repo (also when the file does not parse). */
export function workflowNameOf(file: string, text: string): string {
  try {
    const name = (parse(text) as { name?: unknown } | null)?.name
    return typeof name === 'string' ? name : file
  } catch {
    return file
  }
}

export type WorkflowsRead = { files: string[]; names: Set<string>; texts: Map<string, string> } | { unreadable: string }

/** The reads of `workflowsAt`, one yield per `git <args>` answered with its output, so a sync and an async caller share them. */
function* workflowReads(ref: string): Generator<string[], WorkflowsRead, string | null> {
  const listed = yield ['ls-tree', '--name-only', ref, '.github/workflows/']
  if (listed === null) return { unreadable: '' }
  const files: string[] = []
  const names = new Set<string>()
  const texts = new Map<string, string>()
  for (const path of listed.split('\n').filter(Boolean)) {
    const text = yield ['show', `${ref}:${path}`]
    if (text === null) return { unreadable: path }
    const file = path.slice(path.lastIndexOf('/') + 1)
    files.push(file)
    names.add(workflowNameOf(path, text))
    texts.set(file, text)
  }
  return { files, names, texts }
}

/**
 * The workflow files of `ref` (their file names and texts) and the names GitHub gives them (`workflowNameOf`), as `git`
 * reads them (`git <args>`, null when it fails). `unreadable` is the file that could not be read, empty for the list itself.
 */
export async function workflowsAt(
  ref: string,
  git: (args: string[]) => Promise<string | null>,
): Promise<WorkflowsRead> {
  const reads = workflowReads(ref)
  let step = reads.next()
  while (!step.done) step = reads.next(await git(step.value))
  return step.value
}

/** `workflowsAt` for a caller whose git answers at once (the merge guard). */
export function workflowsAtSync(ref: string, git: (args: string[]) => string | null): WorkflowsRead {
  const reads = workflowReads(ref)
  let step = reads.next()
  while (!step.done) step = reads.next(git(step.value))
  return step.value
}

/** A GitHub branch filter pattern: `**` matches anything, `*` anything but a slash. */
const branchPattern = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .split(/(\*\*|\*)/)
      .map((part) => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
      .join('')}$`,
  )

const patternsOf = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).map(String)

/** Whether a push to `branch` starts the workflow. A file that does not parse counts: GitHub files a failed run for it. */
export function runsOnPush(text: string, branch: string): boolean {
  let on: unknown
  try {
    on = (parse(text) as { on?: unknown } | null)?.on
  } catch {
    return true
  }
  if (typeof on === 'string') return on === 'push'
  if (Array.isArray(on)) return on.includes('push')
  if (typeof on !== 'object' || on === null || !('push' in on)) return false
  const push = (on.push ?? {}) as {
    branches?: unknown
    'branches-ignore'?: unknown
    tags?: unknown
    'tags-ignore'?: unknown
  }
  if (push.branches !== undefined) {
    // in order, the last pattern that matches decides: `!` takes a branch out again
    return patternsOf(push.branches).reduce((runs, pattern) => {
      const negated = pattern.startsWith('!')
      return branchPattern(negated ? pattern.slice(1) : pattern).test(branch) ? !negated : runs
    }, false)
  }
  if (push['branches-ignore'] !== undefined)
    return !patternsOf(push['branches-ignore']).some((pattern) => branchPattern(pattern).test(branch))
  // a filter on tags alone starts on no branch
  return push.tags === undefined && push['tags-ignore'] === undefined
}

/**
 * The workflows whose runs say whether `branch` is red, one `gh run list` each; `texts` are that branch's workflow files.
 * The CI workflow where a push to the branch starts it, or starts nothing else. Where it does not (its check moved into a
 * deploy workflow), every workflow a push starts: the CI workflow's last run there is from before the move. A branch
 * without the CI workflow's file is one unnamed read of every workflow's runs (`undefined`), as nothing names a CI there.
 * In a repo with a `batch` whose workflow (`batch`, by file name) the branch holds, its batch run stands in for the CI
 * workflow and the unnamed read.
 */
export function baseRunWorkflows(
  texts: ReadonlyMap<string, string>,
  ciWorkflow: string,
  branch: string,
  batch?: string,
): (string | undefined)[] {
  const pushed = pushWorkflows(texts, ciWorkflow, branch)
  if (batch === undefined || !texts.has(batch)) return pushed
  const others = pushed.filter((file) => file !== undefined && file !== ciWorkflow && file !== batch)
  return [batch, ...others]
}

function pushWorkflows(texts: ReadonlyMap<string, string>, ciWorkflow: string, branch: string): (string | undefined)[] {
  const ci = texts.get(ciWorkflow)
  if (ci === undefined) return [undefined]
  if (runsOnPush(ci, branch)) return [ciWorkflow]
  const pushed = [...texts].filter(([, text]) => runsOnPush(text, branch)).map(([file]) => file)
  return pushed.length > 0 ? pushed : [ciWorkflow]
}

/** A refusal's words for the red run, naming the workflow that was read: "last finished run of ci.yml is failure". */
export function redRunWords(red: NamedRun, workflow: string | undefined): string {
  const read = workflow ?? red.workflowName
  return `last finished run${read ? ` of ${read}` : ''} is ${red.conclusion}`
}

/**
 * The red run among the runs of workflows whose file is on the default branch (`liveNames`, named by `workflowNameOf`): a
 * deleted workflow's old red run judges nothing; a run without a workflow name still counts. A red run that `neverRan` (its
 * jobs read by `jobsOf` under the id its url names) judges nothing either and is told to `passed`.
 */
export async function redRunOnBase(input: {
  runs: readonly NamedRun[]
  liveNames: ReadonlySet<string>
  jobsOf: (runId: string) => Promise<readonly RunJob[] | null>
  passed?: (run: NamedRun) => void
  /** whether a red run counts as green: a batch run whose failures passed on the same commit (`listedShaOf`) */
  cleared?: (run: NamedRun) => Promise<boolean>
}): Promise<NamedRun | undefined> {
  let rest = input.runs.filter((run) => !run.workflowName || input.liveNames.has(run.workflowName))
  for (;;) {
    const red = redRun(rest)
    const id = runIdIn(red?.url)
    if (!red || id === undefined || !neverRan(await input.jobsOf(id))) {
      return red && (await input.cleared?.(red)) ? undefined : red
    }
    input.passed?.(red)
    rest = rest.slice(rest.indexOf(red) + 1)
  }
}

/** The Makefile names `make` reads, first found wins (GNU make's order). */
export const MAKEFILE_NAMES = ['GNUmakefile', 'makefile', 'Makefile'] as const

/** The Makefile `make` reads in a directory: the first of `MAKEFILE_NAMES` that `exists`. */
export const makefileIn = (exists: (name: string) => boolean): string | undefined => MAKEFILE_NAMES.find(exists)

/** A Makefile rule named `merge-guard`, alone or among others (`a merge-guard: b`). */
const GUARD_RULE = /^(?:[\w.-]+\s+)*merge-guard(?:\s+[\w.-]+)*\s*:(?!=)/m
/** An `include` can define the rule in a file a scan of the text does not see. */
const INCLUDE = /^-?s?include\s/m

/** What the text of a Makefile says of a `merge-guard` target: it has the rule, it may have it in an included file, or it has none. */
export function scanGuard(text: string): 'rule' | 'included' | 'none' {
  if (GUARD_RULE.test(text)) return 'rule'
  return INCLUDE.test(text) ? 'included' : 'none'
}

/** make's message when no rule makes `merge-guard` itself (GNU make 3.81 opens the quote with a backtick). */
const ABSENT_GUARD = /No rule to make target [`']merge-guard'\.\s+Stop\./

/**
 * What `make -n merge-guard` (run under `LC_ALL=C`, with stderr and stdout read together) says: the repo has the guard, has none
 * (only make's message for the absent target itself), or its Makefile is broken (a missing include or prerequisite), which is
 * never read as no guard.
 */
export function probeGuard(probe: { exitCode: number; output: string }): 'has' | 'none' | 'broken' {
  if (probe.exitCode === 0) return 'has'
  return ABSENT_GUARD.test(probe.output) ? 'none' : 'broken'
}
