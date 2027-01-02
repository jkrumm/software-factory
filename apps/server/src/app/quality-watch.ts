import type { Repos } from '../domains/leads/ports.ts'
import type { CommitsEvidence } from '../domains/quality/evidence.ts'
import type { DeployLock, LeadCheckout, Proof, ProofInput, Projects } from '../domains/quality/ports.ts'
import {
  type AlertState,
  alertCheck,
  type Check,
  liveProof,
  DEFAULT_RECHECK_MS,
  DEFAULT_RETRY_MS,
  markInherited,
  markReachability,
  markUnreached,
  nextCheckAt,
  REACHABILITY_MAX_MS,
  outcomeOf,
  storedChecks,
  reachesRuntime,
  stepOf,
  type Timing,
} from '../domains/quality/watch.ts'
import type { OpenWatch, QualityStore } from '../domains/quality/store.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import type { EffectPorts } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IdSource, IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { passMoved } from '../kernel/pass-time.ts'
import { repoNameOf } from '../kernel/repo-name.ts'
import { TOGETHER_HOLD_MS } from '../kernel/plan-together.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { recordIn } from './issues.ts'
import { moveUpIfDue } from './move-up.ts'
import { checkoutOf, type QualityUnit } from './quality-ship.ts'

export interface OpenDeps {
  uow: QualityUnit
  clock: Clock
  projects: Projects
  checkout: LeadCheckout
  repos: Repos
}

/** The directory a ship's watch reads: the other repo the ship named, else where the lead's worktree is. */
async function watchedRepo(
  deps: OpenDeps,
  issue: Issue,
  attempt: number,
  shipped: CommitsEvidence | null | undefined,
): Promise<Result<string>> {
  if (shipped?.repo) return deps.repos.locate(shipped.repo)
  const where = await checkoutOf(deps.checkout, issue, attempt)
  return where.ok ? ok(where.value.repo) : where
}

/**
 * The `start_watch` effect's port: opens the watch the ship planned, with the window the project sets. It only writes
 * the watch; `checkWatches` runs verify when the window is over, so a long window holds no outbox pass. The effect's key
 * is the watch's, so a run again opens nothing twice.
 */
export function startWatchPort(deps: OpenDeps): EffectPorts['start_watch'] {
  return async (effect) => {
    const loaded = await deps.uow.run(async ({ work, quality }) => {
      const history = await work.history(effect.issueId)
      if (!history) return ok(null)
      const ship = await quality.lastShip(effect.issueId, effect.payload.attempt)
      return ok({ issue: replay(effect.issueId, history), commits: ship?.commits })
    })
    if (!loaded.ok) return loaded
    if (!loaded.value?.issue) return err(portError('gone', `no Issue ${effect.issueId}`))
    // The project is the directory the change landed in: the lead's, as its package located it, or the one the ship named.
    const where = await watchedRepo(deps, loaded.value.issue, effect.payload.attempt, loaded.value.commits)
    if (!where.ok) return where
    const project = await deps.projects.checksOf(where.value, loaded.value.commits?.base)
    if (!project.ok) return project
    const opened = await deps.uow.run(async ({ quality }) => {
      await quality.openWatch({
        key: effect.key,
        issueId: effect.issueId,
        attempt: effect.payload.attempt,
        watch: effect.payload.watch,
        startedAt: deps.clock.now(),
        windowMs: project.value.windowMs,
        answer: null,
      })
      return ok(undefined)
    })
    return opened
  }
}

export interface WatchDeps extends OpenDeps {
  ids: IdSource
  proof: Proof
  /** a check of a project waits while its deploy lock is held: it would read a deploy half done */
  deploys: DeployLock
  timing: Timing
  /** no check before this: a restart is a deploy, and a check that ran in it would read the deploy as a regression */
  checksFrom: Date
  /** the server stopping: a check that is killed says nothing */
  signal: AbortSignal
  /** how long a pass with a free place waits for a running check before it looks for watches that fell due; unset: 30 seconds */
  rereadMs?: number
  /** how long a check holds its watch in a running server; boot gives back what a dead process held */
  leaseMs?: number
  /**
   * The alert subjects the Issue was born from, with when each last came up and its window. Unset, or none: no `alert` check. A
   * read that fails is none too: a monitor that cannot be read never holds a watch.
   */
  alerts?: (issueId: IssueId) => Promise<readonly AlertState[]>
  /** whether the Issue is a row of a plan released together: its full run may come a day later. Unset: none is */
  together?: (issueId: IssueId) => Promise<boolean>
}

const LEASE_MS = 15 * 60_000
/** Checks at once: each may run a repo's whole `make verify`, and the host's CPU is short. */
const MAX_AT_ONCE = 2
const REREAD_MS = 30_000
/** How far back the CI ledger is asked for a workflow only the default branch runs. */
const PUSH_ONLY_WINDOW_MS = 30 * 24 * 60 * 60_000

/** How the watch times its checks until the project says otherwise: the first retry a minute on, a blocked checkout looked at again after five. */
export const DEFAULT_TIMING: Timing = { retryMs: DEFAULT_RETRY_MS, recheckMs: DEFAULT_RECHECK_MS }

export interface WatchPass {
  checked: number
  passed: number
  regressed: number
}

/**
 * One pass over the open watches: each whose window is over (or whose retry is due) is claimed and committed, verify
 * runs off the transaction, and its result is recorded in a new one. Green records `watch_passed`; a red is retried
 * before it is a regression, because a flaky probe or a deploy still settling must not send a lead back to work; the
 * red after the last retry records `regressed`. A checkout that is not ours to move (blocked) is neither, and is
 * looked at again later. Every answer is keyed by the watch, so a crash anywhere replays to one answer.
 *
 * Checks run side by side, `MAX_AT_ONCE` at most and one per checkout, in order within it. While one runs, watches that
 * fall due are started too, each watch once per pass. The pass returns, or throws, only when every check has ended.
 */
export async function checkWatches(deps: WatchDeps): Promise<Result<WatchPass, PortError>> {
  const pass: WatchPass = { checked: 0, passed: 0, regressed: 0 }
  if (deps.clock.now() < deps.checksFrom) return ok(pass)
  // one watch that cannot be prepared (its repo moved) holds no other back: the first error is the pass's, at the end
  let failed: PortError | undefined
  let thrown: { error: unknown } | undefined
  const started = new Set<string>()
  const lanes = new Map<string, Lane>()
  /** The checks in flight by lane, the oldest first. */
  const running = new Map<string, Promise<void>>()

  const start = (watch: OpenWatch, { name, where }: Lane): void => {
    started.add(watch.key)
    const check = async () => {
      try {
        const checked = await checkOne(deps, watch, where, pass)
        // Only the oldest check restarts the watchdog's count: a newer one that ends says nothing of one that hangs.
        if (!checked.ok) failed ??= checked.error
        else if (running.keys().next().value === name) passMoved()
      } catch (error) {
        thrown ??= { error }
      } finally {
        running.delete(name)
      }
    }
    running.set(name, check())
  }

  try {
    while (!deps.signal.aborted) {
      const now = deps.clock.now()
      const open = await deps.uow.run(async ({ quality }) => ok(await quality.openWatches(now)))
      if (!open.ok) {
        failed ??= open.error
        break
      }
      const due = open.value.filter(
        (watch) => !started.has(watch.key) && nextCheckAt(watch, watch.ran, deps.timing) <= now,
      )
      // Every lane is known before the first start: a check that ends in between must not let a newer watch overtake.
      for (const watch of due) {
        if (!lanes.get(watch.key)?.where.ok) lanes.set(watch.key, await laneOf(deps, watch))
      }
      if (deps.signal.aborted) break
      for (const watch of due) {
        const lane = lanes.get(watch.key)
        if (lane && running.size < MAX_AT_ONCE && !running.has(lane.name)) start(watch, lane)
      }
      if (running.size === 0) break
      await oneEnded([...running.values()], running.size < MAX_AT_ONCE ? (deps.rereadMs ?? REREAD_MS) : null)
    }
  } finally {
    await Promise.all(running.values())
  }
  if (thrown) throw thrown.error
  return failed ? err(failed) : ok(pass)
}

/** Where a watch's checks run, and the name only one check at a time may hold: that checkout's real path. */
interface Lane {
  name: string
  where: Result<string>
}

/** A watch whose checkout cannot be found gets a lane of its own: `checkOne` ends it or answers the error. */
async function laneOf(deps: WatchDeps, watch: OpenWatch): Promise<Lane> {
  const loaded = await deps.uow.run(async ({ work, quality }) => {
    const history = await work.history(watch.issueId)
    if (!history) return ok(null)
    const ship = await quality.lastShip(watch.issueId, watch.attempt)
    return ok({ issue: replay(watch.issueId, history), commits: ship?.commits })
  })
  if (!loaded.ok) return { name: watch.key, where: loaded }
  if (!loaded.value) return { name: watch.key, where: err(portError('gone', `no Issue ${watch.issueId}`)) }
  const where = await watchedRepo(deps, loaded.value.issue, watch.attempt, loaded.value.commits)
  if (!where.ok) return { name: watch.key, where }
  // An Issue names its repo by name or path: both are one checkout.
  const real = await deps.repos.locate(where.value)
  return { name: real.ok ? real.value : where.value, where }
}

/** Waits until one of the checks has ended, or for `ms` at most. */
async function oneEnded(checks: readonly Promise<void>[], ms: number | null): Promise<void> {
  if (ms === null) return Promise.race(checks)
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms)
  })
  await Promise.race([...checks, waited])
  clearTimeout(timer)
}

/** Whether the Issue is still in the watch this record opened: not cancelled, not on another ship. */
const isWatching = (issue: Issue | null, watch: OpenWatch): issue is Issue =>
  issue?.state === 'watching' && issue.watch === watch.watch

async function checkOne(
  deps: WatchDeps,
  watch: OpenWatch,
  where: Result<string>,
  pass: WatchPass,
): Promise<Result<void, PortError>> {
  const now = deps.clock.now()
  const lease = new Date(now.getTime() + (deps.leaseMs ?? LEASE_MS))
  const release = () => deps.uow.run(async ({ quality }) => ok(await quality.releaseWatch(watch.key)))

  // Claim and commit, and read what the check needs: the Issue, and what its ship deployed.
  const claimed = await deps.uow.run(async ({ work, quality }) => {
    if (!(await quality.claimWatch(watch.key, now, lease))) return ok(null)
    const history = await work.history(watch.issueId)
    const issue = history ? replay(watch.issueId, history) : null
    // The watch is moot once its Issue has moved on (cancelled, or another ship began): there is nothing to verify.
    if (!isWatching(issue, watch)) {
      await quality.answerWatch(watch.key, 'ended', now)
      return ok(null)
    }
    const ship = await quality.lastShip(watch.issueId, watch.attempt)
    // What verify said of the repo before this ship: a make target red the same way then is not this change's.
    // A ship into another repo has no such record: the Issue's repo is not the one its checks run in.
    const own = !ship?.commits?.repo
    const before =
      ship && own
        ? await quality.baselineChecks({ repo: issue.repo, before: ship.at, exceptIssue: watch.issueId })
        : null
    // And what another lead already owns: a red that Issue's watch regressed on is that lead's, not this change's.
    const owned =
      ship && own ? await quality.openRegressionChecks({ repo: issue.repo, exceptIssue: watch.issueId, now }) : []
    const baseline = before || owned.length > 0 ? [...(before ?? []), ...owned] : null
    // Under deploy mode `make` alone is this read: a push that deploys by itself (`auto`) may carry a document live.
    const reaches = reachesRuntime((await quality.view(watch.issueId)).ships)
    const deployProject = repoNameOf(ship?.commits?.repo ?? issue.repo)
    return ok({ ship, baseline, reaches, deployProject, head: await headProof(quality, issue, ship?.commits, now) })
  })
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(undefined)
  const { ship, baseline, reaches, head, deployProject } = claimed.value
  if (!where.ok) return releaseThen(release, where)
  const repo = where.value
  // Held, not red: nothing is run or recorded while the project deploys, up to the ceiling an outage is waited on too.
  const holdUntil = watch.startedAt.getTime() + watch.windowMs + REACHABILITY_MAX_MS
  const deploying = async (): Promise<Result<boolean, PortError>> =>
    now.getTime() < holdUntil ? deps.deploys.deploying(deployProject) : ok(false)
  const before = await deploying()
  if (!before.ok || before.value) return releaseThen(release, before)

  const project = await deps.projects.checksOf(repo, ship?.commits?.base)
  if (!project.ok) return releaseThen(release, project)
  const { batch } = project.value
  const waitsMs = batch && (await deps.together?.(watch.issueId)) ? TOGETHER_HOLD_MS : 0
  const input: ProofInput = {
    repo,
    makeVerify: project.value.makeVerify,
    ...(project.value.makeTargets?.length ? { makeTargets: project.value.makeTargets } : {}),
    probes: project.value.probes,
    ...(ship?.commits?.base ? { base: ship.commits.base } : {}),
    ...(project.value.deployMode === 'make' && ship?.commits?.deploys !== false
      ? { version: versionOf(ship, project.value.deployPaths) }
      : {}),
    // CI applies to an inert change too: only a project that ships by pull request, and a landed commit, are asked.
    ...((project.value.ci || project.value.batch) && ship?.commits?.landedAt
      ? {
          ci: {
            landedAt: ship.commits.landedAt,
            mergedSha: ship.commits.mergedSha ?? null,
            mergedAt: ship.commits.mergedAt,
            now: now.toISOString(),
            ...(head ? { head } : {}),
            ...(batch ? { batch: { ...batch, afterMs: batch.afterMs + waitsMs, commits: ship.commits.commits } } : {}),
          },
        }
      : {}),
  }
  // The checks: git, make and HTTP, with a process timeout each, never inside a transaction.
  const ran = await deps.proof.run(input, deps.signal)
  // The proof answers an error only when the server is stopping: the checks say nothing, the next server asks again.
  if (!ran.ok || deps.signal.aborted) return releaseThen(release, ok(undefined))
  const reachableUntil = new Date(watch.startedAt.getTime() + watch.windowMs + REACHABILITY_MAX_MS)
  const read = markInherited(markReachability(ran.value, { now, until: reachableUntil }), baseline)
  const others = markUnreached(watch.ran, read, project.value.deployMode !== 'make' || reaches)
  // A blocked alert blocks the whole watch: beside a red check it gets no grace for an old window, which would hide it.
  const red = others.some((check) => !check.ok && !check.blocked && !check.inherited)
  // After the checks: a subject that comes back while they ran counts. An Issue no alert filed has none.
  const alert = deps.alerts
    ? alertCheck(await deps.alerts(watch.issueId), deps.clock.now(), reachableUntil, red ? undefined : watch.startedAt)
    : null
  const checks = [...others, ...(alert ? [alert] : [])]
  // A deploy that began while the checks ran: a red they saw may be its own, so it counts for nothing.
  if (outcomeOf(checks) !== 'green') {
    const since = await deploying()
    if (!since.ok || since.value) return releaseThen(release, since)
  }

  const recorded = await deps.uow.run(async ({ work, quality }) => {
    const at = deps.clock.now()
    // A check takes minutes: a cancel may have ended the watch since.
    const history = await work.history(watch.issueId)
    const issue = history ? replay(watch.issueId, history) : null
    if (!isWatching(issue, watch)) {
      await quality.answerWatch(watch.key, 'ended', at)
      return ok('ended' as const)
    }
    const outcome = outcomeOf(checks)
    await quality.recordCheck({
      watch: watch.key,
      issueId: watch.issueId,
      attempt: watch.attempt,
      at,
      outcome,
      checks: record(storedChecks(checks)),
    })
    // A ship that deploys nothing has no version to see live.
    const live =
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- the payload is stored JSON: a missing flag must not read as false
      ship?.commits && ship.commits.deploys !== false
        ? liveProof({ mode: project.value.deployMode, probes: project.value.probes, checks })
        : null
    if (ship && live) await quality.sawLive(ship.eventKey, { at, ...live })
    const step = stepOf(watch.ran, checks)
    if (step.kind === 'again') {
      await quality.releaseWatch(watch.key)
      return ok('again' as const)
    }
    if (step.kind !== 'pass') {
      // A light lead's first watch that regressed is not sent back to it: the Issue moves up to the lead row instead.
      const moved = await moveUpIfDue({ work, quality }, deps, {
        issueId: watch.issueId,
        regressedWatch: watch.watch,
        detail: step.detail,
      })
      if (!moved.ok) return moved
      if (moved.value?.result === 'applied') {
        await quality.answerWatch(watch.key, 'regressed', at)
        return ok('regressed' as const)
      }
    }
    const event =
      step.kind === 'pass'
        ? ({ kind: 'watch_passed', payload: { watch: watch.watch }, actor: 'factory' } as const)
        : ({ kind: 'regressed', payload: { watch: watch.watch, detail: step.detail }, actor: 'factory' } as const)
    const written = await recordIn(work, deps, {
      issueId: watch.issueId,
      key: key(event.kind, watch.issueId, watch.watch),
      event,
    })
    // A version conflict rolls the check back: the claim lapses and the next pass checks again.
    if (!written.ok) return written
    const answered =
      written.value.result === 'refused' || written.value.result === 'ignored'
        ? 'ended'
        : step.kind === 'pass'
          ? 'passed'
          : 'regressed'
    await quality.answerWatch(watch.key, answered, at)
    return ok(answered)
  })
  if (!recorded.ok) {
    // Nothing was stored. The Issue moved under us: let the watch go, the next pass checks it again (or ends it).
    if (recorded.error.kind === 'version_conflict') return releaseThen(release, ok(undefined))
    // The database is gone: the claim lapses by itself.
    return err(portError('gone', 'the check could not be recorded'))
  }
  pass.checked++
  if (recorded.value === 'passed') pass.passed++
  if (recorded.value === 'regressed') pass.regressed++
  return ok(undefined)
}

/**
 * The head whose CI stands for the merged commit: only where the ship found their trees equal, and the CI ledger holds
 * runs of the repo, which alone can say whether the default branch runs a workflow the head did not.
 */
async function headProof(
  quality: QualityStore,
  issue: Issue,
  shipped: CommitsEvidence | null | undefined,
  now: Date,
): Promise<NonNullable<ProofInput['ci']>['head']> {
  const head = shipped?.head
  if (!head?.sameTree) return undefined
  const pushOnly = await quality.pushOnlyWorkflow({
    // the ledger's own key, which is the text Issues name a repo by (`repoTextOf`): a path for a `name~hash` project
    repo: shipped?.repo ?? issue.repo,
    branch: head.branch,
    since: new Date(now.getTime() - PUSH_ONLY_WINDOW_MS),
  })
  return pushOnly === null ? undefined : { sha: head.sha, pushOnly }
}

async function releaseThen(
  release: () => Promise<Result<void, PortError>>,
  result: Result<unknown, PortError>,
): Promise<Result<void, PortError>> {
  const released = await release()
  if (!released.ok) return released
  return result.ok ? ok(undefined) : result
}

const record = (checks: readonly Check[]) =>
  checks.map(({ name, ok: passed, detail, inherited, unread, unreadCode }) => ({
    name,
    ok: passed,
    detail,
    ...(inherited ? { inherited } : {}),
    ...(unread ? { unread } : {}),
    ...(unread && unreadCode ? { unreadCode } : {}),
  }))

/** What the deployed version must hold: the merge of the ship's commits, else the `origin/<default>` it found. Closed on every gap. */
function versionOf(
  ship: { commits: { landedAt: string | null; mergedSha?: string | null; commits?: readonly string[] } | null } | null,
  deployPaths: string[] | undefined,
): NonNullable<ProofInput['version']> {
  if (!ship?.commits)
    return { problem: 'no accepted ship of this attempt is on record to check the deployed version against' }
  const landedAt = ship.commits.mergedSha ?? ship.commits.landedAt
  if (!landedAt)
    return { problem: 'the ship recorded no landed commit on origin to check the deployed version against' }
  return {
    landedAt,
    ...(ship.commits.commits ? { commits: ship.commits.commits } : {}),
    ...(deployPaths ? { deployPaths } : {}),
  }
}
