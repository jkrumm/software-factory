#!/usr/bin/env bun
/**
 * The merge guard (`make merge-guard`): what a lead runs just before it merges its pull request, so parallel leads
 * never land onto a master that moved or is red. It refuses, with the reason, when
 *   - the branch does not contain the current `origin/master` (rebase, then `make check` again),
 *   - the branch adds a migration whose number master already uses or that sorts before master's newest (the migrator
 *     refuses a pending file before an applied one), or that another file of the branch repeats (the reason names the next
 *     free number; renaming an unmerged migration is fine, an applied one is never touched; `factory land` renames it
 *     itself, `--renumber`),
 *   - the head (`git rev-parse HEAD`) has no finished green CI run: none for that exact sha, one still running or one
 *     red (`--allow-red` never skips this; a merge needs green CI on the exact head),
 *   - master's last finished CI run is red (`--allow-red` is for the one change that fixes a red master); in a repo with a
 *     `batch` a red run of its batch workflow (`batch.workflow`, default full.yml) refuses only once its streak is 2 hours old (`batchRed`). Where a push to
 *     master does not start the CI workflow, the last run of each workflow a push does start says so. A red run
 *     none of whose open jobs reached a step (`neverRan`: no runner took them) judged nothing. A master run
 *     still running is no refusal: the head contains origin/master and its green CI proved that exact combination.
 * The CI is the runs of the workflow `MERGE_GUARD_WORKFLOW` names (`factory land` sets it from `project.yaml` `ciWorkflow`; default ci.yml).
 * A head's runs are `gh run list --workflow --commit`, and where that answers empty the runs the head's own checks link
 * to, read by id: a GitHub Actions outage empties the list for a head whose run exists (`headRunsOf`).
 * `--next-migration` prints the next free migration number and nothing else; `make check` prints it too.
 * `--renumber` (`make merge-renumber`, run by `factory land` after its rebase) prints `<from> <to>` per migration the branch
 * added that would be refused for its number, and every later one of the branch, past master's highest number in order; nothing
 * when the numbers are free. It changes no file: `factory land` renames them in the branch's commits and keeps the review.
 * `--disjoint` (`make merge-disjoint`, run by `factory land` inside the merge window) lets a rebased head merge without its
 * own CI (docs/decisions.md NL66): `MERGE_PROVEN_HEAD` names the head that was green before the rebase, and the head check
 * becomes: what the rebase brought in shares no file with the change, neither side touches a shared file (`SHARED_FILES`),
 * the change is byte for byte the proven one, the proven head's CI is green and master's run of the new base is green or
 * running. Master's own run after the merge is the backstop.
 * Exit 0 when clear, 1 on a refusal (the reasons on stderr), 2 on a usage error.
 */
import { spawnSync } from 'node:child_process'
import {
  CI_WORKFLOW,
  DEFAULT_CI_WORKFLOW,
  baseRunWorkflows,
  batchRed,
  ciRunsReadById,
  batchListArgs,
  batchWorkflowOf,
  FULL_CI_WORKFLOW,
  isBatchRun,
  FULL_RUNS_LISTED,
  isFlaky,
  neverRan,
  redRun,
  verdictArgs,
  runIdIn,
  runIdsIn,
  workflowsAtSync,
  type RunById,
  type RunJob,
} from '../packages/contract/src/landing.ts'

const MIGRATIONS_PATH = 'apps/server/migrations'
const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/
/** Numbers two applied migrations already share (`SHARED_NUMBERS` in migrate.ts). */
export const SHARED_NUMBERS = new Set(['0993'])

/**
 * Files that bind every change to every other: a rebase where either side touches one counts as overlapping. Lockfiles,
 * package.json files, build, test, format and lint config at any depth, migrations (their numbers), the shared contract
 * package, the check scripts at any depth with their allow lists, whatever a test directory holds that is not a test file (fixtures, helpers, setup) and CI itself.
 */
export const SHARED_FILES =
  /(^|\/)(bun\.lock|bunfig\.toml|package\.json|tsconfig[^/]*\.json|Makefile|[a-z]+\.config\.[cm]?[jt]s|\.(oxlintrc|oxfmtrc|fallowrc|stylelintrc)[^/]*(\.json)?|\.gitattributes)$|^apps\/server\/migrations\/|^packages\/contract\/|^project\.yaml$|(^|\/)(\.github|\.basalt|scripts)\/|\.allow$|(^|\/)tests?\/(?!.*\.(test|e2e)\.[jt]sx?$)/

export interface CiRun {
  status: string
  conclusion: string
  url: string
  event?: string
  headSha?: string
  displayTitle?: string
  updatedAt?: string
}

export interface GuardPorts {
  /** `git <args>` in the repo; the trimmed stdout, or null when git exits non-zero */
  git(args: string[]): string | null
  /** master's runs of one workflow file, newest first; null when they cannot be read. `batch`: it runs the batch */
  ciRuns(workflow: string, batch?: boolean): CiRun[] | null
  /** the CI workflow's runs for exactly this commit, newest first; null when they cannot be read */
  headRuns(sha: string): CiRun[] | null
  /** the jobs of one run; null when they cannot be read */
  jobs(runId: string): RunJob[] | null
  /** whether the server found this red full run flaky; false too when its verdict cannot be read */
  flaky?(run: CiRun): boolean
  /** the clock the grace of a red batch is counted by; the host's unless a test gives its own */
  now?(): number
}

export interface Verdict {
  refusals: string[]
  nextMigration: string
}

const number = (name: string): string | null => MIGRATION_FILE.exec(name)?.[1] ?? null

const names = (listing: string | null): string[] =>
  (listing ?? '')
    .split('\n')
    .map((line) => line.trim().split('/').pop() ?? '')
    .filter((name) => number(name) !== null)

/** The next number nothing uses: past the highest of the migrations on `ref` (when it exists) and in the working tree. */
/** The branch the change lands on (`MERGE_GUARD_BASE`, set by `factory land`): master unless a fix lands on another branch. */
const BASE = /^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(process.env.MERGE_GUARD_BASE ?? '')
  ? (process.env.MERGE_GUARD_BASE as string)
  : 'master'

/** The CI workflow file whose runs are the CI (`MERGE_GUARD_WORKFLOW`, set by `factory land` from `project.yaml` `ciWorkflow`): ci.yml unless the repo names another. */
const WORKFLOW = process.env.MERGE_GUARD_WORKFLOW || DEFAULT_CI_WORKFLOW

export function nextFree(ports: GuardPorts, ref = `origin/${BASE}`): string {
  const onMaster = names(ports.git(['ls-tree', '--name-only', ref, `${MIGRATIONS_PATH}/`]))
  const here = names(ports.git(['ls-files', `${MIGRATIONS_PATH}/`]))
  const highest = [...onMaster, ...here].reduce((max, name) => Math.max(max, Number(number(name))), 0)
  return String(highest + 1).padStart(4, '0')
}

/**
 * master's latest judged CI run (`redRun`: cancelled runs were superseded, skipped ones and ones that `neverRan` judged nothing). A refusal reason, or null when green.
 * A run still running or no finished run is not a refusal: the head's own green CI proved the combination.
 * With `batchAt` (now) the runs are the batch's full runs, and a red streak younger than the grace is no refusal either.
 */
export function masterRed(
  runs: CiRun[] | null,
  jobs: GuardPorts['jobs'] = () => null,
  flaky: (run: CiRun) => boolean = () => false,
  batchAt?: number,
): string | null {
  if (runs === null)
    return "master's CI runs cannot be read (gh failed): refusing, a merge needs to know master is green"
  const ran = (run: CiRun) => {
    const id = runIdIn(run.url)
    return id === undefined || !neverRan(jobs(id))
  }
  let last: CiRun | undefined
  if (batchAt === undefined) {
    last = redRun(runs, (run) => !ran(run))
    if (last && flaky(last)) return null
  } else {
    const found = batchRed(runs, batchAt, (run) => (!ran(run) ? 'skip' : flaky(run) ? 'green' : 'red'))
    last = found?.past ? found.red : undefined
  }
  if (!last) return null
  return `master's last CI run is ${last.conclusion} (${last.url}): fix master first, a merge onto red hides the next break (--allow-red only for the change that fixes it)`
}

/** The newest non-cancelled run: the one that counts for a head. */
const newest = (runs: CiRun[]): CiRun | undefined => runs.find((run) => run.conclusion !== 'cancelled')

/** The head's CI verdict: a refusal reason, or null when its newest non-cancelled run finished green. */
function headRed(runs: CiRun[] | null, sha: string): string | null {
  if (runs === null)
    return `the head's CI runs cannot be read (gh failed): refusing, a merge needs green CI on ${sha.slice(0, 7)}`
  const last = newest(runs)
  if (!last)
    return `CI has not run on ${sha.slice(0, 7)}: push the branch (the head you tested), wait for CI, then run factory land again`
  if (last.status !== 'completed')
    return `CI on ${sha.slice(0, 7)} is still running (${last.url}): wait, then run factory land again`
  if (last.conclusion !== 'success')
    return `CI on ${sha.slice(0, 7)} finished ${last.conclusion} (${last.url}): fix it and push, a merge needs green CI on the exact head`
  return null
}

/**
 * Why the rebased head may not merge on the CI of `proven`, the head it was before the rebase; empty when it may. Every
 * read that fails is a reason.
 */
function notDisjoint(ports: GuardPorts, proven: string, head: string): string[] {
  const origin = `origin/${BASE}`
  const base = ports.git(['rev-parse', '--verify', '-q', `${origin}^{commit}`])
  const from = ports.git(['merge-base', proven, origin])
  if (base === null || from === null) return [`${proven.slice(0, 7)} and ${origin} share no readable base`]
  const changed = (a: string, b: string): string[] | null =>
    ports
      .git(['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', a, b])
      ?.split('\n')
      .filter(Boolean) ?? null
  const brought = changed(from, base)
  const before = changed(from, proven)
  const after = changed(base, head)
  if (brought === null || before === null || after === null) return ['the changed files cannot be read']
  const own = new Set([...before, ...after])
  const both = brought.filter((file) => own.has(file))
  if (both.length > 0) return [`the rebase brought in files the change touches: ${both.slice(0, 5).join(', ')}`]
  const shared = [...brought, ...own].filter((file) => SHARED_FILES.test(file))
  if (shared.length > 0) return [`a shared file changed: ${[...new Set(shared)].slice(0, 5).join(', ')}`]
  // disjoint files rebase to identical contents: any difference is a change the proven head's CI never saw
  if (own.size === 0 || ports.git(['--literal-pathspecs', 'diff', '--quiet', proven, head, '--', ...own]) === null)
    return [`the change is not the one ${proven.slice(0, 7)} held`]
  const refusals: string[] = []
  const green = headRed(ports.headRuns(proven), proven)
  if (green) refusals.push(green)
  const run = newest(ports.headRuns(base) ?? [])
  if (!run || (run.status === 'completed' && run.conclusion !== 'success'))
    refusals.push(
      `${BASE}'s CI run of ${base.slice(0, 7)} is neither green nor running (${run ? `${run.conclusion} ${run.url}` : 'none read'})`,
    )
  return refusals
}

/** The migrations the branch adds (names, sorted) and the ones among them that cannot merge, each with its reason. */
function migrationRefusals(ports: GuardPorts, origin: string, next: string): { name: string; reason: string }[] {
  const added = names(
    ports.git(['diff', '--name-only', '--diff-filter=A', `${origin}...HEAD`, '--', `${MIGRATIONS_PATH}/`]),
  ).sort()
  const masterNames = names(ports.git(['ls-tree', '--name-only', origin, `${MIGRATIONS_PATH}/`]))
  const onMaster = new Set(masterNames.map((n) => number(n)))
  const newest = masterNames.sort().at(-1)
  const seen = new Set<string>()
  const found: { name: string; reason: string }[] = []
  for (const name of added) {
    const n = number(name) as string
    if (onMaster.has(n) && !SHARED_NUMBERS.has(n))
      found.push({
        name,
        reason: `migration ${name} takes ${n}, which master already uses: rename it to ${next}_<words>.sql`,
      })
    else if (seen.has(n) && !SHARED_NUMBERS.has(n))
      found.push({ name, reason: `migration ${name} repeats the number ${n} of another migration on this branch` })
    // merged, it would stop every deploy: a database that applied `newest` refuses a pending file sorting before it
    else if (newest !== undefined && number(newest) !== n && name < newest)
      found.push({
        name,
        reason: `migration ${name} sorts before ${newest} on master: rename it to ${next}_<words>.sql`,
      })
    seen.add(n)
  }
  return found
}

/**
 * The renames that make the branch's migration numbers free: from the first migration that cannot merge, every added one
 * takes the next number past master's highest, in order (a later migration may rely on an earlier one, so the order stays).
 * Empty when nothing is refused, or when the branch does not contain `origin` (a rebase comes first).
 */
export function renumberPlan(ports: GuardPorts): { from: string; to: string }[] {
  const origin = `origin/${BASE}`
  if (ports.git(['rev-parse', '--verify', '-q', origin]) === null) return []
  if (ports.git(['merge-base', '--is-ancestor', origin, 'HEAD']) === null) return []
  const first = migrationRefusals(ports, origin, nextFree(ports))[0]
  if (!first) return []
  const added = names(
    ports.git(['diff', '--name-only', '--diff-filter=A', `${origin}...HEAD`, '--', `${MIGRATIONS_PATH}/`]),
  ).sort()
  const highest = names(ports.git(['ls-tree', '--name-only', origin, `${MIGRATIONS_PATH}/`])).reduce(
    (max, name) => Math.max(max, Number(number(name))),
    0,
  )
  return added.slice(added.indexOf(first.name)).map((name, i) => ({
    from: `${MIGRATIONS_PATH}/${name}`,
    to: `${MIGRATIONS_PATH}/${String(highest + 1 + i).padStart(4, '0')}${name.slice(4)}`,
  }))
}

/** Why master is red by any workflow that judges it (`baseRunWorkflows`, read from `origin`'s files); null when none is. */
function baseRed(ports: GuardPorts, origin: string): string | null {
  const live = workflowsAtSync(origin, (args) => ports.git(args))
  if ('unreadable' in live)
    return `${BASE}'s workflow files cannot be read (${live.unreadable || 'the list'}): refusing`
  // a repo whose committed project.yaml declares a batch is judged by its batch workflow
  const batch = batchWorkflowOf(ports.git(['show', `${origin}:project.yaml`]) ?? '')
  for (const workflow of baseRunWorkflows(live.texts, WORKFLOW, BASE, batch)) {
    const isBatch = batch !== undefined && workflow === batch
    const listed = ports.ciRuns(workflow ?? WORKFLOW, isBatch)
    const red = masterRed(
      isBatch
        ? (listed?.filter((run) => isBatchRun(batch, { event: run.event, title: run.displayTitle })) ?? null)
        : listed,
      (id) => ports.jobs(id),
      (run) => ports.flaky?.(run) ?? false,
      isBatch ? (ports.now?.() ?? Date.now()) : undefined,
    )
    if (red) return red
  }
  return null
}

export function evaluate(
  ports: GuardPorts,
  options: { allowRed?: boolean; proven?: string; provenTree?: string | undefined } = {},
): Verdict {
  const refusals: string[] = []
  const next = nextFree(ports)

  const origin = `origin/${BASE}`
  if (ports.git(['rev-parse', '--verify', '-q', origin]) === null) {
    refusals.push(`${origin} is unknown: git fetch origin ${BASE}`)
    return { refusals, nextMigration: next }
  }
  if (ports.git(['merge-base', '--is-ancestor', origin, 'HEAD']) === null) {
    refusals.push(
      `${BASE} moved: this branch does not contain ${origin}. git fetch origin ${BASE} && git rebase ${origin}, then make check again`,
    )
  } else {
    refusals.push(...migrationRefusals(ports, origin, next).map((refusal) => refusal.reason))
  }

  const sha = ports.git(['rev-parse', 'HEAD'])
  if (sha === null) refusals.push('HEAD is unknown: not a git checkout')
  else if (options.proven !== undefined) refusals.push(...notDisjoint(ports, options.proven, sha))
  // `factory land` proved this very tree, on the step hosts (NL88) or on top of the land ahead (NL83): its own CI may
  // still queue, every other rule holds
  else if (options.provenTree === undefined || ports.git(['rev-parse', 'HEAD^{tree}']) !== options.provenTree) {
    const head = headRed(ports.headRuns(sha), sha)
    if (head) refusals.push(head)
  }

  if (!options.allowRed) {
    const red = baseRed(ports, origin)
    if (red) refusals.push(red)
  }
  return { refusals, nextMigration: next }
}

/** gh's words for a thing this repo does not hold: a check that links another repo's run names no run of this head. */
const NOT_HELD = /HTTP 404|HTTP 410|Not Found/i

/** One `gh <args>`: its stdout, or null with whether the failure was only "this repo has no such thing". */
function ghRead(args: string[]): { out: string | null; missing: boolean } {
  const ran = spawnSync('gh', args, { encoding: 'utf8' })
  if (ran.status === 0) return { out: ran.stdout, missing: false }
  return { out: null, missing: NOT_HELD.test(`${ran.stderr ?? ''}${ran.stdout ?? ''}`) }
}

/** The JSON one gh read printed, or null when it failed or printed none. */
function jsonOf(read: { out: string | null }): unknown {
  if (read.out === null) return null
  try {
    return JSON.parse(read.out) as unknown
  } catch {
    return null
  }
}

function ghRuns(filter: string[], read: typeof ghRead = ghRead, workflow = WORKFLOW, batch = false): CiRun[] | null {
  const full = batch || workflow === FULL_CI_WORKFLOW
  const limit = String(full ? FULL_RUNS_LISTED : 10)
  const fields = full ? 'status,conclusion,url,event,headSha,displayTitle,updatedAt' : 'status,conclusion,url'
  const narrowed = batch ? batchListArgs(workflow) : []
  return jsonOf(
    read(['run', 'list', ...filter, ...narrowed, '--workflow', workflow, '--limit', limit, '--json', fields]),
  ) as CiRun[] | null
}

function serverSaysFlaky(run: CiRun): boolean {
  const args = verdictArgs(run)
  if (!args) return false
  const ran = spawnSync('factory', args, { encoding: 'utf8' })
  const flaky = ran.status === 0 ? isFlaky(ran.stdout) : undefined
  if (flaky === undefined) console.error(`merge-guard: the verdict on ${run.url} cannot be read: it counts as red`)
  return flaky === true
}

/**
 * The CI workflow's runs for exactly this commit, newest first: `gh run list --commit`, and — when that answers empty — the
 * runs the head's own checks link to, read by id. A GitHub Actions outage empties the list for a head whose run exists
 * (`actions/runs?head_sha=<sha>` answered nothing while `actions/runs/<id>` read the finished success).
 */
export function headRunsOf(sha: string, read: typeof ghRead = ghRead): CiRun[] | null {
  const listed = ghRuns(['--commit', sha], read)
  if (listed !== null && listed.length > 0) return listed
  // an empty or unreadable list is no proof on its own: the head's own checks name the runs they belong to (the largest page,
  // so a head with many checks still names its CI run)
  const checks = jsonOf(read(['api', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`])) as {
    check_runs?: { details_url?: string }[]
  } | null
  if (checks === null) return null
  const ids = runIdsIn((checks.check_runs ?? []).map((run) => run.details_url))
  if (ids.length === 0) return listed
  const runs: RunById[] = []
  for (const id of ids) {
    const byId = read(['api', `repos/{owner}/{repo}/actions/runs/${id}`])
    if (byId.out === null) {
      if (byId.missing) continue
      return null
    }
    const run = jsonOf(byId) as RunById | null
    if (run === null) return null
    runs.push(run)
  }
  return ciRunsReadById(runs, sha, WORKFLOW).map((run) => ({
    status: run.status ?? '',
    conclusion: run.conclusion ?? '',
    url: run.url ?? '',
  }))
}

function realPorts(): GuardPorts {
  const ports: GuardPorts = {
    git(args) {
      const out = spawnSync('git', args, { encoding: 'utf8' })
      return out.status === 0 ? out.stdout.trim() : null
    },
    ciRuns: (workflow, batch) => ghRuns(['--branch', BASE], ghRead, workflow, batch),
    flaky: serverSaysFlaky,
    headRuns: (sha) => headRunsOf(sha),
    jobs: (runId) =>
      (jsonOf(ghRead(['run', 'view', runId, '--json', 'jobs'])) as { jobs?: RunJob[] } | null)?.jobs ?? null,
  }
  return ports
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flags = ['--next-migration', '--renumber', '--allow-red', '--no-fetch', '--disjoint']
  const unknown = args.filter((a) => !flags.includes(a))
  if (unknown.length > 0) {
    console.error(`merge-guard: unknown argument ${unknown[0]}`)
    process.exit(2)
  }
  if (!CI_WORKFLOW.test(WORKFLOW)) {
    console.error(`merge-guard: MERGE_GUARD_WORKFLOW is not a workflow file name: ${WORKFLOW}`)
    process.exit(2)
  }
  const ports = realPorts()
  if (!args.includes('--no-fetch')) ports.git(['fetch', '--quiet', 'origin', BASE])
  if (args.includes('--next-migration')) {
    console.log(nextFree(ports))
    process.exit(0)
  }
  if (args.includes('--renumber')) {
    for (const { from, to } of renumberPlan(ports)) console.log(`${from} ${to}`)
    process.exit(0)
  }
  const disjoint = args.includes('--disjoint')
  const proven = process.env.MERGE_PROVEN_HEAD ?? ''
  if (disjoint && !/^[0-9a-f]{40}$/.test(proven)) {
    console.error('merge-guard: --disjoint needs MERGE_PROVEN_HEAD, the full sha of the head that was green')
    process.exit(2)
  }
  const verdict = evaluate(
    ports,
    disjoint ? { proven } : { allowRed: args.includes('--allow-red'), provenTree: process.env.MERGE_GUARD_PROVEN_TREE },
  )
  if (verdict.refusals.length > 0) {
    for (const reason of verdict.refusals) console.error(`merge-guard: refused: ${reason}`)
    process.exit(1)
  }
  if (disjoint) {
    console.log(
      `merge-guard: clear without the head's own CI: the rebase since ${proven.slice(0, 7)} brought in only disjoint files`,
    )
    process.exit(0)
  }
  console.log(
    `merge-guard: clear (rebased on origin/${BASE}, migrations distinct, ${process.env.MERGE_GUARD_PROVEN_TREE ? 'the tree is proven' : "the head's CI is green"}); next free migration number ${verdict.nextMigration}`,
  )
}
