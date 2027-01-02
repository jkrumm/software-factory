import type { ReleaseUrgency } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'
import { heldTooLong, type PlanInRepo } from '../../kernel/plan-together.ts'
import type { PortError, Result } from '../../kernel/result.ts'

/**
 * When a project with a cadence (`project.yaml` `deploy.cadence`) ships: on the timer, or at once for an incident, a
 * security fix, a change taken back or an ask (`factory deploy now`). What leaves is the newest commit all tests passed on.
 */

/** `plan`: every row of a plan released together has landed and is tested */
export type ReleaseReason = 'timer' | 'asked' | 'plan' | ReleaseUrgency

/** `busy`: nothing was shipped (the deploy lock was not free, or the process died), so the next pass tries again. */
export type ReleaseOutcome = 'live' | 'refused' | 'busy'

export interface Release {
  key: string
  repo: string
  sha: string
  reason: ReleaseReason
  startedAt: Date
  endedAt: Date | null
  outcome: ReleaseOutcome | null
  /** after a red verify: whether the version before is back; null: no rollback was due */
  wentBack: boolean | null
  detail: string | null
}

/** Something that must not wait for the timer: the commit that has to be live, and why. */
export interface AtOnce {
  commit: string
  reason: Exclude<ReleaseReason, 'timer'>
  /** the stored ask it is; absent: an Issue that waits for its release */
  ask?: string
}

/**
 * Why the newest tested commit leaves now; null while it stays. The caller asks only for a commit the live version lacks.
 * A refused commit never leaves again, and after a release that could not go back nothing leaves on the timer: a person or
 * an urgent fix moves it on.
 */
export function releaseDue(input: {
  target: string
  /** the repo's releases, newest first */
  releases: readonly Release[]
  cadenceMs: number
  /** what must leave at once and is in the target */
  atOnce: readonly AtOnce[]
  /** a plan released together still lands here: the timer waits for it (`planRelease`) */
  planHolds?: boolean
  /** whether the target brings something a deploy carries beyond the last refused commit */
  pastRefused: boolean
  now: Date
}): ReleaseReason | null {
  const counted = input.releases.filter((release) => release.outcome !== 'busy')
  if (counted.some((release) => release.outcome === 'refused' && release.sha === input.target)) return null
  const urgent = input.atOnce.find(({ reason }) => reason !== 'plan')
  if (urgent) return urgent.reason
  const planReady = input.atOnce.length > 0
  if (input.planHolds && !planReady) return null
  const [last] = counted
  if (last?.outcome === 'refused' && (last.wentBack === false || !input.pastRefused)) return null
  if (planReady) return 'plan'
  if (!last) return 'timer'
  return input.now.getTime() - last.startedAt.getTime() >= input.cadenceMs ? 'timer' : null
}

/**
 * What plans released together do to the release of their repo. `holds`: one of them has changes waiting here and is not
 * all landed or not all tested, for at most a day after the oldest. `ready`: a commit of each plan whose every row has
 * landed and is in the target, which leaves at once.
 */
export function planRelease(input: {
  plans: readonly PlanInRepo[]
  /** the Issues that wait for the release and are not live */
  waiting: readonly HeldIssue[]
  /** those of them the target holds */
  inTarget: ReadonlySet<IssueId>
  now: Date
}): { holds: boolean; ready: string[] } {
  const own = input.plans.flatMap((plan) => {
    const issues = input.waiting.filter(({ issue }) => plan.issues.has(issue))
    const [first] = issues
    if (!first) return []
    const ready = plan.left === 0 && issues.every(({ issue }) => input.inTarget.has(issue))
    return [{ ready, commit: first.commit, late: issues.some(({ since }) => heldTooLong(since, input.now)) }]
  })
  return {
    holds: own.some(({ ready, late }) => !ready && !late),
    ready: own.filter(({ ready }) => ready).map(({ commit }) => commit),
  }
}

/** What the steps of a release answered: exit codes, null for a step that did not run. */
export interface ReleaseRun {
  deploy: number
  verify: number | null
  back: number | null
  /** the end of what the steps printed */
  log: string
}

/** `factory deploy-lock` could not take the lock in its wait: nothing ran. */
const LOCK_BUSY = 75

/** What a run comes to, in words the incident and the leads read. */
export function releaseResult(run: ReleaseRun): { outcome: ReleaseOutcome; wentBack: boolean | null; detail: string } {
  if (run.deploy === LOCK_BUSY)
    return { outcome: 'busy', wentBack: null, detail: 'the deploy lock was held for the whole wait' }
  if (run.deploy !== 0)
    return { outcome: 'refused', wentBack: null, detail: `\`make deploy\` failed (exit ${run.deploy})` }
  if (run.verify === null || run.verify === 0) return { outcome: 'live', wentBack: null, detail: 'live' }
  const red = `the checks after the deploy failed twice (exit ${run.verify})`
  if (run.back === 0) return { outcome: 'refused', wentBack: true, detail: `${red}; the version before is back` }
  const why = run.back === null ? 'the Makefile has no `rollback`' : `\`make rollback\` failed (exit ${run.back})`
  return {
    outcome: 'refused',
    wentBack: false,
    detail: `${red} and ${why}: the red version is still live, and no release leaves on the timer until one is live again`,
  }
}

/** A migration that takes away what its expand replaced (`-- contract: <file>`), with that expand in the same release. */
export interface BothHalves {
  contract: string
  expand: string
}

const CONTRACT_LINE = /^--\s*contract:\s*(\S+)\s*$/
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** The file a contracting migration names in its first line, without its directory; null for any other migration. */
export function expandOf(firstLine: string): string | null {
  const named = CONTRACT_LINE.exec(firstLine.trim())?.[1]
  return named ? fileName(named) : null
}

/** The contracting migrations a release would bring together with their expand, from the `.sql` files it adds. */
export function bothHalves(added: readonly { path: string; firstLine: string }[]): BothHalves[] {
  const names = new Map(added.map(({ path }) => [fileName(path), path]))
  return added.flatMap(({ path, firstLine }) => {
    const expand = names.get(expandOf(firstLine) ?? '')
    return expand ? [{ contract: path, expand }] : []
  })
}

/** What git and `make version` say of a repo's releases (called outside any transaction). */
export interface ReleaseVersions {
  /**
   * `target`: the newest commit that may leave, which is `green` where all tests run in batches (`tested`), else the
   * default branch's; null: no batch has passed yet. `head`: the newest commit of the default branch.
   */
  refs(input: { repo: string; tested: boolean }): Promise<Result<{ target: string | null; head: string }, PortError>>
  /** the live commit, as `make version` prints it */
  live(input: { repo: string; head: string; deployPaths?: readonly string[] }): Promise<Result<string, PortError>>
  /**
   * Brings the checkout `make deploy` runs in up to origin's default branch. An error where it is on another branch, has a
   * tracked change or a commit origin lacks: a release would then ship work nobody landed.
   */
  ready(input: { repo: string }): Promise<Result<void, PortError>>
  /** whether the version `at` holds `commit`, or lacks of it only paths no deploy carries */
  holds(input: {
    repo: string
    at: string
    commit: string
    deployPaths?: readonly string[]
  }): Promise<Result<boolean, PortError>>
  /** the `.sql` files `to` has and `from` has not, each with its first line */
  addedSql(input: {
    repo: string
    from: string
    to: string
  }): Promise<Result<{ path: string; firstLine: string }[], PortError>>
}

/** Ships a repo in a process of its own, which outlives this server: its own release restarts it. */
export interface ReleaseRunner {
  /** deploys, verifies (`verify`: the `make` targets) and goes back on red; the same key never runs twice */
  start(input: {
    key: string
    project: string
    repo: string
    verify: readonly string[]
  }): Promise<Result<void, PortError>>
  /** `absent`: it never began; `gone`: its process ended without a result */
  read(key: string): Promise<Result<ReleaseRun | 'absent' | 'running' | 'gone', PortError>>
}

/** An Issue whose change landed and waits for its release. */
export interface HeldIssue {
  issue: IssueId
  /** the project whose release it waits for */
  repo: string
  commit: string
  urgent: ReleaseUrgency | null
  /** it waits for the full test run of its plan, not for a release */
  tests: boolean
  /** when the wait began */
  since: Date
}

export interface ReleaseAsk {
  key: string
  /** the commit it asks for; null until the loop first looks */
  sha: string | null
}

/** The releases and what asks for one (`factory.releases`, `factory.release_asks`). */
export interface ReleaseStore {
  /** false: an ask of the repo is open already */
  ask(input: { key: string; repo: string; by: string; at: Date }): Promise<boolean>
  /** the open asks; those that named no commit yet take `head` */
  asks(repo: string, head: string): Promise<ReleaseAsk[]>
  settleAsks(keys: readonly string[], at: Date): Promise<void>
  /** the number of the repo's next release */
  next(repo: string): Promise<number>
  /** false: a release of the repo runs, or the key is taken. `asks`: the open asks it carries */
  claim(input: {
    key: string
    repo: string
    sha: string
    reason: ReleaseReason
    at: Date
    asks: readonly string[]
  }): Promise<boolean>
  /** ends it once; but for `busy`, it settles the asks it carried */
  end(
    key: string,
    input: { outcome: ReleaseOutcome; wentBack: boolean | null; detail: string; at: Date },
  ): Promise<void>
  /** the newest releases, newest first */
  recent(repo: string): Promise<Release[]>
  /** every Issue that waits for a release */
  held(): Promise<HeldIssue[]>
  /** the commits that must be live at once: open asks (null: the newest) and urgent Issues */
  urgent(repo: string): Promise<(string | null)[]>
}
