import { heldTooLong } from '../../kernel/plan-together.ts'
import type { PortError, Result } from '../../kernel/result.ts'

/**
 * When all tests run on a default branch (`project.yaml` `batch`): once for a number of landed changes, or when the oldest
 * untested one has waited long enough, or at once when a repair of a red check landed or a release may not wait. The
 * changes of a plan released together wait for its last row instead, for at most a day.
 */

/** One push or merge to the default branch: a landed change, whatever its number of commits. */
export interface LandedChange {
  before: string
  after: string
  at: Date
}

/** A run of the full workflow: the commit it tests and, once it ended, how. */
export interface FullRun {
  id: number
  attempt: number
  sha: string
  /** when it was asked for; a run asked for before a change landed does not hold it */
  at?: Date
  done: boolean
  conclusion: string | null
  /** when it ended; null while it runs */
  endedAt: Date | null
}

export interface BatchRule {
  changes: number
  afterMs: number
}

/** What a ship's proof reads of the rule. */
export type BatchProject = Pick<BatchRule, 'afterMs'> & Pick<BatchTarget, 'workflow' | 'paths'>

/** Which workflow runs the batch and what it tests (`project.yaml` `batch`). */
export interface BatchTarget {
  workflow: string
  /** what the workflow is started with besides `sha` */
  inputs: Readonly<Record<string, string>>
  /** globs of the files it tests; empty: every file */
  paths: readonly string[]
}

/** `plan`: the last row of a plan released together has landed */
export type BatchReason = 'changes' | 'age' | 'repair' | 'release' | 'plan'

/** A run that ended so judged its commit; a cancelled one did not. */
const JUDGED = new Set(['success', 'failure', 'timed_out'])

/** The changes (given newest first) that landed after the newest one a full run judged, oldest first. */
export function untested(changes: readonly LandedChange[], runs: readonly FullRun[]): LandedChange[] {
  const judged = new Set(runs.filter((run) => run.done && JUDGED.has(run.conclusion ?? '')).map((run) => run.sha))
  const last = changes.findIndex((change) => judged.has(change.after))
  return (last === -1 ? [...changes] : changes.slice(0, last)).reverse()
}

/** The newest landed commit (changes given newest first) all tests passed on: a green full run's, or a flaky one's. */
export function newestGreen(
  changes: readonly LandedChange[],
  runs: readonly FullRun[],
  flaky: ReadonlySet<string>,
): string | null {
  const passed = new Set(runs.filter((run) => run.done && run.conclusion === 'success').map((run) => run.sha))
  return changes.find((change) => passed.has(change.after) || flaky.has(change.after))?.after ?? null
}

/**
 * Whether a release that may not wait needs a run of the newest landing: one of its commits (null: the newest) is not
 * tested, and no run on its way holds it. A commit the listed landings do not name is older than they are, or is no
 * landing's last commit: it counts as untested while anything is.
 */
export function releaseNeedsRun(input: {
  commits: readonly (string | null)[]
  /** the landings, newest first */
  changes: readonly LandedChange[]
  runs: readonly FullRun[]
}): boolean {
  const { changes, runs } = input
  const waiting = untested(changes, runs)
  if (waiting.length === 0) return false
  const place = new Map(changes.map((change, index) => [change.after, index]))
  const running = runs.filter((run) => !run.done).flatMap((run) => place.get(run.sha) ?? [])
  const reaches = Math.min(changes.length, ...running)
  return input.commits.some((commit) => {
    const at = commit === null ? 0 : (place.get(commit) ?? 0)
    return at < waiting.length && at < reaches
  })
}

/** Why a run is due for these untested changes, oldest first; null while it is not. */
export function batchDue(input: {
  waiting: readonly LandedChange[]
  rule: BatchRule
  repaired: boolean
  /** a release that may not wait needs one of them tested */
  urgent: boolean
  /** what of them belongs to plans released together (`kernel/plan-together.ts`); absent: nothing does */
  plans?: PlanChanges
  now: Date
}): BatchReason | null {
  const { waiting, rule, now, plans } = input
  if (waiting.length === 0) return null
  if (input.urgent) return 'release'
  if (input.repaired) return 'repair'
  if (waiting.some((change) => plans?.complete.has(change.after))) return 'plan'
  const counted = waiting.filter((change) => !plans?.held.has(change.after))
  if (counted.length >= rule.changes) return 'changes'
  const [first] = counted
  if (first && now.getTime() - first.at.getTime() >= rule.afterMs) return 'age'
  const held = waiting.find((change) => plans?.held.has(change.after))
  return held && heldTooLong(held.at, now) ? 'age' : null
}

/** Landed changes of plans released together, by commit. */
export interface PlanChanges {
  /** of a plan that still has rows to land here: no run starts for their number or age alone */
  held: ReadonlySet<string>
  /** of a plan whose last row here has landed: their run starts at once */
  complete: ReadonlySet<string>
}

/** The full runs and landings of a repo at its forge (called outside any transaction). */
export interface BatchForge {
  /** the newest batch runs of `workflow` and the newest landings on the default branch, each newest first */
  look(
    repo: string,
    workflow: string,
  ): Promise<Result<{ slug: string; branch: string; runs: FullRun[]; changes: LandedChange[] }, PortError>>
  /** whether a change holds nothing a batch tests: plan files alone, or none of `paths` */
  inert(slug: string, change: LandedChange, paths: readonly string[]): Promise<Result<boolean, PortError>>
  /** starts the batch workflow on a commit of the branch */
  start(input: {
    slug: string
    branch: string
    sha: string
    workflow: string
    inputs: Readonly<Record<string, string>>
  }): Promise<Result<void, PortError>>
}

/** The branch that marks the last commit all tests passed on (called outside any transaction). */
export interface GreenBranch {
  /**
   * Moves it forward to `sha`, a commit of the default branch `branch`. `there`: it is at it already; `ahead`: it is
   * further along. It never moves back or to a commit off the branch: that is `refused`.
   */
  move(input: { repo: string; branch: string; sha: string }): Promise<Result<'moved' | 'there' | 'ahead', PortError>>
}

export interface BatchAsk {
  key: string
  repo: string
  sha: string
  reason: BatchReason
  at: Date
}

/** The runs asked for (`factory.batch_runs`). */
export interface BatchStore {
  /** false: the key is taken, unless its request failed or got no answer before `retryBefore` */
  claim(ask: BatchAsk & { retryBefore: Date }): Promise<boolean>
  /** what came of the request: `problem` null is a started run */
  settle(key: string, at: Date, problem: string | null): Promise<void>
  /** the newest run asked for that did not fail */
  latest(repo: string): Promise<{ sha: string; askedAt: Date } | null>
  /**
   * Whether an Issue filed for a red check of `slug` landed on the project's branch since then. `later`: only one whose
   * merge window began after `since`, so the window that landed the commit of `since` is not counted.
   */
  repairLanded(input: { project: string; slug: string; since: Date; later?: boolean }): Promise<boolean>
}
