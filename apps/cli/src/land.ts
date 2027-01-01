import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { constants } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  type Regenerated,
  chainRenames,
  hasRegenerateRule,
  keepAccepted,
  readRegenerated,
  recordDriver,
  recordsInConflict,
  regenerate,
  writeRegenerated,
} from './land-regenerate.ts'
import { ciRedLines } from './land-ci-reds.ts'
import { repoNameOfMain } from './checkout.ts'
import { BLOCKS_DRIVER } from './merge-blocks.ts'
import { isRowMove, moveLandedRow } from './land-row.ts'
import { type GateStep, gateOf, OffMiniProof, type ProofHost } from './land-steps.ts'
import {
  ACCEPTED_DRIFT_SUFFIX,
  BRANCH_NAME,
  type BranchRun,
  CI_WORKFLOW,
  DEFAULT_CI_WORKFLOW,
  GREEN_READS,
  GENERATED_DRIVER,
  LANDED_HEADS_DIR,
  MERGE_METHODS,
  RELEASE_CONFIGS,
  isPlaceholderSubject,
  releaseSubject,
  REVIEWED_TIP_DIR,
  REGENERATE_SUBJECT,
  conflictOnly,
  differsByGeneratedOnly,
  METHOD_FIELDS,
  methodField,
  SHOWN_READS,
  mergedAtHead,
  readsAfterFailedMerge,
  type MergeMethod,
  type RunById,
  type RunJob,
  allowedMethod,
  attemptOfBranch,
  ciWorkflowAmong,
  ciRunsReadById,
  isPlanFolderOnly,
  isPlanOnly,
  isFixEntry,
  issueOfBranch,
  CI_WAITS_SUFFIX,
  MERGE_QUEUE_SUFFIX,
  planFilesOf,
  proseFilesOf,
  reviewDecisionOf,
  makefileIn,
  nextGreens,
  probeGuard,
  readChecks,
  redRunOnBase,
  baseRunWorkflows,
  redRunWords,
  batchListArgs,
  batchWorkflowOf,
  FULL_CI_WORKFLOW,
  isBatchRun,
  FULL_RUNS_LISTED,
  RED_BATCH_GRACE_MS,
  batchRedLater,
  neverRan,
  runIdIn,
  isFlaky,
  verdictArgs,
  type NamedRun,
  workflowsAt,
  runIdsIn,
  scanGuard,
  type AcceptedReview,
  HandOverAnswer,
  ReadIssueCard,
  ReadIssueDetail,
  whenWords,
} from '@software-factory/contract'
import {
  CheckCommand,
  checkSteps,
  DEPENDABOT_LOGIN,
  issuesMessage,
  type Merger,
  MERGERS,
  Members,
  type ProjectMember,
  projectMerger,
} from '@software-factory/contract/project'
import { memberDirectory } from '@software-factory/project-lint'
import { parse } from 'yaml'
import { formatCheckOf } from './format-check.ts'
import { type Held, type WindowFacts, withLock } from './deploy-lock.ts'
import { lockDirOf } from './lock-dir.ts'
import { FactoryError, usage } from './exit.ts'
import { type Batch, type Line, type Red, type SetBatch, type StandingHead, treeVerdicts } from './merge-heads.ts'
import type { Io } from './operation.ts'
import { enterLine, fixInLine, leaveLine, waitersAhead } from './pid-lock.ts'
import { exitCodeOf, signalGroup } from './slot.ts'

const USAGE =
  'usage: land [--pr <n>] [--base <branch>] [--method squash|rebase|merge] [--allow-red] [--no-ci] [--partial <line>] [--project <name>] [--log <file>]'
type Method = MergeMethod
/** How often the CI wait first looks again (`FACTORY_LAND_POLL_MS`); the gap then grows to `POLL_CAP` times it. */
const DEFAULT_POLL_MS = 15_000
/** The first pause between the three fetches of the default branch (`FACTORY_LAND_FETCH_PAUSE_MS`); the second is 2.5 times it (2 s, then 5 s). */
const DEFAULT_FETCH_PAUSE_MS = 2_000
/** One read of who else has a failed test: the refusal it follows is never held up longer. */
const CI_REDS_TIMEOUT_MS = 3_000
/** The longest CI poll gap, in poll intervals: every land shares the host's one GitHub token, so a long wait must cost few reads. */
const POLL_CAP = 4
/** A read gh refused for the token's budget (primary or secondary limit): the next look waits the longest gap. */
const RATE_LIMITED = /rate limit|abuse detection|secondary rate/i
/**
 * The lockfiles of the JS package managers, and the locked install that each one's check needs. The step host's bun install
 * (remote-step.ts) is a separate path with its own flags.
 */
const LOCKED_INSTALLS: [lockfile: string, argv: string[]][] = [
  ['bun.lock', ['bun', 'install', '--frozen-lockfile']],
  ['bun.lockb', ['bun', 'install', '--frozen-lockfile']],
  ['package-lock.json', ['npm', 'ci']],
  ['pnpm-lock.yaml', ['pnpm', 'install', '--frozen-lockfile']],
  ['yarn.lock', ['yarn', 'install', '--frozen-lockfile']],
]
const LOCKFILES = LOCKED_INSTALLS.map(([lockfile]) => lockfile)
/** The file in the git dir where a rebase that moved a lockfile leaves the install it owes the check, until one succeeds. */
const INSTALL_OWED = 'factory-install-owed'
/** The file in the git dir where a push repo's rebase leaves the check it owes the moved head, until it passes or is pushed. */
const CHECK_OWED = 'factory-check-owed'
/** The env name `land` sets on the checks it runs itself: `window` while it holds the merge window, `line` while it proves its head in line. */
const LANDING = 'FACTORY_LANDING'
type Landing = 'window' | 'line'
/** Set beside `line` on the run of a batch's top: who it is in the merge line, so `slot run` can tell when a window waits on it. */
const LANDING_TOP = 'FACTORY_LANDING_TOP'
/** The file in the git dir that names the branch (and the head) a land took the work tree off, to stand on the land ahead. */
const STANDING = 'factory-standing'
/** The file in the git dir that says which head origin's branch had before heads on top of the land ahead were pushed over it. */
const PUSHED_OVER = 'factory-pushed-over'
/** How many lands one run may prove together (NL89), the holder of the window among them. */
const MAX_BATCH = 4
/** How often a rejected push of plan files is made again. */
const PLAN_PUSH_RETRIES = 3
/** How often the holder of the window looks at its batch (`FACTORY_DEPLOY_LOCK_POLL_MS`, the line's own pace). */
const DEFAULT_BATCH_POLL_MS = 2_000
/** The longest the holder of the window waits for the lands behind it to stack before it runs alone (`FACTORY_LAND_GATHER_MS`). */
const DEFAULT_GATHER_MS = 90_000

/** A head with no check this long after its push has no CI coming, and neither has a CI workflow run still missing this long after every check passed (`FACTORY_LAND_NO_RUN_MS`). */
const DEFAULT_NO_RUN_MS = 3 * 60_000
/** How often the wait for the merge window looks for a moved default branch (`FACTORY_LAND_REBASE_POLL_MS`). */
const DEFAULT_REBASE_POLL_MS = 60_000
/** The longest the runs of a head this land pushed and merged without CI are looked for, once the window is released (`FACTORY_LAND_LATE_RUN_MS`). */
const DEFAULT_LATE_RUN_MS = 30_000
/** How often that look repeats (`FACTORY_LAND_LATE_RUN_GAP_MS`). */
const DEFAULT_LATE_RUN_GAP_MS = 3_000
/** The longest CI wait, the merge guard's own bound (`FACTORY_LAND_CI_MINUTES`); time in the runner's queue is not in it. */
const DEFAULT_CI_MINUTES = 45
/** How long a job of a head's CI may wait for a runner before `checks.offMini` starts on the step hosts (`FACTORY_LAND_PROVE_AFTER_MS`). */
const DEFAULT_PROVE_AFTER_MS = 3 * 60_000
/** The longest a head's CI may only queue for a runner, all polls added up (`FACTORY_LAND_QUEUE_MINUTES`). */
const DEFAULT_QUEUE_MINUTES = 240

interface Options {
  pr?: string
  base?: string
  method?: Method
  allowRed: boolean
  noCi: boolean
  /** an acceptance line of the Issue's row that this land leaves for a later one: the row stays open */
  partial?: string
  project?: string
  log?: string
}

/** The merge driver every replay of this verb names: an append-only plan file resolves itself. */
const PLAN_DRIVER = ['-c', 'merge.plan.driver=factory plan merge %O %A %B']
const KEEP_MERGES = '--rebase-merges'

/** The words as a lead pastes them into a shell. */
const shellWords = (words: readonly string[]): string =>
  words.map((word) => (/^[\w./=-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)).join(' ')

type LandIo = Io & { logOutput?: boolean }

/** The default branch moved past the head while the window held it: `land` rebases onto it once more, then refuses. */
class MovedUnderWindow extends Error {}

/** A step that will not go on: which step, why, and the command to run next. */
class Refused extends Error {
  constructor(
    readonly step: string,
    readonly why: string,
    readonly next: string,
    /** set where CI itself failed: what the other lands of the line are told about the tree */
    readonly red?: Red,
  ) {
    super(why)
  }

  /** CI gave no answer, neither red nor green: the window report says `ci-wait`, so that `ci` there always means a red */
  waited = false
}

const onlyWaited = (refused: Refused): Refused => Object.assign(refused, { waited: true })

interface Ran {
  code: number
  out: string
  err: string
}

/**
 * This land's change on top of the head the land ahead stands on. The branch itself never holds the other change: the work
 * tree is on a detached HEAD while this stands. Only the top of a batch runs it (NL89).
 */
interface Standing {
  /** the entry of the land ahead, and the head it had published */
  on: string
  base: StandingHead
  head: string
  tree: string
  /** a push repo owed its check before this rebase too */
  owed: boolean
  run?: Run
  /** the run was started for the batch ahead of its turn: it ends once no batch asks for it */
  early?: boolean
}

/** What proved a standing head: its own CI or check, or the step hosts beside its queued CI. */
type ProofSource = 'run' | 'step-hosts'

/** The run that proves a standing head; `green` is undefined while it goes on. */
interface Run {
  green: boolean | undefined
  proof?: ProofSource
  done: Promise<void>
  cancel(): void
}

/** What the verb knows about the repo before it takes the window. */
interface Repo {
  root: string
  project: string
  mode: 'pr' | 'push'
  /** who merges: `factory` (the verb merges, as an admin where the forge wants a review) or `person` (a person's approval merges) */
  merger: Merger
  /** the file states `merge` itself (see Project) */
  mergeStated: boolean
  /** the range holds plan files and Markdown docs only (`isPlanOnly`): the repo takes a pull request, this land pushes (`mode` is `push`) */
  planOnly?: boolean
  /** `planOnly` in a repo that ships by push: a range of the plan folder's files alone, landed with no check of the repo */
  planOnlyPush?: boolean
  /** a `planOnly` range of the plan folder's files alone: its rebase has nothing to renumber or regenerate */
  planFiles?: boolean
  /** the project file whose `ship:` chose the mode; absent when none states one */
  shipFile?: string
  /** the file is the default branch's (origin/<base>), never the lead's own branch: a branch cannot change it */
  shipOnBase?: boolean
  /** the file's `ship:` is `via: push`: where the head holds no workflow file, no CI run is owed (`ciOwed`) */
  shipsByPush?: boolean
  /** the branch the change lands on: `--base`, else the pull request's base, else origin's default branch */
  base: string
  /** origin's default branch, when it is known: a base that differs is shipped with `factory issue ship --base` */
  defaultBase?: string
  branch: string
  /** the Issue the branch names */
  issue?: string
  /** the review thread of this ship range */
  thread: string
  /** the file of the heads this Issue has landed, when the branch names an Issue */
  lands?: string
  /** the file of the reviewed tip a hand-resolved conflict was accepted against, when the branch names an Issue */
  tip?: string
  /** the CI workflow file whose run on the head is the CI: `project.yaml` `ciWorkflow`, else `ci.yml`; where that names no file and the checkout holds one other workflow, that one */
  ciWorkflow: string
  /** the repo's full gate, run where no CI proves the head: `project.yaml` `checks.full`, else `make check` */
  fullCheck: string
  /** the default branch's `checks.fast` where it states `checks.ci: true`: CI runs the full gate, so a push repo's moved head takes this tier */
  fastCheck?: string
  /** the default branch's `checks.offMini`: the full gate as steps a step host runs */
  offMini?: GateStep[]
  /** the default branch states a `batch`: every test runs there after a merge, so a clean rebase needs no second CI run */
  batch?: boolean
  /** the default branch names `checks.offMini`, so its merge guard takes `MERGE_GUARD_PROVEN_TREE`; true of a stale copy too */
  guardTakesTree?: boolean
}

/** The migration renames a land made: the head before, the head after and the `[from, to]` paths. */
interface Renamed {
  pre: string
  head: string
  map: [string, string][]
}

/** One `make merge-renumber` line: a migration path and the path it takes. */
const RENAME_LINE = /^([\w./-]+\.sql) ([\w./-]+\.sql)$/

/** make's words for a repo with no `merge-renumber` rule (or no Makefile): the repo has nothing to renumber. */
const NO_RENUMBER_RULE = /No rule to make target|No targets specified and no makefile found/i

interface PullRequest {
  number: number
  title: string
  body?: string
  state: string
  url: string
  headRefOid: string
  baseRefName?: string
  mergeCommit?: { oid: string } | null
  mergedAt?: string | null
}

interface Check {
  name: string
  bucket: string
  link?: string
  /** gh's word for where the check stands: `QUEUED`, `IN_PROGRESS`, or its conclusion */
  state?: string
}

interface CoveredCommit {
  sha: string
  subject?: string
  required?: string
  reason?: string
  /** a stale commit's newest review jobs that read its files */
  related?: string[]
}

const number = (value: string | undefined, fallback: number): number => {
  const n = Number(value)
  return value !== undefined && value !== '' && Number.isFinite(n) && n >= 0 ? n : fallback
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** One run of a head, as `gh run list --json databaseId,status,createdAt` lists it. */
interface HeadRun {
  databaseId: number
  status: string
  createdAt?: string
}

/** Whether a run was created before the merge was asked for: a run the merge itself starts is created after it. */
function createdBefore(run: HeadRun, asked: Date): boolean {
  const at = Date.parse(run.createdAt ?? '')
  return Number.isFinite(at) && at < asked.getTime()
}

const short = (sha: string) => sha.slice(0, 7)
const lastLines = (text: string, n = 8) => text.trim().split('\n').slice(-n).join('\n')

/** Terminal escape sequences, read as text: a CSI (colours, cursor moves), an OSC (a title, a link, ended by BEL or ST), and any ESC left over. */
const ESC = String.fromCharCode(27)
const ESCAPE_SEQUENCE = new RegExp(
  `${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)|${ESC}`,
  'g',
)

/** The end of a job's log: the lines up to its last error mark, else its last ones, without the timestamps and escape sequences. */
function logTail(log: string): string {
  const lines = log
    .replace(ESCAPE_SEQUENCE, '')
    .trimEnd()
    .split('\n')
    .map((line) => line.replace(/^.*?\d{4}-\d\d-\d\dT[\d:.]+Z /, ''))
  const error = lines.findLastIndex((line) => line.startsWith('##[error]'))
  return lines
    .slice(0, error < 0 ? lines.length : error + 1)
    .slice(-15)
    .join('\n')
}

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- callers name the parsed shape per call site: json<Shape>(text)
function json<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

/** The stderr line for a `factory` answer that parses as JSON but not as the contract's shape: the fallback stays, and the drift is named. */
const shapeRefused = (command: string) =>
  `land: ${command} answered a shape this CLI does not read (the server and the CLI may be from different releases)\n`

/** Runs commands in one directory; the child is passed to the lock's signal handling while it runs. */
/** gh's words for a failure that passes by itself: the network, or a 5xx of GitHub. */
const PASSING = /dial tcp|i\/o timeout|operation timed out|TLS handshake|HTTP 5\d\d|something went wrong/i
const passing = (said: string) => PASSING.test(said)
/** The next step of a refusal, which after a passing failure is to run the land again. */
const nextAfter = (said: string, next: string) => (passing(said) ? 'factory land again' : next)

class Shell {
  held: Held | undefined
  constructor(
    readonly cwd: string,
    readonly io: LandIo,
  ) {}

  /** `timeoutMs`: the command and its group are killed then, and the answer says `timedOut`. */
  async run(
    cmd: string[],
    options: { env?: Record<string, string>; inherit?: boolean; timeoutMs?: number } = {},
  ): Promise<Ran & { timedOut?: boolean }> {
    let child: ReturnType<typeof Bun.spawn>
    const tee = options.inherit && this.io.logOutput
    try {
      child = Bun.spawn(cmd, {
        cwd: this.cwd,
        // only check() sets LANDING: a value the land itself inherited stays out of every other step
        env: {
          ...Object.fromEntries(Object.entries(this.io.env).filter(([key]) => key !== LANDING && key !== LANDING_TOP)),
          ...options.env,
        },
        stdin: 'ignore',
        // a command whose output is shown (make) writes it to stderr: stdout carries the landed commits alone
        stdout: options.inherit && !tee ? 2 : 'pipe',
        stderr: options.inherit && !tee ? 'inherit' : 'pipe',
        detached: true,
      })
    } catch (error) {
      return {
        code: 127,
        out: '',
        err: `cannot run ${cmd[0]}: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
    this.held?.track(child)
    const read = async (stream: typeof child.stdout): Promise<string> => {
      if (!(stream instanceof ReadableStream)) return ''
      if (!tee) return new Response(stream).text()
      for await (const text of stream.pipeThrough(new TextDecoderStream())) this.io.err(text)
      return ''
    }
    let timedOut = false
    const bound =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true
            signalGroup(child, 'SIGKILL')
          }, options.timeoutMs)
    const [out, err] = await Promise.all([read(child.stdout), read(child.stderr), child.exited])
    clearTimeout(bound)
    this.held?.track(undefined)
    return { code: exitCodeOf(child), out, err, timedOut }
  }

  /**
   * A read-only `gh` call: tried twice more, with the pauses of the fetch, while GitHub or the network answers with a
   * passing failure. A loop that polls again itself takes `run`.
   */
  async gh(cmd: string[]): Promise<Ran> {
    return this.retried(
      () => this.run(cmd),
      (ran) => passing(ran.err || ran.out),
    )
  }

  /** Runs a command, and twice more after the pauses of the fetch while `again` says its failure passes by itself. */
  async retried(run: () => Promise<Ran>, again: (failed: Ran) => boolean = () => true): Promise<Ran> {
    const pause = number(this.io.env.FACTORY_LAND_FETCH_PAUSE_MS, DEFAULT_FETCH_PAUSE_MS)
    let ran = await run()
    for (const wait of [pause, pause * 2.5]) {
      if (ran.code === 0 || !again(ran)) break
      await sleep(wait)
      ran = await run()
    }
    return ran
  }

  /** The trimmed stdout, or null on a non-zero exit. */
  async read(cmd: string[]): Promise<string | null> {
    const ran = await this.run(cmd)
    return ran.code === 0 ? ran.out.trim() : null
  }
}

export function parseOptions(words: readonly string[]): Options {
  const options: Options = { allowRed: false, noCi: false }
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string
    const [flag, inline] = word.includes('=')
      ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]
      : [word]
    const value = () => {
      const next = inline ?? words[++i]
      if (next === undefined) throw usage(`land: ${flag} needs a value`, USAGE)
      return next
    }
    if (flag === '--allow-red') options.allowRed = true
    else if (flag === '--no-ci') options.noCi = true
    else if (flag === '--pr') {
      const pr = value()
      if (!/^[1-9]\d*$/.test(pr)) throw usage(`land: --pr needs a pull request number, not ${pr}`, USAGE)
      options.pr = pr
    } else if (flag === '--base') {
      const base = value()
      if (!BRANCH_NAME.test(base) || base.includes('..'))
        throw usage(`land: --base needs a branch name, not ${base}`, USAGE)
      options.base = base
    } else if (flag === '--method') {
      const method = value()
      if (!(MERGE_METHODS as readonly string[]).includes(method))
        throw usage(`land: --method is one of ${MERGE_METHODS.join(', ')}`, USAGE)
      options.method = method as Method
    } else if (flag === '--partial') {
      options.partial = value().trim()
      if (!options.partial || options.partial.startsWith('--'))
        throw usage('land: --partial needs the acceptance line that is not met yet', USAGE)
    } else if (flag === '--project') options.project = value()
    else if (flag === '--log') {
      options.log = value()
      if (!options.log) throw usage('land: --log needs a file', USAGE)
    } else throw usage(`land: unknown argument ${word}`, USAGE)
  }
  return options
}

/** The main checkout of the worktree's repo: the parent of its common git dir, so a worktree and its main checkout name one repo. */
async function mainCheckoutOf(sh: Shell): Promise<string | null> {
  const common = await sh.read(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  return common === null ? null : dirname(common)
}

/** The repo's name, as every other verb reads it (`checkout.ts`), so a lead's clone is named by its hub origin. */
async function repoNameOf(sh: Shell): Promise<string> {
  const main = await mainCheckoutOf(sh)
  const name = main === null ? null : repoNameOfMain(main)
  if (name === null)
    throw new Refused(
      'setup',
      `git cannot read the checkout at ${main ?? sh.cwd}, so the repo has no name`,
      'repair it (git config --list), then factory land again',
    )
  return name
}

/** The host-local project file of a repo, read where the server reads it: `FACTORY_PROJECTS_DIR` (absolute, as the server requires), else `$HOME/.config/software-factory/projects`. */
function hostLocalPath(repo: string): string | null {
  const set = process.env.FACTORY_PROJECTS_DIR
  if (set !== undefined && !set.startsWith('/'))
    throw new Refused(
      'setup',
      `FACTORY_PROJECTS_DIR must be an absolute path, got: ${set}`,
      'set FACTORY_PROJECTS_DIR to an absolute path, then factory land again',
    )
  const home = process.env.HOME
  const dir = set ?? (home?.startsWith('/') ? `${home}/.config/software-factory/projects` : null)
  return dir ? join(dir, `${repo}.yaml`) : null
}

/** The `ciWorkflow` a project file names (default `ci.yml`); a value the schema refuses is refused here too, so land and the guard never judge different runs. */
function ciWorkflowOf(value: unknown, path: string): string {
  if (value === undefined) return DEFAULT_CI_WORKFLOW
  if (typeof value === 'string' && CI_WORKFLOW.test(value)) return value
  throw new Refused(
    'setup',
    `ciWorkflow in ${path} is not a workflow file name (${String(value)})`,
    'name the file in .github/workflows (ci.yml), then factory land again',
  )
}

/** The CI workflow a project file names, read against the checkout's workflow files as the hygiene guard reads it (`ciWorkflowAmong`). */
function ciWorkflowIn(root: string, named: string): string {
  const dir = join(root, '.github', 'workflows')
  return ciWorkflowAmong(existsSync(dir) ? readdirSync(dir) : [], named)
}

/** A check tier a project file names, refused where the schema would refuse it. */
function checkOf(value: unknown, key: 'fast' | 'full', path: string): string {
  const parsed = CheckCommand.safeParse(value)
  if (parsed.success) return parsed.data
  throw new Refused(
    'setup',
    `checks.${key} in ${path} is not a check command (${String(value)})`,
    `factory project check ${path}, fix what it names, then factory land again`,
  )
}

const DEFAULT_FULL_CHECK = 'make check'

/** What a project file's `ship:` says; absent with no `ship:`, so the default branch's own rules decide. */
type Ship = { mode: 'pr' | 'push'; file: string }

interface Project {
  name?: string
  ciWorkflow: string
  fullCheck: string
}

/**
 * The `merge` and `ship:` that the default branch's committed project.yaml names. A committed file is read from the base,
 * never from the lead's own branch: a branch that wrote `merge: factory` into it would grant itself the admin merge, and one
 * that wrote `ship: [{ via: push }]` would push straight to the default branch.
 */
async function projectOnBase(
  sh: Shell,
  base: string,
): Promise<{
  file: boolean
  merge?: Merger
  ship?: Ship
  fastCheck?: string
  offMini?: GateStep[]
  batch?: boolean
  stale: boolean
  staleWhy?: string
}> {
  // one failed fetch of a busy checkout is transient: three tries, a pause between each, before the read counts as stale
  const fetched = await sh.retried(() => sh.run(['git', 'fetch', '--quiet', 'origin', base]))
  // a base that cannot be read must not read as a file that grants nothing (the default would be the looser one); the
  // last fetched copy of it stands in for a fetch that failed, and a copy that may be old never grants the admin merge
  const stale = fetched.code !== 0
  const staleWhy = lastLines(fetched.err || fetched.out) || `exit ${fetched.code}`
  if (stale && (await sh.run(['git', 'rev-parse', '--verify', '--quiet', `origin/${base}`])).code !== 0)
    throw new Refused('setup', `origin/${base} cannot be fetched to read who merges: ${staleWhy}`, 'factory land again')
  const ref = `origin/${base}:project.yaml`
  if ((await sh.run(['git', 'cat-file', '-e', ref])).code !== 0)
    return { file: false, stale, ...(stale ? { staleWhy } : {}) }
  const text = await sh.read(['git', 'show', ref])
  if (text === null) throw new Refused('setup', `${ref} cannot be read`, 'factory land again')
  const doc = parse(text) as { merge?: unknown; ship?: unknown; checks?: Checks; batch?: unknown } | null
  const merge = mergeOf(doc?.merge, ref)
  const ship = shipOf(doc?.ship, ref)
  const fastCheck = fastCheckOf(doc?.checks, ref)
  const offMini = gateOf(doc)
  return {
    file: true,
    ...(offMini ? { offMini } : {}),
    ...(doc?.batch ? { batch: true } : {}),
    ...(merge ? { merge } : {}),
    ...(ship ? { ship } : {}),
    ...(fastCheck ? { fastCheck } : {}),
    stale,
    ...(stale ? { staleWhy } : {}),
  }
}

/** The `merge` of the repo's host-local project file, where there is one. */
function hostLocalMerge(repo: string): Merger | undefined {
  const path = hostLocalPath(repo)
  if (!path || !existsSync(path)) return undefined
  return mergeOf((parse(readFileSync(path, 'utf8')) as { merge?: unknown } | null)?.merge, path)
}

/** The `merge` a project file names; a value the schema refuses is refused here too. */
function mergeOf(value: unknown, path: string): Merger | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string' && (MERGERS as readonly string[]).includes(value)) return value as Merger
  throw new Refused(
    'setup',
    `merge in ${path} is not one of ${MERGERS.join(', ')} (${String(value)})`,
    'set merge: factory or merge: person, then factory land again',
  )
}

type Checks = { fast?: unknown; full?: unknown; ci?: unknown } | null

/** `checks.fast` of a file that states `checks.ci: true`; else none, and a rebased head takes the full gate. */
function fastCheckOf(checks: Checks | undefined, path: string): string | undefined {
  return checks?.ci === true && checks.fast !== undefined ? checkOf(checks.fast, 'fast', path) : undefined
}

/** The `fastCheckOf` of the repo's host-local project file, where there is one. */
function hostLocalFastCheck(repo: string): string | undefined {
  const path = hostLocalPath(repo)
  if (!path || !existsSync(path)) return undefined
  return fastCheckOf((parse(readFileSync(path, 'utf8')) as { checks?: Checks } | null)?.checks, path)
}

/** `ship:` with any `via: pr` lands through a pull request, only `via: push` pushes; a value that is no list states none. */
function shipOf(value: unknown, path: string): Ship | undefined {
  if (!Array.isArray(value)) return undefined
  const rules = value as { via?: unknown }[]
  return { mode: rules.some((rule) => rule?.via === 'pr') ? 'pr' : 'push', file: path }
}

/** The `ship` of the repo's host-local project file, where there is one. */
function hostLocalShip(repo: string): Ship | undefined {
  const path = hostLocalPath(repo)
  if (!path || !existsSync(path)) return undefined
  return shipOf((parse(readFileSync(path, 'utf8')) as { ship?: unknown } | null)?.ship, path)
}

/** The name, CI workflow and check tiers a checkout's project file states; a committed project.yaml wins, else the host-local one. */
function readProject(root: string, repo: string): Project {
  const committed = join(root, 'project.yaml')
  const path = existsSync(committed) ? committed : hostLocalPath(repo)
  if (!path || !existsSync(path))
    return { ciWorkflow: ciWorkflowIn(root, DEFAULT_CI_WORKFLOW), fullCheck: DEFAULT_FULL_CHECK }
  const doc = parse(readFileSync(path, 'utf8')) as {
    name?: unknown
    ciWorkflow?: unknown
    checks?: Checks
  } | null
  return {
    ...(typeof doc?.name === 'string' ? { name: doc.name } : {}),
    ciWorkflow: ciWorkflowIn(root, ciWorkflowOf(doc?.ciWorkflow, path)),
    fullCheck: doc?.checks?.full === undefined ? DEFAULT_FULL_CHECK : checkOf(doc.checks.full, 'full', path),
  }
}

/** The heads an Issue has landed, one per line. */
const landedHeads = (file: string | undefined): string[] =>
  file && existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []

/**
 * The review thread of the range about to land: agw caps the fix rounds of one thread, and a range that follows a
 * landed one is a new change, so it takes a thread of its own.
 */
function threadOf(issue: string | undefined, file: string | undefined): string {
  const landed = landedHeads(file).length
  const first = `factory-${issue ?? '<issue number>'}`
  return landed === 0 ? first : `${first}-ship${landed + 1}`
}

/** The branch rules under which GitHub rejects a direct push of a new commit. */
const PR_RULES = new Set(['pull_request', 'required_status_checks', 'merge_queue'])
/** GitHub's answer for a private repo whose plan has no rulesets: no rule can hold there. */
const NO_RULES_ON_PLAN = /upgrade to github (pro|team)/i
/** A rejected push that only a pull request gets past: a ruleset's (GH013) or classic branch protection's (GH006) words. */
const NEEDS_PULL_REQUEST =
  /changes must be made through a pull request|required status checks? .*(expected|failing|pending)/i

/**
 * How a repo whose project file states no `ship:` lands: by pull request where GitHub's rules for the base branch demand
 * one, else by push. An unreadable answer refuses, because an account that may bypass the rules would push past them.
 */
async function modeFromRules(sh: Shell, base: string): Promise<'pr' | 'push'> {
  const cmd = ['gh', 'api', `repos/{owner}/{repo}/rules/branches/${encodeURIComponent(base)}?per_page=100`]
  const ran = await sh.gh(cmd)
  const rules = ran.code === 0 ? json<{ type?: string }[]>(ran.out) : null
  if (Array.isArray(rules)) return rules.some((rule) => PR_RULES.has(rule.type ?? '')) ? 'pr' : 'push'
  if (NO_RULES_ON_PLAN.test(ran.err + ran.out)) return 'push'
  throw await ghRefused(
    sh,
    'setup',
    `no project file states how this repo ships, and GitHub's rules for ${base} cannot be read: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
    nextAfter(
      ran.err || ran.out,
      'check the gh account (gh auth status), then factory land again; with a pull request already open: factory land --pr <n>',
    ),
  )
}

/** A remote URL on a forge (not a local path) whose host is not GitHub. */
const notGitHub = (url: string): boolean =>
  /^(?:[a-z+]+:\/\/|[^/@\s]+@[^:/\s]+:)/i.test(url) && !/github\.com[:/]/i.test(url)

/** The paths a range changes against `ref` (renames as a delete and an add): what the work tree would put on it. */
async function rangePaths(sh: Shell, ref: string): Promise<string[]> {
  const ran = await sh.read(['git', 'diff', '--name-only', '--no-renames', `${ref}...HEAD`])
  return ran?.split('\n').filter(Boolean) ?? []
}

type OnBase = Awaited<ReturnType<typeof projectOnBase>>

/** The `members` of a home project's host-local file; a list the schema refuses is refused here too. */
function membersOf(path: string): ProjectMember[] {
  const doc = parse(readFileSync(path, 'utf8')) as { members?: unknown } | null
  if (doc?.members === undefined) return []
  const parsed = Members.safeParse(doc.members)
  if (parsed.success) return parsed.data
  throw new Refused(
    'setup',
    `members in ${path} is not a list of members: ${issuesMessage(parsed.error)}`,
    `factory project check ${path} --repo <its checkout>, fix what it names, then factory land again`,
  )
}

/**
 * The `members` entry that covers the repo of `sh`: a clone under a home checkout further up whose host-local file lists
 * its path. Only a repo with no project file of its own (committed or host-local) is asked for one.
 */
async function memberOf(sh: Shell, onBase: OnBase, repoName: string): Promise<ProjectMember | undefined> {
  const own = hostLocalPath(repoName)
  if (onBase.file || (own !== null && existsSync(own))) return undefined
  const main = await mainCheckoutOf(sh)
  if (main === null) return undefined
  const clone = realpathSync(main)
  for (let home = dirname(clone); home !== dirname(home); home = dirname(home)) {
    const file = existsSync(join(home, '.git')) ? hostLocalPath(basename(home)) : null
    if (file === null || !existsSync(file)) continue
    for (const member of membersOf(file)) {
      const found = await memberDirectory(home, member.path)
      if (found.ok && found.dir === clone) return member
    }
  }
  return undefined
}

/**
 * Whether the open pull request of this branch was opened by Dependabot, as GitHub says: its author, never a branch name.
 * A pull request of another head than this branch is not this change's, and no pull request is nobody's.
 */
async function dependabotOpened(sh: Shell, ref: string, branch: string): Promise<boolean> {
  const ran = await sh.gh(['gh', 'pr', 'view', ref, '--json', 'author,state,headRefName'])
  const said = ran.err.trim() || ran.out.trim()
  if (ran.code !== 0 && NO_PULL_REQUEST.test(said)) return false
  const pr =
    ran.code === 0 ? json<{ author?: { login?: string }; state?: string; headRefName?: string }>(ran.out) : null
  if (!pr)
    throw await ghRefused(
      sh,
      'setup',
      `who opened the pull request of ${branch} cannot be read, so who merges it is unknown: ${lastLines(said) || `gh exited ${ran.code}`}`,
      nextAfter(said, 'factory land again'),
    )
  return pr.state === 'OPEN' && pr.headRefName === branch && pr.author?.login === DEPENDABOT_LOGIN
}

/**
 * Who merges is the default branch's committed file, whatever this branch holds (it could write itself a grant, or delete
 * the file that withholds one); where the base has none, the host-local file is the owner's own answer. A base read from a
 * copy that may be old, with no committed file in it, holds a person's review.
 */
function mergerFrom(onBase: OnBase, repoName: string, member?: Merger): { merger: Merger; stated: Merger | undefined } {
  const hostFile = onBase.file ? null : hostLocalPath(repoName)
  const hasHostFile = hostFile !== null && existsSync(hostFile)
  const stated = onBase.file ? onBase.merge : hasHostFile ? hostLocalMerge(repoName) : member
  const merger =
    onBase.stale && !onBase.file
      ? 'person'
      : projectMerger({ merge: stated }, onBase.file ? 'file' : hasHostFile || member ? 'local' : 'defaults')
  return { merger, stated }
}

/** Who merges a change of the repo at `root`, as `land` reads it: for a caller that must know before it writes. */
export async function mergerOfCheckout(root: string, base: string, io: Io): Promise<Merger> {
  const sh = new Shell(root, io)
  const onBase = await projectOnBase(sh, base)
  const repoName = await repoNameOf(sh)
  return mergerFrom(onBase, repoName, (await memberOf(sh, onBase, repoName))?.merge).merger
}

async function readRepo(sh: Shell, options: Options): Promise<Repo> {
  const root = sh.cwd
  const repoName = await repoNameOf(sh)
  const project = readProject(root, repoName)
  const url = await sh.read(['git', 'remote', 'get-url', 'origin'])
  if (url === null)
    throw new Refused('setup', 'the repo has no origin remote', 'git remote add origin <url>, then factory land again')
  const fromOrigin = (await sh.read(['git', 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']))?.replace(
    /^origin\//,
    '',
  )
  const viewed = fromOrigin ? undefined : await sh.gh(['gh', 'repo', 'view', '--json', 'defaultBranchRef'])
  const defaultBase =
    fromOrigin ||
    (viewed?.code === 0
      ? json<{ defaultBranchRef?: { name?: string } }>(viewed.out)?.defaultBranchRef?.name
      : undefined)
  const base = options.base ?? defaultBase
  if (!base)
    throw await ghRefused(
      sh,
      'setup',
      "origin's default branch is unknown",
      nextAfter(viewed?.err ?? '', 'git remote set-head origin --auto, then factory land again'),
    )
  if (notGitHub(url))
    throw new Refused(
      'setup',
      `origin (${url}) is not on GitHub, and factory land speaks only gh`,
      `land by hand: git fetch origin ${base} && git rebase origin/${base} && git push --force-with-lease, wait for green CI on that head, then merge the request (glab mr merge)`,
    )
  const branch = await sh.read(['git', 'symbolic-ref', '--short', 'HEAD'])
  if (!branch) throw new Refused('setup', 'HEAD is detached', 'git switch <your branch>, then factory land again')
  const onBase = await projectOnBase(sh, base)
  const member = await memberOf(sh, onBase, repoName)
  // a member's Dependabot pull requests may be the factory's where its other changes wait for a person, or the other way
  const dependabot =
    member !== undefined &&
    member.dependabot !== member.merge &&
    !onBase.stale &&
    (await dependabotOpened(sh, options.pr ?? branch, branch))
  const { merger, stated } = mergerFrom(onBase, repoName, dependabot ? member.dependabot : member?.merge)
  // the admin merge a member's entry grants is for a head with green CI
  if (member && merger === 'factory' && options.noCi)
    throw new Refused('setup', "a member's change is merged on green CI only: no --no-ci", 'factory land')
  // `ship:` follows the same rule: the default branch's file, else the host-local one
  const ship = onBase.file ? onBase.ship : hostLocalShip(repoName)
  // so does the tier that lowers the gate on a rebased head
  const fastCheck = onBase.stale ? undefined : onBase.file ? onBase.fastCheck : hostLocalFastCheck(repoName)
  // a base read from a copy that may be old never grants the admin merge (`mergeStated` is false). A committed file in that
  // copy still says who merges (an unset `merge` is the factory)
  if (onBase.stale)
    sh.io.err(
      `land: merge: origin/${base} could not be fetched after 3 tries (${onBase.staleWhy}): who merges (${merger}) is read from the last fetched copy\n`,
    )
  // a person's approval merges, and only a pull request holds one; `--pr` names a pull request, so an unstated mode is
  // that; a remote that is a local path has no rules to ask
  const mode =
    merger === 'person' || dependabot
      ? 'pr'
      : (ship?.mode ?? (options.pr ? 'pr' : /github\.com[:/]/i.test(url) ? await modeFromRules(sh, base) : 'push'))
  // plan files and prose need no pull request and no CI wait where the factory merges (a person's approval needs one);
  // `--pr` names a pull request, so it keeps that route. A repo that ships by push lands the plan folder's files alone
  // with no check of its own: nothing else of it is in the range
  const paths = merger === 'factory' && !onBase.stale && !options.pr ? await rangePaths(sh, `origin/${base}`) : []
  const planOnlyPush = mode === 'push' && isPlanFolderOnly(paths)
  const planOnly = planOnlyPush || (mode === 'pr' && isPlanOnly(paths))
  const planFiles = planOnly && isPlanFolderOnly(paths)
  if (mode === 'pr' && !planOnly && branch === base)
    throw new Refused(
      'setup',
      `this repo lands by pull request and HEAD is ${base} itself`,
      'git switch <your branch>, then factory land again',
    )
  const dirty = await sh.read(['git', 'status', '--porcelain', '--untracked-files=no'])
  if (dirty === null || dirty !== '')
    throw new Refused('setup', 'the worktree has uncommitted changes', 'commit them, then factory land again')
  const issue = issueOfBranch(branch)
  // the common git dir, so a later attempt in another worktree counts the same lands
  const common = await sh.read(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const lands = issue && common ? join(common, LANDED_HEADS_DIR, issue) : undefined
  const tip = issue && common ? join(common, REVIEWED_TIP_DIR, issue) : undefined
  return {
    root,
    project: options.project ?? project.name ?? basename(url).replace(/\.git$/, ''),
    mode: planOnly ? 'push' : mode,
    merger,
    ...(planOnly ? { planOnly } : {}),
    ...(planOnlyPush ? { planOnlyPush } : {}),
    ...(planFiles ? { planFiles } : {}),
    mergeStated: stated !== undefined && !onBase.stale,
    ...(ship ? { shipFile: ship.file, shipOnBase: onBase.file } : {}),
    ...(ship?.mode === 'push' ? { shipsByPush: true } : {}),
    ciWorkflow: project.ciWorkflow,
    fullCheck: project.fullCheck,
    ...(fastCheck ? { fastCheck } : {}),
    ...(onBase.offMini && !onBase.stale ? { offMini: onBase.offMini } : {}),
    // a stale copy starts no step, but must not drop the guard's own rules
    ...(onBase.offMini ? { guardTakesTree: true } : {}),
    ...(onBase.batch && !onBase.stale ? { batch: true } : {}),
    base,
    ...(defaultBase ? { defaultBase } : {}),
    branch,
    ...(issue ? { issue } : {}),
    thread: threadOf(issue, lands),
    ...(lands ? { lands } : {}),
    ...(tip ? { tip } : {}),
  }
}

/** The budgets gh spends: `core` is REST (`run list`, `api`), `graphql` is `pr view`, `pr merge` and `repo view`. */
const GH_BUDGETS = ['core', 'graphql'] as const

interface Budget {
  limit?: number
  remaining?: number
  reset?: number
}

interface Budgets {
  resources?: Partial<Record<(typeof GH_BUDGETS)[number], Budget>>
}

/**
 * What one `gh api -i` answer says about the budgets: a `rate_limit` body, and the `X-Ratelimit-*` headers for the budget
 * they name. The body of any other request holds no `resources`.
 */
function budgetsSaid(answer: string) {
  const [, head = '', body = answer] = /^(HTTP\/[\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(answer) ?? []
  const header = (name: string) => new RegExp(`^x-ratelimit-${name}:[ \\t]*(\\S+)`, 'im').exec(head)?.[1]
  const number = (name: string) => Number(header(name) ?? Number.NaN)
  const resources = json<Budgets>(body)?.resources
  return (name: (typeof GH_BUDGETS)[number]): (Budget | undefined)[] => [
    resources?.[name],
    header('resource') === name
      ? {
          limit: header('limit') === undefined ? undefined : number('limit'),
          remaining: number('remaining'),
          reset: number('reset'),
        }
      : undefined,
  ]
}

/**
 * The used-up budgets of several answers. GitHub keeps more than one `core` window, by endpoint, and its replicas disagree,
 * so any body or header saying 0 left counts, with the latest reset of those that do.
 */
function spentBudgets(answers: readonly string[]) {
  const read = answers.map(budgetsSaid)
  return GH_BUDGETS.flatMap((name) => {
    const [latest] = read
      .flatMap((said) => said(name))
      .flatMap((b) => (b?.remaining === 0 && b.reset ? [{ name, limit: b.limit, reset: b.reset }] : []))
      .toSorted((a, b) => b.reset - a.reset)
    return latest ? [latest] : []
  })
}

/**
 * A refusal of a step that asked GitHub. When the token's budget is why, it names the used-up limit and its reset time,
 * read from `gh api -i rate_limit` (which spends no budget) and from the headers of one Actions request, whose window is
 * another and is the one `gh run` spends: gh's own words may not say it, and a merge guard's are not seen
 * here at all. With no used-up budget listed, words that name a limit are a secondary one, which has no listed reset.
 */
async function ghRefused(sh: Shell, step: string, why: string, next: string, said = why): Promise<Refused> {
  // the exit code is not asked: a refused read still prints its headers, and they say what is used up
  // one after the other: the shell tracks a single child, and a cancel must reach it
  const answers: string[] = []
  for (const path of ['rate_limit', 'repos/{owner}/{repo}/actions/runs?per_page=1'])
    answers.push((await sh.gh(['gh', 'api', '-i', path])).out)
  const spent = spentBudgets(answers)
  if (spent.length > 0)
    return new Refused(
      step,
      `${why}; GitHub's rate limit is used up: ${spent.map((b) => `${b.name} (0 of ${b.limit ?? '?'} left, resets at ${whenWords(new Date(b.reset * 1000))})`).join(', ')}`,
      `factory land again after ${whenWords(new Date(Math.max(...spent.map((b) => b.reset)) * 1000))}; if it refuses the same way then: ${next}`,
    )
  if (RATE_LIMITED.test(said))
    return new Refused(
      step,
      `${why}; GitHub refused on a rate limit, and neither rate_limit nor an Actions request shows a used-up budget (a secondary limit has no listed reset)`,
      'wait a few minutes, then factory land again',
    )
  return new Refused(step, why, next)
}

/**
 * Puts the work tree back on its branch after it stood on the land ahead, also for a land that was killed there. Nothing is
 * lost: changes to tracked files are kept as a stash commit, and a commit made on the detached HEAD refuses.
 */
async function backToBranch(sh: Shell): Promise<void> {
  const path = await sh.read(['git', 'rev-parse', '--git-path', STANDING])
  const file = path === null ? undefined : resolve(sh.cwd, path)
  if (!file || !existsSync(file)) return
  const [branch = '', head = ''] = readFileSync(file, 'utf8').split('\n')
  // no head: killed while its rebase ran
  if (!head) await sh.run(['git', 'rebase', '--abort'])
  if ((await sh.read(['git', 'symbolic-ref', '-q', 'HEAD'])) === null) {
    const now = await sh.read(['git', 'rev-parse', 'HEAD'])
    if (head && now !== head)
      throw new Refused(
        'setup',
        `land had HEAD on ${short(head)}, on top of the land ahead, and HEAD is ${now === null ? 'unreadable' : short(now)}: a commit was made there`,
        `git log ${short(head)}..HEAD, git switch ${branch}, git cherry-pick what it names, then factory land again`,
      )
    if (await sh.read(['git', 'status', '--porcelain', '--untracked-files=no'])) {
      const kept = await sh.read(['git', 'stash', 'create'])
      if (!kept)
        throw new Refused(
          'setup',
          'the work tree has changes that cannot be kept',
          `git stash, git switch ${branch}, then factory land again`,
        )
      sh.io.err(`land: ahead: tracked files changed during the run; kept as ${short(kept)} (git stash apply ${kept})\n`)
      await sh.run(['git', 'reset', '--hard', '--quiet'])
    }
    const back = await sh.run(['git', 'checkout', '--quiet', branch, '--'])
    if (back.code !== 0)
      throw new Refused(
        'setup',
        `git checkout ${branch} failed: ${lastLines(back.err || back.out)}`,
        `git switch ${branch}, then factory land again`,
      )
  }
  rmSync(file, { force: true })
}

/** The branch's head on origin before the standing ones, and every standing one pushed over it since. */
interface PushedOver {
  branch: string
  was: string
  heads: string[]
}

async function pushedOver(sh: Shell): Promise<{ file: string; over: PushedOver | null } | undefined> {
  const path = await sh.read(['git', 'rev-parse', '--git-path', PUSHED_OVER])
  if (path === null) return undefined
  const file = resolve(sh.cwd, path)
  return { file, over: existsSync(file) ? json<PushedOver>(readFileSync(file, 'utf8')) : null }
}

async function notePushedOver(sh: Shell, next: { branch: string; was: string; head: string }): Promise<void> {
  const noted = await pushedOver(sh)
  if (!noted) throw new Refused('push', 'the git dir cannot be read', 'git status, then factory land again')
  const { was, heads } = noted.over ?? { was: next.was, heads: [] }
  writeFileSync(noted.file, JSON.stringify({ branch: next.branch, was, heads: [...heads, next.head] }))
}

/** Takes the land ahead off origin's branch: back to the head it had, only while origin still holds one land pushed over it. */
async function restoreOrigin(sh: Shell): Promise<void> {
  const noted = await pushedOver(sh)
  if (!noted?.over) return
  const { branch, was, heads } = noted.over
  const ref = `refs/heads/${branch}`
  const now = (await sh.read(['git', 'ls-remote', 'origin', ref]))?.split(/\s/)[0]
  if (now !== undefined && !heads.includes(now)) {
    rmSync(noted.file, { force: true })
    return
  }
  const ran =
    now === undefined
      ? { code: 1, out: '', err: 'git ls-remote origin failed' }
      : await sh.run(['git', 'push', `--force-with-lease=${ref}:${now}`, 'origin', `${was}:${ref}`])
  if (ran.code === 0) {
    rmSync(noted.file, { force: true })
    sh.io.err(`land: push: origin ${branch} is back on ${short(was)}, without the land ahead\n`)
    return
  }
  sh.io.err(
    `land: push: origin ${branch} still holds the land ahead (${lastLines(ran.err || ran.out)}): factory land again before anybody merges it\n`,
  )
}

/** What gh prints when the repo was read and holds no such pull request (by branch, or by number). */
const NO_PULL_REQUEST = /no pull requests? found|could not resolve to a pullrequest/i
const NO_CHECKS = /no checks reported/i

/** The pull request, or null when gh read the repo and found none; any other gh failure refuses with gh's own words. */
async function pullRequest(sh: Shell, ref: string, polled = false): Promise<PullRequest | null> {
  const view = [
    'gh',
    'pr',
    'view',
    ref,
    '--json',
    'number,title,body,state,url,headRefOid,baseRefName,mergeCommit,mergedAt',
  ]
  const ran = await (polled ? sh.run(view) : sh.gh(view))
  if (ran.code === 0) return json<PullRequest>(ran.out)
  const said = ran.err.trim() || ran.out.trim()
  if (NO_PULL_REQUEST.test(said)) return null
  const config = sh.io.env.GH_CONFIG_DIR
  throw await ghRefused(
    sh,
    'pr',
    `gh could not read the pull request for ${/^\d+$/.test(ref) ? `#${ref}` : ref}: ${lastLines(said) || `gh exited ${ran.code} with no output`}`,
    nextAfter(
      said,
      `check the gh account first (gh auth status; GH_CONFIG_DIR is ${config ? config : 'unset'}), then factory land again`,
    ),
  )
}

/** The checks of the head; a failed read with no JSON is a blip, unless gh says there are no checks. */
async function checksOf(
  sh: Shell,
  ref: string,
  head: string,
  polled = false,
): Promise<{ checks: Check[] } | { blip: string }> {
  const read = ['gh', 'pr', 'checks', ref, '--json', 'name,bucket,link,state']
  const ran = await (polled ? sh.run(read) : sh.gh(read))
  const checks = json<Check[]>(ran.out)
  const said = ran.err.trim() || ran.out.trim()
  if (checks !== null || ran.code === 0 || NO_CHECKS.test(said)) return { checks: checks ?? [] }
  return {
    blip: `gh could not read the checks on ${short(head)}: ${lastLines(said) || `gh exited ${ran.code} with no output`}`,
  }
}

/** Whether what is left to do only waits for a runner: a check is queued and none is running. */
const onlyQueued = (checks: readonly Check[]): boolean =>
  checks.some((check) => check.bucket === 'pending' && check.state === 'QUEUED') &&
  !checks.some((check) => check.bucket === 'pending' && check.state === 'IN_PROGRESS')

/**
 * The checks of a CI run that completed green are finished: GitHub can leave one of its jobs `in_progress` after the run succeeded,
 * and gh reads that job as pending for as long as it stays so. A run that is not completed green changes nothing.
 */
function settledBy(checks: readonly Check[], run: BranchRun | undefined): Check[] {
  const done = run?.status === 'completed' && run.conclusion === 'success' ? run.url : undefined
  return checks.map((check) =>
    done && check.bucket === 'pending' && check.link?.startsWith(`${done}/`) ? { ...check, bucket: 'pass' } : check,
  )
}

/** gh's words for a thing this repo does not hold: a check that links another repo's run names no run of this head. */
const NO_SUCH_RUN = /HTTP 404|HTTP 410|Not Found/i

/**
 * The newest CI run (the repo's `ciWorkflow`) of the head, as `make merge-guard` reads it: a cancelled one was superseded.
 * `run` is undefined while none is registered. `links` are the head's check links, which name their runs when the list misses
 * them: during a GitHub Actions outage `gh run list --commit` answers empty for a head whose run reads fine by id.
 */
async function headCiRun(
  sh: Shell,
  workflow: string,
  head: string,
  links: readonly (string | null | undefined)[] = [],
  polled = false,
): Promise<{ run?: BranchRun } | { blip: string }> {
  const list = ['gh', 'run', 'list', '--workflow', workflow, '--commit', head, '--limit', '10']
  const read = [...list, '--json', 'status,conclusion,url']
  const ran = await (polled ? sh.run(read) : sh.gh(read))
  const runs = ran.code === 0 ? json<BranchRun[]>(ran.out) : null
  const listed = runs?.find((run) => run.conclusion !== 'cancelled')
  if (listed) return { run: listed }
  // a list that is empty, or that could not be read, is no proof on its own: the head's checks name their runs
  const named = await ciRunsNamedBy(sh, links, head, workflow, polled)
  const found = 'runs' in named ? named.runs.find((candidate) => candidate.conclusion !== 'cancelled') : undefined
  if (found) return { run: found }
  // an unreadable list keeps the clock as it is; a readable one with no run starts it
  if (runs === null)
    return {
      blip: `gh could not read the CI runs on ${short(head)}: ${lastLines(ran.err) || `gh exited ${ran.code} with no output`}`,
    }
  if ('blip' in named) return named
  return { run: undefined }
}

/**
 * The CI runs of the head among the run ids its checks link to, read one by one. An id this repo does not hold is no run;
 * any other failed read is a blip, so the clock that refuses a missing run is not started by it.
 */
async function ciRunsNamedBy(
  sh: Shell,
  links: readonly (string | null | undefined)[],
  head: string,
  workflow: string,
  polled: boolean,
): Promise<{ runs: BranchRun[] } | { blip: string }> {
  const runs: RunById[] = []
  for (const id of runIdsIn(links)) {
    const read = ['gh', 'api', `repos/{owner}/{repo}/actions/runs/${id}`]
    const ran = await (polled ? sh.run(read) : sh.gh(read))
    const run = ran.code === 0 ? json<RunById>(ran.out) : null
    const said = ran.err.trim() || ran.out.trim()
    if (run === null) {
      if (NO_SUCH_RUN.test(said)) continue
      return {
        blip: `gh could not read the run ${id} a check on ${short(head)} names: ${lastLines(said) || `gh exited ${ran.code} with no output`}`,
      }
    }
    runs.push(run)
  }
  return { runs: ciRunsReadById(runs, head, workflow) }
}

/** The gap before the next CI read: the base for the first reads, growing by a quarter of it per read up to `POLL_CAP` times it; the cap at once when this round's failed reads (`said`) name a rate limit. */
export function pollGap(base: number, polls: number, said: string): number {
  return RATE_LIMITED.test(said) ? base * POLL_CAP : Math.min(base * POLL_CAP, base * (1 + polls / 4))
}

interface Commit {
  subject: string
  body: string
}

class Lander {
  private readonly out: (line: string) => void
  private readonly pollMs: number
  private readonly lateRunMs: number
  private readonly lateRunGapMs: number
  private readonly noRunMs: number
  private readonly ciMs: number
  private readonly queueMs: number
  private readonly proveAfterMs: number
  /** the tree the step hosts proved while a job of its CI waited for a runner */
  private stepProven: string | null = null
  /** the head this land itself read green (CI, or a push repo's window) and what it sat on, for `keptGreen` */
  private green: StandingHead | undefined
  /** the default branch's sha the window's last rebase stood on */
  private windowBase = ''
  private readonly rebasePollMs: number
  /** the default branch's sha the branch was last rebased onto, and when the wait last looked */
  private seen = ''
  private lookedAt = 0
  /** the ledger's word for a merge on a run that was not on this land's own head */
  private proofWord: 'proven-tree' | 'batch-tree' | 'step-hosts' = 'proven-tree'
  private readonly gatherMs: number
  private disjointAnswer?: { proven: string; head: string; clears: boolean }
  private readonly pollBatchMs: number
  /** the range as it stood before the first rebase of this run since a review check passed */
  private moved: { from: string; head: string } | undefined
  /** the pushed, reviewed tip a hand-resolved conflict was accepted against: the push replaces it on origin */
  private resolved: string | undefined
  /**
   * Migrations this land renumbered: `pre` is the rebased head before the renames (its review is the branch's), `head` the
   * head after them, `map` the renames. A renamed commit is another patch to agw; the review check accepts it while only these
   * renames tell it from `pre`.
   */
  private renamed: Renamed | undefined
  /** the reviewed range and what land's rebases and `make merge-regenerate` made of it (land-regenerate.ts) */
  private regenerated: Regenerated | undefined
  /** the review check passed on `regenerated`: agw would call the landed commits stale */
  private keptByRegeneration = false
  /** the unmet acceptance line of `--partial`, this run's or an earlier one's of the same unmerged range */
  private partial: string | undefined
  /** the head the branch has now, and whether the window was held */
  private head = ''
  private entered = false
  /** the head whose CI was read green (or whose `make check` passed, under `--no-ci`) before the window was asked for */
  private proven: string | null = null
  /** the step that refused this land, once one did */
  private refusedStep: string | null = null
  /** why the merge that was made went without CI of its own on the head: `make merge-disjoint`, or its tree was proven */
  private mergedWithout: WindowFacts['ci']
  /** The head this land pushed and merged without CI, and when the merge was asked for: its runs are looked for after the window. */
  private lateRuns: { head: string; asked: Date } | undefined
  /** what the default branch last read while its fix stood in line */
  private redRead: { at: number; red: boolean } | undefined
  private graceSaid: string | undefined
  /** what CI said about a tree, for every land of the repo */
  private readonly verdicts: ReturnType<typeof treeVerdicts>
  /** the merge line, once the window is asked for */
  private line: Line | undefined
  private standing: Standing | undefined
  /** the newest run on top of a land ahead, whoever waits for it: `leave` ends it on every way out */
  private run: Run | undefined
  /** the remote-tracking name a rebase goes onto instead of the base's, while it goes onto the land ahead */
  private onto: string | undefined
  /** trees of lands ahead this change conflicted with */
  private readonly tried = new Set<string>()
  /** whether the base takes a merge on a proof of the tree (`takesTreeProof`), once read */
  private treeProof: boolean | undefined
  private wake: (() => void) | undefined
  /** when the first land was seen stacked on the top of the batch, while the next one is gathered */
  private nextSince: number | undefined
  /** a rebase of this run moved the head: a push repo has no CI before its push, so the repo's check runs on the moved head */
  private rebaseMoved = false

  constructor(
    private readonly sh: Shell,
    private readonly repo: Repo,
    private readonly options: Options,
    /** the head of the branch's earlier, merged pull request: what the commits to land now follow */
    private readonly mergedHead?: string,
  ) {
    this.out = (line) => sh.io.err(`land: ${line}\n`)
    this.pollMs = number(sh.io.env.FACTORY_LAND_POLL_MS, DEFAULT_POLL_MS)
    this.noRunMs = number(sh.io.env.FACTORY_LAND_NO_RUN_MS, DEFAULT_NO_RUN_MS)
    this.ciMs = number(sh.io.env.FACTORY_LAND_CI_MINUTES, DEFAULT_CI_MINUTES) * 60_000
    this.queueMs = number(sh.io.env.FACTORY_LAND_QUEUE_MINUTES, DEFAULT_QUEUE_MINUTES) * 60_000
    this.proveAfterMs = number(sh.io.env.FACTORY_LAND_PROVE_AFTER_MS, DEFAULT_PROVE_AFTER_MS)
    this.rebasePollMs = number(sh.io.env.FACTORY_LAND_REBASE_POLL_MS, DEFAULT_REBASE_POLL_MS)
    this.gatherMs = number(sh.io.env.FACTORY_LAND_GATHER_MS, DEFAULT_GATHER_MS)
    this.pollBatchMs = number(sh.io.env.FACTORY_DEPLOY_LOCK_POLL_MS, DEFAULT_BATCH_POLL_MS)
    this.lateRunMs = number(sh.io.env.FACTORY_LAND_LATE_RUN_MS, DEFAULT_LATE_RUN_MS)
    this.lateRunGapMs = number(sh.io.env.FACTORY_LAND_LATE_RUN_GAP_MS, DEFAULT_LATE_RUN_GAP_MS)
    this.verdicts = treeVerdicts(join(lockDirOf(sh.io.env), `${repo.project}.merge.trees`))
    this.renamed = this.keptRenamed()
    this.regenerated = readRegenerated(this.regeneratedFile)
    this.partial = options.partial ?? this.keptPartial()
  }

  private get partialFile(): string | undefined {
    return this.repo.tip ? `${this.repo.tip}.partial` : undefined
  }

  private keptPartial(): string | undefined {
    const file = this.partialFile
    if (!file || !existsSync(file)) return undefined
    return readFileSync(file, 'utf8').trim() || undefined
  }

  private sayPartial(): void {
    const file = this.partialFile
    if (!this.partial) return
    this.out(
      `row: not moved, not met yet: ${this.partial} (land the rest, or give it a new plan row before you ship${file ? `; all of it in this range after all: rm ${file}` : ''})`,
    )
  }

  /**
   * A merge this land did not make (a person's, or a run that died after it) left the hold of the merged range on disk. One
   * older than the merge is that range's; a newer one is the next range's and stays.
   */
  dropPartialOlderThan(mergedAt: string | null | undefined): void {
    const file = this.partialFile
    if (!file || !existsSync(file)) return
    const merged = Date.parse(mergedAt ?? '')
    if (Number.isNaN(merged))
      this.out(
        `row: when the pull request was merged cannot be read: the --partial hold stays (rm ${file} if it is over)`,
      )
    else if (statSync(file).mtimeMs < merged) this.dropPartial()
  }

  /** The range is merged: what a later one leaves unmet is its own `--partial`. */
  private dropPartial(): void {
    const file = this.partialFile
    if (!file) return
    try {
      rmSync(file, { force: true })
    } catch (error) {
      this.out(`report: ${file} is not removed (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  private get regeneratedFile(): string | undefined {
    // what is made on top of the land ahead is thrown away: the records stay those of the branch
    return this.repo.tip && !this.onto ? `${this.repo.tip}.regenerated` : undefined
  }

  /**
   * Before the window is asked for: the branch on top of the default branch, so a conflict shows now, not after the wait,
   * and a clean rebase keeps its review (agw matches by patch) while the lead is not yet holding anybody up.
   */
  async prepare(): Promise<{ base: string; head: string }> {
    // before the rebase, so what it records of the head (renames, regenerated files) holds the move's commit; and after
    // it, for a row file the base brought only now
    this.sayPartial()
    await this.moveRow()
    const rebased = await this.rebase('line')
    this.seen = rebased.base
    await this.moveRow()
    const head = (await this.sh.read(['git', 'rev-parse', 'HEAD'])) ?? rebased.head
    this.head = head
    return { base: rebased.base, head }
  }

  /** The row of the branch's Issue goes to `done/` with the change that lands it (land-row.ts). */
  private async moveRow(): Promise<void> {
    if (this.partial) return
    // the plan lives on the default branch: a fix landed on another branch leaves it alone
    if (this.repo.defaultBase !== undefined && this.repo.base !== this.repo.defaultBase) return
    // a rebase's record of renames or regenerated files names the head it left: a commit on top would drop its review
    const at = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (this.renamed?.head === at || (this.regenerated?.head === at && this.regenerated?.tip !== at)) return
    const { root, project, branch } = this.repo
    const said = await moveLandedRow(this.sh, { root, project, branch, onto: this.origin })
    if (said) this.out(`row: ${said}`)
  }

  /**
   * Pull-request repos, before the window is asked for: the review check, the push, the pull request (opened here when the
   * branch has none), the CI wait on the pushed head and the repo's merge guard, so a refusal here holds nobody up and a
   * branch gets its first full CI run while no other lead waits. A change that was green already and only had the default
   * branch move under it is neither pushed nor waited for (`greenEarlier`). Returns the pull request, or the exit code of a stop.
   */
  async beforeLock(found: PullRequest | null, base: string, head: string): Promise<PullRequest | number> {
    if (base === head)
      throw new Refused(
        'rebase',
        `the branch has no commit beyond ${this.origin}`,
        'nothing to land: close the pull request, or commit the change',
      )
    await this.review(base)
    await this.planChecks(head, 'line')
    if (this.options.noCi) await this.check('--no-ci', 'line')
    // a tree read red is proven anew here, before the line: the window does not run it
    const green = found && !(await this.knownRed(head)) ? await this.greenEarlier(found, base, head) : null
    if (found && green) {
      this.out(
        `line: on the green run ${green.run} of ${short(green.head)}: ${short(head)} is that change on ${this.origin} with no edit, so it is not pushed now and the window proves it`,
      )
      this.proven = green.head
      await this.noteGreen(green.head)
      await this.refreshPullRequestText(found, head)
      // the repo's guard reads CI on the exact head, which has none: of its rules only the red default branch is read early
      if (!(await this.heldForFix())) await this.defaultBranchNotRed()
      return found
    }
    // the fix may have joined the line during the reads above: nothing is pushed, and the branch is rebased once it has landed
    if (await this.heldForFix()) {
      await this.waitForFix()
      const rebased = await this.prepare()
      return this.beforeLock(found, rebased.base, rebased.head)
    }
    await this.push(head)
    if (found) await this.refreshPullRequestText(found, head)
    const pr = found ?? (await this.openPullRequest())
    if (this.options.noCi) {
      this.proven = head
      return (await this.awaitApproval(pr)) ?? pr
    }
    const stopped = await this.ci(pr, head)
    if (stopped !== null) return stopped
    this.proven = head
    await this.noteGreen(head)
    await this.guardBeforeWindow()
    return (await this.awaitApproval(pr)) ?? pr
  }

  /**
   * The pull request's pushed head, when CI is green on it and `head` is that same change on `base`: git replays it there
   * with no conflict and no merge driver and gets exactly `head`'s tree, so no resolution, renumbered migration, regenerated
   * file or later commit is in it (NL86). A run on `head` before the line would prove a base that has usually moved again by
   * the window, which proves the tree it merges anyway. Never for `--no-ci`, nor for `merge: person`, where the push in the
   * window could dismiss the approval. Null in any doubt: the head is pushed and proven before the line.
   */
  private async greenEarlier(
    pr: PullRequest,
    base: string,
    head: string,
  ): Promise<{ head: string; run: string } | null> {
    if (this.options.noCi || this.repo.merger === 'person') return null
    const listed = await this.sh.read(['git', 'ls-remote', 'origin', `refs/heads/${this.repo.branch}`])
    const tip = listed?.split(/\s/)[0]
    if (!tip || tip === head || pr.headRefOid !== tip) return null
    if (!(await this.replaysTo(base, tip, head))) return null
    const read = await checksOf(this.sh, String(pr.number), tip)
    if ('blip' in read) return null
    const links = read.checks.map((check) => check.link)
    const found = await headCiRun(this.sh, this.repo.ciWorkflow, tip, links)
    const run = 'run' in found ? found.run : undefined
    if (run?.status !== 'completed' || run.conclusion !== 'success') return null
    return readChecks(settledBy(read.checks, run)).state === 'green'
      ? { head: tip, run: run.url ?? 'read by its check link' }
      : null
  }

  /**
   * `merge: person`, the head proven green, before the window: the pull request must carry a person's approval. Without it
   * the wait is recorded here, as `factory issue defer --review` records it (the Issue and attempt are the branch's), and
   * the verb ends 0 holding no window; the factory wakes the lead when the request is approved, and `factory land` again
   * merges it. Returns the exit code of that stop, or null when the merge goes on.
   */
  private async awaitApproval(pr: PullRequest): Promise<number | null> {
    if (this.repo.merger !== 'person') return null
    const ran = await this.sh.gh(['gh', 'pr', 'view', String(pr.number), '--json', 'reviewDecision,reviews,author'])
    if (ran.code !== 0)
      throw await ghRefused(
        this.sh,
        'approval',
        `the review decision of #${pr.number} cannot be read: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
        'factory land again',
      )
    const read = json<Parameters<typeof reviewDecisionOf>[0]>(ran.out)
    if (read && reviewDecisionOf(read) === 'approved') {
      this.out(`approval: #${pr.number} is approved`)
      return null
    }
    const issue = issueOfBranch(this.repo.branch)
    // the session's attempt first: a light session that took over a landing runs on an earlier attempt's branch
    const attempt = sessionAttempt(this.sh.io.env, issue) ?? attemptOfBranch(this.repo.branch)
    const defer = ['factory', 'issue', 'defer', `issue_${issue}`, '--attempt', String(attempt), '--review', pr.url]
    if (!issue || !attempt)
      throw new Refused(
        'approval',
        `this project merges on a person's approval and #${pr.number} has none, and ${this.repo.branch} names no Issue to wait`,
        `wait for the approval of ${pr.url}, then factory land again`,
      )
    const reason = "the pull request waits for a person's approval (merge: person)"
    const deferred = await this.sh.run([...defer, '--reason', reason])
    if (deferred.code !== 0)
      throw new Refused(
        'approval',
        `#${pr.number} has no approval and the wait could not be recorded: ${lastLines(deferred.err || deferred.out) || `exit ${deferred.code}`}`,
        defer.join(' '),
      )
    this.out(
      `approval: #${pr.number} waits for a person's approval; recorded as ${defer.join(' ')}; no merge window is held`,
    )
    return 0
  }

  /**
   * Before this land asks for the merge window, the factory may give the landing to a session on the light row (`issue
   * hand-over`): the lead stops here and holds nothing. Asked only by a lead session for its own Issue; an answer that
   * cannot be had is a no, so a land never waits on it. A `--partial` land is never asked about: its lead still has the
   * rest to build, and a light session builds nothing.
   */
  async handOver(): Promise<boolean> {
    const issue = this.repo.issue
    const attempt = sessionAttempt(this.sh.io.env, issue)
    if (this.partial || !issue || !attempt) return false
    const ran = await this.sh.run([
      'factory',
      'issue',
      'hand-over',
      `issue_${issue}`,
      '--attempt',
      attempt,
      '--format',
      'json',
    ])
    const answer = ran.code === 0 ? json<unknown>(ran.out) : null
    if (answer === null) return false
    const parsed = HandOverAnswer.safeParse(answer)
    if (!parsed.success) {
      this.sh.io.err(shapeRefused('factory issue hand-over'))
      return false
    }
    if (!parsed.data.handedOver) return false
    this.sh.io.err(
      'land: handover: a light session lands this Issue from here\n' +
        'land: next: end your turn; a note asks for your handover. Do not land, deploy or ship\n',
    )
    return true
  }

  /**
   * The repo's own merge guard, once, before the window: a taken migration number or a red default branch refuses here and
   * holds nobody up. It also demands that the head contains the default branch, which other leads' merges during the CI wait
   * make untrue; that is the window's to settle (it rebases there), so a moved default branch skips this run.
   */
  private async guardBeforeWindow(): Promise<void> {
    await this.fetch('guard')
    // the guard would refuse on the red default branch: this land keeps its place behind the fix, the window asks again
    if (await this.heldForFix()) return
    if ((await this.sh.run(['git', 'merge-base', '--is-ancestor', this.origin, 'HEAD'])).code !== 0) {
      this.out(`guard: ${this.origin} moved during the CI wait; the window rebases onto it and the guard runs there`)
      return
    }
    await this.guard(true, (await this.provenOnHosts('HEAD')) ? (this.stepProven ?? undefined) : undefined)
  }

  /**
  /**
   * The text of a pull request land opened from one authored commit: when a later land pushes an amended single commit, a title
   * and body that still equal the commit the pull request was opened from take the new commit's. A text a person or a lead
   * edited is kept. Land's regenerate and row-move commits are not authored and do not count.
   */
  private async refreshPullRequestText(pr: PullRequest, head: string): Promise<void> {
    if (pr.headRefOid === head) return
    const now = await this.commitsOf(`${this.origin}..HEAD`)
    if (now?.authored.length !== 1) return
    const opened = await this.commitsOf(`${this.origin}..${pr.headRefOid}`)
    if (!opened) {
      this.out(`pr: #${pr.number} keeps its text: ${short(pr.headRefOid)} cannot be read`)
      return
    }
    const replaced = opened.authored[0]
    if (opened.authored.length !== 1 || !replaced) return
    if (pr.title !== replaced.subject || (pr.body ?? '').trim() !== replaced.body) return
    const text = await this.pullRequestText()
    const next =
      text[0] === '--title' ? { title: text[1] ?? '', body: (text[3] ?? '').trim() } : await this.commitText('HEAD')
    if (!next || (next.title === pr.title && next.body === (pr.body ?? '').trim())) return
    const ran = await this.sh.run(['gh', 'pr', 'edit', String(pr.number), '--title', next.title, '--body', next.body])
    if (ran.code !== 0)
      throw await ghRefused(
        this.sh,
        'pr',
        `gh pr edit ${pr.number} failed: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
        nextAfter(ran.err || ran.out, 'fix what it names, then factory land again'),
      )
    this.out(`pr: #${pr.number} takes the title and body of ${short(head)}`)
  }

  /** The subject and trimmed body of a commit, or null when git cannot read it. */
  private async commitText(ref: string): Promise<{ title: string; body: string } | null> {
    const read = await this.sh.read(['git', 'log', '-1', '--format=%s%x1f%b', ref])
    if (read === null) return null
    const [title = '', body = ''] = read.split('\x1f')
    return { title, body: body.trim() }
  }

  /** The commits of a range, oldest first: `all`, and `authored` without land's regenerate and row-move commits. Null when git cannot read the range. */
  private async commitsOf(range: string): Promise<{ all: Commit[]; authored: Commit[] } | null> {
    const listed = await this.sh.read(['git', 'log', '--reverse', '--format=%s%x1f%b%x1e', range])
    if (listed === null) return null
    const all = listed
      .split('\x1e')
      .map((record) => record.trim())
      .filter((record) => record !== '')
      .map((record) => {
        const [subject = '', body = ''] = record.split('\x1f')
        return { subject, body: body.trim() }
      })
    return {
      all,
      authored: all.filter((commit) => commit.subject !== REGENERATE_SUBJECT && !isRowMove(commit.subject)),
    }
  }

  /** The branch's commits (`commitsOf`), refused when git cannot read the range: no title or subject is made from nothing. */
  private async branchCommits(): Promise<{ all: Commit[]; authored: Commit[] }> {
    const range = `${this.origin}..HEAD`
    const commits = await this.commitsOf(range)
    if (!commits)
      throw new Refused('pr', `git log ${range} failed: the branch's commits cannot be read`, 'factory land again')
    return commits
  }

  /** `gh pr create` for the pushed branch, titled by `pullRequestText` (the title and body are `pullRequestText`'s), named with `--head`: gh finds no remote for a branch with no upstream, or in a repo whose two remotes share one URL. A pull request that appeared meanwhile is used as it is. */
  private async openPullRequest(): Promise<PullRequest> {
    const text = await this.pullRequestText()
    const ran = await this.sh.run(['gh', 'pr', 'create', ...text, '--base', this.repo.base, '--head', this.repo.branch])
    const made = await pullRequest(this.sh, this.repo.branch)
    // gh answers with the branch's earlier, merged pull request until it reads a new one
    if (!made || made.state === 'MERGED')
      throw await ghRefused(
        this.sh,
        'pr',
        ran.code === 0
          ? 'gh pr create succeeded but the pull request cannot be read yet'
          : `gh pr create ${text[0] === '--fill' ? '--fill' : '--title/--body'} --base ${this.repo.base} failed: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
        ran.code === 0
          ? 'factory land again'
          : nextAfter(ran.err || ran.out, 'fix what it names, then factory land again'),
      )
    if (made.state !== 'OPEN')
      throw new Refused(
        'pr',
        `#${made.number} is ${made.state.toLowerCase()}`,
        `gh pr reopen ${made.number}, then factory land again`,
      )
    this.out(`pr: opened #${made.number}`)
    return made
  }

  /**
   * The title and body of the pull request. One authored commit beside land's regenerate or row-move commits gives that commit's
   * title and body, unless its subject is a placeholder (`isPlaceholderSubject`): then the filed Issue title is the title, and the
   * commit's own subject when none is filed. A branch of several commits is never named by the branch: its title is the Issue's
   * filed title, else the first feat or fix subject, else the first subject, and its body lists the authored subjects. Any other
   * single commit keeps gh's `--fill`, which names the pull request by that commit. A range git cannot read is refused.
   */
  private async pullRequestText(): Promise<string[]> {
    const { all: commits, authored } = await this.branchCommits()
    const only = authored.length === 1 ? authored[0] : undefined
    if (only) {
      const title = await this.titleFor(only.subject)
      if (title !== only.subject) return ['--title', title, '--body', only.body]
    }
    if (only && commits.length > authored.length) return ['--title', only.subject, '--body', only.body]
    if (commits.length <= 1) return ['--fill']
    const listing = authored.length > 0 ? authored : commits
    const feature = listing.find((commit) => /^(feat|fix)[(:!]/.test(commit.subject)) ?? listing[0]
    const title = (await this.filedTitle()).title ?? feature?.subject ?? ''
    return ['--title', title, '--body', listing.map((commit) => `- ${commit.subject}`).join('\n')]
  }

  /**
   * The title a placeholder subject takes: the filed Issue title, named on stderr, or the subject itself where no title is filed.
   * A placeholder whose Issue cannot be read is refused: it must not land as its own subject.
   */
  private async titleFor(subject: string): Promise<string> {
    if (!isPlaceholderSubject(subject)) return subject
    const filed = await this.filedTitle()
    if (filed.unread) throw new Refused('pr', `${filed.unread}: "${subject}" is no title`, 'factory land again')
    if (!filed.title) return subject
    this.out(`pr: "${subject}" is no title: the Issue's title takes it`)
    return filed.title
  }

  /**
   * The Issue's title as it was filed, read through `factory issue show`. `unread` names a read that failed or answered another
   * shape: a placeholder commit refuses on it, since it cannot be titled and must not land as its own subject. `title` is undefined
   * when the branch names no Issue or the Issue is filed without a title.
   */
  private async filedTitle(): Promise<{ title?: string; unread?: string }> {
    const issue = issueOfBranch(this.repo.branch)
    if (!issue) return {}
    const ran = await this.sh.run(['factory', 'issue', 'show', issue, '--format', 'json'])
    if (ran.code !== 0)
      return { unread: `factory issue show ${issue} failed: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}` }
    const shown = json<unknown>(ran.out)
    if (shown === null) return { unread: `factory issue show ${issue} printed no JSON` }
    const parsed = ReadIssueCard.pick({ filedTitle: true }).safeParse(shown)
    if (!parsed.success) {
      this.sh.io.err(shapeRefused('factory issue show'))
      return { unread: 'factory issue show answered a shape this CLI does not read' }
    }
    const title = parsed.data.filedTitle.trim()
    return title === '' ? {} : { title }
  }

  /** What the window report says about this land, read after the body ended. */
  facts(): WindowFacts {
    return {
      step: this.refusedStep,
      head: this.head || null,
      allowRed: this.options.allowRed,
      noCi: this.options.noCi,
      // the reported head is the one that was green before the window was entered: a rebase inside or during the wait is not
      enteredGreen: this.entered && !this.options.noCi && this.proven !== null && this.proven === this.head,
      ...(this.mergedWithout ? { ci: this.mergedWithout } : {}),
    }
  }

  /** Records the step of a refusal for the window report; the caller prints it. */
  noteRefusal(error: Refused): void {
    this.refusedStep = error.waited ? 'ci-wait' : error.step
  }

  /**
   * On every poll of the wait for the window: while this land stands on the one ahead, whether it still may; else the default
   * branch is followed, and the land ahead stood on where it has published a head (NL83).
   */
  async whileWaiting(line: Line | undefined, pr: PullRequest | null): Promise<number | undefined> {
    this.line = line
    try {
      const held = line?.ahead.some(isFixEntry) === true && (await this.heldForFix())
      if (this.standing) {
        const red = await this.ownRed(this.standing)
        if (red)
          throw new Refused(
            'ci',
            `the change of this land is red: ${red.job} failed on the tree it makes of a green one${red.url ? ` (${red.url})` : ''}\n${red.tail}`,
            'fix it and commit (a flake: factory land again; if it reads the same run, gh run rerun --failed <run id> first), then factory land again',
          )
        const why = await this.standsNoMore(this.standing)
        if (why === undefined && !(line && this.unasked(line, this.standing))) {
          if (line && held) await this.holdInLine(line)
          else if (line) await this.runAsTop(line, this.standing, pr)
          return undefined
        }
        this.out(`ahead: ${why ?? 'no batch asks for the run made ahead'}; back on ${this.origin}`)
        await this.standDown()
      }
      const ended = await this.followBase()
      if (ended !== undefined || !line || held) return ended
      await this.standOnAhead(line, pr)
      return undefined
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.noteRefusal(error)
      reportRefusal(this.sh.io, error)
      return 1
    }
  }

  private treeOf(rev: string): Promise<string | null> {
    return this.sh.read(['git', 'rev-parse', '-q', '--verify', `${rev}^{tree}`])
  }

  /**
   * The `git diff-tree` lines from one tree to another, modes and blobs included, when every path of them is a plan-folder
   * file; empty for the same tree. Undefined otherwise, and where the trees cannot be read.
   */
  private async planMove(from: string, to: string): Promise<string | undefined> {
    const raw = await this.sh.read(['git', 'diff-tree', '-r', '--no-renames', from, to])
    if (raw === null) return undefined
    const paths = raw
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(line.indexOf('\t') + 1))
    return paths.length === 0 || isPlanFolderOnly(paths) ? raw : undefined
  }

  /**
   * The tree this land last published, when `tree` is that tree plus what moved the base under it and nothing else: plan
   * files alone, the same paths and blobs on both sides. A proof of the published tree then stands for `tree`.
   */
  private async carriedProof(
    before: ReturnType<Line['headOf']>,
    tree: string,
    base: string | undefined,
  ): Promise<string | undefined> {
    if (typeof before !== 'object' || before.base !== this.repo.base || before.tree === tree) return undefined
    if (!before.under || !base) return undefined
    const moved = await this.planMove(before.under, base)
    if (!moved) return undefined
    return (await this.planMove(before.tree, tree)) === moved ? before.tree : undefined
  }

  private async noteGreen(head: string): Promise<void> {
    const tree = await this.treeOf(head)
    const base = await this.sh.read(['git', 'merge-base', this.origin, head])
    const under = base ? await this.treeOf(base) : null
    if (tree && under) this.green = { base: this.repo.base, head, tree, under }
  }

  /** Whether only the plan folder moved since this land's own green read, so that read stands for `tree`. */
  private async keptGreen(tree: string, under: string | undefined): Promise<boolean> {
    if (!this.green || !(await this.carriedProof(this.green, tree, under))) return false
    return this.joins()
  }

  /** Whether the default branch is past HEAD by plan folder files alone, since the window's rebase onto `windowBase`. */
  private async onlyPlansMoved(): Promise<boolean> {
    const [from, to] = await Promise.all([this.treeOf(this.windowBase), this.treeOf(this.origin)])
    return from !== null && to !== null && (await this.planMove(from, to)) !== undefined
  }

  /** Whether the default branch, fetched now, is no longer in HEAD. */
  private async baseMoved(): Promise<boolean> {
    await this.fetch('push')
    return !(await this.isAncestor(this.origin, 'HEAD'))
  }

  /** Why the proof on top of the land ahead is worth nothing any more; undefined while it holds. */
  private async standsNoMore(standing: Standing): Promise<string | undefined> {
    const { on, base } = standing
    // the same tree under another sha is the same proof: the land ahead got the window and dropped the one before it
    if (this.treeOfEntry(on) === base.tree) return undefined
    try {
      // it has no head any more: landed, or gone
      const now = await this.treeOf(await this.fetch('wait'))
      if (now !== null && (await this.planMove(base.tree, now)) !== undefined) return undefined
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      return undefined
    }
    return `the land ahead no longer tests ${short(base.head)}`
  }

  /**
   * The failure CI read on the tree this land stands on, when the tree under it is green (proven, or what the default branch
   * holds): then the red is this change's, and it leaves the line now. With the tree under it unjudged, nobody can tell.
   */
  private async ownRed({ tree, base }: Standing): Promise<Red | undefined> {
    const red = this.verdicts.read(tree)
    if (!red || red.green) return undefined
    const under = this.verdicts.read(base.tree)
    if (under) return under.green ? red : undefined
    return base.tree === (await this.treeOf(this.origin)) ? red : undefined
  }

  private async judged(head: string, verdict: { green: true } | ({ green: false } & Red)): Promise<void> {
    const tree = await this.treeOf(head)
    if (tree) this.verdicts.write(tree, verdict)
  }

  private async knownRed(head: string): Promise<Red | undefined> {
    const tree = await this.treeOf(head)
    const verdict = tree ? this.verdicts.read(tree) : undefined
    return verdict?.green === false ? verdict : undefined
  }

  private treeOfEntry(entry: string): string | undefined {
    const published = this.line?.headOf(entry)
    return typeof published === 'object' ? published.tree : undefined
  }

  /** Whether this land may merge on a run that was not on its own head. */
  private async joins(): Promise<boolean> {
    const { merger, planOnly, mode, batch } = this.repo
    if (this.options.allowRed || this.options.noCi || planOnly || merger === 'person') return false
    // a clean rebase merges with no run (`disjointRule`), so a run made ahead on stacked lands would spare nothing
    if (batch && mode === 'pr' && !this.adminMerges) return false
    return mode !== 'pr' || (await this.takesTreeProof())
  }

  /**
   * Rebases the change onto the head of the nearest land ahead that takes part, without pushing it: the run is the top's
   * (`runAsTop`). All of it is a guess: a conflict takes this land out of the stack and leaves it where it was.
   */
  private async standOnAhead(line: Line, pr: PullRequest | null): Promise<void> {
    if (!line.held) return
    if (!(await this.joins())) return line.publish('out')
    const branch = this.repo.base
    const stacking = line.ahead.filter((entry) => line.headOf(entry) !== 'out')
    const on = stacking.at(-1)
    // the batch the window is proving and the one run ahead of it
    if (on === undefined || stacking.length >= 2 * MAX_BATCH) return
    const base = line.headOf(on)
    if (typeof base !== 'object' || base.base !== branch || this.tried.has(base.tree)) return
    // a clone of its own has no such commit, and one behind the default branch is about to be rebased itself
    if ((await this.treeOf(base.head)) !== base.tree || !(await this.isAncestor(this.origin, base.head))) return
    if (pr && this.proven === null) return
    const own = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (!own) return
    // an edit made during the wait stays where it is: this is only a guess, and the window's rebase will say so
    if (await this.sh.read(['git', 'status', '--porcelain', '--untracked-files=no'])) return
    const owed = existsSync(await this.owedPath(CHECK_OWED))
    const quit = async (why: string) => {
      this.tried.add(base.tree)
      await this.offAhead(undefined, owed)
      line.publish('out')
      this.out(`ahead: not on top of ${short(base.head)}: ${why}; waiting on ${this.origin}`)
    }
    const made = await this.rebaseOnto(base, own)
    if ('failed' in made) return quit(made.failed)
    const { head } = made
    const tree = await this.treeOf(head)
    if (tree === null || tree === base.tree) return quit('nothing of the change is left there')
    writeFileSync(await this.owedPath(STANDING), `${this.repo.branch}\n${head}\n`)
    this.out(`ahead: ${short(head)} is the change on top of ${short(base.head)}, which the land ahead stands on`)
    this.standing = { on, base, head, tree, owed }
    line.publish({ base: branch, head, tree, under: base.tree })
  }

  /** Whether an early run is still going for a batch that no longer asks for it: the one it ran on top of was red, or changed. */
  private unasked(line: Line, standing: Standing): boolean {
    if (!standing.early || !standing.run || standing.run.green !== undefined) return false
    const batch = line.batch()
    return [batch, batch?.next].every((group) => group?.members.at(-1)?.entry !== line.entry)
  }

  /** The top of a batch runs its standing head (push and CI, or the push repo's check) and writes what it found. */
  private async runAsTop(line: Line, standing: Standing, pr: PullRequest | null): Promise<void> {
    const batch = line.batch()
    const isTop = (group: { members: Batch['members']; verdict?: Batch['verdict'] } | undefined) => {
      const top = group?.members.at(-1)
      return !group?.verdict && top?.entry === line.entry && top.tree === standing.tree
    }
    const current = batch !== undefined && batch.members.length >= 2 && isTop(batch)
    if (!batch || (!current && !isTop(batch.next))) return
    const verdict = (green: boolean, proof?: ProofSource) => {
      line.holdBatch((setBatch) => {
        const now = line.batch()
        if (!now) return false
        const answer = { verdict: green ? ('green' as const) : ('red' as const), proof: green ? proof : undefined }
        // the batch ahead of its turn keeps its answer until it is the one merging
        if (now.next && isTop(now.next)) return setBatch({ ...now, next: { ...now.next, ...answer } })
        // another batch since: this run answers no question any more
        if (!isTop(now)) return false
        const members = new Set(now.members.map((member) => member.entry))
        return setBatch({
          ...now,
          ...answer,
          suspects: green ? now.suspects.filter((entry) => !members.has(entry)) : [...members],
          next: green ? now.next : undefined,
        })
      })
    }
    // this head already ran, for an earlier batch or while this one replaced it: the same tree, the same answer
    if (standing.run) {
      if (standing.run.green !== undefined) verdict(standing.run.green, standing.run.proof)
      return
    }
    // another land already ran CI on this tree and it failed: it is not run again
    if (this.verdicts.read(standing.tree)?.green === false) return verdict(false)
    this.out(
      `ahead: top of ${current ? `${batch.members.length} lands` : `the next batch of ${batch.next?.members.length}`}: ${short(standing.head)} is tested for all of them; ${pr ? 'its CI' : 'its check'} runs while this land waits`,
    )
    if (pr) {
      // on disk before the push: a land killed after it leaves the next one to take the other changes off origin
      await notePushedOver(this.sh, { branch: this.repo.branch, was: this.proven as string, head: standing.head })
      try {
        await this.push(standing.head)
      } catch (error) {
        if (!(error instanceof Refused)) throw error
        this.out(`ahead: ${error.why}`)
        return verdict(false)
      }
    }
    standing.early = !current
    standing.run = this.startRun(standing, pr, verdict)
  }

  /** The run of a standing head, beside the wait: its own shell, so it can be stopped alone. */
  private startRun(
    standing: Standing,
    pr: PullRequest | null,
    verdict: (green: boolean, proof?: ProofSource) => void,
  ): Run {
    let cancelled = false
    let child: Parameters<Held['track']>[0]
    const shell = new Shell(this.sh.cwd, this.sh.io)
    shell.held = {
      stopped: () => (cancelled ? 'SIGTERM' : undefined),
      track: (next) => {
        child = next
      },
    }
    const runner = new Lander(shell, this.repo, this.options)
    runner.topRef = this.line?.ref
    const run: Run = {
      green: undefined,
      done: Promise.resolve(),
      cancel: () => {
        cancelled = true
        if (child) signalGroup(child, 'SIGTERM')
        runner.wake?.()
      },
    }
    const settle = (proof: ProofSource | null, why?: string) => {
      run.green = proof !== null && !cancelled
      run.proof = proof ?? undefined
      if (cancelled) return
      if (why) this.out(`ahead: ${why}`)
      verdict(run.green, run.proof)
    }
    this.run = run
    run.done = runner.prove(standing.head, pr).then(
      (proof) => settle(proof),
      (error: unknown) =>
        settle(null, error instanceof Refused ? error.why : error instanceof Error ? error.message : String(error)),
    )
    return run
  }

  /** The run on a standing head: its CI for a pull request, else the check a moved head of a push repo owes. */
  private async prove(head: string, pr: PullRequest | null): Promise<ProofSource | null> {
    if (pr) {
      if ((await this.ci(pr, head)) !== null) return null
      return (await this.provenOnHosts(head)) ? 'step-hosts' : 'run'
    }
    await this.checkMoved('on top of the land ahead', 'line')
    // a check that changed tracked files, or an edit beside it: what it read is not the tree
    return (await this.sh.read(['git', 'status', '--porcelain', '--untracked-files=no'])) === '' ? 'run' : null
  }

  /** The change of `own` replayed on the head ahead by the rebase of the window itself, on a detached HEAD, its records dropped after. */
  private async rebaseOnto(ahead: StandingHead, own: string): Promise<{ head: string } | { failed: string }> {
    writeFileSync(await this.owedPath(STANDING), `${this.repo.branch}\n`)
    const off = await this.sh.run(['git', 'checkout', '--quiet', '--detach', own])
    if (off.code !== 0) return { failed: lastLines(off.err || off.out) }
    const { renamed, regenerated, keptByRegeneration, moved, rebaseMoved, head } = this
    const before = { renamed, regenerated, keptByRegeneration, moved, rebaseMoved, head }
    // a remote-tracking name: the repo's own `merge-renumber` reads `origin/<base>`
    const onto = `factory-ahead-${process.pid}`
    const ref = `refs/remotes/origin/${onto}`
    try {
      const named = await this.sh.run(['git', 'update-ref', ref, ahead.head])
      if (named.code !== 0) return { failed: lastLines(named.err) }
      this.onto = onto
      return { head: (await this.rebase('line', ahead.head)).head }
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      return { failed: error.why }
    } finally {
      this.onto = undefined
      Object.assign(this, before)
      await this.sh.run(['git', 'update-ref', '-d', ref])
    }
  }

  /** The work tree back on the branch; `head` is the standing head it was on, when one was made. */
  private async offAhead(head: string | undefined, owed: boolean): Promise<void> {
    await backToBranch(this.sh)
    if (!owed) rmSync(await this.owedPath(CHECK_OWED), { force: true })
    // the check on that head may have installed its lockfile's packages
    if (head && (await this.lockfileMovedSince(head))) writeFileSync(await this.owedPath(INSTALL_OWED), '')
    this.lookedAt = 0
  }

  /** Drops the proof on top of the land ahead: its run is stopped and the branch stands on the default branch again. */
  private async standDown(): Promise<void> {
    const { standing } = this
    if (!standing) return
    this.standing = undefined
    this.line?.publish(undefined)
    const early = standing.early === true && standing.run !== undefined && standing.run.green === undefined
    standing.run?.cancel()
    await standing.run?.done
    await this.offAhead(standing.head, standing.owed)
    if (early) await this.cancelForgeRuns(standing.head)
  }

  /** A run made ahead of its turn answers nobody once dropped, so its CI on the forge ends with it. */
  private async cancelForgeRuns(head: string): Promise<void> {
    if (this.repo.mode !== 'pr') return
    this.out(`ahead: the run made ahead on ${short(head)} is dropped: its run is cancelled`)
    const read = await this.headRuns(head)
    if ('error' in read) {
      this.out(`ci: the runs of ${short(head)} cannot be read, none is cancelled: ${read.error}`)
      return
    }
    await this.cancelRuns(read.runs.filter((run) => run.status !== 'completed').map((run) => run.databaseId))
  }

  /**
   * After the wait or the window: nothing of the land ahead stays in the work tree, and none on the pull request that did not
   * merge. Best effort: a rerun does both again.
   */
  async leave(): Promise<void> {
    try {
      await this.standDown()
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      reportRefusal(this.sh.io, error)
    }
    // a run the window took over and never came to use, else the process would live on with it
    this.run?.cancel()
    await this.run?.done
    await restoreOrigin(this.sh)
    // after the window is released: the runs of a head this land pushed and merged without CI
    if (this.lateRuns) await this.cancelLateRuns(this.lateRuns)
  }

  /**
   * Whether the base takes a merge of a head with no checks of its own. A required status check is read on the head's sha,
   * so a proof of its tree would be refused there and the run thrown away. Unreadable is no.
   */
  private async takesTreeProof(): Promise<boolean> {
    if (this.treeProof !== undefined) return this.treeProof
    const at = `repos/{owner}/{repo}`
    const base = encodeURIComponent(this.repo.base)
    const ruled = await this.sh.gh(['gh', 'api', `${at}/rules/branches/${base}?per_page=100`])
    const rules = ruled.code === 0 ? json<{ type?: string }[]>(ruled.out) : null
    const branch = await this.sh.gh(['gh', 'api', `${at}/branches/${base}`])
    const read =
      branch.code === 0
        ? json<{ protection?: { required_status_checks?: { contexts?: string[]; enforcement_level?: string } } }>(
            branch.out,
          )
        : null
    const required = read?.protection?.required_status_checks
    const known = (Array.isArray(rules) || NO_RULES_ON_PLAN.test(ruled.err + ruled.out)) && read !== null
    this.treeProof =
      known &&
      !(Array.isArray(rules) && rules.some((rule) => rule.type === 'required_status_checks')) &&
      !((required?.contexts?.length ?? 0) > 0 && required?.enforcement_level !== 'off')
    if (!this.treeProof)
      this.out(
        `ahead: ${known ? `${this.repo.base} requires a status check on the merged head itself` : `the rules of ${this.repo.base} cannot be read`}: nothing is proven before the window`,
      )
    return this.treeProof
  }

  /**
   * In the window, before its rebase: the standing head made on top of the land ahead, when the default branch now has the
   * tree it was stacked on. The branch is checked out again, so the rebase that follows drops the commits of the land ahead.
   */
  private async takeStanding(): Promise<Standing | undefined> {
    const { standing } = this
    if (!standing) return undefined
    const now = await this.treeOf(await this.fetch('rebase'))
    if (now === null || (await this.planMove(standing.base.tree, now)) === undefined) {
      this.out(
        `ahead: ${this.origin} is not the tree ${short(standing.base.head)} had: what was stacked on it is dropped`,
      )
      await this.standDown()
      return undefined
    }
    // a check runs in this work tree, so it ends before the branch comes back
    if (this.repo.mode === 'push' && standing.run) await this.settled(standing.run)
    this.standing = undefined
    await this.offAhead(standing.head, standing.owed)
    return standing
  }

  /** The run this land began as the top, still going in its window: waited for where it can still count, else stopped. */
  private async ownRun(run: Run, standing: Standing, head: string, tree: string | null): Promise<void> {
    if (tree !== standing.tree) {
      this.out(`ahead: ${short(head)} is not the tree ${short(standing.head)} proved: it runs again`)
    } else if (this.proven === null || !(await this.disjointOnce(this.proven, head))) {
      this.out(`ahead: ${short(head)} has the tree of ${short(standing.head)}: waiting for that run`)
      this.line?.awaitOwnRun()
      return this.settled(run)
    }
    run.cancel()
  }

  private async settled(run: Run): Promise<void> {
    while (run.green === undefined) {
      if (this.stopped() !== null) run.cancel()
      await Promise.race([run.done, sleep(500)])
    }
  }

  /** The batch of the line that holds this land at this tree, with every later member still standing where it was. */
  private batchOf(line: Line, tree: string): Batch | undefined {
    const batch = line.batch()
    if (!batch || batch.base !== this.repo.base) return undefined
    const own = batch.members.findIndex((member) => member.entry === line.entry)
    if (own === -1 || batch.members[own]?.tree !== tree) return undefined
    const later = batch.members.slice(own + 1)
    return later.every((member) => this.treeOfEntry(member.entry) === member.tree) ? batch : undefined
  }

  /**
   * The lands behind (behind `after`, when given) that are stacked on `tree`, in line order; `ready` says no land behind is
   * still to stack.
   */
  private stackedOn(
    line: Line,
    tree: string,
    { after, limit = MAX_BATCH - 1 }: { after?: string; limit?: number } = {},
  ): { members: Batch['members']; ready: boolean } {
    const members: Batch['members'] = []
    let under = tree
    const behind = line.behind()
    for (const entry of after === undefined ? behind : behind.slice(behind.indexOf(after) + 1)) {
      if (members.length >= limit) break
      const published = line.headOf(entry)
      if (published === 'out') continue
      if (published?.under !== under || published.base !== this.repo.base) return { members, ready: false }
      members.push({ entry, tree: published.tree })
      under = published.tree
    }
    return { members, ready: true }
  }

  /** Whether a land a batch let go past still waits: no other batch passes it again, so the window goes to it first. */
  private passedAhead(line: Line): boolean {
    return line.passed().some((entry) => entry !== line.entry && line.live(entry))
  }

  /** The lands a batch of `members` lets go past: the older ones it does not hold, and the out ones stacked over. */
  private passedBy(line: Line, members: readonly { entry: string }[]): string[] {
    const behind = line.behind()
    const last = members.at(-1)?.entry
    const stackedOver = behind.slice(0, Math.max(0, behind.indexOf(last ?? '')))
    const older = line.ahead.filter((entry) => !members.some((member) => member.entry === entry))
    return [...older, ...stackedOver.filter((entry) => line.headOf(entry) === 'out')].filter((entry) =>
      line.live(entry),
    )
  }

  /**
   * The holder of the window declares whom the next run proves: itself and the lands stacked on it, unless a batch is still
   * merging behind it. A red run halves the batch until the land that breaks it runs alone. True when one was declared.
   */
  private declare(line: Line, tree: string): boolean {
    return line.holdBatch((setBatch) => this.declareHeld(line, tree, setBatch))
  }

  private declareHeld(line: Line, tree: string, setBatch: SetBatch): boolean {
    const standing = this.batchOf(line, tree)
    if (standing && standing.verdict !== 'red' && standing.members.at(-1)?.entry !== line.entry) return false
    // the lands a batch let go past wait for their window before another batch passes them: each is passed once
    if (this.passedAhead(line) && standing?.verdict !== 'red') return false
    const suspects = (line.batch()?.suspects ?? []).filter((entry) => line.live(entry))
    const limit = suspects.includes(line.entry) ? Math.ceil(suspects.length / 2) : MAX_BATCH
    const members = [{ entry: line.entry, tree }, ...this.stackedOn(line, tree).members].slice(0, limit)
    if (members.length < 2 && suspects.length === 0) return false
    if (!setBatch({ base: this.repo.base, members, suspects })) return false
    line.recordPassed(this.passedBy(line, members))
    return members.length >= 2
  }

  /**
   * While the batch of this window is proven or merging, the lands stacked on its top form the next one, whose top runs at
   * once: one batch ahead. Not while a red run is looked into, nor past a land a batch already let go past.
   */
  private declareNext(line: Line, tree: string): void {
    line.holdBatch((setBatch) => {
      const batch = this.batchOf(line, tree)
      if (!batch || batch.next || batch.verdict === 'red' || batch.suspects.length > 0) return false
      const top = batch.members.at(-1)
      if (!top || this.passedAhead(line)) return false
      const { members, ready } = this.stackedOn(line, top.tree, { after: top.entry, limit: MAX_BATCH })
      if (members.length === 0) return false
      this.nextSince ??= Date.now()
      if (!ready && members.length < MAX_BATCH && Date.now() - this.nextSince < this.gatherMs) return false
      if (!setBatch({ ...batch, next: { members } })) return false
      this.nextSince = undefined
      return true
    })
  }

  /**
   * The top of a green batch is merging: the one run ahead takes its place, with whatever its run has said. False: there is
   * none, or a member left or restacked, or a land it passed is waiting.
   */
  private promote(line: Line, tree: string): boolean {
    return line.holdBatch((setBatch) => this.promoteHeld(line, tree, setBatch))
  }

  private promoteHeld(line: Line, tree: string, setBatch: SetBatch): boolean {
    // read again here: the run ahead may have written its verdict since the caller looked
    const batch = this.batchOf(line, tree)
    const next = batch?.next
    if (!batch || !next || this.passedAhead(line)) return false
    let under = tree
    for (const member of next.members) {
      const published = line.headOf(member.entry)
      if (typeof published !== 'object' || published.tree !== member.tree || published.under !== under) return false
      under = member.tree
    }
    const suspects = next.verdict === 'red' ? next.members.map((member) => member.entry) : []
    if (!setBatch({ ...next, base: batch.base, suspects })) return false
    line.recordPassed(this.passedBy(line, next.members))
    return true
  }

  /** Whether this window would run CI or the check on `head`: else there is nothing a batch could spare. */
  private async needsRun(head: string): Promise<boolean> {
    if (this.repo.mode === 'pr') return this.proven !== head
    if (this.rebaseMoved) return true
    return existsSync(await this.owedPath(CHECK_OWED)) || existsSync(await this.owedPath(INSTALL_OWED))
  }

  /**
   * In the window, after its rebase: whether a run on top of this land has proven `tree`, the one it is about to merge into
   * the default branch (or that tree before a move of the plan folder, `carriedProof`), with those behind it. Waits for the lands behind to stack and for the top's run. False: this land's own
   * run proves it.
   */
  private async batchProof(line: Line, tree: string, head: string): Promise<boolean> {
    if (!(await this.joins())) return false
    const asked = Date.now()
    let said = false
    // the rule reads git and gh, so it is asked once; every pass after the first sleeps, whatever brought it round
    let disjoint: boolean | undefined
    for (let pass = 0; this.stopped() === null; pass++) {
      if (pass > 0) await sleep(this.pollBatchMs)
      const batch = this.batchOf(line, tree)
      // a batch of one with a verdict is one that ran ahead
      if (batch?.verdict === 'green') {
        const top = batch.members.at(-1)?.entry === line.entry
        const via = batch.proof === 'step-hosts' ? 'the step hosts' : 'the run'
        this.proofWord = batch.proof === 'step-hosts' ? 'step-hosts' : top ? 'proven-tree' : 'batch-tree'
        this.out(
          `ci: ${this.proofWord}: ${short(head)} is proven by ${via} on the last of ${batch.members.length} lands`,
        )
        // the batch run ahead takes over, else the next one may start its run while this one merges
        if (!top) this.declareNext(line, tree)
        else if (!this.promote(line, tree)) this.declare(line, tree)
        return true
      }
      if (!(await this.needsRun(head))) return false
      // this land's own green run, or `make merge-disjoint`, already clears the head: no batch is declared for it
      disjoint ??= this.proven !== null && (await this.disjointOnce(this.proven, head))
      if (disjoint) return false
      if (batch && batch.verdict !== 'red' && batch.members.length >= 2) {
        // its own run ended without a verdict, or never started: nobody else will write one
        if (batch.members.at(-1)?.entry === line.entry) return false
        if (!said) this.out(`ahead: ${short(head)} waits for the run on the top of ${batch.members.length} lands`)
        said = true
        this.declareNext(line, tree)
        continue
      }
      // a batch whose member left or restacked proves nothing: its file goes, and with it the order it set
      if (!batch)
        line.holdBatch(
          (setBatch) =>
            !this.batchOf(line, tree) &&
            line.batch()?.members.some((member) => member.entry === line.entry) === true &&
            setBatch(undefined),
        )
      // the lands a batch let go past go first: no batch is gathered for a window that declare would refuse
      if (batch?.verdict !== 'red' && this.passedAhead(line)) return false
      const { members, ready } = this.stackedOn(line, tree)
      const waiting = !ready && members.length < MAX_BATCH - 1 && Date.now() - asked < this.gatherMs
      if (waiting) continue
      if (!this.declare(line, tree)) return false
    }
    return false
  }

  /**
   * When the default branch moved during the wait, rebase again and check the new range's review.
   * A conflict or a range that needs a review ends the wait at once (the lead answers it now, not after the rest of the
   * queue, and not while holding the window); a failed fetch or a failed review read is a blip and waits on.
   */
  private async followBase(): Promise<number | undefined> {
    if (Date.now() - this.lookedAt < this.rebasePollMs) return undefined
    this.lookedAt = Date.now()
    try {
      const sha = await this.fetch('wait')
      if (sha === this.seen) return undefined
      const { base } = await this.rebase('line', sha)
      await this.review(base, 'wait')
      // set only once the range is checked, so a failed read is read again on the next look
      this.seen = base
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      if (error.step === 'wait') return undefined
      this.noteRefusal(error)
      reportRefusal(this.sh.io, error)
      return 1
    }
    return undefined
  }

  private get origin() {
    return `origin/${this.onto ?? this.repo.base}`
  }

  private async fetch(step: string): Promise<string> {
    const command = ['git', 'fetch', '--quiet', 'origin', this.repo.base]
    const options = { env: { LC_ALL: 'C' } }
    // another fetch or push of this checkout moved or held the ref meanwhile: a moment later it reads
    const fetched = await this.sh.retried(
      () => this.sh.run(command, options),
      (failed) => failed.err.includes(`cannot lock ref 'refs/remotes/origin/${this.repo.base}'`),
    )
    const sha = await this.sh.read(['git', 'rev-parse', this.origin])
    if (fetched.code !== 0 || !sha)
      throw new Refused(
        step,
        `git fetch origin ${this.repo.base} failed: ${lastLines(fetched.err || fetched.out)}`,
        'factory land again',
      )
    return sha
  }

  /** Step 2: the branch on top of the default branch; the plan merge driver resolves an append-only plan file. */
  private async rebase(landing: Landing, fetched?: string): Promise<{ base: string; head: string }> {
    const base = fetched ?? (await this.fetch('rebase'))
    if (await this.isAncestor(this.origin, 'HEAD')) {
      this.out(`rebase: already on ${this.origin} (${short(base)})`)
    } else {
      const started = await this.sh.read(['git', 'rev-parse', 'HEAD'])
      const regenerates = hasRegenerateRule(this.repo.root)
      await this.refuseDirty()
      await this.undoRenames()
      const range = await this.rebaseRange()
      const from = range.includes('--onto')
        ? range.at(-1)
        : await this.sh.read(['git', 'merge-base', this.origin, 'HEAD'])
      const old = await this.sh.read(['git', 'rev-parse', 'HEAD'])
      const records = from && old ? await recordsInConflict(this.sh, this.repo.root, { from, old, onto: base }) : []
      for (const record of records.filter((found) => !found.bin))
        this.out(`rebase: ${record.path} changed on both sides and no basalt-ui is installed to rewrite it`)
      const rewritten = records.filter((found) => found.bin)
      const driver = [
        ...(regenerates ? [...GENERATED_DRIVER, ...BLOCKS_DRIVER] : []),
        ...(rewritten.length > 0 ? await recordDriver(this.sh, this.repo.root, rewritten) : []),
      ]
      const ran = await this.sh.run(['git', ...PLAN_DRIVER, ...driver, 'rebase', ...range])
      if (ran.code !== 0) {
        await this.sh.run(['git', 'rebase', '--abort'])
        throw new Refused(
          'rebase',
          `the rebase onto ${this.origin} stopped on a conflict, and was aborted: ${lastLines(ran.out + ran.err)}`,
          `git ${regenerates ? `${shellWords([...GENERATED_DRIVER, ...BLOCKS_DRIVER])} ` : ''}rebase ${range.join(' ')}, resolve the conflict, ${this.resolutionCheck}, then factory land again (a resolution that only settles each conflict as one side or both keeps its review: always for one commit, for several only under the squash method)`,
        )
      }
      // no merge base reads as a failed comparison: the branch goes back
      if (range.includes(KEEP_MERGES) && old) await this.keptWhatMergesHeld(from ?? '', base, old, driver)
      if (from && old) this.moved ??= { from, head: old }
      // owed before anything below can refuse: a rerun finds the head already on the base and would push it unchecked
      if (this.repo.mode === 'push') writeFileSync(await this.owedPath(CHECK_OWED), '')
      // the report names the head the branch sits at, even when the plan check below refuses
      this.head = (await this.sh.read(['git', 'rev-parse', 'HEAD'])) ?? this.head
      const attributes = join(this.repo.root, '.gitattributes')
      if (existsSync(attributes) && /\smerge=plan\b/.test(readFileSync(attributes, 'utf8'))) {
        const check = await this.sh.run(['factory', 'plan', 'check'])
        if (check.code !== 0)
          throw new Refused(
            'rebase',
            `factory plan check failed after the rebase: ${lastLines(check.out + check.err)}`,
            'fix the plan file, commit, then factory land again',
          )
      }
      this.out(`rebase: onto ${this.origin} (${short(base)})`)
      this.rebaseMoved = true
      if (await this.lockfileMovedSince(old)) writeFileSync(await this.owedPath(INSTALL_OWED), '')
      const renamedBefore = this.renamed
      if (!this.repo.planFiles) await this.renumber(range)
      if (!this.repo.planFiles && (regenerates || rewritten.length > 0) && from && old) {
        const record =
          this.regenerated?.head === started ? this.regenerated : { from, tip: old, head: old, renames: [] }
        // the record is rewritten by the basalt-ui the rebased lockfile pins
        if (rewritten.length > 0) await this.installLocked()
        const renames = this.renamed === renamedBefore ? [] : (this.renamed?.map ?? [])
        await this.regenerate(record, renames, { rule: regenerates, records: rewritten })
      }
    }
    const head = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (!head) throw new Refused('rebase', 'HEAD cannot be read', 'git status, then factory land again')
    this.head = head
    return { base, head }
  }

  /** The tree was clean at the start; an edit made during a wait is the lead's, and a rebase (or `undoRenames`) may not take it. */
  private async refuseDirty(): Promise<void> {
    const dirty = await this.sh.read(['git', 'status', '--porcelain', '--untracked-files=no'])
    if (dirty === '') return
    throw new Refused(
      'rebase',
      dirty === null
        ? 'git status cannot be read before the rebase'
        : `the worktree has uncommitted changes: ${dirty
            .split('\n')
            .map((line) => line.trim().replace(/^\S+\s+/, ''))
            .join(', ')}`,
      'commit them, then factory land again',
    )
  }

  /** After a rebase: the generated files rebuilt and committed, and the record the review check reads. */
  private async regenerate(
    record: Regenerated,
    renames: [string, string][],
    sources: Parameters<typeof regenerate>[2],
  ): Promise<void> {
    const made = await regenerate(this.sh, this.repo.root, sources)
    if ('failed' in made)
      throw new Refused(
        'rebase',
        made.failed,
        `${sources.rule ? 'make merge-regenerate' : 'basalt-ui lint --stats'}, commit what it wrote, /review the range --min standard, then factory land again`,
      )
    const head = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (!head) return
    this.head = head
    this.regenerated = { ...record, head, renames: chainRenames(record.renames, renames) }
    writeRegenerated(this.regeneratedFile, this.regenerated)
    if (made.files.length > 0) this.out(`rebase: regenerated and committed ${made.files.join(', ')}`)
  }

  /** Whether only generated files tell the head from the reviewed range replayed on the base. */
  private async onlyRegenerated(base: string, readStep: string): Promise<boolean> {
    const kept = this.regenerated
    // head === tip: land made nothing of the range, so the other checks of the review speak
    if (!kept || kept.head !== this.head || kept.head === kept.tip) return false
    if ((await this.uncovered(`${kept.from}..${kept.tip}`, readStep)).length > 0) return false
    return differsByGeneratedOnly(this.sh, this.repo.root, base, kept)
  }

  /**
   * After a rebase: the repo's `make merge-renumber` names the migrations whose numbers master took meanwhile (`<from> <to>`
   * per line; a repo without the rule has none). They are renamed inside the branch's commits, each commit that holds the file
   * amended by a `git rebase --exec`, so no extra commit and no rename-only change enters the range; the review check then
   * accepts the commits as the reviewed ones (`onlyRenamed`). A failed read or rename leaves the branch as rebased: the merge
   * guard refuses the number, as it did before.
   */
  private async renumber(range: string[]): Promise<void> {
    const ran = await this.sh.run(['make', '-C', this.repo.root, '-s', 'merge-renumber'], {
      env: { LC_ALL: 'C', MERGE_GUARD_BASE: this.onto ?? this.repo.base },
    })
    if (ran.code !== 0) {
      if (!NO_RENUMBER_RULE.test(ran.err + ran.out))
        this.out(`rebase: make merge-renumber failed, the numbers stay: ${lastLines(ran.err || ran.out)}`)
      return
    }
    const map = ran.out
      .split('\n')
      .map((line) => RENAME_LINE.exec(line.trim()))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m): [string, string] => [m[1] as string, m[2] as string])
    if (map.length === 0) return
    const pre = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (!pre) return
    const exec = map
      .map(([from, to]) => `if [ -e ${from} ]; then git mv ${from} ${to} && git commit -q --amend --no-edit; fi`)
      .join('; ')
    const moved = await this.sh.run(['git', ...PLAN_DRIVER, 'rebase', '--exec', exec, ...range])
    if (moved.code !== 0) {
      await this.sh.run(['git', 'rebase', '--abort'])
      this.out(
        `rebase: renaming ${map.map(([from]) => from).join(', ')} stopped (${lastLines(moved.out + moved.err)}), the numbers stay`,
      )
      return
    }
    const head = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (!head) return
    this.head = head
    this.renamed = { pre, head, map }
    this.keepRenamed(this.renamed)
    this.out(
      `rebase: master took the number of ${map.length} migration(s); renamed ${map.map(([from, to]) => `${from.split('/').pop()} to ${to.split('/').pop()}`).join(', ')}`,
    )
  }

  /**
   * Before a rebase onto a base that moved again: the branch at `pre` (the reviewed commits, rebased) when it is still the
   * renamed head this land left, so the new rebase starts from commits agw matches and renames them afresh. Any other head
   * (a commit the lead made since) drops the record.
   */
  private async undoRenames(): Promise<void> {
    const kept = this.renamed
    if (!kept) return
    const head = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    const known = await this.sh.read(['git', 'rev-parse', '-q', '--verify', `${kept.pre}^{commit}`])
    if (head === kept.head && known) {
      await this.sh.run(['git', 'reset', '--hard', '--quiet', kept.pre])
      this.out(`rebase: back on ${short(kept.pre)}, the head before the migration renames, to rebase it again`)
    }
    this.renamed = undefined
  }

  /**
   * Whether the head is the rebased, reviewed range with nothing but the recorded migration renames changed: `pre` is
   * covered, and commit by commit (same subjects, same count) each pair differs by those renames at 100% similarity and
   * nothing else.
   */
  private async onlyRenamed(base: string, readStep: string): Promise<boolean> {
    const kept = this.renamed
    if (!kept || kept.head !== this.head) return false
    const list = async (tip: string) =>
      (await this.sh.read(['git', 'rev-list', '--reverse', `${base}..${tip}`]))?.split('\n').filter(Boolean)
    const [before, after] = [await list(kept.pre), await list(kept.head)]
    if (!before || !after || before.length === 0 || before.length !== after.length) return false
    const allowed = new Set(kept.map.map(([from, to]) => `${from}\0${to}`))
    for (const [i, a] of before.entries()) {
      const b = after[i] as string
      const subjects = [
        await this.sh.read(['git', 'log', '-1', '--format=%s', a]),
        await this.sh.read(['git', 'log', '-1', '--format=%s', b]),
      ]
      if (subjects[0] === null || subjects[0] !== subjects[1]) return false
      const diff = await this.sh.read(['git', 'diff', '-z', '--name-status', '--find-renames=100%', a, b])
      if (diff === null) return false
      const parts = diff.split('\0').filter(Boolean)
      for (let at = 0; at < parts.length; at += 3)
        if (!/^R100$/.test(parts[at] ?? '') || !allowed.has(`${parts[at + 1]}\0${parts[at + 2]}`)) return false
    }
    return (await this.uncovered(`${base}..${kept.pre}`, readStep)).length === 0
  }

  private async isAncestor(commit: string, of: string): Promise<boolean> {
    return (await this.sh.run(['git', 'merge-base', '--is-ancestor', commit, of])).code === 0
  }

  /**
   * What `git rebase` is told. A branch that goes on from a merged pull request's head, which the base does not hold (a
   * squash or a rebase merge), replays only what follows that head: the landed commits would conflict with their squash.
   */
  private async rebaseRange(): Promise<string[]> {
    const merged = this.mergedHead
    const onto =
      merged && (await this.isAncestor(merged, 'HEAD')) && !(await this.isAncestor(merged, this.origin))
        ? ['--onto', this.origin, merged]
        : [this.origin]
    return (await this.carriesMerge(onto.at(-1) as string)) ? [KEEP_MERGES, ...onto] : onto
  }

  /**
   * Whether the commits to replay hold a merge that brings in history the base lacks (a side branch, an imported
   * repository): a plain rebase would flatten it. A merge of the base into the branch brings none, so alone it is
   * dropped; beside one that does, every merge is kept.
   */
  private async carriesMerge(upstream: string): Promise<boolean> {
    const merges = await this.sh.read(['git', 'rev-list', '--merges', '--parents', `${upstream}..HEAD`])
    if (merges === null)
      throw new Refused('rebase', 'the commits of the branch cannot be read', 'git status, then factory land again')
    for (const line of merges.split('\n').filter(Boolean))
      for (const parent of line.split(' ').slice(2)) if (!(await this.isAncestor(parent, this.origin))) return true
    return false
  }

  /**
   * `git rebase --rebase-merges` makes each merge anew: what the merge commit itself held (a hand resolution, an edit,
   * files placed under a prefix by `read-tree`) is silently gone. The head must hold the old head's change replayed on
   * the base, else the branch goes back.
   */
  private async keptWhatMergesHeld(from: string, base: string, old: string, driver: readonly string[]): Promise<void> {
    const expected = await this.sh.read([
      'git',
      ...PLAN_DRIVER,
      ...driver,
      'merge-tree',
      '--write-tree',
      `--merge-base=${from}`,
      base,
      old,
    ])
    if (expected !== null && expected === (await this.sh.read(['git', 'rev-parse', 'HEAD^{tree}']))) return
    await this.sh.run(['git', 'reset', '--hard', '--quiet', old])
    throw new Refused(
      'rebase',
      `the rebase onto ${this.origin} made the merge commits anew and the result is not the branch's change, so it was undone: a merge commit holds content of its own`,
      `git rebase --rebase-merges ${this.origin}, put back what the merge held (git show --remerge-diff <merge>), ${this.resolutionCheck}, /review the range --min standard, then factory land again`,
    )
  }

  /**
   * Whether HEAD has commits a merged pull request did not land: none when HEAD is its head or behind it, or when the
   * base and that head hold all of HEAD.
   */
  async holdsUnlanded(pr: PullRequest): Promise<boolean> {
    if (await this.isAncestor('HEAD', pr.headRefOid)) return false
    const known = () => this.sh.read(['git', 'rev-parse', '-q', '--verify', `${pr.headRefOid}^{commit}`])
    // a head GitHub moved (an updated branch) is on no local ref; GitHub keeps it under the pull request's own
    if ((await known()) === null) {
      await this.sh.run(['git', 'fetch', '--quiet', 'origin', `refs/pull/${pr.number}/head`])
      if (await this.isAncestor('HEAD', pr.headRefOid)) return false
    }
    await this.fetch('pr')
    const unread = (await known()) === null
    const landed = unread ? [this.origin] : [this.origin, pr.headRefOid]
    const count = await this.sh.read(['git', 'rev-list', '--count', 'HEAD', '--not', ...landed])
    if (count === '0') return false
    // without the merged head, the commits it landed would be replayed onto their own squash
    if (unread || count === null)
      throw new Refused(
        'pr',
        `#${pr.number} is merged, and what HEAD has beyond its head ${short(pr.headRefOid)} cannot be read`,
        `git fetch origin refs/pull/${pr.number}/head, then factory land again`,
      )
    return true
  }

  /**
   * Step 3: every commit of the range that needs a review (standard or deep) sits under one. `readStep` names the step of a
   * read that failed; a verdict that refuses is always the `review` step.
   */
  async review(base: string, readStep = 'review'): Promise<void> {
    const uncovered = await this.uncovered(`${base}..HEAD`, readStep)
    if (uncovered.length === 0) {
      this.moved = undefined
      // this head is reviewed itself: a later rebase starts its record from it
      this.regenerated = undefined
      this.keptByRegeneration = false
      writeRegenerated(this.regeneratedFile, undefined)
      this.out('review: every commit that needs a review has one')
      return
    }
    if (await this.onlyRenamed(base, readStep)) {
      this.moved = undefined
      if (this.renamed) {
        const { pre, head, map } = this.renamed
        this.accept({ from: base, tip: pre, head, base, renames: map })
      }
      this.out(
        `review: the migration renames are the only change since the reviewed head ${short(this.renamed?.pre ?? '')}: its review stands (git range-diff ${base}..${this.renamed?.pre} ${base}..HEAD)`,
      )
      return
    }
    if (await this.onlyRegenerated(base, readStep)) {
      this.moved = undefined
      this.keptByRegeneration = true
      if (this.regenerated) this.accept({ ...this.regenerated, base })
      this.out(
        `review: generated files are the only change since the reviewed head ${short(this.regenerated?.tip ?? '')}: its review stands (git range-diff ${this.regenerated?.from}..${this.regenerated?.tip} ${base}..HEAD)`,
      )
      return
    }
    if (uncovered.every((commit) => commit.reason === 'stale' || commit.subject === REGENERATE_SUBJECT)) {
      const resolved = await this.resolvedConflicts(base, readStep)
      if (resolved) {
        this.moved = undefined
        if (this.resolved) this.accept({ kind: 'resolution', tip: this.resolved, base, head: this.head })
        this.out(
          `review: a conflict-only resolution keeps the review of the pushed tip: it is the reviewed change replayed on the base, each conflict settled as one side or both (${resolved.files.join(', ')}); read it with git range-diff ${resolved.compare}`,
        )
        return
      }
    }
    const stale = uncovered.filter((commit) => commit.reason === 'stale')
    const cause = stale.length > 0 ? `. ${await this.staleCause(stale)}` : ''
    const blocked = uncovered.some((commit) => commit.reason === 'open-important')
    const list = uncovered.map((c) =>
      `${short(c.sha)} (${c.required}${c.reason ? `, ${c.reason}` : ''}) ${c.subject ?? ''}`.trim(),
    )
    const next = `/review ${base}..HEAD --thread ${this.repo.thread}${stale.length > 0 ? '-rebase' : ''} --min standard, then factory land again`
    throw new Refused(
      'review',
      `${uncovered.length} commit(s) need a review: ${list.join('; ')}${cause}`,
      blocked
        ? `${next}; if the thread answers needs-human, dispose the fixed findings and run it again (the verify round); refused or needs-human again: step back and review the whole range on /review ${base}..HEAD --thread ${this.repo.thread}-redesign --min standard`
        : next,
    )
  }

  /** Records a review this land kept, so the ship's review read can check it again (`AcceptedReview`). */
  private accept(record: AcceptedReview): void {
    if (this.repo.tip) keepAccepted(`${this.repo.tip}${ACCEPTED_DRIFT_SUFFIX}`, record)
  }

  /**
   * The files a hand-resolved rebase conflict changed, when that is all that differs: agw matches a review by patch, so a
   * resolution makes every commit it touched stale, though it adds nothing the resolved hunks do not show. The reviewed
   * version is the tip last pushed to the pull request's branch (a push needs a review). The range counts as the reviewed
   * one when that tip's range is covered and `conflictOnly` holds. Null when the range is not that (a clean rebase agw
   * refused is agw's to say). A failed agw read on the tip's range refuses, as every review read does.
   */
  private async resolvedConflicts(
    base: string,
    readStep: string,
  ): Promise<{ files: string[]; compare: string } | null> {
    if (this.repo.mode !== 'pr') return null
    // once accepted, the same tip stays the reviewed one: the push and a later rebase move the branch off it
    // (an earlier run that accepted one left it in a file, for a land run again after a red CI or a refused merge)
    const kept = this.resolved ?? this.keptTip()
    const tip =
      kept ?? (await this.sh.read(['git', 'ls-remote', 'origin', `refs/heads/${this.repo.branch}`]))?.split(/\s/)[0]
    if (!tip || tip === this.head) return null
    const known = () => this.sh.read(['git', 'rev-parse', '-q', '--verify', `${tip}^{commit}`])
    if ((await known()) === null) {
      await this.sh.run(['git', 'fetch', '--quiet', 'origin', `refs/heads/${this.repo.branch}`])
      if ((await known()) === null) return null
    }
    const found = await conflictOnly(this.sh, this.repo.root, { base, tip, head: this.head })
    if (!found) return null
    // only the final tree is compared: that is what a squash lands; a rebase or a merge lands each commit as it stands
    if (found.several) {
      try {
        if ((await this.method()) !== 'squash') return null
      } catch (error) {
        if (!(error instanceof Refused)) throw error
        return null
      }
    }
    if (!kept && (await this.uncovered(`${found.mb}..${tip}`, readStep)).length > 0) return null
    this.resolved = tip
    this.keepTip(tip)
    return { files: found.files, compare: `${found.mb}..${tip} ${base}..HEAD` }
  }

  /**
   * What made `stale` commits stale. agw matches a rebased commit to its review by patch and by replaying the reviewed
   * change, so a conflict-free rebase keeps it. When this run rebased, agw is asked about the range as it stood before:
   * a commit (by subject) uncovered there too was stale already, any other lost its review to the rebase.
   */
  private async staleCause(stale: CoveredCommit[]): Promise<string> {
    const jobs = [...new Set(stale.flatMap((commit) => commit.related ?? []))]
    const read = jobs.length > 0 ? ` (agw review status <id> for ${jobs.join(', ')})` : ''
    const meaning = `Stale: a review read these files, but the commit is not the change it read${read}`
    const edited =
      'the commit was made or changed after the review (a hand-resolved conflict, an amend, a squash or a later commit). A conflict-free rebase alone keeps a review'
    if (!this.moved)
      return `${meaning}. This run did not rebase it, so it was stale already: ${edited}; if an earlier run rebased it, that run's refusal says what its rebase did`
    let before: CoveredCommit[]
    try {
      before = await this.uncovered(`${this.moved.from}..${this.moved.head}`, 'review')
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      return `${meaning}. Whether this run's rebase did it could not be read: ${error.why}`
    }
    const already = before.map((commit) => commit.subject)
    const lost = stale.filter((commit) => {
      const at = already.indexOf(commit.subject)
      if (at === -1) return true
      already.splice(at, 1)
      return false
    })
    if (lost.length === 0) return `${meaning}. It had no matching review before this run's rebase either: ${edited}`
    return `${meaning}. This run's rebase onto ${this.origin} did it to ${lost.map((c) => short(c.sha)).join(', ')}: they were covered before it, and without a conflict they became another change (the base holds part of it, or renamed a file it edits)`
  }

  /** The commits of a range that `agw review covered` lists uncovered at standard or deep. */
  private async uncovered(range: string, step: string): Promise<CoveredCommit[]> {
    const cmd = ['agw', 'review', 'covered', '--cwd', this.repo.root, '--range', range, '--format', 'json']
    const ran = await this.sh.run(cmd)
    const answer = ran.code === 0 ? json<{ commits?: CoveredCommit[]; uncovered?: string[] }>(ran.out) : null
    if (!answer || !Array.isArray(answer.uncovered))
      throw new Refused(
        step,
        `agw review covered failed: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
        `${cmd.join(' ')}, fix what it says, then factory land again`,
      )
    // an uncovered sha with no entry of its own is not known to be light: it blocks
    const bySha = new Map((answer.commits ?? []).map((commit) => [commit.sha, commit]))
    return answer.uncovered
      .map((sha) => bySha.get(sha) ?? { sha, required: 'unknown' })
      .filter((commit) => commit.required !== 'light' && commit.required !== 'none')
  }

  /**
   * What a lead runs on its own resolution of a conflict before `factory land` again. Where a CI run waits for the pushed head (a
   * pull request repo without `--no-ci`, or a push repo whose checkout holds its CI workflow, which runs on the push), only the
   * tests of the files the resolution changed: CI runs the rest. Elsewhere nothing else runs it, so the repo's check.
   */
  private get resolutionCheck(): string {
    const ciRuns =
      !this.options.noCi &&
      (this.repo.mode === 'pr' || existsSync(join(this.repo.root, '.github', 'workflows', this.repo.ciWorkflow)))
    return ciRuns ? 'run only the tests of the files the resolution changed' : "run the repo's check"
  }

  /** `--no-ci` and a push repo's moved head: the repo's check on the rebased head, before it is pushed. */
  private async check(why: string, landing: Landing, command = this.repo.fullCheck): Promise<void> {
    const { root } = this.repo
    await this.installLocked()
    this.out(`check: ${command} on the rebased head (${why})`)
    for (const [program = '', ...args] of checkSteps(command)) {
      const step = [program, ...args].join(' ')
      // a Makefile takes its own test slots; a package script cannot, so its step takes one here
      const slot = ['factory', 'slot', 'run', '--name', `${this.repo.project} ${args.at(-1)}`, '--']
      const argv = program === 'make' ? [program, '-C', root, ...args] : [...slot, program, ...args]
      const ran = await this.sh.run(argv, { inherit: true, env: { [LANDING]: landing, ...this.asTop() } })
      if (ran.code !== 0)
        throw new Refused(
          'check',
          `${step} exited ${ran.code} on the rebased head`,
          'fix it, commit, then factory land again',
        )
    }
  }

  /** Whether the rebase moved a lockfile. An unreadable diff counts as moved: the install it may owe is the one that keeps a check off stale node_modules. */
  private async lockfileMovedSince(old: string | null): Promise<boolean> {
    if (old === null) return true
    const ran = await this.sh.run(['git', 'diff', '--quiet', old, 'HEAD', '--', ...LOCKFILES])
    return ran.code !== 0
  }

  /** A file in the git dir that holds what a rebase owes, or where it left the work tree. */
  private async owedPath(
    name: typeof INSTALL_OWED | typeof CHECK_OWED | typeof STANDING | typeof PUSHED_OVER,
  ): Promise<string> {
    const path = await this.sh.read(['git', 'rev-parse', '--git-path', name])
    if (path === null) throw new Refused('rebase', 'the git dir cannot be read', 'git status, then factory land again')
    return resolve(this.repo.root, path.trim())
  }

  /**
   * Installs the locked dependencies of the rebased head before its check, when a rebase moved a lockfile (Issue 6680):
   * a check on node_modules from before the bump judges the bumped package by its old version. A repo with no lockfile
   * runs nothing. It takes no test slot: it needs seconds, and it must run here, as the check reads this tree's
   * node_modules (under a slot a warm box may take an install).
   */
  private async installLocked(): Promise<void> {
    const owed = await this.owedPath(INSTALL_OWED)
    const found = LOCKED_INSTALLS.find(([lockfile]) => existsSync(join(this.repo.root, lockfile)))
    if (found === undefined) {
      rmSync(owed, { force: true })
      return
    }
    if (!existsSync(owed)) return
    const argv = found[1]
    this.out(`install: ${argv.join(' ')}`)
    const ran = await this.sh.run(argv, { inherit: true })
    if (ran.code !== 0)
      throw new Refused(
        'check',
        `${argv.join(' ')} exited ${ran.code} on the rebased head`,
        'fix the lockfile, commit, then factory land again',
      )
    rmSync(owed)
  }

  /** set on the Lander that proves a batch's top (`startRun`) */
  private topRef: string | undefined

  private asTop(): Record<string, string> {
    return this.topRef === undefined ? {} : { [LANDING_TOP]: this.topRef }
  }

  /** the head the checks of `planChecks` passed on */
  private planChecked = ''

  /**
   * Before the push: `factory plan check` on each plan file of the range, since CI does not run it and a broken one turns
   * every checkout's check red. A plan-only land (plan files and Markdown docs, `isPlanOnly`) skips the pull request and CI,
   * so `make docs-check` runs here too where the Makefile has it and the range holds Markdown beyond the plan folder's files, `make public-scan` on
   * every plan-only range where the Makefile has that, and either plan-only land the repo's format check
   * (format-check.ts). A problem refuses, naming file and line.
   */
  async planChecks(head: string, landing: Landing): Promise<void> {
    if (this.planChecked === head) return
    const { planOnly, planOnlyPush } = this.repo
    const step = planOnly ? 'plan-only' : 'plan'
    const paths = await rangePaths(this.sh, this.origin)
    if (planOnly) {
      if (!(planOnlyPush ? isPlanFolderOnly(paths) : isPlanOnly(paths)))
        throw new Refused(
          step,
          `the range is no longer plan files and Markdown only (${paths.join(', ')})`,
          'factory land again (it takes the pull-request route)',
        )
      if (this.planChecked === '')
        this.out(
          planOnlyPush
            ? `plan-only: ${paths.length} path(s), plan folder files only: the plan and format checks, no check of the repo, pushed to ${this.origin}`
            : `plan-only: ${paths.length} path(s), plan files and Markdown docs only: no pull request and no CI wait, checked here and pushed to ${this.origin}`,
        )
    }
    for (const file of planFilesOf(paths)) {
      if (!existsSync(join(this.repo.root, file))) continue
      const ran = await this.sh.run(['factory', 'plan', 'check', file])
      if (ran.code !== 0)
        throw new Refused(
          step,
          `factory plan check ${file} failed: ${lastLines(ran.out + ran.err)}`,
          'fix the plan file, commit, then factory land again',
        )
    }
    const makefile = makefileIn((name) => existsSync(join(this.repo.root, name)))
    const rules = makefile ? readFileSync(join(this.repo.root, makefile), 'utf8') : ''
    // a plan.md is the plan check's, not the docs': a folder put lands from a tree that has no workspace to run them in
    if (planOnly && !isPlanFolderOnly(paths) && proseFilesOf(paths).length > 0 && /^docs-check:/m.test(rules))
      await this.planOnlyRule('docs-check', landing, 'fix the docs, commit, then factory land again')
    // no CI reads this range before the push, and a finding in a public repo is out once pushed
    if (planOnly && /^public-scan:/m.test(rules))
      await this.planOnlyRule(
        'public-scan',
        landing,
        `take the text out of the commits of the range: git commit --amend, or squash them (git reset --soft ${this.origin} && git commit). Not one more commit: the scan reads the tree only, and the push would still publish the older commit. Then factory land again`,
      )
    if (planOnly) await this.formatCheck(paths, step)
    this.planChecked = head
  }

  /** A make rule a plan-only range runs before its push, as no CI does. */
  private async planOnlyRule(rule: string, landing: Landing, next: string): Promise<void> {
    const ran = await this.sh.run(['make', '-C', this.repo.root, rule], { env: { [LANDING]: landing } })
    if (ran.code !== 0)
      throw new Refused('plan-only', `make ${rule} exited ${ran.code}: ${lastLines(ran.out + ran.err)}`, next)
  }

  /** A plan-only land has no CI wait, so a file the repo's formatter refuses would turn the default branch red. */
  private async formatCheck(paths: readonly string[], step: string): Promise<void> {
    const files = paths.filter((file) => existsSync(join(this.repo.root, file)))
    const command = files.length > 0 ? formatCheckOf(this.repo.root, files) : null
    if (!command) return
    const ran = await this.sh.run(command)
    if (ran.code === 0) return
    const said = ran.out + ran.err
    const named = files.filter((file) => said.includes(file))
    const about = named.length > 0 ? ` on ${named.join(', ')}` : ''
    throw new Refused(
      step,
      `the repo's format check failed${about}: ${command.join(' ')} exited ${ran.code}: ${lastLines(said)}`,
      'format the named files (bun fmt <file>; bun install first where its config does not load), commit, then factory land again',
    )
  }

  /**
   * Pushes the checked sha, never a ref name: a pre-push hook runs after git was started and can commit onto the branch,
   * and over HTTPS the remote helper resolves a ref name again after the hook. HEAD must be the checked head before the
   * push and after it, and the remote must hold that sha.
   */
  private async push(head: string): Promise<boolean> {
    await this.headUnmoved(head, 'before the push')
    const target = this.repo.mode === 'pr' ? this.repo.branch : this.repo.base
    const listed = await this.sh.read(['git', 'ls-remote', 'origin', `refs/heads/${target}`])
    if (listed === null) throw new Refused('push', 'git ls-remote origin failed', 'factory land again')
    const remote = listed.split(/\s/)[0] ?? ''
    if (remote === head) {
      this.out(`push: origin ${target} is already ${short(head)}`)
      return false
    }
    const cmd =
      this.repo.mode === 'pr'
        ? ['git', 'push', `--force-with-lease=refs/heads/${target}:${remote}`, 'origin', `${head}:refs/heads/${target}`]
        : ['git', 'push', 'origin', `${head}:refs/heads/${target}`]
    const ran = await this.sh.run(cmd)
    if (ran.code !== 0)
      throw new Refused(
        'push',
        `${cmd.join(' ')} failed: ${lastLines(ran.err || ran.out)}`,
        this.afterRejectedPush(ran),
      )
    this.out(`push: ${short(head)} to origin ${target}`)
    const pushed = (await this.sh.read(['git', 'ls-remote', 'origin', `refs/heads/${target}`]))?.split(/\s/)[0]
    // unreadable says nothing: the push of the sha itself succeeded
    if (pushed === undefined) this.out(`push: origin ${target} cannot be read back`)
    else if (pushed !== head && !(await this.builtOn(pushed, head)))
      throw new Refused(
        'push',
        `origin ${target} is ${pushed ? short(pushed) : 'gone'} after the push of ${short(head)}: something else moved it`,
        `git fetch origin ${target} && git log ${short(head)}..FETCH_HEAD, settle what it holds, then factory land again`,
      )
    await this.headUnmoved(head, 'during the push')
    return true
  }

  /**
   * Whether origin's default branch holds the pushed head and more that may be there: a push of plan files takes no window,
   * so any land can follow it at once; on top of the window's own push only a push of plan files can.
   */
  private async builtOn(remote: string, head: string): Promise<boolean> {
    if (this.repo.mode !== 'push' || !remote) return false
    await this.fetch('push')
    if (!(await this.isAncestor(head, this.origin))) return false
    if (this.repo.planFiles) return true
    const [from, to] = await Promise.all([this.treeOf(head), this.treeOf(this.origin)])
    return from !== null && to !== null && (await this.planMove(from, to)) !== undefined
  }

  /** Refuses a HEAD that is no longer the head the checks passed on: a hook or a check committed onto the branch. */
  private async headUnmoved(head: string, when: string): Promise<void> {
    const now = await this.sh.read(['git', 'rev-parse', 'HEAD'])
    if (now === head) return
    throw new Refused(
      'push',
      `HEAD is ${now === null ? 'unreadable' : short(now)}, not the checked ${short(head)}: it moved ${when}, and only the checked head is pushed`,
      `git log -p ${short(head)}..HEAD, then drop what the hook or check made (git reset --keep ${short(head)}) and fix it, then factory land again`,
    )
  }

  /** The command after a rejected push: pushing again cannot pass a rule that demands a pull request. */
  private afterRejectedPush(ran: Ran): string {
    if (this.repo.mode === 'pr' || !NEEDS_PULL_REQUEST.test(ran.err + ran.out))
      return 'factory land again (it rebases and pushes again)'
    const { shipFile: file, shipOnBase } = this.repo
    if (this.repo.planOnly && !this.repo.planOnlyPush) {
      const { base, branch } = this.repo
      const open = `git push -u origin HEAD && gh pr create --title <title> --base ${base} --head ${branch}, then factory land --pr <n>`
      return `${base} refuses a direct push of this plan-only change: ${branch === base ? `git switch -c <branch> && ${open}` : open}`
    }
    if (file && shipOnBase)
      return `the branch takes pull requests only, and ${file} states ship: [{ via: push }]: a change to ship: lands on ${this.repo.base} first, then factory land again`
    if (file)
      return `the branch takes pull requests only, and ${file} is the owner's host file: raise an Errand for ship: [{ via: pr }] in it (factory errand raise --help), then factory land again`
    return `the branch takes pull requests only: git push -u origin HEAD && gh pr create --title <title> --base ${this.repo.base} --head ${this.repo.branch}, then factory land --pr <n>`
  }

  /**
   * Step 5: every check of the pull request's head is pass or skipping; a red one refuses, nothing is re-run. `confirm`: the
   * head was read green before the window, so one more green read settles it.
   */
  private async ci(pr: PullRequest, head: string, confirm = false): Promise<number | null> {
    const proof = new OffMiniProof(this.repo.offMini ?? [])
    const unmark = this.markCiWait()
    try {
      const stopped = await this.ciWait(pr, head, confirm, proof)
      if (stopped === null) await this.judged(head, { green: true })
      return stopped
    } catch (error) {
      if (error instanceof Refused && error.red) await this.judged(head, { green: false, ...error.red })
      throw error
    } finally {
      unmark()
      await proof.stop()
    }
  }

  /**
   * Says on the host that this call waits for CI, so the server counts its lead as resting: an entry written like one of
   * the merge line, in `<project>.ci.waits`. Best effort: a land goes on without it. Returns what takes it back.
   */
  private markCiWait(): () => void {
    const dir = join(lockDirOf(this.sh.io.env), `${this.repo.project}${CI_WAITS_SUFFIX}`)
    const entered = enterLine(dir, Date.now())
    if ('failed' in entered) {
      this.out(`ci: the wait is not marked: ${entered.failed}`)
      return () => {}
    }
    // removes the entries of calls that died without taking theirs back
    waitersAhead(dir, entered.entry)
    return () => leaveLine(dir, entered.entry)
  }

  /** The first failed check with the end of its job's log. */
  private async failedCheck(failed: readonly Check[]): Promise<Red | undefined> {
    const [first] = failed
    if (!first) return undefined
    const job = /\/job\/(\d+)/.exec(first.link ?? '')?.[1]
    return {
      job: first.name,
      url: first.link,
      tail: job
        ? await this.jobLog(['gh', 'api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${job}/logs`])
        : '',
    }
  }

  private async failedRun(url: string | undefined): Promise<Red> {
    const id = /\/runs\/(\d+)/.exec(url ?? '')?.[1]
    return {
      job: this.repo.ciWorkflow,
      url,
      tail: id ? await this.jobLog(['gh', 'run', 'view', id, '--log-failed']) : '',
    }
  }

  /** The end of a failed job's log, then who else has its failed tests (`land-ci-reds.ts`). */
  private async jobLog(command: string[]): Promise<string> {
    const ran = await this.sh.gh(command)
    if (ran.code !== 0) return `(its log cannot be read: ${lastLines(ran.err || ran.out, 1)})`
    const others = await ciRedLines({
      log: ran.out,
      project: this.repo.project,
      branch: this.repo.branch,
      run: (read) => this.sh.run(read, { timeoutMs: CI_REDS_TIMEOUT_MS }),
    })
    return [logTail(ran.out), ...others].join('\n')
  }

  /** Waits for CI on the head; `checks.offMini` stands in step by step for the jobs that queue, and ends the wait once all are proven. */
  private async ciWait(pr: PullRequest, head: string, confirm: boolean, proof: OffMiniProof): Promise<number | null> {
    const owed = await this.ciOwed(head)
    if (!owed) this.out(`ci: none owed on ${short(head)}: ship: via push, and the head holds no workflow file`)
    const started = Date.now()
    let previous = ''
    let unread = ''
    let greens = confirm ? GREEN_READS - 1 : 0
    let polls = 0
    /** since when every check has passed with no run of the CI workflow on the head */
    let unrunSince: number | null = null
    /** what the wait spent with the checks only queued for a runner; the gap before a poll counts as the poll before it read */
    let queuedMs = 0
    let queued = false
    let polledAt = started
    for (;;) {
      const stopped = this.stopped()
      if (stopped !== null) return stopped
      // the verb's first read already told a wrong account from a missing pull request; a later failure is a blip, so poll again
      let blip = false
      let said = ''
      const blipped = (why: string) => {
        blip = true
        said += ` ${why}`
        if (why !== unread) this.out(`${why}; polling again`)
        unread = why
      }
      const view = await pullRequest(this.sh, String(pr.number), true).catch((error: unknown) => {
        if (!(error instanceof Refused)) throw error
        blipped(error.why)
        return null
      })
      let state: string
      let anyCheck = false
      let workflowRan = false
      // a failed read says nothing about the queue: it stays as last read
      let queuedNow: boolean = queued
      let jobs: Check[] | undefined
      let runOpen = true
      if (view?.headRefOid !== head) {
        greens = 0
        state = `the pull request does not show ${short(head)} yet`
      } else {
        const read = await checksOf(this.sh, String(pr.number), head, true)
        if ('blip' in read) blipped(read.blip)
        const checks = 'checks' in read ? read.checks : []
        const reading = readChecks(checks)
        if (reading.state === 'red') {
          // a cancelled check says nothing about the change
          const failed = checks.filter((c) => c.bucket === 'fail')
          const red = await this.failedCheck(failed)
          const refused = new Refused(
            'ci',
            `CI on ${short(head)} is red: ${checks
              .filter((c) => reading.failed.includes(c.name))
              .map((c) => `${c.name} ${c.bucket}${c.link ? ` (${c.link})` : ''}`)
              .join('; ')}${red ? `\n${red.tail}` : ''}`,
            'fix it and commit (a flake: gh run rerun --failed <run id>), then factory land again',
            red,
          )
          throw failed.length > 0 ? refused : onlyWaited(refused)
        }
        const runRead = await headCiRun(
          this.sh,
          this.repo.ciWorkflow,
          head,
          checks.map((check) => check.link),
          true,
        )
        if ('blip' in runRead) blipped(runRead.blip)
        const run = 'run' in runRead ? runRead.run : undefined
        // a check of a CI run that completed green is finished, though gh can still read its job as pending
        const finished = settledBy(checks, run)
        const finishedReading = readChecks(finished)
        if ('checks' in read) jobs = finished
        runOpen = run?.status !== 'completed'
        // a failed read says nothing about the run, so it keeps the clock as it is
        if (!blip) {
          if (owed && reading.state === 'green' && !run) unrunSince ??= Date.now()
          else unrunSince = null
        }
        if (run?.status === 'completed' && run.conclusion !== 'success') {
          const red = run.conclusion === 'failure' ? await this.failedRun(run.url) : undefined
          const refused = new Refused(
            'ci',
            `CI on ${short(head)} finished ${run.conclusion} (${run.url})${red ? `\n${red.tail}` : ''}`,
            'fix it and commit (a flake: gh run rerun --failed <run id>), then factory land again',
            red,
          )
          // cancelled, skipped or timed out before a job failed: no verdict on the change
          throw run.conclusion === 'failure' ? refused : onlyWaited(refused)
        }
        // a set that is all skipped (a path or `if` filter) is no CI at all, as the hygiene pass reads it
        anyCheck = reading.state !== 'none'
        if (!blip) {
          queuedNow = run?.status !== 'completed' && onlyQueued(finished)
        }
        // green is CI's word alone: the newest run of the repo's CI workflow on the head, as make merge-guard reads it. Another service's status
        // (a Vercel one) or another workflow's run (PR Commenter) can pass before CI registers or finishes
        workflowRan = run !== undefined
        // no check at all is settled where no CI run is owed: nothing is coming from a workflow
        const settled =
          !owed && 'checks' in read && reading.state === 'none'
            ? { state: 'green' as const, failed: [] }
            : finishedReading.state === 'green' && (run ? run.status !== 'completed' : owed)
              ? { state: 'pending' as const, failed: [] }
              : finishedReading
        greens = nextGreens(greens, settled)
        if (settled.state === 'green') {
          if (greens >= GREEN_READS) {
            this.out(
              `ci: green on ${short(head)} (${checks.length} checks; ${this.repo.ciWorkflow} run ${run?.url ?? 'read by its check link'})`,
            )
            return null
          }
          state = `green on ${short(head)}, reading once more`
        } else if (settled.state === 'pending') {
          if ('blip' in runRead) state = `the CI runs on ${short(head)} are not read yet`
          else if (!run) state = `waiting for the CI workflow run on ${short(head)}`
          else if (run.status !== 'completed') state = `CI run on ${short(head)} is ${run.status}`
          else
            state = `waiting for ${finished
              .filter((c) => c.bucket !== 'pass' && c.bucket !== 'skipping')
              .map((c) => c.name)
              .join(', ')}`
        } else if ('blip' in read) {
          state = `the checks on ${short(head)} are not read yet`
        } else {
          state = checks.length > 0 ? 'only skipped checks so far' : 'no check yet'
        }
      }
      if (!blip) unread = ''
      const now = Date.now()
      if (queued) queuedMs += now - polledAt
      polledAt = now
      queued = queuedNow
      const waited = now - started
      const proven = await proof.advance({
        checks: jobs,
        open: runOpen,
        // a head moved in the window after a step-host proof: its merge line waits, so the steps start at the first queued read
        after: this.entered && this.stepProven !== null ? 0 : this.proveAfterMs,
        host: () => this.proofHost(pr, head),
        say: (line) => this.out(line),
      })
      if (proven) {
        this.stepProven = await this.treeOf(head)
        this.out(`ci: step-hosts: ${short(head)} is green on the step hosts while jobs of its CI run still queue`)
        return null
      }
      // the other workflows of the head have finished and the named one never registered: it is not this base's CI
      if (!blip && unrunSince !== null && Date.now() - unrunSince >= this.noRunMs)
        throw await this.noCiRun(head, Date.now() - unrunSince)
      // a poll that could not read says nothing about whether a check ever started
      if (owed && !anyCheck && !blip && waited >= this.noRunMs)
        throw onlyWaited(
          new Refused(
            'ci',
            `no CI check on ${short(head)} after ${Math.round(waited / 1000)}s`,
            "find why no run started; only when every workflow's paths filter skips this change: factory land --no-ci",
          ),
        )
      if (waited - queuedMs >= this.ciMs || queuedMs >= this.queueMs)
        throw onlyWaited(
          await ghRefused(
            this.sh,
            'ci',
            queuedMs >= this.queueMs
              ? `CI on ${short(head)} still waits for a runner after ${Math.round(queuedMs / 60_000)} min in queue`
              : `CI on ${short(head)} still runs after ${Math.round((waited - queuedMs) / 60_000)} min`,
            owed
              ? workflowRan
                ? 'factory land again once it finished'
                : "no CI workflow run registered: find why it did not start; only when every workflow's paths filter skips this change: factory land --no-ci"
              : 'the checks that report did not finish: find which, then factory land again',
            said,
          ),
        )
      if (state !== previous) this.out(`ci: ${state}`)
      previous = state
      polls += 1
      // a green read is one short of the merge's: the confirming read comes after the base gap, a rate limit still waits long
      await this.pause(pollGap(this.pollMs, greens > 0 ? 0 : polls, said))
    }
  }

  /**
   * Where `checks.offMini` runs on the head, where it may stand for CI: the factory's own lead's branch of this repo (never a
   * fork's), no `--allow-red`, a repo the factory merges without an admin override, and a base that requires no status
   * check on the merged head (`takesTreeProof`).
   */
  private async proofHost(pr: PullRequest, head: string): Promise<ProofHost | null> {
    const { issue, merger, root, project } = this.repo
    if (!issue || merger !== 'factory' || this.adminMerges || this.options.allowRed) return null
    if (this.sh.io.env.FACTORY_LAND_OFF_MINI === '0') return null
    const view = await this.sh.gh(['gh', 'pr', 'view', String(pr.number), '--json', 'isCrossRepository'])
    if (view.code !== 0 || json<{ isCrossRepository?: boolean }>(view.out)?.isCrossRepository !== false) return null
    if (!(await this.takesTreeProof())) return null
    const main = await mainCheckoutOf(this.sh)
    if (main === null) return null
    return {
      root,
      main,
      name: `land-proof-${issue}-${short(head)}`,
      head,
      project,
      env: { ...this.sh.io.env, [LANDING]: this.entered ? 'window' : 'line', [LANDING_TOP]: '', ...this.asTop() },
      settled: () => this.wake?.(),
    }
  }

  /** Whether the step hosts proved the tree of `head`. */
  private async provenOnHosts(head: string): Promise<boolean> {
    return this.stepProven !== null && (await this.treeOf(head)) === this.stepProven
  }

  /** The step hosts' proof still holds for a merge: the head is theirs and no CI check on it has turned red. */
  private async stepProofStands(pr: PullRequest, head: string): Promise<boolean> {
    if (!(await this.provenOnHosts(head)) || !(await this.shows(pr, head))) return false
    const read = await checksOf(this.sh, String(pr.number), head)
    return !('blip' in read) && readChecks(read.checks).state !== 'red'
  }

  /** A sleep that `wake` ends, so a run that is dropped keeps nothing waiting. */
  private pause(ms: number): Promise<void> {
    if (this.stopped() !== null) return Promise.resolve()
    return new Promise((done) => {
      const timer = setTimeout(done, ms)
      this.wake = () => {
        clearTimeout(timer)
        done()
      }
    })
  }

  /**
   * Whether a CI run is owed on the head. A repo whose `ship:` is `via: push` owes one only where the head or the base holds a
   * workflow file: the head alone would let a branch delete the gate. With none, nothing is waited for, and checks that do report
   * (another service's) still gate the land. A listing that cannot be read owes it.
   */
  private async ciOwed(head: string): Promise<boolean> {
    if (!this.repo.shipsByPush) return true
    for (const tree of [head, this.origin]) {
      const listed = await this.sh.read(['git', 'ls-tree', '--name-only', tree, '.github/workflows/'])
      if (listed === null || listed.split('\n').some((path) => CI_WORKFLOW.test(basename(path)))) return true
    }
    return false
  }

  /** The refusal of a head whose checks all passed while the CI workflow has no run on it, naming the workflows the head holds. */
  private async noCiRun(head: string, ms: number): Promise<Refused> {
    const { ciWorkflow, base } = this.repo
    const listed = await this.sh.read(['git', 'ls-tree', '--name-only', head, '.github/workflows/'])
    const files = (listed ?? '')
      .split('\n')
      .map((path) => basename(path))
      .filter((name) => CI_WORKFLOW.test(name))
    const held =
      files.length === 0
        ? ''
        : `; .github/workflows on this head ${files.includes(ciWorkflow) ? 'has' : `has no ${ciWorkflow}, only`}: ${files.join(', ')}`
    // a head that dropped the CI file the base still holds is a branch to repair, not a CI name to set
    const onBase = await this.sh.read(['git', 'ls-tree', '--name-only', this.origin, '.github/workflows/'])
    const dropped =
      !files.includes(ciWorkflow) && (onBase ?? '').split('\n').some((path) => basename(path) === ciWorkflow)
    return onlyWaited(
      new Refused(
        'ci',
        `no run of ${ciWorkflow} on ${short(head)} ${Math.round(ms / 1000)}s after every check passed${held}`,
        dropped
          ? `restore ${ciWorkflow} on this branch: ${this.origin} holds it, then factory land again`
          : `where another workflow is the CI of ${base}: set ciWorkflow to its file name in the committed project.yaml, commit it, then factory land again (a repo that commits none: change the owner's host file by an Errand, since a new project.yaml would replace that file whole)${
              files.includes(ciWorkflow)
                ? `; where ${ciWorkflow} only starts late: factory land again; only when every workflow's paths filter skips this change: factory land --no-ci`
                : ''
            }`,
      ),
    )
  }

  /**
   * Whether the repo has a `merge-guard` rule: the Makefile `make` reads (`GNUmakefile`, else `makefile`, else `Makefile`) is
   * scanned as the server scans it for the brief (`scanGuard`). One that includes another file and shows no such rule itself
   * asks `make -n merge-guard` under `LC_ALL=C`, and only make's message for the absent target itself reads as none.
   */
  private async hasGuard(): Promise<boolean> {
    const name = makefileIn((candidate) => existsSync(join(this.repo.root, candidate)))
    if (!name) return false
    const found = scanGuard(readFileSync(join(this.repo.root, name), 'utf8'))
    if (found !== 'included') return found === 'rule'
    const probe = await this.sh.run(['make', '-C', this.repo.root, '-n', 'merge-guard'], { env: { LC_ALL: 'C' } })
    const read = probeGuard({ exitCode: probe.code, output: probe.err + probe.out })
    if (read !== 'broken') return read === 'has'
    // a missing include or prerequisite is a broken guard
    throw new Refused(
      'guard',
      `make -n merge-guard failed, so whether the repo has a merge guard is unknown: ${lastLines(probe.err || probe.out)}`,
      'fix the Makefile, commit, then factory land again',
    )
  }

  /** Step 6: the repo's `make merge-guard`, or the same rule held here when it has none (`beforeWindow`: only the repo's own). */
  private async guard(beforeWindow = false, provenTree?: string): Promise<void> {
    const has = await this.hasGuard()
    if (beforeWindow && !has) return
    if (has) {
      if (!beforeWindow) await this.movedUnderWindow()
      const ran = await this.sh.run(['make', '-C', this.repo.root, 'merge-guard'], {
        inherit: true,
        env: {
          MERGE_GUARD_BASE: this.repo.base,
          MERGE_GUARD_WORKFLOW: this.repo.ciWorkflow,
          // set only for a tree the step hosts proved: the guard then asks for no CI on the head, and holds its other rules
          MERGE_GUARD_PROVEN_TREE: provenTree ?? '',
          ...(this.options.allowRed ? { MERGE_GUARD_ARGS: '--allow-red' } : {}),
        },
      })
      // a push of plan files takes no window, so the default branch can move while the rule runs
      if (ran.code !== 0 && !beforeWindow) await this.movedUnderWindow()
      if (ran.code !== 0) {
        const fix = await this.fixOfRedBase()
        throw await ghRefused(
          this.sh,
          'guard',
          `make merge-guard refused (its reasons are above)${fix?.said ?? ''}`,
          fix?.next ?? 'fix what it names, then factory land again',
        )
      }
      this.out(`guard: make merge-guard is clear${beforeWindow ? ' (before the window)' : ''}`)
      return
    }
    await this.guardHere()
  }

  /** The rule every merge keeps: the head contains the default branch, which is not red. */
  private async guardHere(): Promise<void> {
    await this.movedUnderWindow()
    await this.defaultBranchNotRed()
    this.out('guard: contains the default branch, which is not red')
  }

  /** Inside the window: the default branch is past the head, so `land` rebases onto it once and refuses a second move. */
  private async movedUnderWindow(): Promise<void> {
    await this.fetch('guard')
    if ((await this.sh.run(['git', 'merge-base', '--is-ancestor', this.origin, 'HEAD'])).code !== 0)
      throw new MovedUnderWindow()
  }

  /**
   * The default branch's last judged runs (`baseRunWorkflows`) are not red, unless `--allow-red`: the one change that fixes it lands with that
   * flag. Only a run of a workflow whose file is on the default branch counts: a deleted workflow's old red run judges nothing.
   */
  private async defaultBranchNotRed(): Promise<void> {
    if (this.options.allowRed) return
    const red = await this.redOnBase()
    if (red) {
      const fix = await this.redFix()
      throw new Refused('guard', `${this.repo.base}'s ${red.words} (${red.url})${fix.said}`, fix.next)
    }
  }

  /**
   * What a refusal by the repo's own guard adds when the default branch is red: null when it is not, or when `--allow-red`
   * makes this the fix. A read of its CI that fails is said and adds nothing: the guard's refusal stands.
   */
  private async fixOfRedBase(): Promise<{ said: string; next: string } | null> {
    if (this.options.allowRed) return null
    try {
      return (await this.redOnBase()) ? await this.redFix() : null
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.out(`guard: ${error.why}`)
      return null
    }
  }

  /**
   * Who fixes the red default branch: the Issue the server noted this branch's lead of (`redBranchFix`). Only a lead with an
   * open pull request when the branch turned red was noted, so none is never "nobody is on it".
   */
  private async redFix(): Promise<{ said: string; next: string }> {
    const { issue, project, base } = this.repo
    let unread = ''
    if (issue) {
      const ran = await this.sh.run(['factory', 'issue', 'show', issue, '--format', 'json'])
      const parsed = ReadIssueDetail.pick({ redBranchFix: true }).safeParse(json<unknown>(ran.out))
      const fix = parsed.success ? parsed.data.redBranchFix : null
      if (fix) {
        const attempt = sessionAttempt(this.sh.io.env, issue) ?? attemptOfBranch(this.repo.branch) ?? '<n>'
        return {
          said: `; the fix: ${fix}`,
          next: `factory issue defer issue_${issue} --attempt ${attempt} --after ${fix}, to wait for the fix; then factory land again`,
        }
      }
      if (ran.code !== 0 || !parsed.success)
        unread = `; factory issue show ${issue} could not be read for the fix: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`
    }
    return {
      said: unread,
      next: `factory issue list --repo ${project}, to find the fix of ${base}; only the change that fixes it lands with factory land --allow-red`,
    }
  }

  /**
   * Whether this land takes the first place behind the holder: `--allow-red`, a head of its own that is green, and a
   * default branch whose last judged run is red. A read that fails takes no place from anybody.
   */
  async fixesRedBase(): Promise<boolean> {
    if (!this.options.allowRed || this.proven === null) return false
    try {
      await this.fetch('guard')
      // the repair takes its place from the first red run on, whatever the grace of a batch still lets land
      if (!(await this.redOnBase({ grace: false }))) return false
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.out(`line: no first place: ${error.why}`)
      return false
    }
    this.out(`line: ${this.repo.base} is red and this change fixes it: first behind the holder`)
    return true
  }

  /**
   * Whether this land starts no CI run for now: the default branch is red and the land that fixes it stands in line. The
   * default branch is read again at the pace of its follow; a failed read holds, as the fix was let in on a red one.
   */
  private async heldForFix(): Promise<boolean> {
    if (this.options.allowRed || this.repo.planOnly) return false
    const queue = join(lockDirOf(this.sh.io.env), `${this.repo.project}${MERGE_QUEUE_SUFFIX}`)
    if (!fixInLine(queue)) {
      this.redRead = undefined
      return false
    }
    if (this.redRead && Date.now() - this.redRead.at < this.rebasePollMs) return this.redRead.red
    let red = true
    try {
      red = (await this.redOnBase()) !== undefined
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.out(`hold: ${error.why}: held as red`)
    }
    if (red && !this.redRead?.red)
      this.out(`hold: ${this.repo.base} is red and its fix stands in line: no CI run starts until it has landed`)
    this.redRead = { at: Date.now(), red }
    return red
  }

  /** A pull request land that arrives behind the fix waits here, before its rebase and push: it has started no run yet. */
  async waitForFix(): Promise<void> {
    if (this.repo.mode !== 'pr') return
    await this.fetch('guard')
    while (await this.heldForFix()) await sleep(this.pollBatchMs)
  }

  /**
   * A land in line while the fix stands: what it has running goes on, as the holder may merge on it, but it starts none. The
   * top of a batch with no run yet stands down, so nobody waits for one.
   */
  private async holdInLine(line: Line): Promise<void> {
    const { standing } = this
    if (!standing || standing.run) return
    const batch = line.batch()
    const top = [batch, batch?.next].some((group) => group?.members.at(-1)?.entry === line.entry)
    if (top) await this.standDown()
  }

  /** The default branch's red run, if the last judged one of a workflow is (`baseRunWorkflows`); a read that fails refuses. */
  private async redOnBase({ grace = true }: { grace?: boolean } = {}) {
    const { names, texts } = await this.workflowsOnBase()
    // a repo with a batch runs the whole suite in its batch workflow alone: that says whether its default branch is red
    const batch = await this.batchOnBase()
    for (const workflow of baseRunWorkflows(texts, this.repo.ciWorkflow, this.repo.base, batch)) {
      const graced = batch !== undefined && workflow === batch
      const full = graced || workflow === FULL_CI_WORKFLOW
      const ran = await this.sh.gh([
        'gh',
        'run',
        'list',
        '--branch',
        this.repo.base,
        ...(graced ? batchListArgs(batch) : []),
        ...(workflow ? ['--workflow', workflow] : []),
        '--limit',
        String(full ? FULL_RUNS_LISTED : 10),
        '--json',
        full
          ? 'status,conclusion,url,workflowName,event,headSha,displayTitle,updatedAt'
          : 'status,conclusion,url,workflowName',
      ])
      type Listed = NamedRun & { event?: string; headSha?: string; displayTitle?: string; updatedAt?: string }
      const runs = ran.code === 0 ? json<Listed[]>(ran.out) : null
      if (runs === null)
        throw await ghRefused(
          this.sh,
          'guard',
          `${this.repo.base}'s CI runs cannot be read: ${lastLines(ran.err)}`,
          'factory land again',
        )
      // a run without its workflow's name cannot be told apart, so it counts
      const jobsOf = async (id: string) => {
        const viewed = await this.sh.gh(['gh', 'run', 'view', id, '--json', 'jobs'])
        return viewed.code === 0 ? (json<{ jobs?: RunJob[] }>(viewed.out)?.jobs ?? null) : null
      }
      const passed = (run: NamedRun) => this.out(`guard: ${run.url} never ran (no job reached a step): not counted`)
      let red: NamedRun | undefined
      if (graced) {
        const found = await batchRedLater(
          runs.filter(
            (run) =>
              (!run.workflowName || names.has(run.workflowName)) &&
              isBatchRun(batch, { event: run.event, title: run.displayTitle }),
          ),
          Date.now(),
          async (run) => {
            const id = runIdIn(run.url)
            if (id !== undefined && neverRan(await jobsOf(id))) {
              passed(run)
              return 'skip'
            }
            return (await this.flaky(run)) ? 'green' : 'red'
          },
        )
        if (found && grace && !found.past) this.sayGrace(found.red)
        else red = found?.red
      } else {
        red = await redRunOnBase({
          runs,
          liveNames: names,
          jobsOf,
          passed,
          ...(full ? { cleared: (run: NamedRun) => this.flaky(run) } : {}),
        })
      }
      if (red) return { ...red, words: redRunWords(red, workflow) }
    }
    return undefined
  }

  /** Said once per red run: the follow of a held line reads the default branch again and again. */
  private sayGrace(red: NamedRun): void {
    if (this.graceSaid === red.url) return
    this.graceSaid = red.url
    this.out(
      `guard: ${this.repo.base}'s batch run is red (${red.url}), and lands go on until it has been red for ${RED_BATCH_GRACE_MS / 3_600_000} hours`,
    )
  }

  /** The batch workflow the default branch's committed project.yaml declares, if any; a read that fails refuses. */
  private async batchOnBase(): Promise<string | undefined> {
    const listed = await this.sh.read(['git', 'ls-tree', '--name-only', this.origin, '--', 'project.yaml'])
    if (listed === '') return undefined
    const text = listed === null ? null : await this.sh.read(['git', 'show', `${this.origin}:project.yaml`])
    if (text === null)
      throw new Refused('guard', `project.yaml on ${this.repo.base} cannot be read`, 'factory land again')
    return batchWorkflowOf(text)
  }

  /** Whether the server found this red full run flaky. A verdict that cannot be read leaves it red, and says so. */
  private async flaky(run: NamedRun & { event?: string; headSha?: string }): Promise<boolean> {
    const args = verdictArgs(run)
    if (!args) return false
    const ran = await this.sh.run(['factory', ...args])
    const flaky = ran.code === 0 ? isFlaky(ran.out) : undefined
    if (flaky === undefined)
      this.out(
        `guard: the verdict on ${run.url} cannot be read: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
      )
    if (flaky) this.out(`guard: ${run.url} failed only in tests that passed again on the same commit: not red`)
    return flaky === true
  }

  /** The default branch's workflow files (`workflowsAt`); a read that fails refuses. */
  private async workflowsOnBase(): Promise<{ names: Set<string>; texts: Map<string, string> }> {
    const read = await workflowsAt(this.origin, (args) => this.sh.read(['git', ...args]))
    if (!('unreadable' in read)) return read
    const what = read.unreadable ? `${read.unreadable} on ${this.repo.base}` : `${this.repo.base}'s workflow files`
    throw new Refused('guard', `${what} cannot be read`, 'factory land again')
  }

  /**
   * The fast tier for a push repo's moved head, where CI runs the full gate on the push: `checks.ci: true`, the CI workflow
   * file in the checkout, and the default branch as base (a CI workflow need not run on another branch). Otherwise
   * undefined, and the full gate runs here.
   */
  private fastTier(): string | undefined {
    const { fastCheck, root, ciWorkflow, base, defaultBase } = this.repo
    if (this.options.noCi || base !== defaultBase) return undefined
    return existsSync(join(root, '.github', 'workflows', ciWorkflow)) ? fastCheck : undefined
  }

  /** A push repo has no CI before its push: the default branch must not be red, and the head is checked when `--no-ci`, a rebase moved it, or an earlier run owed its check or install. A head whose tree is `proven` owes neither. */
  private async gatePush(proven: boolean): Promise<void> {
    // a remote that is a local path has no CI runs to read (setup refuses the other non-GitHub forges)
    const url = await this.sh.read(['git', 'remote', 'get-url', 'origin'])
    if (url === null)
      throw new Refused(
        'guard',
        'origin cannot be read, so the default branch cannot be told apart from a local path',
        'factory land again',
      )
    if (/github\.com[:/]/i.test(url)) await this.defaultBranchNotRed()
    else this.out("guard: origin is a local path, so the default branch's CI runs are not read")
    const owed = await this.owedPath(CHECK_OWED)
    const install = await this.owedPath(INSTALL_OWED)
    if (proven) {
      // the run on that tree installed what it needed
      for (const file of [owed, install]) rmSync(file, { force: true })
      return
    }
    if (!(this.options.noCi || this.rebaseMoved || existsSync(owed) || existsSync(install))) return
    const why = this.options.noCi
      ? '--no-ci'
      : this.rebaseMoved
        ? 'a rebase moved the head'
        : 'an earlier run owed its check'
    await this.checkMoved(why, 'window')
    rmSync(owed, { force: true })
  }

  /** The check of a push repo's moved head, in the tier it owes. */
  private async checkMoved(why: string, landing: Landing): Promise<void> {
    const fast = this.fastTier()
    if (fast === undefined) await this.check(why, landing)
    else await this.check(`${why}; the fast tier: CI runs ${this.repo.fullCheck} on the push`, landing, fast)
  }

  /** `merge: factory` written in the project file: the factory merges past a missing review, as an admin. */
  private get adminMerges(): boolean {
    return this.repo.merger === 'factory' && this.repo.mergeStated
  }

  /**
   * Whether the rebased head merges without its own CI (NL66): the repo has a `merge-disjoint` rule, which judges the rebase
   * since the head proven green, and the pull request shows the new head. The rule is the repo's: which files are shared
   * is its own knowledge, and a repo without one waits as before. A repo the factory may merge as an admin never skips, so
   * that merge only ever sees a head with green CI. Any doubt is false, and the CI wait follows.
   */
  private async disjoint(pr: PullRequest, head: string): Promise<boolean> {
    if (this.proven === null || this.proven === head) return false
    if (!(await this.disjointOnce(this.proven, head))) return false
    if (!(await this.shows(pr, head))) return false
    this.out(`ci: skipped-disjoint on ${short(head)} (green on ${short(this.proven)} before the rebase)`)
    return true
  }

  /** The `merge-disjoint` answer on `head`, asked once: the batch check and the merge read the same one. */
  private async disjointOnce(proven: string, head: string): Promise<boolean> {
    const asked = this.disjointAnswer
    if (asked?.proven === proven && asked.head === head) return asked.clears
    const clears = await this.disjointRule(proven)
    this.disjointAnswer = { proven, head, clears }
    return clears
  }

  /** The repo's `merge-disjoint` rule on HEAD, rebased since `proven` was green; false where it has none or may not skip. */
  private async disjointRule(proven: string): Promise<boolean> {
    if (this.options.allowRed || this.adminMerges) return false
    // the batch runs every test on the default branch, so a break that only the rebase makes is found there
    if (this.repo.batch) return this.replaysTo(this.origin, proven, 'HEAD')
    const name = makefileIn((candidate) => existsSync(join(this.repo.root, candidate)))
    if (!name || !/^merge-disjoint:/m.test(readFileSync(join(this.repo.root, name), 'utf8'))) return false
    const ran = await this.sh.run(['make', '-C', this.repo.root, 'merge-disjoint'], {
      inherit: true,
      env: {
        MERGE_PROVEN_HEAD: proven,
        MERGE_GUARD_BASE: this.repo.base,
        MERGE_GUARD_WORKFLOW: this.repo.ciWorkflow,
      },
    })
    if (ran.code !== 0) {
      this.out(`ci: make merge-disjoint does not clear ${short(this.head)}: waiting for its CI`)
      return false
    }
    return true
  }

  /**
   * Whether `head` is `tip` replayed onto `base` with no conflict, no merge driver and nothing added (a renumbered
   * migration or a regenerated file gives another tree). Any doubt is no, a commit this clone does not have included.
   */
  private async replaysTo(base: string, tip: string, head: string): Promise<boolean> {
    const from = await this.sh.read(['git', 'merge-base', base, tip])
    if (!from) return false
    const replayed = await this.sh.read(['git', 'merge-tree', '--write-tree', `--merge-base=${from}`, base, tip])
    return replayed !== null && replayed === (await this.treeOf(head))
  }

  /** Whether the pull request shows the head: GitHub reads a push a moment late, and a merge asked before that is refused. */
  private async shows(pr: PullRequest, head: string): Promise<boolean> {
    for (let polls = 1; polls <= SHOWN_READS && this.stopped() === null; polls++) {
      const view = await pullRequest(this.sh, String(pr.number), true).catch((error: unknown) => {
        if (!(error instanceof Refused)) throw error
        return null
      })
      if (view?.headRefOid === head) return true
      await sleep(pollGap(this.pollMs, polls, ''))
    }
    return false
  }

  /** Whether semantic-release reads this repo's commit subjects: a root config file, or `release` in package.json. */
  private releases(): boolean {
    if (RELEASE_CONFIGS.some((name) => existsSync(join(this.repo.root, name)))) return true
    const pkg = join(this.repo.root, 'package.json')
    if (!existsSync(pkg)) return false
    return json<{ release?: unknown }>(readFileSync(pkg, 'utf8'))?.release !== undefined
  }

  /**
   * `--method`, else the first method the repo allows. A repo that releases from commit subjects rebases where it may, so every
   * commit lands as written; a branch with merge commits cannot be rebased by GitHub.
   */
  private async method(): Promise<Method> {
    if (this.options.method) return this.options.method
    const ran = await this.sh.gh(['gh', 'repo', 'view', '--json', METHOD_FIELDS])
    const allowed = ran.code === 0 ? json<Record<string, boolean>>(ran.out) : null
    if (
      allowed?.[methodField('rebase')] === true &&
      this.releases() &&
      (await this.sh.read(['git', 'rev-list', '--merges', `${this.origin}..HEAD`])) === ''
    )
      return 'rebase'
    const method = allowedMethod(allowed)
    if (!method) {
      const said = ran.code === 0 ? '' : `: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`
      throw await ghRefused(
        this.sh,
        'merge',
        `the merge methods the repo allows cannot be read${said}`,
        nextAfter(said, 'factory land --method squash|rebase|merge'),
      )
    }
    return method
  }

  /** The review gate of a refused merge, when it is what still blocks: an unreadable or satisfied one is null. */
  private async reviewDecision(pr: PullRequest): Promise<'REVIEW_REQUIRED' | 'CHANGES_REQUESTED' | null> {
    const ran = await this.sh.gh(['gh', 'pr', 'view', String(pr.number), '--json', 'reviewDecision'])
    const decision = ran.code === 0 ? json<{ reviewDecision?: string }>(ran.out)?.reviewDecision : undefined
    return decision === 'REVIEW_REQUIRED' || decision === 'CHANGES_REQUESTED' ? decision : null
  }

  /**
   * Whether a failed `gh pr merge` merged all the same: GitHub can answer 5xx after the merge went through. Only the head
   * this run asked to merge counts. A server error is read a few times, because the pull request can show the merge late;
   * an unreadable pull request is no proof, so the refusal stands.
   */
  private async mergedAnyway(pr: PullRequest, head: string, said: string): Promise<boolean> {
    const reads = readsAfterFailedMerge(said)
    for (let polls = 1; polls <= reads && this.stopped() === null; polls++) {
      if (polls > 1) await sleep(pollGap(this.pollMs, polls, ''))
      const view = await pullRequest(this.sh, String(pr.number)).catch((error: unknown) => {
        if (!(error instanceof Refused)) throw error
        return null
      })
      if (!mergedAtHead(view, head)) continue
      this.out(`merge: #${pr.number} is merged, though gh pr merge failed: ${said}`)
      return true
    }
    return false
  }

  /**
   * The `pull_request` runs of the head as GitHub lists them now, or the error when they cannot be read. GitHub registers a
   * push's run a moment late, so an empty list is no sign that none comes.
   */
  private async headRuns(head: string, polled = false): Promise<{ runs: HeadRun[] } | { error: string }> {
    const list = ['gh', 'run', 'list', '--commit', head, '--event', 'pull_request', '--limit', '30']
    const read = [...list, '--json', 'databaseId,status,createdAt']
    const ran = await (polled ? this.sh.run(read) : this.sh.gh(read))
    const runs = ran.code === 0 ? json<HeadRun[]>(ran.out) : null
    if (runs === null) return { error: lastLines(ran.err) || `exit ${ran.code}` }
    return { runs }
  }

  /**
   * The runs of a head this land pushed and merged without CI, read once the window is released: GitHub may list a push's run
   * a moment after the merge. Reads repeat every `lateRunGapMs` for at most `lateRunMs`, through a failed read too; a run created
   * before the merge was asked for is cancelled while unfinished (a run the merge itself starts is created after it, so it is
   * left alone; a completed one does not end the look). The look ends with one line: the read error when the last read failed, else that no unfinished run is listed.
   */
  private async cancelLateRuns(late: { head: string; asked: Date }): Promise<void> {
    const started = Date.now()
    let error: string | null = null
    for (;;) {
      const read = await this.headRuns(late.head, true)
      error = 'error' in read ? read.error : null
      if ('runs' in read) {
        const open = read.runs.filter((run) => createdBefore(run, late.asked) && run.status !== 'completed')
        if (open.length > 0) {
          await this.cancelRuns(open.map((run) => run.databaseId))
          return
        }
      }
      const elapsed = Date.now() - started
      if (elapsed >= this.lateRunMs) {
        this.out(
          error === null
            ? `ci: no unfinished run of ${short(late.head)} is listed from before the merge: none is cancelled`
            : `ci: the runs of ${short(late.head)} cannot be read, none is cancelled: ${error}`,
        )
        return
      }
      await sleep(Math.min(this.lateRunGapMs, this.lateRunMs - elapsed))
    }
  }

  /** Best effort: the merge is made, so a failed cancel is a line and never a refusal. */
  private async cancelRuns(ids: readonly number[]): Promise<void> {
    for (const id of ids) {
      const ran = await this.sh.run(['gh', 'run', 'cancel', String(id)])
      this.out(
        ran.code === 0
          ? `ci: cancelled run ${id}: its head is merged without it`
          : `ci: run ${id} is not cancelled: ${lastLines(ran.err || ran.out) || `exit ${ran.code}`}`,
      )
    }
  }

  /**
   * The squash's subject: the pull request's title, numbered as GitHub numbers a squash. A repo that releases from commit subjects
   * keeps the typed subject of its commits instead: a title may carry no type, and then the release would read nothing.
   */
  private async squashSubject(pr: PullRequest): Promise<string> {
    if (!this.releases()) {
      // read again: a title edited during the CI wait is the one the squash takes
      const now = await pullRequest(this.sh, String(pr.number), true)
      return `${await this.titleFor((now ?? pr).title)} (#${pr.number})`
    }
    const { authored } = await this.branchCommits()
    const subject = releaseSubject(authored.map((commit) => commit.subject))
    if (!subject)
      throw new Refused(
        'merge',
        'this repo releases from commit subjects and no commit of the branch is `type: subject`: a squash releases nothing',
        'reword a commit to `type: subject`, /review the range --min standard, then factory land again',
      )
    return `${subject} (#${pr.number})`
  }

  private async merge(pr: PullRequest, head: string): Promise<void> {
    const method = await this.method()
    const merge = ['gh', 'pr', 'merge', String(pr.number), `--${method}`, '--match-head-commit', head]
    if (method === 'squash') merge.push('--subject', await this.squashSubject(pr))
    let ran = await this.sh.run(merge)
    if (ran.code !== 0) {
      let text = lastLines(ran.err || ran.out)
      if (await this.mergedAnyway(pr, head, text)) return
      // one more try after a passing failure, only now that the pull request is read as not merged
      if (passing(text)) {
        await sleep(number(this.sh.io.env.FACTORY_LAND_FETCH_PAUSE_MS, DEFAULT_FETCH_PAUSE_MS))
        ran = await this.sh.run(merge)
        if (ran.code === 0) {
          this.out(`merge: #${pr.number} by ${method}, on a second try`)
          return
        }
        text = lastLines(ran.err || ran.out)
        if (await this.mergedAnyway(pr, head, text)) return
      }
      // gh words a missing approval as "the base branch policy prohibits the merge", so the review decision is asked too
      const decision = await this.reviewDecision(pr)
      // the factory merges, so a missing review is the one refusal it merges past
      if (this.adminMerges && decision === 'REVIEW_REQUIRED') {
        this.out(`merge: #${pr.number} needs a review the forge wants; merging as admin (merge: factory)`)
        ran = await this.sh.run([...merge, '--admin'])
        if (ran.code === 0) {
          this.out(`merge: #${pr.number} by ${method}, as admin`)
          return
        }
        text = lastLines(ran.err || ran.out)
        if (await this.mergedAnyway(pr, head, text)) return
      }
      throw await ghRefused(
        this.sh,
        'merge',
        `gh pr merge ${pr.number} --${method} failed: ${text}${decision ? ` (review decision: ${decision})` : ''}`,
        decision === 'CHANGES_REQUESTED'
          ? 'a reviewer asked for changes: answer them, commit, then factory land again'
          : decision === 'REVIEW_REQUIRED' || /review|approv/i.test(text)
            ? `it waits on another person's review: factory issue defer <id> --attempt <n> --review ${pr.url}`
            : nextAfter(text, 'fix what it names, then factory land again'),
      )
    }
    this.out(`merge: #${pr.number} by ${method}`)
  }

  /** origin's default branch after the merge, or null with a warning: the merge is done, so a failed read never refuses. */
  private async fetchAfterMerge(): Promise<string | null> {
    try {
      return await this.fetch('report')
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.out(`report: landed, but the landed commits cannot be read: ${error.why}`)
      return null
    }
  }

  /**
   * Fast-forwards the main checkout to the landed default branch: the deploy line runs `make -B -C` on it, and a checkout left
   * behind deploys the old head with exit 0. A checkout the owner moved (another branch, a tracked change, commits of its own)
   * is not touched; the report says why and what to run first.
   */
  private async syncMain(landed: string): Promise<void> {
    if (this.repo.defaultBase !== undefined && this.repo.base !== this.repo.defaultBase) return
    const main = await mainCheckoutOf(this.sh)
    if (main === null) {
      this.out(
        `report: the main checkout could not be located: not fast-forwarded to ${short(landed)}; fast-forward it before a deploy`,
      )
      return
    }
    const pull = `git -C ${main} pull --ff-only`
    if (this.repo.defaultBase === undefined) {
      this.out(
        `report: the default branch is unknown: main checkout ${main} is not fast-forwarded; ${pull} before a deploy`,
      )
      return
    }
    const checkout = new Shell(main, this.sh.io)
    checkout.held = this.sh.held
    const on = await checkout.read(['git', 'symbolic-ref', '-q', '--short', 'HEAD'])
    if (on !== this.repo.base) {
      this.out(
        `report: main checkout ${main} is on ${on ?? 'no branch'}, not ${this.repo.base}: not fast-forwarded; ${pull} before a deploy`,
      )
      return
    }
    const dirty = await checkout.run(['git', 'status', '--porcelain', '--untracked-files=no'])
    if (dirty.code !== 0) {
      this.out(
        `report: main checkout ${main} could not be read: ${lastLines(dirty.err || dirty.out)}; not fast-forwarded`,
      )
      return
    }
    if (dirty.out.trim() !== '') {
      this.out(
        `report: main checkout ${main} has tracked changes: not fast-forwarded to ${short(landed)}; ${pull} before a deploy`,
      )
      return
    }
    const merged = await checkout.run(['git', 'merge', '--ff-only', landed])
    if (merged.code !== 0) {
      // Commits of the checkout's own are never rebased here: they were not reviewed, and a deploy line runs from this tree.
      const own = (await checkout.read(['git', 'log', '--format=%h %s', `${landed}..HEAD`]))
        ?.split('\n')
        .filter(Boolean)
      this.out(
        own?.length
          ? `report: main checkout ${main} could not fast-forward to ${short(landed)}: it holds ${own.length} commit(s) that ${this.repo.base} does not: ${own.slice(0, 5).join('; ')}${own.length > 5 ? `; and ${own.length - 5} more` : ''}. Land them from a branch, then git -C ${main} pull --rebase`
          : `report: main checkout ${main} could not fast-forward to ${short(landed)}: ${lastLines(merged.err || merged.out)}`,
      )
      return
    }
    this.out(`report: main checkout ${main} is at or past ${short(landed)}`)
  }

  /**
   * Whether the base gained the checked range and nothing else, with the checked head's tree: one commit on the base the
   * review check passed on (a squash or a merge commit), or as many commits as the range holds (a rebase merge). False when
   * a read fails, so agw is asked.
   */
  private async landedAsChecked(before: string, after: string, head: string): Promise<boolean> {
    const read = (rev: string) => this.sh.read(['git', 'rev-parse', '-q', '--verify', rev])
    if ((await read(`${after}^`)) !== before) {
      const count = (to: string) => this.sh.read(['git', 'rev-list', '--count', `${before}..${to}`])
      const gained = await count(after)
      const ancestor = await this.sh.run(['git', 'merge-base', '--is-ancestor', before, after])
      if (ancestor.code !== 0 || gained === null || gained !== (await count(head))) return false
    }
    const landed = await read(`${after}^{tree}`)
    return landed !== null && landed === (await read(`${head}^{tree}`))
  }

  /**
   * The landed commits, and a landed commit whose review no longer matches. `before..head` is the range the window's
   * review check passed. agw is not asked about it again as one commit: it cannot match a squash that also carries a
   * commit it needed no review for, once the base has moved since the review.
   */
  private async report(before: string, head: string): Promise<void> {
    const after = await this.fetchAfterMerge()
    if (after === null) return
    await this.syncMain(after)
    const log = (await this.sh.read(['git', 'log', '--oneline', `${before}..${after}`])) ?? ''
    this.out(`landed on ${this.repo.base}:`)
    for (const line of log.split('\n').filter(Boolean)) this.sh.io.out(`  ${line}\n`)
    if (this.repo.defaultBase !== undefined && this.repo.base !== this.repo.defaultBase)
      this.out(
        `report: this is not the default branch (${this.repo.defaultBase}): ship with factory issue ship <id> --base ${this.repo.base}`,
      )
    if (this.repo.mode === 'push' || before === after) return
    if (await this.landedAsChecked(before, after, head)) {
      // agw cannot always match the landed commits (a row move adds files no job read; a renamed head is not the reviewed one):
      // the ship's review read takes the checked range instead (`AcceptedReview`)
      if (after !== head) this.accept({ from: before, tip: head, head: after, base: before, renames: [] })
      return
    }
    // the window accepted these commits on the review of the tip they resolve; agw would call them stale again
    if (this.resolved || this.renamed?.head === head || this.keptByRegeneration) return
    try {
      for (const commit of await this.uncovered(`${before}..${after}`, 'report'))
        this.out(
          `report: ${short(commit.sha)} landed without a review that matches it (${commit.reason ?? 'uncovered'}): /review ${commit.sha}^..${commit.sha} --thread ${this.repo.thread}-landed --min standard before you ship`,
        )
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      this.out(`report: ${error.why}`)
    }
  }

  /** The reviewed tip an earlier run accepted a resolution against; a tip the repo no longer has is no tip. */
  private keptTip(): string | undefined {
    const file = this.repo.tip
    if (!file || !existsSync(file)) return undefined
    return readFileSync(file, 'utf8').trim() || undefined
  }

  private keepTip(tip: string): void {
    const file = this.repo.tip
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${tip}\n`)
    } catch {
      // a run again then asks for the review it would have been spared: fail closed
    }
  }

  /** The renames an earlier run made (a land run again after a red CI or a refusal): its record, when it still names this branch's head. */
  private keptRenamed(): Renamed | undefined {
    const file = this.repo.tip ? `${this.repo.tip}.renamed` : undefined
    if (!file || !existsSync(file)) return undefined
    try {
      const read = JSON.parse(readFileSync(file, 'utf8')) as Partial<Renamed>
      const { pre, head, map } = read
      const valid =
        typeof pre === 'string' &&
        typeof head === 'string' &&
        Array.isArray(map) &&
        map.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((p) => typeof p === 'string'))
      return valid ? { pre, head, map } : undefined
    } catch {
      return undefined
    }
  }

  private keepRenamed(renamed: Renamed): void {
    const file = this.repo.tip && !this.onto ? `${this.repo.tip}.renamed` : undefined
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify(renamed)}\n`)
    } catch {
      // a run again then asks for the review it would have been spared: fail closed
    }
  }

  /** Counts a landed head once; the merge is done, so a failed write warns and never refuses. */
  landed(head: string): void {
    const tip = this.repo.tip
    if (tip) {
      try {
        rmSync(`${tip}.renamed`, { force: true })
        rmSync(`${tip}.regenerated`, { force: true })
        rmSync(tip, { force: true })
      } catch (error) {
        this.out(`report: the reviewed tip is not removed (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    const file = this.repo.lands
    if (!file) return
    try {
      if (landedHeads(file).includes(head)) return
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, `${head}\n`)
    } catch (error) {
      this.out(
        `report: the landed head is not recorded (${error instanceof Error ? error.message : String(error)}): review a later range on a new --thread`,
      )
    }
  }

  private stopped(): number | null {
    const signal = this.sh.held?.stopped()
    return signal ? 128 + (constants.signals[signal] ?? 1) : null
  }

  /**
   * A range of plan folder files alone takes no merge window: the plan, public-scan and format checks, then the push of the
   * checked head, one such push of a repo at a time (the `plans` lock). Another push that wins gets this one rejected:
   * it rebases, checks and pushes again.
   */
  async pushPlans(): Promise<number> {
    this.out(`lock: holding the plan push lock of ${this.repo.project}: no merge window`)
    for (let retries = 0; ; retries++) {
      const { base, head } = await this.rebase('line')
      if (base === head) {
        this.out(`nothing to land: HEAD is ${this.origin}`)
        return 0
      }
      await this.review(base)
      await this.planChecks(head, 'line')
      try {
        await this.push(head)
      } catch (error) {
        if (!(error instanceof Refused) || error.step !== 'push' || retries >= PLAN_PUSH_RETRIES) throw error
        if (!(await this.baseMoved())) throw error
        this.out(`push: ${this.origin} moved: rebasing and pushing again`)
        continue
      }
      rmSync(await this.owedPath(CHECK_OWED), { force: true })
      this.dropPartial()
      this.landed(head)
      await this.report(base, head)
      return 0
    }
  }

  /**
   * The window, once more when the default branch moved past the head while it was held: the rebase onto it and the
   * merge-disjoint check run again (a disjoint move merges on the green run, a shared one waits for CI). A second move in
   * the same window refuses, so a window is never held without end. A move of plan folder files alone is not counted:
   * their push takes no window, and this land's proof stands through it (`keptGreen`).
   */
  async land(pr: PullRequest | null, line?: Line): Promise<number> {
    for (let moves = 0; ;) {
      try {
        return await this.landOnce(pr, line)
      } catch (error) {
        if (!(error instanceof MovedUnderWindow)) throw error
        if (!(await this.onlyPlansMoved()) && moves++ > 0)
          throw new Refused('guard', `${this.origin} moved under the window`, 'factory land again')
        this.out(`guard: ${this.origin} moved under the window: the window rebases onto it`)
      }
    }
  }

  /**
   * The window: rebase, review, (check), push, CI, guard, merge, report. A head read green before the window and unchanged by
   * the rebase needs one confirming read; a default branch that moved during the wait is a new head and a full CI wait, unless
   * its tree was proven on top of the land ahead (NL83) or the repo's `make merge-disjoint` clears it.
   */
  private async landOnce(pr: PullRequest | null, line?: Line): Promise<number> {
    this.out(`lock: holding the merge window of ${this.repo.project}`)
    this.entered = true
    this.line = line
    const standing = await this.takeStanding()
    const { base, head } = await this.rebase('window')
    this.windowBase = base
    if (base === head) {
      if (this.repo.mode === 'push') {
        this.out(`nothing to land: HEAD is ${this.origin}`)
        return 0
      }
      throw new Refused(
        'rebase',
        `the branch has no commit beyond ${this.origin}`,
        'nothing to land: close the pull request, or commit the change',
      )
    }
    await this.review(base)
    await this.planChecks(head, 'window')
    const red =
      this.repo.mode === 'pr' && !this.options.noCi && !this.options.allowRed ? await this.knownRed(head) : undefined
    if (red)
      throw new Refused(
        'ci',
        `CI already failed on the tree of ${short(head)}, and it is not run again: ${red.job}${red.url ? ` (${red.url})` : ''}\n${red.tail}`,
        'fix it and commit (a flake: factory land again; if it reads the same run, gh run rerun --failed <run id> first), then factory land again',
      )
    // from here the land behind can stand on this head
    const tree = await this.treeOf(head)
    const under = (await this.treeOf(base)) ?? undefined
    const publish = () => {
      if (tree) line?.publish({ base: this.repo.base, head, tree, under })
    }
    // a move of the plan folder alone keeps what was published, and with it the stack and the batch built on it
    const carried = line && tree ? await this.carriedProof(line.headOf(line.entry), tree, under) : undefined
    if (carried)
      this.out(`ahead: only plan files moved ${this.origin}: a proof of ${short(carried)} stands for ${short(head)}`)
    else publish()
    const proofTree = carried ?? tree
    // the run this land made as the top of a batch, before it was its turn
    const taken = standing?.run
    if (taken && taken.green === undefined)
      await this.gatheringNext(line, proofTree, () => this.ownRun(taken, standing, head, proofTree))
    const kept = tree !== null && (await this.keptGreen(tree, under))
    // a batch declared with this land in it is waited for as ever; else its own green read needs nobody behind it
    const proven =
      line !== undefined &&
      proofTree !== null &&
      (!kept || this.batchOf(line, proofTree) !== undefined) &&
      (await this.batchProof(line, proofTree, head))
    const signalled = this.stopped()
    if (signalled !== null) return signalled
    // unproven, the run here is of the tree this head has, which the lands behind stand on
    if (carried && !proven && this.repo.mode === 'push') publish()
    if (this.repo.mode === 'push' && !this.repo.planOnly) {
      await this.gathering(line, tree, () => this.gatePush(proven || kept))
      await this.noteGreen(head)
    } else if (this.options.noCi && this.proven !== head) await this.check('--no-ci', 'window')
    const pushedHere = await this.pushInWindow(head)
    // origin holds the lead's own range again
    if (this.repo.mode === 'pr') rmSync(await this.owedPath(PUSHED_OVER), { force: true })
    // a plan-only range runs no check: pushed, it owes none
    if (this.repo.mode === 'push') rmSync(await this.owedPath(CHECK_OWED), { force: true })
    if (this.repo.mode === 'push' || !pr) {
      if (proven || kept) this.mergedWithout = this.proofWord
      this.dropPartial()
      this.landed(head)
      await this.report(base, head)
      return 0
    }
    let without: WindowFacts['ci']
    if (proven && (await this.shows(pr, head))) {
      // a repo naming checks.offMini has a guard that takes the proven tree for CI and holds its other rules (the migration
      // numbers); any other guard reads CI on the exact sha, so the rule it stands for is held here
      if (this.repo.guardTakesTree) await this.guard(false, tree ?? undefined)
      else await this.guardHere()
      without = this.proofWord
    } else if (await this.stepProofStands(pr, head)) {
      await this.guard(false, this.stepProven ?? undefined)
      without = 'step-hosts'
    } else if (!this.options.noCi && (await this.disjoint(pr, head))) {
      // no `make merge-disjoint` judged this one, so the merge guard's other rules are held here
      if (this.repo.batch) {
        if (this.repo.guardTakesTree) await this.guard(false, tree ?? undefined)
        else await this.guardHere()
      }
      without = 'skipped-disjoint'
    } else if (kept && (await this.shows(pr, head))) {
      this.out(`ci: proven-tree: only plan files moved ${this.origin}: the green read before stands for ${short(head)}`)
      if (this.repo.guardTakesTree) await this.guard(false, tree ?? undefined)
      else await this.guardHere()
      without = 'proven-tree'
    }
    if (!this.options.noCi && !without) {
      if (carried) publish()
      const stopped = await this.gathering(line, tree, () => this.ci(pr, head, this.proven === head))
      if (stopped !== null) return stopped
      await this.noteGreen(head)
      if (await this.provenOnHosts(head)) {
        await this.guard(false, this.stepProven ?? undefined)
        without = 'step-hosts'
      } else await this.guard()
    }
    // listed before the merge, so a run the merge itself starts (`pull_request: closed`) is never among them
    const read = without ? await this.headRuns(head) : null
    if (read && 'error' in read)
      this.out(`ci: the runs of ${short(head)} cannot be read, none is cancelled: ${read.error}`)
    const listed = read && 'runs' in read ? read.runs : null
    const idle = (listed ?? []).filter((run) => run.status !== 'completed').map((run) => run.databaseId)
    // a head this land pushed with no unfinished run listed: GitHub may register its run late, so it is looked for after the window
    const late = Boolean(without) && pushedHere && idle.length === 0
    if (listed?.length === 0 && !late) this.out(`ci: no run of ${short(head)} is listed: none is cancelled`)
    const asked = new Date()
    await this.merge(pr, head)
    await this.cancelRuns(idle)
    if (late) this.lateRuns = { head, asked }
    this.mergedWithout = without
    this.dropPartial()
    this.landed(head)
    await this.report(base, head)
    return 0
  }

  /** The window's push; a push repo's rejected by a plan push that took no window goes round again. */
  private async pushInWindow(head: string): Promise<boolean> {
    try {
      return await this.push(head)
    } catch (error) {
      if (!(error instanceof Refused) || error.step !== 'push' || this.repo.mode !== 'push') throw error
      if (!(await this.baseMoved()) || !(await this.onlyPlansMoved())) throw error
      throw new MovedUnderWindow()
    }
  }

  /** Runs `body`, the wait for the run this land began as the top; the next batch is declared meanwhile. */
  private async gatheringNext<T>(line: Line | undefined, tree: string | null, body: () => Promise<T>): Promise<T> {
    if (!line || !tree) return body()
    const timer = setInterval(() => this.declareNext(line, tree), this.pollBatchMs)
    try {
      return await body()
    } finally {
      clearInterval(timer)
    }
  }

  /** Runs `body`, the window's own run; lands that stack meanwhile are proven by a run of their top beside it. */
  private async gathering<T>(line: Line | undefined, tree: string | null, body: () => Promise<T>): Promise<T> {
    if (!line || !tree || !(await this.joins())) return body()
    const timer = setInterval(() => {
      if (this.stackedOn(line, tree).ready) this.declare(line, tree)
      this.declareNext(line, tree)
    }, this.pollBatchMs)
    try {
      return await body()
    } finally {
      clearInterval(timer)
    }
  }

  async alreadyMerged(pr: PullRequest): Promise<number> {
    this.out(`pr: #${pr.number} is already merged`)
    // a run that died after the merge did not count it
    this.dropPartial()
    this.landed(pr.headRefOid)
    const after = await this.fetchAfterMerge()
    if (after !== null) await this.syncMain(after)
    const oid = pr.mergeCommit?.oid
    if (oid && after !== null) {
      const line = await this.sh.read(['git', 'log', '--oneline', '-1', oid])
      if (line) this.sh.io.out(`  ${line}\n`)
    }
    return 0
  }
}

/** The attempt of the lead session running this verb, when its Issue is the one named. */
function sessionAttempt(env: Record<string, string | undefined>, issue: string | undefined): string | undefined {
  const lead = /^lead-([1-9][0-9]*)-([1-9][0-9]*)$/.exec(env.FACTORY_SESSION ?? '')
  return lead && lead[1] === issue ? lead[2] : undefined
}

function reportRefusal(io: Io, error: Refused): void {
  io.err(`land: ${error.step}: refused: ${error.why}\nland: next: ${error.next}\n`)
}

async function refusing(io: Io, body: () => Promise<number>, noted?: (error: Refused) => void): Promise<number> {
  try {
    return await body()
  } catch (error) {
    if (!(error instanceof Refused)) throw error
    noted?.(error)
    reportRefusal(io, error)
    return 1
  }
}

/**
 * `factory land`: lands the worktree's branch inside the repo's merge window, the recipe a lead's brief once
 * spelled out in shell. For a repo that ships by pull request (`project.yaml` `ship:` has `via: pr`, or none is stated and
 * GitHub's rules for the base branch demand one): before the lock is asked
 * for, a rebase on origin's default branch (a conflict shows before the wait, and the wait rebases again whenever the branch
 * moves), the review check (`agw review covered`), the push, the pull request (opened here when the branch has none), the
 * head's CI by check bucket and the repo's own `make merge-guard`, so a refusal holds no window (a change already green, whose
 * rebase edits nothing, skips that push, wait and guard, NL86; a rebase during the wait for
 * the lock checks the review again; a rebased head `make merge-disjoint` clears takes no CI read and no guard); then, for a
 * lead above the light row on its first entry, the landing is handed to a light session and the verb stops (`issue
 * hand-over`); then the merge lock, rebase on origin's default branch, review, push (when the rebase moved the head), CI (one confirming read when the head is the
 * one proven green), the merge guard (or the same rule held here), `gh pr merge` by the method the repo allows, and the landed
 * commits. A branch whose pull request is merged prints that landing and exits 0 only when HEAD has nothing it did not
 * land; with such commits it opens the next pull request (`--pr` naming the merged one is refused). A repo that ships by
 * push: rebase and review before the lock, then lock, rebase, review, push to the default
 * branch. A range of plan folder files alone takes no merge window but a lock of its own, from its rebase to its push
 * (`pushPlans`). Every refusal names its step and the next command and exits 1 with nothing merged; 75 is a window not free in time. Every step is safe to repeat, so a
 * second run resumes. It does not deploy and does not ship.
 */
export async function landVerb(words: readonly string[], io: Io): Promise<number> {
  const options = parseOptions(words)
  if (!options.log) return land(options, io)
  let fd: number
  try {
    fd = openSync(options.log, 'a')
  } catch (error) {
    throw usage(
      `land: cannot open log ${options.log}: ${error instanceof Error ? error.message : String(error)}`,
      USAGE,
    )
  }
  let last = '\n'
  let failed = false
  const logFailure = (error: unknown) => {
    if (failed) return
    failed = true
    io.err(`land: cannot write log ${options.log}: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  const append = (text: string) => {
    if (failed) return
    try {
      const bytes = Buffer.from(text)
      let offset = 0
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset)
        if (written === 0) throw new Error('write returned zero bytes')
        offset += written
      }
      if (text) last = text.slice(-1)
    } catch (error) {
      logFailure(error)
    }
  }
  const tee = (write: (text: string) => void) => (text: string) => {
    write(text)
    append(text)
  }
  const logged: LandIo = { ...io, logOutput: true, out: tee((text) => io.out(text)), err: tee((text) => io.err(text)) }
  try {
    let code: number
    try {
      code = await land(options, logged)
    } catch (error) {
      const failure =
        error instanceof FactoryError
          ? error
          : new FactoryError('general', error instanceof Error ? error.message : String(error))
      logged.err(`${failure.toErrorLine()}\n`)
      code = failure.exitCode
    }
    append(`${last === '\n' ? '' : '\n'}rc=${code}\n`)
    return code
  } finally {
    try {
      closeSync(fd)
    } catch (error) {
      logFailure(error)
    }
  }
}

/**
 * A rerun after a refusal comes without `--partial`, so the hold is on disk, until the range merges, before anything can
 * refuse the land.
 */
async function recordPartial(sh: Shell, partial: string | undefined): Promise<void> {
  if (!partial) return
  const issue = issueOfBranch((await sh.read(['git', 'rev-parse', '--abbrev-ref', 'HEAD'])) ?? '')
  const common = await sh.read(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!issue || !common) return
  const file = join(common, REVIEWED_TIP_DIR, `${issue}.partial`)
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${partial}\n`)
  } catch (error) {
    sh.io.err(
      `land: row: --partial is not recorded (${error instanceof Error ? error.message : String(error)}): pass it again on a rerun\n`,
    )
  }
}

async function land(options: Options, io: Io): Promise<number> {
  return refusing(io, async () => {
    const top = await new Shell(process.cwd(), io).read(['git', 'rev-parse', '--show-toplevel'])
    if (!top) throw new Refused('setup', 'not inside a git work tree', 'cd <your worktree>, then factory land again')
    const sh = new Shell(top, io)
    await backToBranch(sh)
    await restoreOrigin(sh)
    await recordPartial(sh, options.partial)
    let repo = await readRepo(sh, options)
    let pr: PullRequest | null = null
    /** the branch's earlier pull request, merged, with commits of HEAD still to land */
    let merged: PullRequest | undefined
    if (repo.mode === 'pr') {
      pr = await pullRequest(sh, options.pr ?? repo.branch)
      // a pull request aimed at another branch (a fix for the branch that runs production) lands there; `--base` must agree with it
      if (pr?.baseRefName && pr.baseRefName !== repo.base) {
        if (options.base)
          throw new Refused(
            'pr',
            `--base ${options.base} but #${pr.number} is aimed at ${pr.baseRefName}: gh pr merge would merge into ${pr.baseRefName}`,
            `gh pr edit ${pr.number} --base ${options.base}, or drop --base, then factory land again`,
          )
        repo = { ...repo, base: pr.baseRefName }
      }
      // a branch with no pull request gets one after its push; a number that names none is a wrong argument
      if (!pr && options.pr)
        throw new Refused('pr', `no pull request #${options.pr}`, 'factory land without --pr, or the right number')
      if (pr?.state === 'MERGED') {
        const lander = new Lander(sh, repo, options)
        if (!(await lander.holdsUnlanded(pr))) return lander.alreadyMerged(pr)
        if (options.pr)
          throw new Refused(
            'pr',
            `#${pr.number} is already merged, and HEAD has commits it did not land`,
            'factory land without --pr: it opens the next pull request',
          )
        // counted before the thread of the next range is read, for a run that died after that merge
        lander.landed(pr.headRefOid)
        if (!options.partial) lander.dropPartialOlderThan(pr.mergedAt)
        repo = { ...repo, thread: threadOf(repo.issue, repo.lands) }
        io.err(`land: pr: #${pr.number} is merged; the commits it did not land take a new pull request\n`)
        merged = pr
        pr = null
      }
      if (pr && pr.state !== 'OPEN')
        throw new Refused(
          'pr',
          `#${pr.number} is ${pr.state.toLowerCase()}`,
          `gh pr reopen ${pr.number}, then factory land again`,
        )
    }
    const lander = new Lander(sh, repo, options, merged?.headRefOid)
    await lander.waitForFix()
    const rebased = await lander.prepare()
    // every commit was dropped by the rebase: the base holds the change under other shas
    if (merged && rebased.base === rebased.head) return lander.alreadyMerged(merged)
    if (repo.mode === 'pr') {
      const ready = await lander.beforeLock(pr, rebased.base, rebased.head)
      if (typeof ready === 'number') return ready
      pr = ready
    } else {
      await lander.review(rebased.base)
      await lander.planChecks(rebased.head, 'line')
    }
    if (repo.planFiles && !options.noCi)
      return await withLock({ project: repo.project, kind: 'plans' }, io, (held) => {
        sh.held = held
        return refusing(io, () => lander.pushPlans())
      })
    if (await lander.handOver()) return 1
    const first = await lander.fixesRedBase()
    try {
      return await withLock(
        {
          project: repo.project,
          kind: 'merge',
          whileWaiting: (line) => lander.whileWaiting(line, pr),
          facts: () => lander.facts(),
          first,
        },
        io,
        (held) => {
          sh.held = held
          return refusing(
            io,
            () => lander.land(pr, held.line),
            (error) => lander.noteRefusal(error),
          )
        },
      )
    } finally {
      await lander.leave()
    }
  })
}
