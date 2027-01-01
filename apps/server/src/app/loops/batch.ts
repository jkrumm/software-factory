import { COMMIT_SHA } from '@software-factory/contract'
import { durationMs } from '@software-factory/contract/project'
import {
  batchDue,
  type BatchForge,
  type GreenBranch,
  newestGreen,
  type BatchReason,
  type BatchStore,
  type LandedChange,
  untested,
} from '../../domains/quality/batch.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { isWork } from '../../domains/planning/signals.ts'
import type { StoredProject } from '../../domains/planning/sync.ts'
import type { Clock } from '../../kernel/clock.ts'
import { key as keyOf } from '../../kernel/keys.ts'
import { throwIfStopping } from '../../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type CauseDeps, causeSteps } from './cause.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** GitHub lists a started run some seconds later: until then, or this long, the request itself counts as the one that runs. */
const UNLISTED_MS = 5 * 60_000
/** A start that failed or got no answer is asked again after this long, where no run of the commit is listed. */
const RETRY_MS = 10 * 60_000

export interface BatchDeps {
  uow: UnitOfWork<{ planning: PlanningStore; batches: BatchStore }>
  /** what is done about a red run: the verdict of each one (`causeSteps`) */
  cause: CauseDeps
  clock: Clock
  forge: BatchForge
  /** whether the shared GitHub budget is nearly spent (`githubMeter`): the pass then asks nothing */
  low?: () => boolean
  green: GreenBranch
  /** by project, the commit `green` was last brought to; the caller keeps the one map between passes */
  greenAt: Map<string, string>
  /** by a change's commit, whether it touches plan files alone; the caller keeps the one map between passes */
  planOnly: Map<string, boolean>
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

/** The project's rule in numbers; null: it has none, or hears the owner only. */
function ruleOf(project: StoredProject): { changes: number; afterMs: number } | null {
  const { batch } = project.project
  const afterMs = batch && durationMs(batch.after)
  return batch && afterMs && !isWork(project) ? { changes: batch.changes, afterMs } : null
}

type Look = Extract<Awaited<ReturnType<BatchForge['look']>>, { ok: true }>['value']

/**
 * One repo: `green` brought to the newest commit all tests passed on, a red run judged flaky included; where it moved, or
 * null. Nothing is stored: the branch itself is the state, and a move that failed is tried again on the next pass.
 */
async function moveGreen(
  deps: BatchDeps,
  project: StoredProject,
  looked: Look,
): Promise<Result<BatchPass['green'][number] | null, PortError>> {
  const flaky = await deps.cause.uow.run(async ({ verdicts }) => ok(await verdicts.flaky(project.name)))
  if (!flaky.ok) return flaky
  const sha = newestGreen(looked.changes, looked.runs, flaky.value)
  if (!sha || deps.greenAt.get(project.name) === sha) return ok(null)
  const moved = await deps.green.move({ repo: project.repo, branch: looked.branch, sha })
  if (!moved.ok) return moved
  deps.greenAt.set(project.name, sha)
  return ok(moved.value === 'moved' ? { repo: project.name, sha } : null)
}

/**
 * One repo: the run that is due started, or null. The commit is always the branch's newest landing, so it is on the branch.
 * The key is claimed before the call and settled after it: a repeated pass, or one after a crash between the two, starts no
 * second run of a commit.
 */
async function startDue(
  deps: BatchDeps,
  project: StoredProject,
  rule: { changes: number; afterMs: number },
  looked: Look,
): Promise<Result<BatchPass['started'][number] | null, PortError>> {
  const { uow, clock, forge } = deps
  const now = clock.now()
  const { slug, branch, runs, changes } = looked
  const sha = changes[0]?.after
  if (!sha || !COMMIT_SHA.test(sha)) return ok(null)
  // one run at a time, and none for a commit that has one
  if (runs.some((run) => !run.done || run.sha === sha)) return ok(null)

  const waiting: LandedChange[] = []
  for (const change of untested(changes, runs)) {
    let planOnly = deps.planOnly.get(change.after)
    if (planOnly === undefined) {
      const read = await forge.planOnly(slug, change)
      if (!read.ok) return read
      planOnly = read.value
      deps.planOnly.set(change.after, planOnly)
    }
    if (!planOnly) waiting.push(change)
    if (waiting.length >= rule.changes) break
  }
  const [first] = waiting
  if (!first) return ok(null)

  const key = keyOf('batch', project.name, sha)
  const claimed = await uow.run(async ({ batches }) => {
    const latest = await batches.latest(project.name)
    const unlisted = latest && !runs.some((run) => run.sha === latest.sha)
    if (unlisted && now.getTime() - latest.askedAt.getTime() < UNLISTED_MS) return ok(null)
    const repaired = await batches.repairLanded({ project: project.name, slug, since: first.at })
    const reason = batchDue({ waiting, rule, repaired, now })
    if (!reason) return ok(null)
    const retryBefore = new Date(now.getTime() - RETRY_MS)
    return ok((await batches.claim({ key, repo: project.name, sha, reason, at: now, retryBefore })) ? reason : null)
  })
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(null)

  const started = await forge.start({ slug, branch, sha })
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
    const red = await causeSteps(deps.cause, project)
    if (!red.ok) pass.problems.push(`${project.name}: ${red.error.detail}`)
    else pass.red.push(...red.value)
    const looked = await deps.forge.look(project.repo)
    if (!looked.ok) {
      pass.problems.push(`${project.name}: ${looked.error.detail}`)
      continue
    }
    const green = await moveGreen(deps, project, looked.value)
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
