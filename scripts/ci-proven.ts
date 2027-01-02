#!/usr/bin/env bun
/**
 * The default branch's CI run, on a push: does it need the whole gate, or does a green run already stand for this
 * tree? `.github/workflows/ci.yml`'s job `proven` runs this; the matrix runs when it names no run.
 *
 * A merged pull request's head was proven by its own run, and `factory land` merges only a head that contains master.
 * So when the pushed commit has exactly the tree of that head, the head's green `pull_request` run is the gate for it,
 * and the run stays a `success` of `ci.yml` for every reader (`redRun`, `ciStateOf`, `pollChecks`) with one
 * job of a few seconds instead of thirteen. It stands only when
 *   - the commit has exactly one merged pull request (no pull request: a direct push),
 *   - the commit's tree equals the tree of that pull request's head (never "close enough"),
 *   - the head contains the commit's first parent (the head was proven on top of what master was),
 *   - the head has a completed `success` `pull_request` run of this workflow, or, where it has no judged run of its own,
 *     the newest judged `pull_request` run of this repo on another commit of the same tree is a `success` (a land on
 *     the tree proof of NL83 merges a head whose own run never finishes),
 *   - master's last judged run of this workflow (this run excluded) is a success: on a red master the full gate runs,
 *     so the fix is proven on master and every red check gets its green.
 * A member of a batch of lands (NL89) below its top has no run on its tree. It stands on the top's run instead when no
 * judged run of its own head or tree exists, a green whole-matrix `pull_request` run of this repo has a head that
 * carries a commit of exactly the pushed tree and not the pushed commit itself (a head built after the land has that
 * too), and a later commit of master has exactly that head's tree. The top merges last, so the job asks for that commit
 * again for a few minutes. Where plan files moved master under the batch, both comparisons allow plan-folder files to
 * differ (`planPaths`), the member's none that its pull request changes; the top then stands on its own batch's run.
 * A pull request head stands on an earlier run too (`judgePull`): a green whole-matrix `pull_request` run on exactly its
 * tree, when the head contains the base branch's tip, so that what GitHub would check out is that tree. On both events a
 * run proves a tree only when it ran the whole matrix: one that stood on another or ran `static` alone is passed over
 * for the run behind it (`proofOf`), so proofs never chain.
 * Any doubt, a lookup that failed included, runs the full gate. The script never fails the run: it prints the run it
 * stands on to `$GITHUB_OUTPUT` as `run=<id>` (empty: run the matrix) and the reason to the job summary.
 *
 * The same job also names the matrix's scope (`scopeOf`, the `only` output): a push whose change since master's last
 * judged green run, or a pull request's change against its merge base, is plan-folder files alone (`isPlanFolderOnly`)
 * runs the job `static` alone. Any doubt, a failed lookup included, leaves `only` empty: the full matrix. A pull request
 * into the default branch whose diff no scenario can reach (`outOfScenarios`) sets `scenarios=skip`: those jobs start and run no step. A push
 * never skips them.
 *
 * While the project states a `batch` (every test runs on the default branch once for about ten landed changes), a pull
 * request of the owner's into the default branch runs only the test files its change can break (output `jobs`,
 * scripts/ci-jobs.ts), and a push that merged a land's rebased head runs `static` alone (`landedClean`). The repo
 * variable CI_FULL_ON_PR brings the full run of every pull request back.
 *
 * `bun scripts/ci-proven.ts` reads CI_FULL_ON_PR, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_REF_NAME, GITHUB_RUN_ID, GITHUB_EVENT_NAME,
 * GITHUB_EVENT_PATH and gh's token.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { YAML } from 'bun'
import { type BranchRun, redRun } from '../packages/contract/src/landing.ts'
import { isPlanFolderOnly } from '../packages/contract/src/plan-only.ts'
import { affectedHere, counts } from './affected.ts'
import { leftWords, planJobs } from './ci-jobs.ts'

const WORKFLOW = 'ci.yml'

export interface Run extends BranchRun {
  id: number
  event?: string
  headSha?: string
}

export interface TreeRun extends Run {
  headSha: string
  tree: string
}

export interface PullRef {
  number: number
  headSha: string
  /** the pull request's branch */
  headRef?: string
  /** the pull request's merge commit, null while open */
  mergeSha: string | null
  merged: boolean
}

export interface ProvenPorts {
  /** the ref's runs of this workflow, newest first, the current run excluded; null when they cannot be read */
  branchRuns(): Run[] | null
  /** the pull requests GitHub associates with a commit; null when they cannot be read */
  pullsOf(sha: string): PullRef[] | null
  /** tree and parents of a commit; null when it cannot be read */
  commit(sha: string): { tree: string; parents: string[] } | null
  /** whether `head` has `ancestor` in its history; null when it cannot be read */
  contains(head: string, ancestor: string): boolean | null
  /** the workflow's runs on a commit, newest first; null when they cannot be read */
  runsOn(sha: string): Run[] | null
  /** the workflow's newest completed `pull_request` runs of this repo's own branches, newest first; null when they cannot be read */
  pullRuns(): TreeRun[] | null
  /** the workflow's `pull_request` runs of a branch, newest first; null when they cannot be read */
  pullRunsOf(branch: string): Run[] | null
  /**
   * What `head` changes against its merge base with `base`: each file with its patch (hunk positions left out) or, where
   * GitHub gives none, its blob. Null when it cannot be read whole.
   */
  change(base: string, head: string): string | null
  /** the newest commits of a head's history, newest first; null when they cannot be read */
  commitsOf(head: string): { sha: string; tree: string }[] | null
  /** the ref's newest commits, newest first; null when they cannot be read */
  history(): { sha: string; tree: string }[] | null
  /** blocks the job while the top of a batch is on its way */
  sleep(ms: number): void
  /** the entries of a tree object, one level deep (a commit sha reads as its tree); null when they cannot be read */
  entries(sha: string): TreeEntry[] | null
  /** the paths a pull request changes, a rename's old path too; null when they cannot be read or the list may be cut */
  pullFiles(pull: number): string[] | null
  /** the jobs of a run with their conclusions (`skipped` where the run did not start one); null when they cannot be read */
  jobsOf(runId: number): JobRun[] | null
}

export interface TreeEntry {
  path: string
  sha: string
  mode: string
  type: string
}

export interface JobRun {
  name: string
  conclusion: string | null
}

/** Jobs a pull request run skips on any change: they prove nothing about the matrix. */
const NOT_MATRIX = new Set(['proven', 'warm'])

/** A green run stands only when it ran the whole matrix: a plan-folder run skipped the matrix and proves `static` alone. */
function standing({ ports, run, head, pull }: { ports: ProvenPorts; run: Run; head: string; pull: number }): Verdict {
  const jobs = ports.jobsOf(run.id)
  if (jobs === null) return full(`the jobs of run ${run.id} cannot be read`)
  const skipped = jobs.find((job) => job.conclusion === 'skipped' && !NOT_MATRIX.has(job.name))
  if (skipped) return full(`run ${run.id} skipped ${skipped.name}: a plan-folder run proves only static`)
  return { stands: true, run, head, pull }
}

/** A cancelled or skipped run judged nothing. */
const judged = (run: Run): boolean =>
  run.status === 'completed' && run.conclusion !== 'cancelled' && run.conclusion !== 'skipped'

export type Verdict =
  | { stands: true; run: Run; head: string; pull: number; top?: string }
  | { stands: false; reason: string }

type Doubt = Extract<Verdict, { stands: false }>
const full = (reason: string): Doubt => ({ stands: false, reason })

/** Whether a green run of the head's pull request stands for the pushed commit `sha`. The first doubt wins: the full gate. */
export function judge({ ports, sha }: { ports: ProvenPorts; sha: string }): Verdict {
  try {
    return weigh({ ports, sha })
  } catch (error) {
    return full(`a lookup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The pull request whose head is the pushed commit's tree on top of what the branch was; else why there is none. */
function mergedHead({
  ports,
  sha,
}: {
  ports: ProvenPorts
  sha: string
}): { pull: PullRef; tree: string; parent: string } | Doubt {
  const master = ports.branchRuns()
  if (master === null) return full("the branch's runs cannot be read")
  const red = redRun(master)
  if (red)
    return full(
      `the branch's last judged run is ${red.conclusion ?? 'not green'} (${red.url ?? 'no url'}): the fix runs the full gate`,
    )

  const pulls = ports.pullsOf(sha)
  if (pulls === null) return full('the pull requests of the commit cannot be read')
  const merged = pulls.filter((pull) => pull.merged && pull.mergeSha === sha)
  if (merged.length === 0) return full('no merged pull request has this commit as its merge commit (a direct push)')
  if (merged.length > 1) return full(`${merged.length} pull requests claim this commit`)
  const pull = merged[0] as PullRef

  const commit = ports.commit(sha)
  if (commit === null) return full('the commit cannot be read')
  const head = ports.commit(pull.headSha)
  if (head === null) return full(`the head ${pull.headSha} of #${pull.number} cannot be read`)
  if (commit.tree !== head.tree) return full(`the tree of the commit is not the tree of the head of #${pull.number}`)

  const parent = commit.parents[0]
  if (parent === undefined) return full('the commit has no parent')
  const contained = ports.contains(pull.headSha, parent)
  if (contained === null) return full("the head's history cannot be compared")
  if (!contained) return full(`the head of #${pull.number} does not contain the commit's first parent`)
  return { pull, tree: commit.tree, parent }
}

/**
 * Whether the pushed commit is a land's clean rebase of a tested head (the land merges it without a run of its own, and
 * the batch runs every test): its tree is the tree of the merged head, which has no red run, and the newest judged
 * `pull_request` run of the branch is green on a head that holds the very change the commit made. Any doubt is no.
 */
export function landedClean({ ports, sha }: { ports: ProvenPorts; sha: string }): Scope | null {
  try {
    const found = mergedHead({ ports, sha })
    if ('stands' in found) return null
    const { pull, parent } = found
    const own = ports.runsOn(pull.headSha)
    if (own === null || own.some((run) => run.event === 'pull_request' && judged(run) && run.conclusion !== 'success'))
      return null
    const newest = pull.headRef ? ports.pullRunsOf(pull.headRef)?.find(judged) : undefined
    if (newest?.conclusion !== 'success' || !newest.headSha) return null
    const landed = ports.change(parent, sha)
    if (landed === null || ports.change(parent, newest.headSha) !== landed) return null
    return {
      only: 'static',
      reason: `#${pull.number} merged a rebased head whose branch was green (${newest.url ?? `run ${newest.id}`}); the batch runs every test`,
    }
  } catch (error) {
    process.stderr.write(`a lookup failed, so the push is not read as a clean rebase: ${String(error)}\n`)
    return null
  }
}

function weigh({ ports, sha }: { ports: ProvenPorts; sha: string }): Verdict {
  const found = mergedHead({ ports, sha })
  if ('stands' in found) return found
  const { pull, tree } = found

  const runs = ports.runsOn(pull.headSha)
  if (runs === null) return full("the head's runs cannot be read")
  const own = runs.filter((run) => run.event === 'pull_request' && judged(run))
  const greens = own.filter((run) => run.conclusion === 'success')
  let refused: string | undefined
  for (const run of greens) {
    const verdict = standing({ ports, run, head: pull.headSha, pull: pull.number })
    if (verdict.stands) return verdict
    refused = verdict.reason
  }
  if (own.length > 0 && greens.length === 0) return full(`the head of #${pull.number} has no green pull_request run`)

  const recent = ports.pullRuns()
  if (recent === null) return full('the pull_request runs of the workflow cannot be read')
  const none = `the head of #${pull.number} has no green run of the whole matrix, and`
  if (greens.length === 0 && !recent.some((run) => run.tree === tree && judged(run))) {
    const member = batchMember({ ports, sha, tree: tree, recent, pull: pull.number })
    return member.stands ? member : full(`${none} no run has its tree; ${member.reason}`)
  }
  const proof = proofOf({ ports, recent, tree: tree, pull: pull.number })
  return proof.stands ? proof : full(`${none} ${refused ?? proof.reason}`)
}

/**
 * The run that proves `tree`: the newest green one on it that ran the whole matrix. A run that stood on another or ran
 * `static` alone is green and proves nothing by itself, so the one behind it is read; a red one ends the search.
 */
function proofOf({
  ports,
  recent,
  tree,
  pull,
}: {
  ports: ProvenPorts
  recent: TreeRun[]
  tree: string
  pull: number
}): Verdict {
  let none = full('no green run of the whole matrix has its tree')
  for (const run of recent) {
    if (run.tree !== tree || !judged(run)) continue
    if (run.conclusion !== 'success') return full('the last run on its tree is not green')
    const verdict = standing({ ports, run, head: run.headSha, pull })
    if (verdict.stands) return verdict
    none = verdict
  }
  return none
}

/** A pull request as its run's event names it. */
export interface PullEvent {
  number: number
  /** the base branch's commit and name */
  base: string
  ref: string
  head: string
  /** the base is the repo's default branch */
  toDefault: boolean
  /** the owner's, from a branch of this repo: every other pull request runs every test */
  own: boolean
}

/** Whether an earlier green run stands for a pull request head. The first doubt wins: the full gate. */
export function judgePull({ ports, pull }: { ports: ProvenPorts; pull: PullEvent }): Verdict {
  try {
    // the branch's tip of now, not the event's: the run's checkout merges the head into it
    const contained = ports.contains(pull.head, pull.ref)
    if (contained === null) return full("the head's history cannot be compared")
    if (!contained) return full(`the head does not contain the tip of ${pull.ref}`)
    const head = ports.commit(pull.head)
    if (head === null) return full(`the head ${pull.head} cannot be read`)
    const recent = ports.pullRuns()
    if (recent === null) return full('the pull_request runs of the workflow cannot be read')
    return proofOf({ ports, recent, tree: head.tree, pull: pull.number })
  } catch (error) {
    return full(`a lookup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** How many of the newest heads are read for the tree: two batches of four, and the runs that finished around them. */
const HEADS_READ = 30
/** The members of a batch merge about a minute apart, the top last. */
const TOP_ASKS = 18
const TOP_ASK_MS = 10_000

/** How many of the newest green heads, and of each one's newest commits, are compared modulo the plan folder. */
const MOVED_HEADS = 6
const MOVED_COMMITS = 8

/**
 * The paths that differ between two trees when all of them are plan-folder files, empty for the same tree; null when
 * anything else differs or a tree cannot be read. It descends into `docs/plan` alone, so a pair that differs elsewhere
 * costs two reads.
 */
export function planPaths({ ports, from, to }: { ports: ProvenPorts; from: string; to: string }): string[] | null {
  const walk = (a: string | undefined, b: string | undefined, at: string): string[] | null => {
    if (a === b) return []
    const [left, right] = [a, b].map((sha) => (sha === undefined ? [] : ports.entries(sha)))
    if (!left || !right) return null
    const byPath = (entries: TreeEntry[]) => new Map(entries.map((entry) => [entry.path, entry]))
    const [before, after] = [byPath(left), byPath(right)]
    const paths: string[] = []
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const [was, is] = [before.get(name), after.get(name)]
      if (was?.sha === is?.sha && was?.mode === is?.mode) continue
      const path = `${at}${name}`
      // only the way down to docs/plan, and what is inside it, may differ
      const onTheWay = path === 'docs' || path === 'docs/plan' || path.startsWith('docs/plan/')
      if (!onTheWay) return null
      if (was?.type === 'tree' || is?.type === 'tree') {
        if ((was && was.type !== 'tree') || (is && is.type !== 'tree')) return null
        const below = walk(was?.sha, is?.sha, `${path}/`)
        if (below === null) return null
        paths.push(...below)
      } else paths.push(path)
    }
    return paths
  }
  const paths = walk(from, to, '')
  return paths && (paths.length === 0 || isPlanFolderOnly(paths)) ? paths : null
}

/** Whether the pushed commit is a member of a batch whose top is green and on master: the run of the top, else why not. */
function batchMember({
  ports,
  sha,
  tree,
  recent,
  pull,
}: {
  ports: ProvenPorts
  sha: string
  tree: string
  recent: TreeRun[]
  pull: number
}): Verdict {
  const newest = new Map<string, TreeRun>()
  for (const run of recent) if (judged(run) && !newest.has(run.headSha)) newest.set(run.headSha, run)
  const green = [...newest.values()].filter((run) => run.conclusion === 'success').slice(0, HEADS_READ)

  // a top that itself stood on an earlier run is proven by that one
  const tops: { run: Run; head: string; tree: string }[] = []
  const addTop = (top: TreeRun): void => {
    const proof = proofOf({ ports, recent, tree: top.tree, pull })
    if (proof.stands) tops.push({ run: proof.run, head: top.headSha, tree: top.tree })
  }
  const histories = new Map<string, { sha: string; tree: string }[]>()
  for (const run of green) {
    const commits = ports.commitsOf(run.headSha)
    if (commits === null) return full(`the commits of ${run.headSha} cannot be read`)
    // a head built after the land has its tree too
    if (commits.some((commit) => commit.sha === sha)) continue
    histories.set(run.headSha, commits)
    if (commits.some((commit) => commit.tree === tree)) addTop(run)
  }
  // none carries the exact tree: plan files may have moved master under the batch (`factory land` merges on the proof)
  const moved = tops.length === 0
  if (moved) {
    const own = ports.pullFiles(pull)
    if (own === null) return full(`the files of #${pull} cannot be read`)
    const theMoveAlone = (from: string): boolean => {
      const paths = planPaths({ ports, from, to: tree })
      // a path the pull request changes itself and that differs from what was tested was never proven
      return paths !== null && !paths.some((path) => own.includes(path))
    }
    for (const run of green.slice(0, MOVED_HEADS)) {
      if (
        !histories
          .get(run.headSha)
          ?.slice(0, MOVED_COMMITS)
          .some((commit) => theMoveAlone(commit.tree))
      )
        continue
      addTop(run)
    }
  }
  if (tops.length === 0) return full('no green head of a whole run carries it')

  for (let asked = 0; asked <= TOP_ASKS; asked++) {
    if (asked > 0) ports.sleep(TOP_ASK_MS)
    const history = ports.history()
    if (history === null) return full("the branch's commits cannot be read")
    const own = history.findIndex((commit) => commit.sha === sha)
    if (own === -1) return full("the commit is not among the branch's newest commits")
    // after a plan move the top itself is the pushed commit, and no commit of master has its head's exact tree
    const later = history.slice(0, moved ? own + 1 : own)
    for (const run of tops) {
      const top = later.find((commit) =>
        moved ? planPaths({ ports, from: run.tree, to: commit.tree }) !== null : commit.tree === run.tree,
      )
      if (top) return { stands: true, run: run.run, head: run.head, pull, top: top.sha }
    }
  }
  return full('the top of its batch did not reach the branch in time')
}

export interface ScopePorts {
  /** the workflow's runs on the ref, newest first, the current run excluded; null when they cannot be read */
  branchRuns(): Run[] | null
  /** whether `head` has `ancestor` in its history; null when it cannot be read */
  contains(head: string, ancestor: string): boolean | null
  /** the paths that the diff of `base...head` changes, a rename's old path too; null when they cannot be read */
  changed(base: string, head: string): string[] | null
}

/** The matrix a run takes: `static` alone, or empty for the full matrix. */
export interface Scope {
  only: 'static' | ''
  /** the scenario jobs run no step */
  scenarios?: 'skip'
  reason: string
}

/**
 * Whether no scenario can reach a path: they run the server and the CLI, which read `docs/plan.md` and `docs/project.md`
 * as text and nothing else under `docs`. The demo scenario builds the Console too; the e2e jobs build and serve the same
 * one. An allow-list: a path it does not name runs them.
 */
const outOfScenarios = (path: string): boolean =>
  path.startsWith('apps/console/') ||
  path.startsWith('tests/e2e/') ||
  (path.startsWith('docs/') && path !== 'docs/plan.md' && path !== 'docs/project.md')

/** The API lists at most 300 files of a comparison: a list that long may be cut, so it is no proof of its range. */
const FILE_CAP = 300

const fullMatrix = (reason: string): Scope => ({ only: '', reason })

/**
 * The scope of a pull request's diff: `static` alone, else the matrix, without the scenarios where none is reached. Only
 * against the default branch: the skip rests on what the base already proved, and another branch may hold changes no run
 * saw, which a later run of the same tree would then stand on.
 */
function pullScope(paths: string[] | null, toDefault: boolean): Scope {
  const what = 'the diff against the merge base'
  const scope = onlyPlanFiles(paths, what)
  const unreached = paths !== null && paths.length > 0 && paths.length < FILE_CAP && paths.every(outOfScenarios)
  return scope.only || !unreached || !toDefault
    ? scope
    : { only: '', scenarios: 'skip', reason: `${what} reaches no scenario` }
}

function onlyPlanFiles(paths: string[] | null, what: string): Scope {
  if (paths === null) return fullMatrix(`the files of ${what} cannot be read`)
  if (paths.length === 0) return fullMatrix(`${what} changes no file`)
  if (paths.length >= FILE_CAP) return fullMatrix(`${what} lists ${FILE_CAP} files or more`)
  if (!isPlanFolderOnly(paths)) return fullMatrix(`${what} has a file outside docs/plan`)
  return { only: 'static', reason: `${what} is plan-folder files alone` }
}

/**
 * The matrix for a run: `static` alone when the change is plan-folder files alone. On a push the change is everything
 * since the newest judged run of the branch, which must be a green one (an unfinished newest run, a red one, or a lookup
 * that failed runs the full matrix); on a pull request (`pull`) it is the diff against the merge base. Never throws.
 */
export function scopeOf({
  ports,
  sha,
  pull,
}: {
  ports: ScopePorts
  sha: string
  pull?: { base: string; head: string; toDefault?: boolean }
}): Scope {
  try {
    if (pull) return pullScope(ports.changed(pull.base, pull.head), pull.toDefault === true)
    const runs = ports.branchRuns()
    if (runs === null) return fullMatrix("the branch's runs cannot be read")
    const newest = runs[0]
    if (newest && newest.status !== 'completed') return fullMatrix("the branch's newest run is not finished")
    const green = runs.find(judged)
    if (green?.conclusion !== 'success')
      return fullMatrix(`the branch's last judged run is ${green?.conclusion ?? 'missing'}`)
    if (!green.headSha) return fullMatrix('the last green run names no commit')
    const contained = ports.contains(sha, green.headSha)
    if (contained === null) return fullMatrix("the last green run's commit cannot be compared")
    if (!contained) return fullMatrix('the last green run is not in the history of the commit')
    return onlyPlanFiles(ports.changed(green.headSha, sha), `the change since ${green.headSha.slice(0, 7)}`)
  } catch (error) {
    return fullMatrix(`a lookup failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The pull request of the event a run was started for; null when the event does not name it whole. */
export function pullOf(path: string | undefined): PullEvent | null {
  if (!path) return null
  try {
    const event = JSON.parse(readFileSync(path, 'utf8')) as {
      pull_request?: {
        number?: number
        base?: { sha?: string; ref?: string }
        head?: { sha?: string; repo?: { full_name?: string } | null }
        user?: { login?: string }
      }
      repository?: { default_branch?: string; full_name?: string; owner?: { login?: string } }
    }
    const { number, base: { sha: base, ref } = {}, head: { sha: head, repo } = {}, user } = event.pull_request ?? {}
    const { default_branch: main, full_name: name, owner } = event.repository ?? {}
    const toDefault = ref === main
    const own = !!name && repo?.full_name === name && !!owner?.login && user?.login === owner.login
    return number && base && ref && head ? { number, base, ref, head, toDefault, own } : null
  } catch {
    return null
  }
}

/** The `only` and `scenarios` outputs and the job summary line for a scope. */
export function scopeReport(scope: Scope): { output: string; summary: string } {
  if (scope.scenarios)
    return {
      output: `only=\nscenarios=${scope.scenarios}\n`,
      summary: `The matrix runs without the scenarios: ${scope.reason}.\n`,
    }
  return scope.only
    ? { output: `only=${scope.only}\n`, summary: `The matrix runs \`${scope.only}\` alone: ${scope.reason}.\n` }
    : { output: 'only=\n', summary: `The full matrix runs: ${scope.reason}.\n` }
}

/** The text of the job summary and the `run` output for a verdict. */
export function report(verdict: Verdict): { output: string; summary: string } {
  if (!verdict.stands) return { output: 'run=\n', summary: `Full gate: ${verdict.reason}.\n` }
  const url = verdict.run.url ?? `run ${verdict.run.id}`
  const why = verdict.top
    ? `a batch member: its tree is in the history of \`${verdict.head}\`, the batch's top, merged as \`${verdict.top}\`, on the top's green run`
    : `on the green run of \`${verdict.head}\`: the trees are identical`
  return { output: `run=${verdict.run.id}\n`, summary: `Stands for #${verdict.pull} ${why}. ${url}\n` }
}

/** Above any answer asked for here: Node's default ends at 1 MiB, and 100 full runs are more (ENOBUFS, status 0, half a JSON). */
const GH_BUFFER = 32 * 1024 * 1024

/** null: gh answered with a failure. A spawn that failed throws, so the summary names the cause. */
function gh(args: string[]): unknown {
  const out = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: GH_BUFFER, env: process.env })
  if (out.error) throw out.error
  if (out.status !== 0) return null
  try {
    return JSON.parse(out.stdout)
  } catch {
    return null
  }
}

const RUN_FIELDS = 'databaseId,status,conclusion,url,event,headSha'

/** The fields of `ApiRun` alone: a whole run is about 12 KB, most of it the two repository objects. */
const PULL_RUN_FIELDS = `{workflow_runs: [.workflow_runs[] | {id, event, status, conclusion, html_url, head_sha,
  head_commit: (.head_commit | if . then {tree_id} else null end),
  head_repository: (.head_repository | if . then {full_name} else null end)}]}`

interface ListedRun {
  databaseId: number
  status: string
  conclusion: string
  url: string
  event: string
  headSha: string
}

interface ApiRun {
  id: number
  event: string
  status: string
  conclusion: string
  html_url: string
  head_sha: string
  head_commit: { tree_id: string } | null
  head_repository: { full_name: string } | null
}

const asRuns = (listed: unknown): Run[] | null =>
  Array.isArray(listed) ? (listed as ListedRun[]).map(({ databaseId, ...rest }) => ({ id: databaseId, ...rest })) : null

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

export function ghPorts({ repo, ref, runId }: { repo: string; ref: string; runId: number }): ProvenPorts & ScopePorts {
  const newestCommits = (from: string, count: number): { sha: string; tree: string }[] | null => {
    const commits = gh([
      'api',
      `repos/${repo}/commits?sha=${from}&per_page=${count}`,
      '--jq',
      '[.[] | {sha, tree: .commit.tree.sha}]',
    ])
    return Array.isArray(commits) ? (commits as { sha: string; tree: string }[]) : null
  }
  return {
    branchRuns: () => {
      const runs = asRuns(
        gh([
          'run',
          'list',
          '--repo',
          repo,
          '--workflow',
          WORKFLOW,
          '--branch',
          ref,
          '--event',
          'push',
          '--limit',
          '30',
          '--json',
          RUN_FIELDS,
        ]),
      )
      return runs?.filter((run) => run.id !== runId) ?? null
    },
    pullsOf: (sha) => {
      const pulls = gh(['api', `repos/${repo}/commits/${sha}/pulls`])
      if (!Array.isArray(pulls)) return null
      return pulls.map(
        (pull: {
          number: number
          head: { sha: string; ref: string }
          merge_commit_sha: string | null
          merged_at: string | null
        }) => ({
          number: pull.number,
          headSha: pull.head.sha,
          headRef: pull.head.ref,
          mergeSha: pull.merge_commit_sha,
          merged: pull.merged_at !== null,
        }),
      )
    },
    commit: (sha) => {
      const found = gh(['api', `repos/${repo}/commits/${sha}`]) as {
        commit?: { tree?: { sha?: string } }
        parents?: { sha: string }[]
      } | null
      const tree = found?.commit?.tree?.sha
      return tree && found?.parents ? { tree, parents: found.parents.map((parent) => parent.sha) } : null
    },
    contains: (head, ancestor) => {
      const found = gh(['api', `repos/${repo}/compare/${ancestor}...${head}`]) as { status?: string } | null
      return found?.status ? found.status === 'ahead' || found.status === 'identical' : null
    },
    pullRuns: () => {
      const found = gh([
        'api',
        `repos/${repo}/actions/workflows/${WORKFLOW}/runs?event=pull_request&status=completed&per_page=100`,
        '--jq',
        PULL_RUN_FIELDS,
      ]) as { workflow_runs?: ApiRun[] } | null
      if (!Array.isArray(found?.workflow_runs)) return null
      return found.workflow_runs
        .filter((run) => run.head_repository?.full_name === repo && run.head_commit)
        .map((run) => ({
          id: run.id,
          event: run.event,
          status: run.status,
          conclusion: run.conclusion,
          url: run.html_url,
          headSha: run.head_sha,
          tree: run.head_commit?.tree_id ?? '',
        }))
    },
    change: (base, head) => {
      const found = gh([
        'api',
        `repos/${repo}/compare/${base}...${head}`,
        '--jq',
        `[.files[]? | {filename, previous_filename, status, patch: (if .patch then (.patch | gsub("(?m)^@@[^\\n]*"; "@@")) else .sha end)}]`,
      ])
      return Array.isArray(found) && found.length > 0 && found.length < FILE_CAP ? JSON.stringify(found) : null
    },
    pullRunsOf: (branch) =>
      asRuns(
        gh([
          'run',
          'list',
          '--repo',
          repo,
          '--workflow',
          WORKFLOW,
          '--branch',
          branch,
          '--event',
          'pull_request',
          '--limit',
          '20',
          '--json',
          RUN_FIELDS,
        ]),
      ),
    changed: (base, head) => {
      // the API lists a file's old path too when it was renamed: a rename out of the code is no plan-only change
      const paths = gh([
        'api',
        `repos/${repo}/compare/${base}...${head}`,
        '--jq',
        '[.files[]? | (.filename, .previous_filename) | select(. != null)]',
      ])
      return isStrings(paths) ? paths : null
    },
    commitsOf: (head) => newestCommits(head, 30),
    entries: (sha) => {
      const found = gh(['api', `repos/${repo}/git/trees/${sha}`]) as { tree?: TreeEntry[]; truncated?: boolean } | null
      return found && !found.truncated && Array.isArray(found.tree) ? found.tree : null
    },
    pullFiles: (pull) => {
      // one page of the most the API gives: a full page may be cut
      const paths = gh([
        'api',
        `repos/${repo}/pulls/${pull}/files?per_page=100`,
        '--jq',
        '[.[] | (.filename, .previous_filename) | select(. != null)]',
      ])
      return isStrings(paths) && paths.length < 100 ? paths : null
    },
    history: () => newestCommits(ref, 50),
    sleep: (ms) => Bun.sleepSync(ms),
    jobsOf: (runId) => {
      const jobs = gh(['api', `repos/${repo}/actions/runs/${runId}/jobs`, '--jq', '[.jobs[] | {name, conclusion}]'])
      return Array.isArray(jobs) ? (jobs as JobRun[]) : null
    },
    runsOn: (sha) =>
      asRuns(
        gh([
          'run',
          'list',
          '--repo',
          repo,
          '--workflow',
          WORKFLOW,
          '--commit',
          sha,
          '--limit',
          '30',
          '--json',
          RUN_FIELDS,
        ]),
      ),
  }
}

/** The repo variable that brings the full run back at once. */
export const isOn = (value: string | undefined): boolean => !!value && !['0', 'false', 'off'].includes(value)

/** Whether the project file beside this script states a batch: without one no run tests everything after a merge. */
function batchOn(): boolean {
  try {
    return !!(YAML.parse(readFileSync(new URL('../project.yaml', import.meta.url), 'utf8')) as { batch?: unknown })
      ?.batch
  } catch (error) {
    process.stderr.write(`project.yaml cannot be read, so every test runs: ${String(error)}\n`)
    return false
  }
}

/** The jobs of a pull request by what its change can break, and the summary line; on any doubt no output: every job. */
export async function affectedJobs(root = '.'): Promise<{ output: string; summary: string }> {
  try {
    // the checkout is the pull request's merge commit: its first parent is the base
    const result = affectedHere('HEAD^1', { tracked: true })
    const { jobs, left } = await planJobs({ root, ...result })
    const why = result.everything.length > 0 ? ` Everything runs: ${result.everything.slice(0, 5).join('; ')}.` : ''
    return {
      output: `jobs=${JSON.stringify(jobs)}\n`,
      summary: `Runs the tests this change can break: ${counts(result)} test files.${why}\n${leftWords(left)}\n`,
    }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return scopeReport(fullMatrix(`the affected tests cannot be picked: ${why}`))
  }
}

if (import.meta.main) {
  const env = process.env
  const { GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: ref, GITHUB_RUN_ID: runId } = env
  const ports = repo && ref && runId ? ghPorts({ repo, ref, runId: Number(runId) }) : null
  const event = env.GITHUB_EVENT_NAME
  const pull = event === 'pull_request' ? pullOf(env.GITHUB_EVENT_PATH) : null
  const everyPull = event === 'pull_request' && isOn(env.CI_FULL_ON_PR)
  const verdict = everyPull
    ? full('CI_FULL_ON_PR is set')
    : !(sha && ports)
      ? full('the run environment is incomplete')
      : event === 'push'
        ? judge({ ports, sha })
        : pull
          ? judgePull({ ports, pull })
          : full(`the event ${event ?? 'none'} names no change`)
  const proven = report(verdict)
  let scope: Scope = everyPull
    ? fullMatrix('CI_FULL_ON_PR is set')
    : !(sha && ports)
      ? fullMatrix('the run environment is incomplete')
      : event === 'push'
        ? scopeOf({ ports, sha })
        : event === 'pull_request' && pull
          ? scopeOf({ ports, sha, pull })
          : fullMatrix(`the event ${event ?? 'none'} names no change`)
  const picks = !verdict.stands && !scope.only && !isOn(env.CI_FULL_ON_PR) && batchOn()
  if (picks && event === 'push' && sha && ports) scope = landedClean({ ports, sha }) ?? scope
  const affected = picks && pull?.own && pull.toDefault ? await affectedJobs() : null
  const matrix = affected ?? scopeReport(scope)
  // a run that stands on another runs no matrix, so its scope says nothing
  const summary = verdict.stands ? proven.summary : proven.summary + matrix.summary
  process.stdout.write(summary)
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, proven.output + matrix.output)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
}
