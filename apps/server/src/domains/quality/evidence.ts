import { type ReviewThread, statedAcceptance } from '@software-factory/contract'
import { conclusionVerdict, shardFamilyOf } from '../../kernel/checks.ts'
import { EVIDENCE_SAMPLE_CAP } from '../../kernel/edge-need.ts'
import { globMatches } from '../../kernel/glob.ts'

/** `base..head`, as agw's review commands take a range. */
export interface ReviewRange {
  base: string
  head: string
}

/** What the commits a ship names are: where they landed, what they touched. Read from git, never from the lead. */
export interface CommitRead {
  /**
   * `origin/<default>` as it stood when the commits were proven landed: one sha that holds every commit named, whatever a
   * squash or a rebase did to the branch's own commits. The ship asks a deployed version for `deployAt` and the Watch for
   * `mergedSha`, each for this only where that is null. Null when nothing was proven landed.
   */
  landedAt: string | null
  /**
   * The commit of the default branch's first-parent line that holds the commits named (the squash, the merge commit, or
   * the newest of a rebased run): the one CI ran for when the change merged. Unlike `landedAt`, a commit someone else
   * landed after it is not it. Null where the line could not say, and CI is then read at `landedAt`.
   */
  mergedSha: string | null
  /**
   * What a deployed version must hold at the ship: as `mergedSha`, over the commits named, what the lead made on its
   * branch and what `factory land` recorded for the Issue, so a later land of its own counts and another lead's never does.
   * Null where the line holds none of them.
   */
  deployAt?: string | null
  /**
   * What the change added to its base branch: the commit before it as `base`, its last commit there (`mergedSha`) as
   * `head`. What a later fix of the same lines is traced back through. Absent where git could not say.
   */
  landedRange?: ReviewRange
  /** the commits named, full, then what else the lead's branch holds that `origin/<default>` holds: hashes of the default branch */
  commits: string[]
  /** the lead's own commits the default branch does not hold, a squash or a rebase having rewritten them: the pre-landing twins of `commits`; absent: none */
  branchCommits?: string[]
  /** every path they touched */
  paths: string[]
  /** the newest committer time of the commits named */
  mergedAt: Date | null
  /** the Issue's own commits as ranges of the default branch, oldest first: what a review judges */
  reviewRanges: ReviewRange[]
  /** the branch asked for, when it was not the default */
  base?: string
}

/** One commit a review does not cover, with the review level agw says it needs. */
export interface UncoveredCommit {
  sha: string
  subject: string
  required: string
  reason?: string
}

/** What agw says of a range: the review it asks for and whether the ledger covers every commit in it. */
export interface ReviewRead {
  tier: string
  covered: boolean
  uncovered: UncoveredCommit[]
  /** whether a review covers a commit of the range that owes one (standard or deep); absent: none does */
  reviewed?: boolean
  /** the reviews that cover the range's commits, as agw's job ids (`coveredBy`), each once; absent when none is named */
  jobs?: string[]
}

/** What agw's ledger holds of one review thread at the ship: the seat agw routed it to, which the record keeps as it says. */
export interface LedgerThread {
  thread: string
  key: string
  /** when the covering round was created; absent when agw did not say */
  startedAt?: string
  /** the round that covered the commits */
  job: string
  tier: string
  rounds: number
  outcome: string | null
  /** agw's own seat for the job, in its route table's words */
  routed: { model: string; effort: string } | null
  wallMs: number | null
  findings: { total: number; important: number; applied: number; declined: number; open: number }
}

/** The head of the pull request a ship landed through, beside the commit that merged it. */
export interface MergedHead {
  sha: string
  /** the merged commit has exactly the head's tree: what CI proved of the head it proved of the merge */
  sameTree: boolean
  /** the branch the pull request merged into */
  branch: string
}

/** The merged commits a ship named, as evidence. */
export interface CommitsEvidence {
  /** hashes reachable from the default branch (`landedAt`) */
  commits: string[]
  /** the lead's pre-landing commits a squash or rebase rewrote (`CommitRead.branchCommits`); absent: none, and on older evidence, where they are in `commits` */
  branchCommits?: string[]
  landedAt: string | null
  /** the branch the change landed on, when it is not the remote's default; absent: the default branch */
  base?: string
  /** the repo the commits are in, by name, when the ship named another than the lead's worktree's */
  repo?: string
  /** the commit CI is read for; absent on evidence recorded before it existed, where `landedAt` stands in */
  mergedSha?: string | null
  /** what the change added to its base branch (`CommitRead.landedRange`); absent where unread, and on older evidence */
  landedRange?: ReviewRange
  /** the pull request's head against `mergedSha`, compared once at the ship; absent where unread, and on older evidence */
  head?: MergedHead
  mergedAt: string | null
  /** whether any path is one a deploy carries: docs, text and tests are not */
  deploys: boolean
  /** a sample, as `commits` is; `deploys` was worked out from all of them */
  paths: string[]
  /** every workflow file the commits touched (`workflowFiles`), where `paths` is a sample; absent: none, or recorded before it existed */
  workflows?: string[]
}

/**
 * The review of a ship, or the record that there was none. A review is evidence when it exists (`covered`); the others
 * are recorded with their reason, and never refuse a ship (NL23), so the friction loop can count them.
 */
export type ReviewStatus = 'covered' | 'not_required' | 'uncovered' | 'unknown'

export interface ReviewEvidence {
  status: ReviewStatus
  /** the level agw asked for; null when it was not asked */
  tier: string | null
  ranges: ReviewRange[]
  uncovered: UncoveredCommit[]
  /** why there is no review: what agw said, or why it could not be asked */
  reason: string | null
  /** the covering reviews with the seat agw named for each; absent when none was read */
  threads?: ReviewThread[]
}

/** One line of the acceptance the lead states: met, or not met and why. */
export interface AcceptanceStatement {
  status: 'met' | 'not_met'
  text: string
}

/**
 * What a ship states of the Issue's acceptance, one line per criterion. Empty is the recorded absence (the ship stated
 * nothing), which the friction loop counts like an unreviewed ship. A record and a count, never a gate: `not_met` is honest.
 */
export interface AcceptanceEvidence {
  statements: AcceptanceStatement[]
  /** the 1-based lines that stated neither met nor not met and were stored as not met; absent when there were none */
  unstated?: number[]
  /** the 1-based lines stated met that name a workflow of the ship, are no static check of it, have no successful run on its head (or a standing-in one, `later`) and cite no successful run of it by id that cannot fire on the merge, stored as not met (`proveWorkflows`); absent when there were none */
  unproven?: number[]
}

/** The most characters of one statement kept; a longer line is cut, never refused. */
const MAX_STATEMENT_CHARS = 500

/**
 * The lead's lines as statements, never refused. The natural forms (a list marker, a dash for the colon, bold) are
 * normalised and a line over the cap is cut. A line that starts with neither `met` nor `not met` has no stated
 * status: it is kept whole as `not_met` and its 1-based number is named in `unstated`, so the ship answer can say so.
 */
export function parseAcceptance(lines: readonly string[]): AcceptanceEvidence {
  const statements: AcceptanceStatement[] = []
  const unstated: number[] = []
  lines.forEach((line, index) => {
    const stated = statedAcceptance(line)
    if (!stated) {
      unstated.push(index + 1)
      statements.push({ status: 'not_met', text: line.trim().slice(0, MAX_STATEMENT_CHARS) })
      return
    }
    statements.push({ status: stated.status, text: stated.text.slice(0, MAX_STATEMENT_CHARS) })
  })
  return unstated.length > 0 ? { statements, unstated } : { statements }
}

/** The words a lead types when it has no reason for an unmet line: `--not-met none`, `n/a`, `-`. */
const PLACEHOLDER_WHY = /^(?:none|n\/?a|nothing|nil|null|tbd|todo|-+)$/i

/**
 * The 1-based line of the first `not met` whose why is a placeholder, or undefined. It would be stored as the reason of an
 * unmet criterion, so a ship that carries one is refused, never recorded.
 */
export function placeholderWhy(acceptance: AcceptanceEvidence): number | undefined {
  const index = acceptance.statements.findIndex(
    (line) => line.status === 'not_met' && PLACEHOLDER_WHY.test(line.text.trim().replace(/[.!]+$/, '')),
  )
  return index < 0 ? undefined : index + 1
}

/** One check of a run of verify, as data, whatever it printed. */
export interface CheckRecord {
  name: string
  ok: boolean
  detail: string
  /** red but not this change's (failed the same way before the ship, or the ship reaches nothing it reads): not counted */
  inherited?: boolean
  /** a `ci` check that saw no CI: `ok`, and not a pass the first-verification figure counts */
  unread?: boolean
  /** why it saw no CI (`UnreadCode`); absent on a row stored before the code */
  unreadCode?: string
}

export const MAX_RECORDED = EVIDENCE_SAMPLE_CAP

const TEXT_FILE = /\.(md|mdx|txt)$/
const TEST_DIR = /(^|\/)(test|tests|__tests__)\//
const TEST_FILE = /\.(test|spec)\./

/**
 * A path no deploy carries: documents (`docs/plan.yaml` is one), text, licences, tests and the root `project.yaml`, which
 * the server reads from the default branch when it syncs projects. Mirrors `scripts/verify.sh`'s `inert_path`.
 */
export function isBuiltinInert(path: string): boolean {
  return (
    path.startsWith('docs/') ||
    path === 'project.yaml' ||
    TEXT_FILE.test(path) ||
    /(^|\/)LICENSE/.test(path) ||
    /(^|\/)\.gitignore$/.test(path) ||
    TEST_DIR.test(path) ||
    TEST_FILE.test(path)
  )
}

/**
 * A path no deploy of the project carries: built-in inert, or (where the project declares `deploy.paths`) matched by none
 * of its globs. With none declared, which is the default, only the built-in floor applies.
 */
export function isInert(path: string, deployPaths: readonly string[] = []): boolean {
  if (isBuiltinInert(path)) return true
  return deployPaths.length > 0 && !deployPaths.some((glob) => globMatches(glob, path))
}

export const deploys = (paths: readonly string[], deployPaths: readonly string[] = []): boolean =>
  paths.some((path) => !isInert(path, deployPaths))

/** The tiers that owe a lead no review (NL12: light goes). */
export const FREE_TIERS: readonly string[] = ['none', 'light']

/** The review as evidence, from what agw answered for the ship's ranges (null: it could not be asked). */
export function reviewOf(input: {
  ranges: readonly ReviewRange[]
  read: ReviewRead | null
  /** why `read` is null */
  problem: string | null
}): ReviewEvidence {
  const ranges = [...input.ranges]
  const { read } = input
  if (!read) {
    return {
      status: 'unknown',
      tier: null,
      ranges,
      uncovered: [],
      reason: input.problem ?? 'no review was asked: none of the commits is on the default branch to review',
    }
  }
  if (read.covered) {
    return {
      status: read.tier === 'none' ? 'not_required' : 'covered',
      tier: read.tier,
      ranges,
      uncovered: [],
      reason: null,
    }
  }
  // NL12: a review is owed at standard or deep. A commit agw routes to light is covered by the checks, so it is no absence.
  // Fail closed: only a non-empty list of light or none commits is no absence; an empty list or an unknown tier still is.
  const owed = read.uncovered.filter((c) => !FREE_TIERS.includes(c.required))
  if (read.uncovered.length > 0 && owed.length === 0) {
    // a reviewed change with an unreviewed light commit beside it was reviewed, not exempt
    return { status: read.reviewed ? 'covered' : 'not_required', tier: read.tier, ranges, uncovered: [], reason: null }
  }
  const named = owed.map((c) => `${c.sha.slice(0, 12)} ${c.subject} (needs ${c.required})`).join('; ')
  return {
    status: 'uncovered',
    tier: read.tier,
    ranges,
    uncovered: owed,
    reason: `agw does not cover the range${named ? `: ${named}` : ''}`,
  }
}

/** What CI says of one commit: never `unknown`, which is only the record of a read that failed. */
export type CiState = {
  status: 'green' | 'red' | 'running' | 'missing'
  /** the failing (or running) check's page, else the pull request's; null when there is none */
  url: string | null
  /** the failing check by name, or why there is nothing to read */
  reason: string | null
  /** set on a `running` state whose unfinished checks all only wait for a runner: every one is queued */
  queued?: boolean
  /** every red check by name, on a `red` state read from the checks themselves */
  failed?: string[]
  /** every check that has not finished, by name */
  unfinished?: string[]
  /** set where the commit was read against a green head of the same tree (`standingOnHead`) */
  byHead?: {
    /** how many of the commit's checks count as green by the head's run */
    proven: number
    /** how many checks the commit shows */
    shown: number
  }
}

/** CI of the pull request a ship landed through: its number and head, and what CI said of that head. */
export type CiRead = CiState & {
  pr: number | null
  headSha: string | null
  /** the branch the pull request merged into */
  base?: string
  /** whether the merged commit's tree equals the head's; absent where it was not compared */
  sameTree?: boolean
}

/**
 * The CI conclusion of the pull request a ship landed through. Recorded with its reason and never a refusal (NL23);
 * `red` and `missing` are what the friction loop counts.
 */
export interface CiEvidence {
  status: CiState['status'] | 'unknown'
  pr: number | null
  headSha: string | null
  url: string | null
  reason: string | null
}

/** One check run or commit status of a commit, as GitHub gave it. */
export interface CiLine {
  name: string
  /** `completed`, or anything else for one that has not finished */
  status: string
  conclusion: string | null
  url: string | null
}

/**
 * Any red is red (the first failing check named), then any unfinished is running. A check that was cancelled and passed
 * under no other line of its name leaves the commit unjudged. Then at least one success is green.
 */
export function ciStateOf(lines: readonly CiLine[]): CiState {
  const namesOf = (some: readonly CiLine[]) => [...new Set(some.map((line) => line.name))]
  const reds = lines.filter((line) => line.status === 'completed' && conclusionVerdict(line.conclusion) === 'red')
  const unfinished = namesOf(lines.filter((line) => line.status !== 'completed'))
  const open = unfinished.length > 0 ? { unfinished } : {}
  const [red] = reds
  if (red)
    return { status: 'red', url: red.url, reason: `${red.name} ${red.conclusion}`, failed: namesOf(reds), ...open }
  const running = lines.find((line) => line.status !== 'completed')
  if (running) {
    const queued = lines.filter((line) => line.status !== 'completed').every((line) => line.status === 'queued')
    const reason = queued ? `${running.name} is queued for a runner` : `${running.name} is still running`
    return { status: 'running', url: running.url, reason, ...(queued ? { queued } : {}), ...open }
  }
  const passed = new Set(namesOf(lines.filter((line) => conclusionVerdict(line.conclusion) === 'green')))
  const cut = lines.find((line) => line.conclusion === 'cancelled' && !passed.has(line.name))
  if (cut) return { status: 'missing', url: null, reason: `${cut.name} was cancelled` }
  if (passed.size > 0) return { status: 'green', url: null, reason: null }
  return {
    status: 'missing',
    url: null,
    reason: lines.length === 0 ? 'no check ran' : 'no check concluded in success or failure',
  }
}

/**
 * The merged commit's checks, each one the head ran green under the same name counted green: for a merge with the head's
 * own tree. A check the head did not run stays as it is. Null where the head is not green as a whole.
 */
export function standingOnHead(
  merged: readonly CiLine[],
  head: readonly CiLine[],
): { lines: CiLine[]; proven: number } | null {
  if (ciStateOf(head).status !== 'green') return null
  const ran = new Set(head.filter((line) => conclusionVerdict(line.conclusion) === 'green').map((line) => line.name))
  let proven = 0
  const lines = merged.map((line) => {
    if (!ran.has(line.name) || (line.status === 'completed' && conclusionVerdict(line.conclusion) === 'green'))
      return line
    proven++
    return { ...line, status: 'completed', conclusion: 'success' }
  })
  return { lines, proven }
}

/** A check's name without a shard suffix: a reshuffle or another shard count keeps the family. */
const familyOf = (name: string): string => shardFamilyOf(name) ?? name

/**
 * Whether the checks of the red line's family that ran in `lines` all passed; null when none of the family is there. A
 * skipped one says nothing beside one that ran (two workflows may name a job alike, one of them skipping it), and a
 * family that was only skipped did not pass.
 */
function familyPassed(red: CiLine, lines: readonly CiLine[]): boolean | null {
  const family = lines.filter((one) => familyOf(one.name) === familyOf(red.name))
  if (family.length === 0) return null
  const ran = family.filter((one) => one.conclusion !== 'skipped')
  return ran.length > 0 && ran.every((one) => conclusionVerdict(one.conclusion) === 'green')
}

/**
 * The first of the later commits that clears what was red in `red`, or null: its CI is green, it passed a red check,
 * and for each other red check the checks of its family all ran there and passed. A family it does not carry at all may
 * have passed on another of the later commits, whatever the rest of that one's CI says: a CI may post a commit's verdict
 * as a status on a newer head (basalt-ui's full run). A run that skipped the check says nothing of it.
 */
export function clearingCommit(
  red: readonly CiLine[],
  later: readonly { sha: string; lines: readonly CiLine[] }[],
): string | null {
  const failed = red.filter((line) => line.status === 'completed' && conclusionVerdict(line.conclusion) === 'red')
  const clears = ({ lines }: { lines: readonly CiLine[] }): boolean => {
    if (ciStateOf(lines).status !== 'green') return false
    const here = failed.map((line) => ({ line, passed: familyPassed(line, lines) }))
    if (failed.length > 0 && !here.some(({ passed }) => passed)) return false
    return here.every(({ line, passed }) => passed ?? later.some((other) => familyPassed(line, other.lines) === true))
  }
  return later.find(clears)?.sha ?? null
}

/** The ship's CI as evidence, from what the port answered (null: it could not be asked). */
export function ciOf(input: { read: CiRead | null; problem: string | null }): CiEvidence {
  const { read } = input
  if (!read)
    return {
      status: 'unknown',
      pr: null,
      headSha: null,
      url: null,
      reason: input.problem ?? 'no CI was asked: none of the commits is on the default branch',
    }
  return { status: read.status, pr: read.pr, headSha: read.headSha, url: read.url, reason: read.reason }
}
