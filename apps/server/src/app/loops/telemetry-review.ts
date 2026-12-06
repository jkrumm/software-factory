import type { SignalRequest } from '@software-factory/contract'
import type { Checkout, HygieneChecker } from '../../domains/hygiene/hygiene-model.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import {
  figureOf,
  findingKey,
  isoWeekOf,
  signalText,
  signalTitle,
  TELEMETRY_MAX_COST_USD,
  TELEMETRY_MAX_FINDINGS,
  TELEMETRY_OPEN_LIMIT,
  TELEMETRY_PRODUCTS,
  windowOf,
} from '../../domains/improve/telemetry-review.ts'
import type { CallPolicy } from '../../domains/planning/calls.ts'
import { AGW_CALL_LEASE_MS, type AgwPort } from '../../kernel/agw.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { IssueId } from '../../kernel/ids.ts'
import { MAX_SIGNALS_PER_PASS } from '../../kernel/signal-budget.ts'
import { throwIfStopping, unlessStopped } from '../../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { WORKFLOWS, type WorkflowAnswer, type WorkflowRequest } from '../../kernel/workflows.ts'
import type { IntakeError } from '../intake.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type Claimed, claimRound } from './claim.ts'
import { type FinderGate, readGate } from './gate.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'
import type { LoopReads, LoopStore } from './stores.ts'

/** A project the loop may review: its name and the repo text intake and the checkout know it by. */
export interface TelemetryProject {
  project: string
  repo: string
}

export interface TelemetryReviewDeps {
  uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }>
  clock: Clock
  agw: AgwPort
  /** a read-only checkout of the product's default branch, removed when `use` returns */
  checker: Pick<HygieneChecker, 'withCheckout'>
  /** the followed projects; the pass reviews those of `TELEMETRY_PRODUCTS` */
  projects(): Promise<TelemetryProject[]>
  /** intake's entry for a loop (`intake.api.file` with the finding): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
  /** how long after a call that came to nothing the product is asked again */
  retryMs: number
}

export interface TelemetryReviewPass {
  /** the week every call of this pass belongs to, `2026-W49` */
  week: string
  /** products asked this pass, with what came back */
  asked: { product: string; status: WorkflowAnswer<'telemetryReview'>['status']; findings: number }[]
  /** signals intake took (a repeat of an open Issue included), with the Issue they stand as */
  filed: { product: string; key: string; issue: string | null }[]
  /** findings the finder gate held back (muted, held for the key, or on probation with an Issue open), by key */
  held: string[]
  failed: { key: string; reason: string }[]
  notes: string[]
}

/** No Issue is left out of the product's open list. */
const NO_ISSUE = 'issue_0' as IssueId

const reasonOf = (error: IntakeError): string => ('detail' in error ? `${error.kind}: ${error.detail}` : error.kind)
const errorText = (error: PortError): string => `${error.kind}: ${error.detail}`.slice(0, 300)

const policyOf = (deps: TelemetryReviewDeps): CallPolicy => ({
  maxRounds: WORKFLOWS.telemetryReview.retry.tries,
  retryMs: deps.retryMs,
  leaseMs: AGW_CALL_LEASE_MS,
})

/**
 * One daily pass of the telemetry-review loop: each product of the list is asked once per ISO week (the call is claimed under
 * the week, so a repeated pass of the week finds the claim or the answer and asks nothing), the findings that come back pass the
 * one finder gate and are filed through intake as signals, each with its figure and direction in the ledger. A call that fails
 * or comes back unavailable files nothing and is noted as failed; the next pass after `retryMs` asks again, up to the workflow's
 * tries. The checkout and the call run outside any transaction.
 */
export async function telemetryReviewPass(deps: TelemetryReviewDeps): Promise<Result<TelemetryReviewPass, PortError>> {
  const now = deps.clock.now()
  const pass: TelemetryReviewPass = { week: isoWeekOf(now), asked: [], filed: [], held: [], failed: [], notes: [] }
  const gated = await readGate(deps, { loop: 'telemetry', now })
  if (!gated.ok) return gated
  const projects = await deps.projects()
  for (const name of TELEMETRY_PRODUCTS) {
    const project = projects.find((p) => p.project === name)
    if (!project) {
      pass.notes.push(`${name} is not a followed project`)
      continue
    }
    const done = await reviewProduct(deps, gated.value, project, pass)
    if (!done.ok) return done
  }
  return ok(pass)
}

async function reviewProduct(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  pass: TelemetryReviewPass,
): Promise<Result<void, PortError>> {
  const now = deps.clock.now()
  const claimed = await deps.uow.run<{ plan: Claimed; open: { id: string; title: string }[] }, never>(
    async (stores) => {
      const plan = await claimRound(stores, {
        loop: 'telemetry-review',
        scope: project.project,
        subject: pass.week,
        now,
        policy: policyOf(deps),
        keyFor: (round) => WORKFLOWS.telemetryReview.key(project.project, pass.week, round),
      })
      if (plan.kind !== 'claimed') return ok({ plan, open: [] })
      const open = await stores.loopReads.openIssues(project.project, NO_ISSUE, TELEMETRY_OPEN_LIMIT, now)
      return ok({
        plan,
        open: open.map((issue) => ({ id: issue.id, title: scrub(issue.title).slice(0, 500) || issue.id })),
      })
    },
  )
  if (!claimed.ok) return claimed
  const { plan, open } = claimed.value
  if (plan.kind === 'exhausted') {
    pass.notes.push(`${project.project} ${pass.week}: no answer after ${plan.rounds} rounds`)
    return ok(undefined)
  }
  // answered, in flight or backing off: this week's call is not asked again
  if (plan.kind !== 'claimed') return ok(undefined)

  // No call starts after the stop, and at one the pass gives up the wait: the lease lapses and the next boot retakes the call.
  throwIfStopping()
  const request = (checkout: Checkout): WorkflowRequest<'telemetryReview'> => ({
    product: project.project,
    repo: project.repo,
    cwd: checkout.path,
    ref: checkout.ref,
    window: windowOf(now),
    trigger: 'weekly',
    ship: null,
    services: [],
    open,
    max: TELEMETRY_MAX_FINDINGS,
    maxCostUsd: TELEMETRY_MAX_COST_USD,
    noGos: [],
  })
  const asked = await unlessStopped(
    deps.checker.withCheckout(project.repo, null, (checkout) =>
      deps.agw.run('telemetryReview', request(checkout), plan.key),
    ),
  )
  const answer = asked.ok ? asked.value : asked
  const failure = !answer.ok
    ? errorText(answer.error)
    : answer.value.status === 'unavailable'
      ? `unavailable: ${answer.value.reason}`.slice(0, 300)
      : null
  if (failure !== null || !answer.ok) {
    pass.failed.push({ key: plan.key, reason: failure ?? 'no answer' })
    return deps.uow.run(async ({ loops }) => {
      await loops.finishCall(plan.key, { outcome: 'failed', answer: null, detail: failure, at: deps.clock.now() })
      return ok(undefined)
    })
  }

  const reviewed = answer.value
  pass.asked.push({ product: project.project, status: reviewed.status, findings: reviewed.findings.length })
  // Filed before the call is finished: a pass that stops in between is retaken under the same key and files the rest, and
  // intake folds what it filed before into the Issue it opened.
  await fileFindings(deps, gate, project, reviewed, pass)
  return deps.uow.run(async ({ loops }) => {
    await loops.finishCall(plan.key, {
      outcome: 'answered',
      answer: reviewed,
      detail: reviewed.reason.slice(0, 500),
      at: deps.clock.now(),
    })
    return ok(undefined)
  })
}

async function fileFindings(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  reviewed: WorkflowAnswer<'telemetryReview'>,
  pass: TelemetryReviewPass,
): Promise<void> {
  const seen = new Set<string>()
  let filed = 0
  for (const finding of reviewed.findings.slice(0, TELEMETRY_MAX_FINDINGS)) {
    const key = findingKey(finding, project.project)
    if (seen.has(key)) continue
    seen.add(key)
    if (filed >= MAX_SIGNALS_PER_PASS) {
      pass.notes.push(`${key} left for a later week: over the pass's signal budget`)
      continue
    }
    // the one finder gate: muted, held for the key, or on probation with an Issue open files nothing
    if (!gate.allows(key, project.repo)) {
      pass.held.push(key)
      continue
    }
    const sent = await deps.file(
      {
        from: `agent:${project.project}`,
        kind: 'request',
        title: signalTitle(finding),
        text: signalText({ finding, product: project.project, week: pass.week }),
        repo: project.repo,
        probe: false,
      },
      { loop: 'telemetry', class: 'telemetry', subject: key },
    )
    if (!sent.ok) {
      pass.failed.push({ key, reason: reasonOf(sent.error).slice(0, 300) })
      continue
    }
    const { outcome, detail, issue, signal } = sent.value
    if (!(outcome === 'filed' || outcome === 'amended' || (outcome === 'dropped' && detail === 'repeat'))) {
      pass.failed.push({ key, reason: `${outcome}: ${detail}`.slice(0, 300) })
      continue
    }
    filed++
    pass.filed.push({ product: project.project, key, issue })
    const { figure, direction } = figureOf(finding)
    const unrecorded = await gate.record(issue, key, project.repo, {
      figure,
      signal,
      at: deps.clock.now(),
      ...(direction ? { direction } : {}),
    })
    if (unrecorded !== null) pass.failed.push({ key, reason: `not recorded: ${unrecorded}`.slice(0, 300) })
  }
}

const telemetryReviewSummary = (pass: TelemetryReviewPass): string =>
  [
    `week ${pass.week}`,
    `asked ${pass.asked.length}${pass.asked.length > 0 ? ` (${pass.asked.map((a) => `${a.product} ${a.status}`).join(', ')})` : ''}`,
    `filed ${pass.filed.length}`,
    pass.held.length > 0 ? `${pass.held.length} held by the finder gate` : null,
    pass.failed.length > 0 ? `${pass.failed.length} failed` : null,
    ...pass.notes,
  ]
    .filter(Boolean)
    .join('; ')

/** The telemetry-review loop: a daily beat; a product is asked once per ISO week. */
export const TELEMETRY_REVIEW_LOOP = declareLoop({
  name: 'telemetry-review',
  fixedMs: 24 * 3_600_000,
})

/** Once a day, one agw call per product and ISO week: its telemetry read against its code, the findings filed as signals through the finder gate. */
export const telemetryReviewLoop = (wiring: LoopWiring, deps: TelemetryReviewDeps): LoopSpec =>
  passLoop(wiring, {
    loop: TELEMETRY_REVIEW_LOOP,
    pass: () => telemetryReviewPass(deps),
    active: (pass) => pass.asked.length > 0 || pass.filed.length > 0,
    problems: (pass) => pass.failed.map((f) => `${f.key}: ${f.reason}`),
    summary: telemetryReviewSummary,
  })
