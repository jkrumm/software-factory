import type { SignalRequest } from '@software-factory/contract'
import type { LoopFinding } from '../../domains/intake/model.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { isWork } from '../../domains/planning/signals.ts'
import type { StoredProject } from '../../domains/planning/sync.ts'
import type { BatchJudge } from '../../domains/quality/batch-proof.ts'
import type { Projects } from '../../domains/quality/ports.ts'
import {
  type AtOnce,
  bothHalves,
  type HeldIssue,
  type Release,
  planRelease,
  releaseDue,
  type ReleaseReason,
  releaseResult,
  type ReleaseRunner,
  type ReleaseStore,
  type ReleaseVersions,
} from '../../domains/quality/release.ts'
import type { ProjectChecks } from '../../domains/quality/watch.ts'
import type { WorkStore } from '../../domains/work/ports.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { IdSource, IssueId } from '../../kernel/ids.ts'
import { key as keyOf } from '../../kernel/keys.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { TOGETHER_HOLD_MS } from '../../kernel/plan-together.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { loadIssue } from '../intake-kit.ts'
import { recordIn } from '../issues.ts'
import { awaitsTests, type TogetherReads } from '../plan-together.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** A release still running after this long is said: the lock alone may take 30 minutes. */
const LONG_RUN_MS = 2 * 60 * 60_000

export interface ReleaseDeps {
  uow: UnitOfWork<{ planning: PlanningStore; releases: ReleaseStore; work: WorkStore }>
  clock: Clock
  ids: IdSource
  /** the checkout of a project */
  locate(repo: string): Promise<Result<string, PortError>>
  projects: Projects
  versions: ReleaseVersions
  runner: ReleaseRunner
  /** files the incident of a refused release, once per finding */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<{ issue: IssueId | null }, PortError>>
  /** the plans released together, and what the full runs say of a commit; absent: no release waits for a plan */
  together?: { plans: TogetherReads; judge: BatchJudge }
}

export interface ReleasePass {
  repos: number
  /** what left, what came of it, and which Issues moved on */
  moved: string[]
  problems: string[]
}

type Step<T = void> = Promise<Result<T, PortError>>

/** One project as the steps of a pass see it. */
interface Site {
  project: StoredProject
  /** its checkout */
  repo: string
  checks: ProjectChecks & { cadence: { everyMs: number; project: string } }
  held: HeldIssue[]
  say: (line: string) => void
}

const short = (sha: string): string => sha.slice(0, 10)
const deployPathsOf = ({ checks }: Site) => (checks.deployPaths ? { deployPaths: checks.deployPaths } : {})

/** Those of `items` whose commit the version `at` holds. */
async function heldBy<T>(
  deps: ReleaseDeps,
  site: Site,
  at: string,
  items: readonly T[],
  commitOf: (item: T) => string,
): Step<T[]> {
  const held: T[] = []
  for (const item of items) {
    const answer = await deps.versions.holds({ repo: site.repo, at, commit: commitOf(item), ...deployPathsOf(site) })
    if (!answer.ok) return answer
    if (answer.value) held.push(item)
  }
  return ok(held)
}

/** Ends the release wait of these Issues, each only while it waits for the commit this pass judged: the watch begins (`live`), or the lead hears why it goes on working (`told`). */
async function endWaits(
  deps: ReleaseDeps,
  issues: readonly HeldIssue[],
  how: { live: string } | { told: string },
): Step<number> {
  let ended = 0
  for (const { issue: id, commit } of issues) {
    const recorded = await deps.uow.run(async ({ work }) => {
      const loaded = await loadIssue(work, id)
      const wait = loaded?.wait
      if (!loaded || wait?.reason !== 'release' || wait.commit !== commit) return ok(false)
      const done = await recordIn(work, deps, {
        issueId: id,
        key: keyOf('live' in how ? 'released' : 'woken', id, wait.since),
        event:
          'live' in how
            ? { kind: 'released', payload: { watch: loaded.watch, live: how.live }, actor: 'factory' }
            : { kind: 'woken', payload: { since: wait.since, detail: how.told }, actor: 'factory' },
      })
      // a write that came between: the next pass finds the Issue as it then stands
      return ok(done.ok && done.value.result === 'applied')
    })
    if (!recorded.ok) return recorded
    if (recorded.value) ended++
  }
  return ok(ended)
}

async function fileIncident(
  deps: ReleaseDeps,
  site: Site,
  incident: { class: string; subject: string; title: string; text: string },
): Step<IssueId | null> {
  const { name } = site.project
  const filed = await deps.file(
    { from: `agent:${name}`, kind: 'request', title: incident.title, text: incident.text, repo: name, probe: false },
    { loop: 'release', class: incident.class, subject: incident.subject, repeatWindowMs: 0, kind: 'incident' },
  )
  return filed.ok ? ok(filed.value.issue) : filed
}

/** Reads what came of the release that runs. True: it is over, so the pass may look for the next one. */
async function settleOpen(deps: ReleaseDeps, site: Site, open: Release): Step<boolean> {
  const { project, say } = site
  const read = await deps.runner.read(open.key)
  if (!read.ok) return read
  if (read.value === 'running') {
    const tookMs = deps.clock.now().getTime() - open.startedAt.getTime()
    return tookMs > LONG_RUN_MS
      ? err(portError('unreadable', `the release of ${short(open.sha)} has run for over two hours`))
      : ok(false)
  }
  if (read.value === 'absent') {
    // claimed by a server that stopped before it started it
    const started = await startRun(deps, site, open.key)
    return started.ok ? ok(false) : started
  }
  const run = read.value
  const result =
    run === 'gone'
      ? { outcome: 'busy' as const, wentBack: null, detail: 'its process ended without a result' }
      : releaseResult(run)
  const end = () =>
    deps.uow.run(async ({ releases }) => ok(await releases.end(open.key, { ...result, at: deps.clock.now() })))
  say(`${project.name} ${short(open.sha)}: ${result.detail}`)
  if (result.outcome !== 'refused' || run === 'gone') {
    const ended = await end()
    return ended.ok ? ok(true) : ended
  }

  // filed and told before the release ends: after a crash between them the next pass does both again under the same keys
  const incident = await fileIncident(deps, site, {
    class: 'red',
    subject: open.sha,
    title: `The release of ${short(open.sha)} was red`,
    text: `The release of ${open.sha} did not go live: ${result.detail}. It does not leave again; a fix that lands goes out at once.\n\n${run.log}`,
  })
  if (!incident.ok) return incident
  const inIt = await heldBy(deps, site, open.sha, site.held, (issue) => issue.commit)
  if (!inIt.ok) return inIt
  const about = incident.value ? ` ${incident.value} is the incident.` : ''
  const told = await endWaits(deps, inIt.value, {
    told: `The release with your change was red: ${result.detail}.${about} Where your change is the cause, fix it and land it; then, or where it is not, ship again with a new --call, and it waits for the next release.`,
  })
  if (!told.ok) return told
  const ended = await end()
  return ended.ok ? ok(true) : ended
}

async function startRun(deps: ReleaseDeps, site: Site, key: string): Step {
  // asked here too: a claimed release may start passes after its claim
  const ready = await deps.versions.ready({ repo: site.repo })
  if (!ready.ok) return ready
  return deps.runner.start({
    key,
    project: site.project.name,
    repo: site.repo,
    verify: [...(site.checks.makeVerify ? ['verify'] : []), ...(site.checks.makeTargets ?? [])],
  })
}

/** What the plans released together do to this release (`planRelease`). */
async function planState(
  deps: ReleaseDeps,
  site: Site,
  input: { target: string; waiting: readonly HeldIssue[] },
): Step<ReturnType<typeof planRelease>> {
  const plans = deps.together ? await deps.together.plans.inRepo(site.project.name) : ok([])
  if (!plans.ok) return plans
  if (plans.value.length === 0) return ok({ holds: false, ready: [] })
  const inTarget = await heldBy(deps, site, input.target, input.waiting, (issue) => issue.commit)
  if (!inTarget.ok) return inTarget
  return ok(
    planRelease({
      plans: plans.value,
      waiting: input.waiting,
      inTarget: new Set(inTarget.value.map(({ issue }) => issue)),
      now: deps.clock.now(),
    }),
  )
}

/** The release that is due now: why, and the asks it carries; null while none is. */
async function dueNow(
  deps: ReleaseDeps,
  site: Site,
  input: {
    target: string
    releases: readonly Release[]
    pending: readonly AtOnce[]
    /** the Issues that wait for the release and are not live */
    waiting: readonly HeldIssue[]
  },
): Step<{ reason: ReleaseReason; asks: string[] } | null> {
  const { target, releases } = input
  const atOnce = await heldBy(deps, site, target, input.pending, (ask) => ask.commit)
  if (!atOnce.ok) return atOnce
  const plan = await planState(deps, site, { target, waiting: input.waiting })
  if (!plan.ok) return plan
  const refused = releases.find((release) => release.outcome === 'refused')
  let pastRefused = true
  if (refused) {
    const same = await heldBy(deps, site, refused.sha, [target], (commit) => commit)
    if (!same.ok) return same
    pastRefused = same.value.length === 0
  }
  const reason = releaseDue({
    target,
    releases,
    cadenceMs: site.checks.cadence.everyMs,
    atOnce: [...atOnce.value, ...plan.value.ready.map((commit) => ({ commit, reason: 'plan' as const }))],
    planHolds: plan.value.holds,
    pastRefused,
    now: deps.clock.now(),
  })
  return ok(reason && { reason, asks: atOnce.value.flatMap(({ ask }) => (ask ? [ask] : [])) })
}

/** Refuses a release that brings a contracting migration with its expand. True: it was refused. */
async function refusedHalves(deps: ReleaseDeps, site: Site, live: string, target: string): Step<boolean> {
  const added = await deps.versions.addedSql({ repo: site.repo, from: live, to: target })
  if (!added.ok) return added
  const halves = bothHalves(added.value)
  for (const { contract, expand } of halves) {
    const filed = await fileIncident(deps, site, {
      class: 'both_halves',
      subject: contract,
      title: `A release holds both halves of a migration: ${contract.slice(contract.lastIndexOf('/') + 1)}`,
      text: `${contract} takes away what ${expand} replaced, and neither is live, so the running version would break while the new one starts. No release leaves until that changes. Deploy a commit that has the expand alone, or take the contracting migration back and land it again once the expand is live.`,
    })
    if (!filed.ok) return filed
    site.say(`${site.project.name} ${short(target)}: refused, both halves of ${contract}`)
  }
  return ok(halves.length > 0)
}

/** One project: the open release read, Issues whose change is live moved on, and the release that is due started. */
async function releaseSteps(deps: ReleaseDeps, site: Site): Step {
  const { project, repo, checks, say } = site
  const recent = () => deps.uow.run(async ({ releases }) => ok(await releases.recent(project.name)))
  const before = await recent()
  if (!before.ok) return before
  const open = before.value.find((release) => release.endedAt === null)
  if (open) {
    const over = await settleOpen(deps, site, open)
    if (!over.ok) return over
    if (!over.value) return ok(undefined)
  }

  const refs = await deps.versions.refs({ repo, tested: checks.batch !== undefined })
  if (!refs.ok) return refs
  const { target, head } = refs.value
  const live = await deps.versions.live({ repo, head, ...deployPathsOf(site) })
  if (!live.ok) return live

  // read anew: a red release has just woken some
  const facts = await deps.uow.run(async ({ releases }) =>
    ok({
      held: (await releases.held()).filter((issue) => issue.repo === project.name && !issue.tests),
      asks: await releases.asks(project.name, head),
      releases: await releases.recent(project.name),
    }),
  )
  if (!facts.ok) return facts
  const { held, asks, releases } = facts.value

  const liveIssues = await heldBy(deps, site, live.value, held, (issue) => issue.commit)
  if (!liveIssues.ok) return liveIssues
  const ended = await endWaits(deps, liveIssues.value, { live: live.value })
  if (!ended.ok) return ended
  if (ended.value > 0) say(`${project.name}: ${ended.value} Issue(s) live at ${short(live.value)}`)

  const pending: AtOnce[] = [
    ...held.flatMap(({ commit, urgent }) => (urgent ? [{ commit, reason: urgent }] : [])),
    ...asks.flatMap(({ key, sha }) => (sha ? [{ commit: sha, reason: 'asked' as const, ask: key }] : [])),
  ]
  const answered = await heldBy(deps, site, live.value, pending, (ask) => ask.commit)
  if (!answered.ok) return answered
  const settled = answered.value.flatMap(({ ask }) => (ask ? [ask] : []))
  if (settled.length > 0) {
    const done = await deps.uow.run(async (s) => ok(await s.releases.settleAsks(settled, deps.clock.now())))
    if (!done.ok) return done
  }

  if (!target) return ok(undefined)
  const isLive = await heldBy(deps, site, live.value, [target], (commit) => commit)
  if (!isLive.ok) return isLive
  if (isLive.value.length > 0) return ok(undefined)
  const waiting = pending.filter((ask) => !answered.value.includes(ask))
  const due = await dueNow(deps, site, {
    target,
    releases,
    pending: waiting,
    waiting: held.filter((issue) => !liveIssues.value.includes(issue)),
  })
  if (!due.ok) return due
  if (!due.value) return ok(undefined)
  const halves = await refusedHalves(deps, site, live.value, target)
  if (!halves.ok) return halves
  if (halves.value) return ok(undefined)
  const ready = await deps.versions.ready({ repo })
  if (!ready.ok) return ready
  throwIfStopping()

  const { reason, asks: carried } = due.value
  const claimed = await deps.uow.run(async (s) => {
    const key = keyOf('release', project.name, await s.releases.next(project.name))
    const at = deps.clock.now()
    const mine = await s.releases.claim({ key, repo: project.name, sha: target, reason, at, asks: carried })
    return ok(mine ? key : null)
  })
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(undefined)
  say(`${project.name} ${short(target)} leaves (${reason})`)
  return startRun(deps, site, claimed.value)
}

/** A full run that began when the hold of a plan ended has judged its changes by then; what none judged is the Watch's to say. */
const TESTS_WAIT_MAX_MS = TOGETHER_HOLD_MS + 2 * 3_600_000

/**
 * Ends the wait of an Issue for the full run of its plan once a run judged its commit, green or red: its Watch begins and
 * reads that verdict. It ends as well where nothing would end it: the plan does not go on, the project runs no batch any
 * more, or a day has passed.
 */
async function endTestsWait(deps: ReleaseDeps, project: StoredProject | undefined, issue: HeldIssue): Step<boolean> {
  const end = async () => {
    const ended = await endWaits(deps, [issue], { live: issue.commit })
    return ended.ok ? ok(ended.value > 0) : ended
  }
  const late = deps.clock.now().getTime() - issue.since.getTime() >= TESTS_WAIT_MAX_MS
  if (!deps.together || !project || late) return end()
  const plans = await deps.together.plans.inRepo(project.name)
  if (!plans.ok) return plans
  if (!plans.value.some((plan) => plan.issues.has(issue.issue))) return end()
  const checks = await deps.projects.checksOf(project.repo)
  if (!checks.ok) return checks
  const { batch } = checks.value
  if (!batch) return end()
  const located = await deps.locate(project.repo)
  if (!located.ok) return located
  const waits = await awaitsTests(deps.together.judge, { repo: located.value, sha: issue.commit, batch })
  if (!waits.ok) return waits
  return waits.value ? ok(false) : end()
}

/** One pass over the projects with `deploy.cadence`. One that cannot be read is a problem, never a failed pass. */
export async function releasePass(deps: ReleaseDeps): Promise<Result<ReleasePass, PortError>> {
  const pass: ReleasePass = { repos: 0, moved: [], problems: [] }
  const read = await deps.uow.run(async ({ planning, releases }) =>
    ok({ projects: await planning.projects(), held: await releases.held() }),
  )
  if (!read.ok) return read
  const { projects } = read.value
  const held = read.value.held.filter((issue) => !issue.tests)
  const timed = projects.filter((project) => project.project.deploy.cadence && !isWork(project))
  for (const project of timed) {
    throwIfStopping()
    pass.repos++
    const problem = (error: PortError) => pass.problems.push(`${project.name}: ${error.detail}`)
    const located = await deps.locate(project.repo)
    if (!located.ok) {
      problem(located.error)
      continue
    }
    const checks = await deps.projects.checksOf(project.repo)
    if (!checks.ok) {
      problem(checks.error)
      continue
    }
    const { cadence } = checks.value
    if (!cadence) continue
    const done = await releaseSteps(deps, {
      project,
      repo: located.value,
      checks: { ...checks.value, cadence },
      held: held.filter((issue) => issue.repo === project.name),
      say: (line) => pass.moved.push(line),
    })
    if (!done.ok) problem(done.error)
  }

  // nothing would end these waits: the project took its cadence away
  const names = new Set(timed.map((project) => project.name))
  const left = held.filter((issue) => !names.has(issue.repo))
  const told = await endWaits(deps, left, {
    told: 'This project no longer releases on a timer: deploy your change as the project does now, then ship again with a new --call.',
  })
  if (!told.ok) return told

  for (const issue of read.value.held.filter(({ tests }) => tests)) {
    throwIfStopping()
    const project = projects.find(({ name }) => name === issue.repo)
    const ended = await endTestsWait(deps, project, issue)
    if (!ended.ok) pass.problems.push(`${issue.repo}: ${ended.error.detail}`)
    else if (ended.value) pass.moved.push(`${issue.repo}: the tests of ${issue.issue} are over, its watch begins`)
  }
  return ok(pass)
}

/** Often enough that a fix asked for at once leaves at once; a pass with nothing due is one fetch and one `make version`. */
export const RELEASE_LOOP = declareLoop({ name: 'release', fixedMs: 2 * 60_000 })

/** Ships each project with `deploy.cadence` on its timer, or at once for what may not wait (`domains/quality/release.ts`). */
export const releaseLoop = (wiring: LoopWiring, deps: ReleaseDeps): LoopSpec =>
  passLoop(wiring, {
    loop: RELEASE_LOOP,
    pass: () => releasePass(deps),
    active: (pass) => pass.moved.length > 0,
    problems: (pass) => pass.problems,
    summary: (pass) => [`${pass.repos} repo(s) on a release timer`, ...pass.moved, ...pass.problems].join('; '),
  })
