import type { SignalRequest } from '@software-factory/contract'
import type { Checkout, HygieneChecker } from '../../domains/hygiene/hygiene-model.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import {
  figureOf,
  findingKey,
  isAsleep,
  isoWeekOf,
  isoWeekStart,
  noGoOf,
  pathsNamedIn,
  PROBE_MAX_FINDINGS,
  probeEndedBetween,
  probeShipOf,
  probeSubject,
  probeWindowOf,
  signalText,
  signalTitle,
  TELEMETRY_MAX_COST_USD,
  TELEMETRY_MAX_FINDINGS,
  TELEMETRY_OPEN_LIMIT,
  type EndedWatch,
  type UpkeepBounds,
  upkeepBoundsOf,
  upkeepPlanId,
  weeklyRanRecently,
  windowOf,
  dayOf,
  UPKEEP_PLAN,
} from '../../domains/improve/telemetry-review.ts'
import type { CallPolicy } from '../../domains/planning/calls.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { planStatus } from '../../domains/planning/slate.ts'
import { parsePlanMd } from '@software-factory/contract/plan-folder'
import { PRODUCTION_ANALYST } from '../../kernel/events.ts'
import { AGW_CALL_LEASE_MS, type AgwPort } from '../../kernel/agw.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'
import { MAX_SIGNALS_PER_PASS } from '../../kernel/signal-budget.ts'
import { throwIfStopping, unlessStopped } from '../../kernel/pass-stop.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { WORKFLOWS, type WorkflowAnswer, type WorkflowRequest } from '../../kernel/workflows.ts'
import type { IntakeError } from '../intake.ts'
import { laterPlansOf } from '../plan-later.ts'
import type { PlanningStores } from '../planning-deps.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { type Claimed, claimRound } from './claim.ts'
import { type FinderGate, readGate } from './gate.ts'
import { settleClosed } from './ledger.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'
import type { LoopReads, LoopStore } from './stores.ts'

/** A project the loop may review: its name and the repo text intake and the checkout know it by. */
export interface TelemetryProject {
  project: string
  repo: string
}

export interface TelemetryReviewDeps {
  uow: UnitOfWork<{
    loops: LoopStore
    loopReads: LoopReads
    planning: Pick<PlanningStore, 'projects' | 'plans' | 'planEvents' | 'planRows' | 'filedRows'>
    reads: Pick<PlanningStores['reads'], 'statesOf'>
  }>
  clock: Clock
  agw: AgwPort
  /** a read-only checkout of the product's default branch, removed when `use` returns */
  checker: Pick<HygieneChecker, 'withCheckout'>
  /** the followed projects; the pass reviews those with an upkeep plan */
  projects(): Promise<TelemetryProject[]>
  /** the text of one blob of a repo: the `plan.md` the plans' sync read */
  planText(repo: string, blob: string): Promise<Result<string, PortError>>
  /** intake's entry for a loop (`intake.api.file` with the finding): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
  /** how long after a call that came to nothing the product is asked again */
  retryMs: number
}

export interface TelemetryReviewPass {
  /** the week every call of this pass belongs to, `2026-W49` */
  week: string
  /** products asked this pass, with what came back */
  asked: {
    product: string
    trigger: WorkflowRequest<'telemetryReview'>['trigger']
    status: WorkflowAnswer<'telemetryReview'>['status']
    findings: number
  }[]
  /** signals intake took (a repeat of an open Issue included), with the Issue they stand as */
  filed: { product: string; key: string; issue: string | null }[]
  /** findings the finder gate held back (muted, held for the key, or on probation with an Issue open), by key */
  held: string[]
  /** findings under a no-go or over the week's budget: no Issue, kept for the next sitting in the summary and the call's answer */
  ideas: { product: string; title: string; why: string }[]
  failed: { key: string; reason: string }[]
  notes: string[]
}

/** The ask of one call: which trigger, what its call is claimed under, the ship a probe follows, and the most findings it files. */
interface Review {
  trigger: WorkflowRequest<'telemetryReview'>['trigger']
  subject: string
  keyFor(round: number): Key
  ship: EndedWatch | null
  max: number
}

/** What a product's upkeep plan allows: its bounds, and the paths the open rows of its other plans name. */
interface Upkeep extends UpkeepBounds {
  plan: string
  owned: string[]
}

/** The most ended watches one probe read looks at. */
const PROBE_WATCH_LIMIT = 50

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
 * the week, so a repeated pass of the week finds the claim or the answer and asks nothing). After that, a product whose Issue's
 * watch ended 24 to 48 hours ago is asked once more as a probe, at most once a day and never within 24 hours of a weekly call.
 * A call lists the product's open Issues but those asleep for a day; a finding's signal names them.
 * A product is a followed project with an upkeep plan that is not later, shelved or closed. A finding under one of the plan's
 * no-gos, or past the week's budget, is an idea in the pass and no Issue. The others pass the
 * one finder gate and are filed through intake into the plan as `team:production-analyst`, each with its figure and direction in the ledger. A weekly
 * answer is also the second read of the closed findings (`judgeRaised`). A call that fails
 * or comes back unavailable files nothing and is noted as failed; the next pass after `retryMs` asks again, up to the workflow's
 * tries. The checkout and the call run outside any transaction.
 */
export async function telemetryReviewPass(deps: TelemetryReviewDeps): Promise<Result<TelemetryReviewPass, PortError>> {
  const now = deps.clock.now()
  const pass: TelemetryReviewPass = {
    week: isoWeekOf(now),
    asked: [],
    filed: [],
    held: [],
    ideas: [],
    failed: [],
    notes: [],
  }
  const gated = await readGate(deps, { loop: 'telemetry', now })
  if (!gated.ok) return gated
  for (const project of await deps.projects()) {
    const upkeep = await upkeepOf(deps, project, pass)
    if (!upkeep.ok) return upkeep
    if (upkeep.value === null) continue
    const done = await reviewProduct(deps, gated.value, project, upkeep.value, pass)
    if (!done.ok) return done
    const probed = await probeProduct(deps, gated.value, project, upkeep.value, pass)
    if (!probed.ok) return probed
  }
  return ok(pass)
}

/**
 * The upkeep plan of a project as the plans' sync stored it, its `plan.md` read by that blob; null when the project has none,
 * when the plan is later, shelved or closed, or when its bounds cannot be read (noted: nothing is filed without a bound).
 */
async function upkeepOf(
  deps: TelemetryReviewDeps,
  project: TelemetryProject,
  pass: TelemetryReviewPass,
): Promise<Result<Upkeep | null, PortError>> {
  const id = upkeepPlanId(project.project)
  const stored = await deps.uow.run(async ({ planning, loopReads, reads }) => {
    const plan = (await planning.plans(project.project)).find((p) => p.id === id)
    if (!plan) return ok(null)
    const later = await laterPlansOf({ planning, reads })
    const status = later.has(id) ? 'later' : planStatus(await planning.planEvents(id))
    const repo = (await planning.projects()).find((p) => p.name === project.project)?.repo ?? project.repo
    const rows = await loopReads.openRowTexts(project.project, UPKEEP_PLAN)
    return ok({ blob: plan.blob, status, repo, rows })
  })
  if (!stored.ok) return stored
  if (stored.value === null) return ok(null)
  const { blob, status, repo, rows } = stored.value
  if (status === 'later' || status === 'shelved' || status === 'closed') {
    pass.notes.push(`${id} is ${status}: not reviewed`)
    return ok(null)
  }
  const text = await deps.planText(repo, blob)
  const parsed = text.ok ? parsePlanMd(text.value) : null
  const bounds = !text.ok ? errorText(text.error) : !parsed?.ok ? parsed?.message : upkeepBoundsOf(parsed.body)
  if (typeof bounds !== 'object') {
    pass.failed.push({ key: id, reason: `not reviewed: ${bounds}`.slice(0, 300) })
    return ok(null)
  }
  if (bounds.boundUnread) pass.notes.push(`${id}: its Bound is not in the form the review reads`)
  const owned = rows.flatMap((row) => [...row.paths, ...pathsNamedIn(row.what)])
  return ok({ ...bounds, plan: id, owned })
}

/** The most findings a call asks for: the week's budget, and at least one so that a spent budget still collects ideas. */
const askedFor = (upkeep: Upkeep, most: number): number => Math.max(1, Math.min(most, upkeep.budget))

function reviewProduct(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  upkeep: Upkeep,
  pass: TelemetryReviewPass,
): Promise<Result<void, PortError>> {
  return askProduct(deps, gate, project, upkeep, pass, {
    trigger: 'weekly',
    subject: pass.week,
    keyFor: (round) => WORKFLOWS.telemetryReview.key(project.project, pass.week, round),
    ship: null,
    max: askedFor(upkeep, TELEMETRY_MAX_FINDINGS),
  })
}

/**
 * A probe: when a watch of an Issue in the product ended 24 to 48 hours ago and no weekly call of the product was claimed in
 * the last 24 hours, the product is asked about the ship, once per UTC day (the call is claimed under the day).
 */
async function probeProduct(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  upkeep: Upkeep,
  pass: TelemetryReviewPass,
): Promise<Result<void, PortError>> {
  const now = deps.clock.now()
  const due = await deps.uow.run<EndedWatch | null, never>(async ({ loops, loopReads }) => {
    if (weeklyRanRecently(await loops.calls('telemetry-review', project.project), now)) return ok(null)
    const ended = await loopReads.endedWatches(probeEndedBetween(now), PROBE_WATCH_LIMIT)
    return ok(probeShipOf(ended, project.project, now))
  })
  if (!due.ok) return due
  if (due.value === null) return ok(undefined)
  return askProduct(deps, gate, project, upkeep, pass, {
    trigger: 'probe',
    subject: probeSubject(now),
    keyFor: (round) => WORKFLOWS.telemetryReview.key(project.project, 'probe', dayOf(now), round),
    ship: due.value,
    max: askedFor(upkeep, PROBE_MAX_FINDINGS),
  })
}

async function askProduct(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  upkeep: Upkeep,
  pass: TelemetryReviewPass,
  review: Review,
): Promise<Result<void, PortError>> {
  const now = deps.clock.now()
  const claimed = await deps.uow.run<{ plan: Claimed; open: { id: string; title: string }[]; left: string[] }, never>(
    async (stores) => {
      const plan = await claimRound(stores, {
        loop: 'telemetry-review',
        scope: project.project,
        subject: review.subject,
        now,
        policy: policyOf(deps),
        keyFor: (round) => review.keyFor(round),
      })
      if (plan.kind !== 'claimed') return ok({ plan, open: [], left: [] })
      const waits = await stores.loopReads.waitingSince(project.project)
      const asleep = new Set(waits.filter((wait) => isAsleep(wait, now)).map((wait) => wait.issue))
      // read past the cap by the asleep ones, so it holds that many Issues which still cover
      const issues = await stores.loopReads.openIssues(
        project.project,
        NO_ISSUE,
        TELEMETRY_OPEN_LIMIT + asleep.size,
        now,
      )
      return ok({
        plan,
        open: issues
          .filter((issue) => !asleep.has(issue.id))
          .slice(0, TELEMETRY_OPEN_LIMIT)
          .map((issue) => ({ id: issue.id, title: scrub(issue.title).slice(0, 500) || issue.id })),
        left: issues.filter((issue) => asleep.has(issue.id)).map((issue) => issue.id),
      })
    },
  )
  if (!claimed.ok) return claimed
  const { plan, open, left } = claimed.value
  if (plan.kind === 'exhausted') {
    pass.notes.push(`${project.project} ${review.subject}: no answer after ${plan.rounds} rounds`)
    return ok(undefined)
  }
  // answered, in flight or backing off: this subject's call is not asked again
  if (plan.kind !== 'claimed') return ok(undefined)

  if (left.length > 0)
    pass.notes.push(`${project.project}: ${left.length} open Issue(s) asleep, not counted as covering`)

  // No call starts after the stop, and at one the pass gives up the wait: the lease lapses and the next boot retakes the call.
  throwIfStopping()
  const request = (checkout: Checkout): WorkflowRequest<'telemetryReview'> => ({
    product: project.project,
    repo: project.repo,
    cwd: checkout.path,
    ref: checkout.ref,
    window: review.ship ? probeWindowOf(review.ship, now) : windowOf(now),
    trigger: review.trigger,
    ship: review.ship?.commit ? { commit: review.ship.commit, at: review.ship.shippedAt.toISOString() } : null,
    services: [],
    open,
    max: review.max,
    maxCostUsd: TELEMETRY_MAX_COST_USD,
    noGos: upkeep.noGos.slice(0, 20).map((noGo) => noGo.slice(0, 300)),
    bound: upkeep.bound,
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
  pass.asked.push({
    product: project.project,
    trigger: review.trigger,
    status: reviewed.status,
    findings: reviewed.findings.length,
  })
  // a probe's window is a day or two, not the week the finding was read over
  if (review.trigger === 'weekly') await judgeRaised(deps, project, reviewed, review.max, pass)
  // Filed before the call is finished: a pass that stops in between is retaken under the same key and files the rest, and
  // intake folds what it filed before into the Issue it opened.
  const sent = await fileFindings(deps, gate, project, upkeep, reviewed, left, pass, review.max)
  if (!sent.ok) return sent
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

/**
 * The verdicts of the product's closed findings from the weekly answer: a key it raises again is judged by its new figure; one
 * it leaves out is gone only when the answer holds findings and fewer than its most. A quiet answer proves no absence (the
 * review stays quiet while a fault stands), nor does a full one (it may have cut the finding).
 */
async function judgeRaised(
  deps: TelemetryReviewDeps,
  project: TelemetryProject,
  reviewed: WorkflowAnswer<'telemetryReview'>,
  max: number,
  pass: TelemetryReviewPass,
): Promise<void> {
  // a quiet answer writes no verdict at all, not even the `unmeasured` of a finding with no figure or one closed as noise
  if (reviewed.status !== 'findings') return
  const raised = new Map(
    reviewed.findings.map((finding) => [findingKey(finding, project.project), figureOf(finding).figure]),
  )
  const provesAbsence = reviewed.findings.length < max
  const settled = await settleClosed(deps, {
    loop: 'telemetry',
    repo: project.repo,
    now: deps.clock.now(),
    read: (row) => raised.get(row.key) ?? null,
    gone: (row) => (raised.has(row.key) ? false : provesAbsence ? true : undefined),
  })
  if (!settled.ok) pass.failed.push({ key: `${project.project} verdicts`, reason: errorText(settled.error) })
}

async function fileFindings(
  deps: TelemetryReviewDeps,
  gate: FinderGate,
  project: TelemetryProject,
  upkeep: Upkeep,
  reviewed: WorkflowAnswer<'telemetryReview'>,
  asleep: readonly string[],
  pass: TelemetryReviewPass,
  max: number,
): Promise<Result<void, PortError>> {
  const spent = await deps.uow.run(async ({ loopReads }) =>
    ok(await loopReads.filedIntoPlan(upkeep.plan, PRODUCTION_ANALYST, isoWeekStart(deps.clock.now()))),
  )
  if (!spent.ok) return spent
  let left = upkeep.budget - spent.value
  const seen = new Set<string>()
  let filed = 0
  for (const finding of reviewed.findings.slice(0, max)) {
    const key = findingKey(finding, project.project)
    if (seen.has(key)) continue
    seen.add(key)
    const noGo = noGoOf(finding.paths, upkeep.noGos, upkeep.owned)
    const why = noGo
      ? `under the no-go "${noGo.slice(0, 80)}"`
      : left <= 0
        ? `the week's budget of ${upkeep.budget} is spent`
        : null
    if (why !== null) {
      pass.ideas.push({ product: project.project, title: signalTitle(finding), why })
      continue
    }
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
        text: signalText({ finding, product: project.project, week: pass.week, asleep }),
        repo: project.repo,
        probe: false,
      },
      { loop: 'telemetry', class: 'telemetry', subject: key, plan: upkeep.plan, actor: PRODUCTION_ANALYST },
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
    // only a new Issue spends the budget: a repeat of an open one is a note on it
    if (outcome === 'filed' && detail === 'new') left--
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
  return ok(undefined)
}

const telemetryReviewSummary = (pass: TelemetryReviewPass): string =>
  [
    `week ${pass.week}`,
    `asked ${pass.asked.length}${pass.asked.length > 0 ? ` (${pass.asked.map((a) => `${a.product} ${a.trigger === 'probe' ? 'probe ' : ''}${a.status}`).join(', ')})` : ''}`,
    `filed ${pass.filed.length}`,
    pass.held.length > 0 ? `${pass.held.length} held by the finder gate` : null,
    pass.failed.length > 0 ? `${pass.failed.length} failed` : null,
    ...pass.ideas.map((idea) => `idea (${idea.product}, ${idea.why}): ${idea.title.slice(0, 120)}`),
    ...pass.notes,
  ]
    .filter(Boolean)
    .join('; ')

/** The telemetry-review loop: a daily beat; a product is asked once per ISO week, and once more a day after a ship's watch ended. */
export const TELEMETRY_REVIEW_LOOP = declareLoop({
  name: 'telemetry-review',
  fixedMs: 24 * 3_600_000,
})

/** Once a day, one agw call per product and ISO week: its telemetry read against its code, the findings filed into its upkeep plan through the finder gate. */
export const telemetryReviewLoop = (wiring: LoopWiring, deps: TelemetryReviewDeps): LoopSpec =>
  passLoop(wiring, {
    loop: TELEMETRY_REVIEW_LOOP,
    pass: () => telemetryReviewPass(deps),
    active: (pass) => pass.asked.length > 0 || pass.filed.length > 0,
    problems: (pass) => pass.failed.map((f) => `${f.key}: ${f.reason}`),
    summary: telemetryReviewSummary,
  })
