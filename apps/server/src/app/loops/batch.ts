import { COMMIT_SHA } from '@software-factory/contract'
import { durationMs } from '@software-factory/contract/project'
import {
  batchDue,
  type BatchForge,
  type GreenBranch,
  newestGreen,
  type BatchReason,
  type BatchRule,
  type BatchStore,
  type BatchTarget,
  type LandedChange,
  type PlanChanges,
  releaseNeedsRun,
  untested,
} from '../../domains/quality/batch.ts'
import type { ReleaseStore } from '../../domains/quality/release.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { isWork } from '../../domains/planning/signals.ts'
import type { StoredProject } from '../../domains/planning/sync.ts'
import type { Clock } from '../../kernel/clock.ts'
import { key as keyOf } from '../../kernel/keys.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { PlanInRepo } from '../../kernel/plan-together.ts'
import type { TogetherReads } from '../plan-together.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type CauseDeps, causeSteps } from './cause.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** GitHub lists a started run some seconds later: until then, or this long, the request itself counts as the one that runs. */
const UNLISTED_MS = 5 * 60_000
/** A start that failed or got no answer is asked again after this long, where no run of the commit is listed. */
const RETRY_MS = 10 * 60_000

export interface BatchDeps {
  uow: UnitOfWork<{ planning: PlanningStore; batches: BatchStore; releases: ReleaseStore }>
  /** what is done about a red run: the verdict of each one (`causeSteps`) */
  cause: CauseDeps
  clock: Clock
  forge: BatchForge
  /** whether the shared GitHub budget is nearly spent (`githubMeter`): the pass then asks nothing */
  low?: () => boolean
  green: GreenBranch
  /** by project, the commit `green` was last brought to; the caller keeps the one map between passes */
  greenAt: Map<string, string>
  /** by a change's commit and the rule's paths, whether a batch tests nothing of it; the caller keeps the one map between passes */
  inert: Map<string, boolean>
  /** the plans released together; absent: no change is held for its plan */
  together?: TogetherReads
}

export interface BatchPass {
  repos: number
  started: { repo: string; sha: string; reason: BatchReason }[]
  /** where `green` moved */
  green: { repo: string; sha: string }[]
  /** what moved on a red run */
  red: string[]
  problems: string[]
}

type Rule = BatchRule & BatchTarget

/** The project's rule in numbers; null: it has none, or hears the owner only. */
function ruleOf(project: StoredProject): Rule | null {
  const { batch } = project.project
  const afterMs = batch && durationMs(batch.after)
  if (!batch || !afterMs || isWork(project)) return null
  return { changes: batch.changes, afterMs, workflow: batch.workflow, inputs: batch.inputs, paths: batch.paths }
}

type Look = Extract<Awaited<ReturnType<BatchForge['look']>>, { ok: true }>['value']

/** Whether a batch tests nothing of a change, asked once. */
async function isInert(
  deps: BatchDeps,
  slug: string,
  change: LandedChange,
  paths: readonly string[],
): Promise<Result<boolean, PortError>> {
  const asked = JSON.stringify([change.after, paths])
  const known = deps.inert.get(asked)
  if (known !== undefined) return ok(known)
  const read = await deps.forge.inert(slug, change, paths)
  if (read.ok) deps.inert.set(asked, read.value)
  return read
}

/**
 * The newest commit counted as tested from `sha`, which passed: the changes after it that touch none of the rule's paths
 * count with it, up to the first one a run was asked for.
 */
async function pastInert(
  deps: BatchDeps,
  looked: Look,
  sha: string,
  paths: readonly string[],
): Promise<Result<string, PortError>> {
  if (paths.length === 0) return ok(sha)
  let counted = sha
  const at = looked.changes.findIndex((change) => change.after === sha)
  for (const change of looked.changes.slice(0, Math.max(at, 0)).reverse()) {
    if (looked.runs.some((run) => run.sha === change.after)) break
    const inert = await isInert(deps, looked.slug, change, paths)
    if (!inert.ok) return inert
    if (!inert.value) break
    counted = change.after
  }
  return ok(counted)
}

/**
 * One repo: `green` brought to the newest commit all tests passed on, a red run judged flaky included; where it moved, or
 * null. Nothing is stored: the branch itself is the state, and a move that failed is tried again on the next pass.
 */
async function moveGreen(
  deps: BatchDeps,
  project: StoredProject,
  rule: Rule,
  looked: Look,
): Promise<Result<BatchPass['green'][number] | null, PortError>> {
  const flaky = await deps.cause.uow.run(async ({ verdicts }) => ok(await verdicts.flaky(project.name)))
  if (!flaky.ok) return flaky
  const passed = newestGreen(looked.changes, looked.runs, flaky.value)
  if (!passed) return ok(null)
  const counted = await pastInert(deps, looked, passed, rule.paths)
  if (!counted.ok) return counted
  const sha = counted.value
  if (deps.greenAt.get(project.name) === sha) return ok(null)
  const moved = await deps.green.move({ repo: project.repo, branch: looked.branch, sha })
  if (!moved.ok) return moved
  deps.greenAt.set(project.name, sha)
  return ok(moved.value === 'moved' ? { repo: project.name, sha } : null)
}

/**
 * Which of these changes belong to a plan released together: to one with rows still to land here, or to one with none
 * left. A change that did not wait for its plan (`ahead`) is not held: the repo's own rule counts it.
 */
async function planChanges(
  deps: BatchDeps,
  project: string,
  changes: readonly LandedChange[],
): Promise<Result<PlanChanges, PortError>> {
  const none: PlanChanges = { held: new Set(), complete: new Set() }
  if (!deps.together || changes.length === 0) return ok(none)
  const plans = await deps.together.inRepo(project)
  if (!plans.ok) return plans
  if (plans.value.length === 0) return ok(none)
  const landers = await deps.together.landersOf(
    project,
    changes.map(({ after, at }) => ({ sha: after, at })),
  )
  if (!landers.ok) return landers
  const of = (holds: (plan: PlanInRepo, issue: IssueId) => boolean) =>
    new Set(
      [...landers.value].flatMap(([sha, issue]) =>
        plans.value.some((plan) => plan.issues.has(issue) && holds(plan, issue)) ? [sha] : [],
      ),
    )
  return ok({
    held: of((plan, issue) => plan.left > 0 && !plan.ahead.has(issue)),
    complete: of((plan) => plan.left === 0),
  })
}

/**
 * One repo: the run that is due started, or null. The commit is always the branch's newest landing, so it is on the branch.
 * The key is claimed before the call and settled after it: a repeated pass, or one after a crash between the two, starts no
 * second run of a commit.
 */
async function startDue(
  deps: BatchDeps,
  project: StoredProject,
  rule: Rule,
  looked: Look,
): Promise<Result<BatchPass['started'][number] | null, PortError>> {
  const { uow, clock, forge } = deps
  const now = clock.now()
  const { slug, branch, runs, changes } = looked
  const sha = changes[0]?.after
  if (!sha || !COMMIT_SHA.test(sha)) return ok(null)
  // none for a commit that has one
  if (runs.some((run) => run.sha === sha)) return ok(null)
  const asked = project.project.deploy.cadence
    ? await uow.run(async ({ releases }) => ok(await releases.urgent(project.name)))
    : ok([])
  if (!asked.ok) return asked
  const urgent = releaseNeedsRun({ commits: asked.value, changes, runs })
  // one run at a time, but for a release that may not wait: it starts beside one that lacks its commit
  if (!urgent && runs.some((run) => !run.done)) return ok(null)

  const candidates = untested(changes, runs)
  const plans = await planChanges(deps, project.name, candidates)
  if (!plans.ok) return plans
  const waiting: LandedChange[] = []
  let counted = 0
  for (const change of candidates) {
    const inert = await isInert(deps, slug, change, rule.paths)
    if (!inert.ok) return inert
    if (inert.value) continue
    waiting.push(change)
    if (!plans.value.held.has(change.after)) counted++
    if (counted >= rule.changes) break
  }
  const [first] = waiting
  if (!first) return ok(null)

  const key = keyOf('batch', project.name, sha)
  const claimed = await uow.run(async ({ batches }) => {
    const latest = await batches.latest(project.name)
    const unlisted = latest && !runs.some((run) => run.sha === latest.sha)
    if (unlisted && now.getTime() - latest.askedAt.getTime() < UNLISTED_MS) return ok(null)
    const repaired = await batches.repairLanded({ project: project.name, slug, since: first.at })
    const reason = batchDue({ waiting, rule, repaired, urgent, plans: plans.value, now })
    if (!reason) return ok(null)
    const retryBefore = new Date(now.getTime() - RETRY_MS)
    return ok((await batches.claim({ key, repo: project.name, sha, reason, at: now, retryBefore })) ? reason : null)
  })
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(null)

  const started = await forge.start({ slug, branch, sha, workflow: rule.workflow, inputs: rule.inputs })
  const problem = started.ok ? null : started.error.detail
  const settled = await uow.run(async ({ batches }) => ok(await batches.settle(key, clock.now(), problem)))
  if (!settled.ok) return settled
  return started.ok ? ok({ repo: project.name, sha, reason: claimed.value }) : started
}

/** One pass over the projects with a `batch` rule. A repo that cannot be read or started is a problem, never a failed pass. */
export async function batchPass(deps: BatchDeps): Promise<Result<BatchPass, PortError>> {
  const pass: BatchPass = { repos: 0, started: [], green: [], red: [], problems: [] }
  if (deps.low?.()) return ok(pass)
  const projects = await deps.uow.run(async ({ planning }) => ok(await planning.projects()))
  if (!projects.ok) return projects
  for (const project of projects.value) {
    const rule = ruleOf(project)
    if (!rule) continue
    throwIfStopping()
    pass.repos++
    const red = await causeSteps(deps.cause, project, rule)
    if (!red.ok) pass.problems.push(`${project.name}: ${red.error.detail}`)
    else pass.red.push(...red.value)
    const looked = await deps.forge.look(project.repo, rule.workflow)
    if (!looked.ok) {
      pass.problems.push(`${project.name}: ${looked.error.detail}`)
      continue
    }
    const green = await moveGreen(deps, project, rule, looked.value)
    if (!green.ok) pass.problems.push(`${project.name}: ${green.error.detail}`)
    else if (green.value) pass.green.push(green.value)
    const due = await startDue(deps, project, rule, looked.value)
    if (!due.ok) pass.problems.push(`${project.name}: ${due.error.detail}`)
    else if (due.value) pass.started.push(due.value)
  }
  return ok(pass)
}

/** Often enough that a landed repair is tested at once; an unchanged GitHub answer costs none of the budget. */
export const BATCH_LOOP = declareLoop({ name: 'batch', fixedMs: 2 * 60_000 })

/** Starts the full tests of a default branch once for about ten landed changes (`project.yaml` `batch`). */
export const batchLoop = (wiring: LoopWiring, deps: BatchDeps): LoopSpec =>
  passLoop(wiring, {
    loop: BATCH_LOOP,
    pass: () => batchPass(deps),
    active: (pass) => pass.started.length + pass.green.length + pass.red.length > 0,
    problems: (pass) => pass.problems,
    summary: (pass) =>
      [
        `${pass.repos} repo(s) with full test runs`,
        ...pass.started.map((run) => `started ${run.repo} ${run.sha.slice(0, 10)} (${run.reason})`),
        ...pass.green.map((moved) => `green at ${moved.repo} ${moved.sha.slice(0, 10)}`),
        ...pass.red,
        ...pass.problems,
      ].join('; '),
  })
