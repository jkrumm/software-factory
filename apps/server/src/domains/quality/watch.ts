import type { BatchProject } from './batch.ts'
import { type CheckRecord, type CiState, isBuiltinInert, MAX_RECORDED } from './evidence.ts'
import type { QualityView } from './store.ts'
import { condense, failingLines, firstFailing, hasCut } from './output.ts'

/** One check of verify: pass or fail, never averaged. `detail` is data, whatever the check printed. */
export interface Check {
  name: string
  ok: boolean
  detail: string
  /**
   * the check cannot say yet: neither a pass nor a regression, looked at again after `recheckMs`. The checkout is not
   * ours to move, or the default branch's CI for the landed commit has not finished.
   */
  blocked?: boolean
  /** blocked for a batch run alone (`batchCheck`), which may take hours: it hides no red of another check */
  waits?: boolean
  /**
   * red, but not this change's, so it neither fails the watch nor is retried: a `make` target or probe still red after the
   * retries when the ships reach nothing that runs (`markUnreached`), a `make` target that failed the same way in
   * the repo's last run before this ship (`markInherited`), or the `ci` check that was red on the same first failing
   * check at the commit before the merge (`ciCheck`)
   */
  inherited?: boolean
  /**
   * CI was not seen: it could not be read, or the commit had no run when it was old enough to have one. A mark, not an
   * answer: the check stays `ok`, so the watch ends as a pass, and the first-verification figure counts that pass apart.
   * Set on the `ci` check alone.
   */
  unread?: boolean
  /** why CI was not seen, on a check marked `unread`: the cause the first-verification figure splits its unread passes by */
  unreadCode?: UnreadCode
  /**
   * the deployed version is readable and does not hold the landed commit: `make deploy` has not run on it. Set by the
   * deployed-version check alone; the ship gate refuses on it, and on no other red of that check (a version that cannot
   * be read is no proof of a missing deploy).
   */
  lacks?: boolean
  /** the deployed commit `make version` printed, on a green deployed-version check; not stored with the check */
  deployed?: string
}

/** One alert subject of an Issue born from an alert: when it last reported `up` (null while it is down) and its own interval. */
export interface AlertState {
  subject: string
  upAt: Date | null
  windowMs: number
  /** where the window the newest `down` was evaluated over began; unset where the payload names none */
  downFrom?: Date
  /** why its source could not be read lately: a `down` that may be long over */
  unread?: string
}

const minutes = (ms: number): string => `${Math.round(ms / 60_000)} min`

/**
 * The check named `alert` of a Watch on an Issue that an alert filed: the change is not live until the alert's subject says so.
 * Red while any subject is `down` (retried, then a regression, as any red check); blocked while every subject is up but one for
 * less than its window (looked at again, never a regression); green once each has been up through one window. Null: the Issue
 * has no alert subject to wait for.
 *
 * A `down` subject says nothing yet, and leaves the check blocked while every `down` one does, in two cases: its source
 * could not be read, until `unreadUntil`; or its window began before `shippedAt`, so it may still show what the ship fixed,
 * for two of its windows after the ship. Without `shippedAt` none counts as old.
 */
export function alertCheck(
  alerts: readonly AlertState[],
  now: Date,
  unreadUntil?: Date,
  shippedAt?: Date,
): Check | null {
  if (alerts.length === 0) return null
  const name = 'alert'
  const down = alerts.filter((alert) => alert.upAt === null)
  if (down.length > 0) {
    const unread = (alert: AlertState): boolean => Boolean(alert.unread && unreadUntil && now < unreadUntil)
    const old = ({ downFrom, windowMs }: AlertState): boolean =>
      Boolean(downFrom && shippedAt && downFrom < shippedAt && now.getTime() < shippedAt.getTime() + 2 * windowMs)
    const subjects = down.map((alert) => alert.subject).join(', ')
    if (down.every(unread)) {
      const why = down.map((alert) => `${alert.subject} (${alert.unread})`).join(', ')
      return { name, ok: false, blocked: true, detail: `still down, but its source was not read: ${why}` }
    }
    if (down.every((alert) => old(alert) || unread(alert))) {
      return { name, ok: false, blocked: true, detail: `still down, but its window began before the ship: ${subjects}` }
    }
    return { name, ok: false, detail: `still down: ${subjects}` }
  }
  const waiting = alerts.filter((alert) => alert.upAt !== null && now.getTime() < alert.upAt.getTime() + alert.windowMs)
  if (waiting.length > 0) {
    return {
      name,
      ok: false,
      blocked: true,
      detail: `up again, not yet for one alert window: ${waiting
        .map((alert) => `${alert.subject} (window ${minutes(alert.windowMs)}, up since ${alert.upAt?.toISOString()})`)
        .join(', ')}`,
    }
  }
  return { name, ok: true, detail: `${alerts.length} alert(s) up for at least one window` }
}

export type Outcome = 'green' | 'red' | 'blocked'

/**
 * What a watch's checks say of the shipped version being live. A green deployed-version check proves it, whatever else
 * is red. A push (`auto`) or the lead (`agentic`) deploys with no version to read: there a green watch in which a
 * make target or a probe ran says it is healthy after the deploy, without a commit. Every other case proves nothing.
 */
export function liveProof(input: {
  mode: ProjectChecks['deployMode']
  probes: readonly Probe[]
  checks: readonly Check[]
}): { by: 'watch'; commit?: string } | { by: 'verify' } | null {
  const version = input.checks.find((check) => check.name === 'deployed version' && check.ok)
  if (version) return { by: 'watch', ...(version.deployed ? { commit: version.deployed } : {}) }
  if (input.mode !== 'auto' && input.mode !== 'agentic') return null
  if (outcomeOf(input.checks) !== 'green') return null
  const verified = input.checks.some(
    (check) =>
      !check.inherited && (check.name.startsWith('make ') || input.probes.some((probe) => probe.name === check.name)),
  )
  return verified ? { by: 'verify' } : null
}

export interface Probe {
  name: string
  http: string
  expect: number
}

/** What a project says of its watch and verify. */
export interface ProjectChecks {
  /** how long a shipped change is watched before verify runs */
  windowMs: number
  /** `make` deploys with `make deploy`; the others are deployed by a push, by the lead, or not at all */
  deployMode: 'auto' | 'make' | 'agentic' | 'none'
  makeVerify: boolean
  /** other `make <target>` the project's targets verify by, each run and judged like `make verify` */
  makeTargets?: string[]
  /** `deploy.paths` of the project file; unset or empty: every path that is not inert deploys */
  deployPaths?: string[]
  /** `views` of the project file: a ship landing one of them shows a picture or says why not; unset: none is asked */
  views?: string[]
  /** the project ships by pull request, so CI is read for the landed commit; set only when true */
  ci?: boolean
  /** all tests run once for many landed changes (`batch`): a commit with no run waits for its batch's verdict */
  batch?: BatchProject
  /** it ships on a timer (`deploy.cadence`): a landed change waits for its release, and its watch begins there.
   * `project`: its name, which an Issue's `repo` need not say (`repoTextOf`) */
  cadence?: { everyMs: number; project: string }
  probes: Probe[]
}

/** How the watch times its checks. The retry delay doubles: `retryMs`, twice that, four times. */
export interface Timing {
  retryMs: number
  /** how long after a blocked checkout verify looks again */
  recheckMs: number
}

/** A red check is retried this many times before it is a regression: a flaky probe or a deploy settling is no fault. */
export const MAX_RETRIES = 3
/** The last of those retries waits this many retry delays: a new hostname or a deploy still building takes minutes. */
const LAST_RETRY_DELAYS = 10

export const DEFAULT_RETRY_MS = 60_000
export const DEFAULT_RECHECK_MS = 5 * 60_000

/** The red line where the Makefile has no `version`: a probe the owner adds, never a lead. */
export const NO_VERSION_TARGET =
  'no `make version` target: it is a probe, so the owner adds it (it prints the deployed commit sha) and a lead does not: `factory issue block` with this reason'

/** Why a `ci` check saw no CI: the read failed, the commit has no run, or there is no token to read with. */
export type UnreadCode = 'read_error' | 'no_run' | 'no_token'

/** CI not yet visible for a commit this long after it merged is taken to mean the repo has none. */
const CI_VISIBLE_MS = 10 * 60_000
/** CI still running this long after the merge did not finish. */
const CI_RUNNING_MAX_MS = 60 * 60_000
/** CI still only queued for a runner this long after the merge never got one: `factory land`'s queue bound, four hours. */
const CI_QUEUED_MAX_MS = 4 * 60 * 60_000

/** The failing check's name: `CiState.reason` is "<name> <conclusion>", the conclusion being one word. */
const failingCheck = (state: CiState): string | null => state.reason?.replace(/\s+\S+$/, '') || null

/** Every check red on a commit; a state that names only its first gives that one. */
function failedChecks(state: CiState | null): readonly string[] {
  if (state?.status !== 'red') return []
  const first = failingCheck(state)
  return state.failed ?? (first ? [first] : [])
}

/**
 * What the default branch's CI says of the landed commit, as a check named `ci`. Green is a pass and red names the
 * failing check; a run still going, or none visible in the first ten minutes, is `blocked` (looked at again, no
 * regression); one still going after an hour is red, and none after ten minutes passes `unread` (the repo may have no CI), unless
 * a later commit that contains it (`coveredBy`) has a green run, which then stands in. Checks that only wait for a runner
 * (`queued`) stay `blocked` until four hours after the merge, then red. With
 * no merge time the commit is taken as old enough for both. A red whose every failing check was also red, under the
 * same name, in `parent` (CI of the default branch before the commit landed) is `inherited`: it was there before the
 * change, so the watch passes on it. One check red here and not there makes the red the change's, as does a parent not
 * read (null); while that check is still running on the parent the answer is `blocked`. A red that a later
 * commit containing this one has cleared (`clearedBy`, its sha) is a pass: the default branch no longer has it.
 * Where the pull request's head has the commit's tree and is green (`head`, `state.byHead`), the detail of a pass names
 * it, and a commit that shows no check yet passes at once unless a workflow runs on push alone (`head.pushOnly`).
 */
export function ciCheck(
  state: CiState,
  input: {
    sha: string
    mergedAt: Date | null
    now: Date
    parent?: CiState | null
    clearedBy?: string | null
    /** a later commit that contains this one and whose CI is green: where this commit has no run, that run stands in */
    coveredBy?: string | null
    head?: { sha: string; pushOnly: boolean }
  },
): Check {
  const name = 'ci'
  const short = input.sha.slice(0, 7)
  const age = input.mergedAt ? input.now.getTime() - input.mergedAt.getTime() : Number.POSITIVE_INFINITY
  const link = state.url ? ` (${state.url})` : ''
  switch (state.status) {
    case 'green': {
      if (!input.head || !state.byHead) return { name, ok: true, detail: `CI green for ${short}` }
      const { proven } = state.byHead
      const counted = proven > 0 ? `, ${proven} check(s) counted by the head's run` : ''
      return {
        name,
        ok: true,
        detail: `CI green for ${short}: same tree as the green head ${input.head.sha.slice(0, 7)}${counted}`,
      }
    }
    case 'red': {
      if (input.clearedBy)
        return {
          name,
          ok: true,
          detail: `${state.reason ?? 'a check failed'} for ${short}${link}, cleared by ${input.clearedBy.slice(0, 7)}, a later commit that contains it`,
        }
      const parent = input.parent ?? null
      const before = failedChecks(parent)
      const failed = failedChecks(state)
      const fresh = failed.filter((one) => !before.includes(one))
      if (failed.length > 0 && fresh.length === 0) {
        // The commit's own checks have yet to end: one of them may be red through this change.
        const open = state.unfinished ?? []
        if (open.length > 0) {
          const detail = `${open.join(', ')} has not finished for ${short}${link}, beside a red the commit before it has too`
          if (age <= CI_QUEUED_MAX_MS) return { name, ok: false, blocked: true, detail }
          return { name, ok: false, detail: `CI did not finish: ${detail}` }
        }
        return {
          name,
          ok: false,
          inherited: true,
          detail: `${state.reason ?? 'a check failed'} for ${short}${link}, already red on the commit before it`,
        }
      }
      // The same job still running on the parent may yet fail there too: looked at again, for as long as CI may run.
      const awaited = fresh.filter((one) => parent?.unfinished?.includes(one))
      if (awaited.length > 0 && age <= CI_RUNNING_MAX_MS)
        return {
          name,
          ok: false,
          blocked: true,
          detail: `${state.reason ?? 'a check failed'} for ${short}${link}, and ${awaited.join(', ')} has not finished on the commit before it`,
        }
      const only = fresh.length < failed.length ? `; not red on the commit before it: ${fresh.join(', ')}` : ''
      return { name, ok: false, detail: `${state.reason ?? 'a check failed'} for ${short}${link}${only}` }
    }
    case 'running':
      if (state.queued) {
        if (age > CI_QUEUED_MAX_MS)
          return {
            name,
            ok: false,
            detail: `CI never got a runner for ${short}${link}: ${state.reason ?? 'still queued'}`,
          }
        return { name, ok: false, blocked: true, detail: `CI is queued for a runner for ${short}${link}` }
      }
      if (age > CI_RUNNING_MAX_MS)
        return { name, ok: false, detail: `CI did not finish: ${state.reason ?? 'still running'} for ${short}${link}` }
      return { name, ok: false, blocked: true, detail: `CI is still running for ${short}${link}` }
    case 'missing':
      if (input.head && state.byHead?.shown === 0 && !input.head.pushOnly)
        return {
          name,
          ok: true,
          detail: `CI passed for ${short} by its head ${input.head.sha.slice(0, 7)}: same tree and green, no check on the commit yet and no workflow that runs on push alone`,
        }
      if (age >= CI_VISIBLE_MS && input.coveredBy)
        return {
          name,
          ok: true,
          detail: `no CI run for ${short}, covered by ${input.coveredBy.slice(0, 7)}: a later commit that contains it, CI green`,
        }
      if (age >= CI_VISIBLE_MS)
        return {
          name,
          ok: true,
          unread: true,
          unreadCode: 'no_run',
          detail: `CI not read: no CI run found for ${short}`,
        }
      return {
        name,
        ok: false,
        blocked: true,
        detail: `CI is not visible yet for ${short}: still running or not started`,
      }
  }
}

/** The part of an Issue's quality view the ship gate reads: its watches, each with the checks of its runs. */
export interface WatchHistory {
  answer: string | null
  checks: readonly { checks: readonly CheckRecord[] }[]
}

/**
 * Whether the Issue's newest watch ended in a regression on the default branch's CI (a `ci` check red in its last run,
 * not inherited): the red its lead was sent back with. A later pass, or a watch another check regressed, is not.
 */
export function regressedOnCi(watches: readonly WatchHistory[]): boolean {
  const last = watches.at(-1)
  if (last?.answer !== 'regressed') return false
  return last.checks.at(-1)?.checks.some((check) => check.name === 'ci' && !check.ok && !check.inherited) === true
}

/**
 * The refusal of a ship that follows a CI regression while the default branch's CI is still red for the commit it
 * landed at and no later commit has cleared it: shipping again reads the same red and spends a regression on it. Null
 * when CI is green, running, missing or could not be read, or when `clearedBy` names a commit: only a red that stands
 * refuses. It names only steps the gate reads.
 */
export function ciStillRed(state: CiState | null, sha: string, clearedBy: string | null = null): string | null {
  if (state?.status !== 'red' || clearedBy) return null
  const link = state.url ? ` (${state.url})` : ''
  return `ship refused: the default branch's CI is still red for ${sha.slice(0, 7)}: ${state.reason ?? 'a check failed'}${link}, the red your last Watch regressed on, and none of the later commits read that contain it (the first 20 after it and the newest 10) has a green CI in which the failed checks passed (one it does not carry at all may have passed on another of them). Ship again once one has: land a fix or a revert where the red stands, or wait for the fix another lead lands (\`factory issue defer\`). Where the failure is a flake, re-run the failed check, then ship again`
}

/**
 * What a ship that follows an alert's regression owes: the commits of the last accepted ship, when the Issue regressed
 * after it and that regression was an alert (a monitor's `down` while the Watch ran, or the Watch's own `alert` check:
 * the subject was still down at its end, whatever else was red then) and not a regression of the Watch's other checks alone. Null otherwise. The history is the
 * Issue's applied events; `watches` are its Watches, whose last answer is `regressed` only where a check regressed it.
 */
export function afterAlertRegression(
  history: readonly { kind: string }[],
  watches: readonly WatchHistory[],
  ships: readonly { result: 'accepted' | 'refused'; reported: readonly string[] }[],
): readonly string[] | null {
  const shippedAt = history.findLastIndex((record) => record.kind === 'shipped')
  if (shippedAt < 0 || !history.slice(shippedAt + 1).some((record) => record.kind === 'regressed')) return null
  const last = watches.at(-1)
  const alertRed = last?.checks.at(-1)?.checks.some((check) => check.name === 'alert' && !check.ok && !check.inherited)
  if (last?.answer === 'regressed' && !alertRed) return null
  return ships.findLast((ship) => ship.result === 'accepted')?.reported ?? null
}

/** Whether every commit named is one of `previous` (a sha may be named by any prefix of seven characters or more). */
export function addsNoCommit(named: readonly string[], previous: readonly string[]): boolean {
  return named.every((sha) => previous.some((old) => old.startsWith(sha) || sha.startsWith(old)))
}

/**
 * The refusal of a ship that names no commit its predecessor did, after an alert regressed that one and while the alert
 * is still down: the same commits read the same alert, so the ship only spends a regression. `down` names the subjects.
 */
export function alertStillDown(down: readonly string[]): string {
  return `ship refused: an alert regressed your last ship and is still down (${down.join(', ')}), and this ship names no commit that one did not: shipping again cannot change what the alert reads and spends a regression on it. Land a commit that fixes or reverts the change and ship it. Where the alert is not this change's (a load that was there before, a window that lags the fix), wait for it to clear (\`factory issue defer\`), then ship again`
}

/**
 * The refusal of a ship whose landed commit the deployed version does not hold: the Watch would fail on exactly this
 * line within the hour, so the ship says it now with the missing step. `detail` is the check's own line.
 */
export function notDeployed(detail: string, project: string): string {
  return `ship refused: ${detail}. Deploy first (\`make deploy\`, from the main checkout, never a worktree: \`factory deploy-lock --project ${project} -- make -B -C "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")" deploy\` where leads share the deploy), then ship again with the same commits. Where CI deploys on a push, \`make deploy\` releases nothing: wait for the deploy run of the landed commit to finish, then ship again`
}

export function outcomeOf(checks: readonly Check[]): Outcome {
  if (checks.some((check) => check.blocked && !check.waits)) return 'blocked'
  if (checks.some((check) => !check.ok && !check.inherited && !check.blocked)) return 'red'
  return checks.some((check) => check.waits) ? 'blocked' : 'green'
}

/** What a run stores: a check still waiting is no failure, so a red run, which readers take check by check, leaves it out. */
export function storedChecks(checks: readonly Check[]): readonly Check[] {
  return outcomeOf(checks) === 'red' ? checks.filter((check) => !check.waits) : checks
}

/** The part of a failure's output that says what failed: numbers (times, counts, shas, pids) and spacing are not. */
const failureSignature = (detail: string): string =>
  detail
    .replace(/\b[0-9a-f]{7,40}\b/g, '#')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim()

/** A line make prints when a recipe fails: it says where the failure stopped, never what failed. */
const RECIPE_WRAPPER = /^make(?:\[\d+\])?: \*\*\*/

/** The set of failing lines of a check's detail, make's closing lines included, each by `failureSignature`. */
const failingSet = (detail: string): Set<string> => new Set(failingLines(detail).map(failureSignature))

/** Whether a detail prints a failing line of its own: one that is not make's closing line. */
const hasOwnLine = (detail: string): boolean => failingLines(detail).some((line) => !RECIPE_WRAPPER.test(line))

/**
 * Whether `now` is a failure that was already there in `before`, the details of the earlier runs that were red. A run with a
 * line of its own is the same red when all its failing lines, make's closing lines included, are among the failing lines of
 * those runs together. A target that lists its drift prints fewer items as they are fixed, and numbers (counts, versions,
 * pids) change; that is the same red, while a line none of them had is a new failure, an added drift item and a new make
 * line included. A run that prints only make's own closing lines is compared whole, to each.
 */
function failedBefore(now: string, before: readonly string[]): boolean {
  if (!hasOwnLine(now)) return before.some((detail) => failureSignature(now) === failureSignature(detail))
  const earlier = new Set(before.flatMap((detail) => [...failingSet(detail)]))
  return [...failingSet(now)].every((line) => earlier.has(line))
}

/**
 * Marks each failed `make <target>` check whose failing lines were all failing in `baseline`: the repo's last finished
 * run before the ship, and the last run of each other Issue's watch in the repo that ended in a regression no pass has
 * answered yet (one red, one owner: that Issue's lead has it, and it is not the Issue's whose watch sees the same red).
 * A verify red in a component the change never touched (a pending OS update, a dependency that moved, a drift list
 * that shrank) is not a regression of the Issue. A line none of them had keeps the check the change's. The version,
 * checkout and probe checks stay the change's: each reads this ship's own commit or the live system. The CI check is
 * marked by `ciCheck`, from the CI of the commit before the merge, not from a baseline. With no baseline,
 * or one that was green, nothing is marked.
 */
export function markInherited(checks: readonly Check[], baseline: readonly CheckRecord[] | null): Check[] {
  if (!baseline) return [...checks]
  return checks.map((check) => {
    if (check.ok || check.blocked || !check.name.startsWith('make ')) return check
    const red = baseline.filter((old) => old.name === check.name && (!old.ok || old.inherited))
    return red.length > 0 &&
      failedBefore(
        check.detail,
        red.map((old) => old.detail),
      )
      ? { ...check, inherited: true }
      : check
  })
}

/**
 * The checks `markUnreached` never marks inherited: the ones that read what was committed and where it landed, and the alert's
 * own (a change that reaches nothing cannot make a subject come back, so it must not pass the watch while it is down).
 */
const COMMIT_CHECKS: ReadonlySet<string> = new Set(['ci', 'checkout', 'deployed version', 'alert'])

/**
 * Whether anything the Issue shipped can reach what runs or what reads it: false only when every accepted ship of it
 * deploys nothing (`deploys`) and lists, in full, paths that are each built-in inert. A project's `deploy.paths` is not
 * enough: a Makefile or verify script it leaves out still turns a check red, and so does `project.yaml`, which names the
 * checks. Every ship, not the newest: an inert fix forward leaves an earlier ship's code live.
 */
export function reachesRuntime(ships: readonly Pick<QualityView['ships'][number], 'result' | 'evidence'>[]): boolean {
  const accepted = ships.filter((ship) => ship.result === 'accepted')
  const inert = accepted.every((ship) =>
    ship.evidence.some((one) => {
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- the payload is stored JSON: a missing flag must not read as false
      if (one.kind !== 'commits' || one.payload.deploys !== false) return false
      const paths = one.payload.paths ?? []
      // A full sample may have been cut: what it left out is not known.
      return (
        paths.length > 0 &&
        paths.length < MAX_RECORDED &&
        paths.every((path) => isBuiltinInert(path) && path !== 'project.yaml')
      )
    }),
  )
  return accepted.length === 0 || !inert
}

/**
 * On the run that would regress (`stepOf`) and only where nothing the Issue shipped reaches what runs, marks each red
 * `make` target and probe `inherited`: they read the live system, which such a change cannot have turned red, whenever
 * the red began (a monitor on another host that went down after the repo's last run, so `markInherited` has no red to
 * compare with). Only after the retries: a mark is part of the next ship's baseline, so a flap must have had its time to
 * clear. The commit's own checks stay.
 */
export function markUnreached(before: readonly Ran[], checks: readonly Check[], reaches: boolean): Check[] {
  if (reaches || stepOf(before, checks).kind !== 'regress') return [...checks]
  return checks.map((check) =>
    check.ok || check.inherited || COMMIT_CHECKS.has(check.name) ? check : { ...check, inherited: true },
  )
}

/**
 * The lines a `make` check prints when a host it reads is out of reach: an ssh that times out or is refused, a name that
 * does not resolve (gaierror, URLError), a MacBook that is asleep or offline. They say what stopped the check, not that
 * the change is wrong.
 */
const REACHABILITY =
  /connect to (?:host )?\S+ port \d+: (?:Operation timed out|Connection timed out|Connection refused)|\bgaierror\b|\bURLError\b|nodename nor servname|Name or service not known|Temporary failure in name resolution|Could not resolve hostname|\bMacBook\b[^\n]*\b(?:asleep|offline|unreachable)\b/i

/** A reachability outage this long after the watch window ends is no longer waited on: the red counts as any other. */
export const REACHABILITY_MAX_MS = 6 * 60 * 60_000

/**
 * Marks each failed `make` check whose failing lines are all host reachability (the make wrapper lines aside) as
 * `blocked`: neither a pass nor a regression, looked at again after `recheckMs`, so an outage that clears is no fault of
 * the change. Only before `until` (the ceiling, see `REACHABILITY_MAX_MS`), and never on a detail that was cut. A red
 * with any other failing line is the change's, as before. A check with no failing line is left alone.
 */
export function markReachability(checks: readonly Check[], window: { now: Date; until: Date }): Check[] {
  if (window.now >= window.until) return [...checks]
  return checks.map((check) => {
    if (check.ok || check.blocked || !check.name.startsWith('make ') || hasCut(check.detail)) return check
    const lines = failingLines(check.detail).filter((line) => !RECIPE_WRAPPER.test(line))
    return lines.length > 0 && lines.every((line) => REACHABILITY.test(line)) ? { ...check, blocked: true } : check
  })
}

/** A run of verify as it stands in the watch's history. */
export interface Ran {
  at: Date
  outcome: Outcome
}

/**
 * When the watch looks next: the end of its window, then, after a red, the retry delay (doubling; the last retry waits
 * `LAST_RETRY_DELAYS`), after a blocked checkout the recheck delay. Read from the checks already made, so nothing is kept.
 */
export function nextCheckAt(watch: { startedAt: Date; windowMs: number }, ran: readonly Ran[], timing: Timing): Date {
  const last = ran.at(-1)
  if (!last) return new Date(watch.startedAt.getTime() + watch.windowMs)
  if (last.outcome === 'blocked') return new Date(last.at.getTime() + timing.recheckMs)
  const reds = ran.filter((one) => one.outcome === 'red').length
  const delays = reds >= MAX_RETRIES ? LAST_RETRY_DELAYS : 2 ** Math.max(0, reds - 1)
  return new Date(last.at.getTime() + timing.retryMs * delays)
}

/** What a run of verify means for the watch, given the runs before it. */
export type Step = { kind: 'pass' } | { kind: 'again' } | { kind: 'regress'; detail: string }

export function stepOf(before: readonly Ran[], checks: readonly Check[]): Step {
  const outcome = outcomeOf(checks)
  if (outcome === 'green') return { kind: 'pass' }
  if (outcome === 'blocked') return { kind: 'again' }
  if (before.filter((one) => one.outcome === 'red').length < MAX_RETRIES) return { kind: 'again' }
  return { kind: 'regress', detail: regressionDetail(checks) }
}

const MAX_DETAIL = 1_800
/** How many failing lines head a check in the note, each clipped: what the lead reads first, before any cut output. */
const HEAD_LINES = 3
const HEAD_CHARS = 140
/** Below this a check's share of the budget is no room for its condensed output. */
const MIN_OUTPUT = 120

const clip = (line: string): string => (line.length <= HEAD_CHARS ? line : `${line.slice(0, HEAD_CHARS - 1)}…`)

/**
 * What the lead reads of a regression, the failing part first: the names of the failed checks, then for each its first
 * failing lines, then what it printed (condensed, so the budget is shared and every cut falls on a line boundary and is
 * marked). A check that printed only a few lines is its name and those lines.
 */
export function regressionDetail(checks: readonly Check[]): string {
  const failed = checks.filter((check) => !check.ok && !check.inherited && !check.waits)
  const heads = failed.map((check) => firstFailing(check.detail, HEAD_LINES).map(clip))
  const isShort = (check: Check): boolean =>
    failingLines(check.detail).length <= HEAD_LINES && !check.detail.includes('lines cut]')
  const spent = heads.reduce(
    (sum, lines, i) => sum + (isShort(failed[i] as Check) ? 0 : lines.join('\n').length + 40),
    0,
  )
  const share = Math.floor(Math.max(0, MAX_DETAIL - spent) / Math.max(1, failed.length))
  const blocks = failed.map((check, i) => {
    if (isShort(check)) return `${check.name} failed: ${condense(check.detail, share)}`
    const head = [`${check.name} failed, first failing lines:`, ...(heads[i] ?? []).map((line) => `  ${line}`)]
    return (share < MIN_OUTPUT ? head : [...head, 'output:', condense(check.detail, share)]).join('\n')
  })
  const names =
    failed.length > 1 ? [`${failed.length} checks failed: ${failed.map((check) => check.name).join(', ')}`] : []
  return [...names, ...blocks].join('\n')
}
