import { whenWords } from '@software-factory/contract'
import type { SignalRequest } from '@software-factory/contract'
import type { HygieneChecker } from '../../domains/hygiene/hygiene-model.ts'
import type { LoopFinding, Triaged } from '../../domains/intake/model.ts'
import { MAX_SIGNALS_PER_PASS } from '../../kernel/signal-budget.ts'
import type { LoopReads, LoopStore } from './stores.ts'
import { claimRound } from './claim.ts'
import { readGate } from './gate.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { budgetsOf } from '@software-factory/contract/project'
import { repoTextOf } from '../../domains/planning/sync.ts'
import { isWork } from '../../domains/planning/signals.ts'
import {
  type Candidate,
  alreadyAtTarget,
  countedSince,
  figureOf,
  type FindingRow,
  heldSubjects,
  holdsProject,
  improvementText,
  improvementTitle,
  type IssueFate,
  figureKey,
  type FixShip,
  lastFixes,
  type ProjectBudgets,
  type TenantPolicy,
  RANK_DAYS,
  RECENT_DAYS,
  rankCandidates,
  rankOrder,
  readLedger,
  reopenedFrom,
  type ShippedFix,
  subjectKey,
  type WindowFacts,
} from '../../domains/improve/throughput.ts'
import {
  deploysSince,
  type DeployedCommit,
  itemSubject,
  itemText,
  itemTitle,
  packetOf,
  REVIEW_CALLS_PER_DAY,
  REVIEW_SCOPE,
  type ReviewAnswer,
  type ReviewContent,
  reviewContent,
  reviewsToday,
  type ReviewTrigger,
  rolloutOf,
  type SentFigures,
  sentFiguresOf,
  subjectOf,
} from '../../domains/improve/throughput-review.ts'
import { AGW_CALL_LEASE_MS, type AgwPort } from '../../kernel/agw.ts'
import type { Clock } from '../../kernel/clock.ts'
import { key } from '../../kernel/keys.ts'
import { throwIfStopping, unlessStopped } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import type { IntakeError } from '../intake.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring, type Problem } from './runner.ts'
import { nameFrom } from '../../kernel/name.ts'

/** A project the loop works for: its name, the repo text intake files on, and its peak budget (null: the default). */
export interface ThroughputProject {
  project: string
  repo: string
  peakMib: number | null
  /** how its changes answer to CI: whether it ships by push, its CI workflow file and its batch's; absent: CI is not judged */
  ci?: { push: boolean; workflow: string; batch?: string }
}

/** What the Throughput Engineer's review needs besides the pass's own reads; without it the loop makes no call. */
export interface ThroughputReviewPorts {
  agw: AgwPort
  /** a read-only checkout of a repo's default branch, removed when `use` returns */
  checker: Pick<HygieneChecker, 'withCheckout'>
  /** the project the factory itself is followed as: its deploys are the packet's `deploys` */
  factory: string
  /** the commits the factory deployed after `since`, with the paths each changed (a read of its own checkout) */
  deploys(since: Date): Promise<Result<DeployedCommit[], PortError>>
  /** how long after a call that came to nothing the review is asked again */
  retryMs: number
}

export interface ThroughputDeps {
  uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }>
  clock: Clock
  /** the counting epoch: a finding filed before it is not measured, and a ranking window shorter than a day after it files nothing */
  epoch?: Date | null
  /** the tenant class's budget and the repo its findings are filed on (`DEFAULT_TENANT_BUDGET_MIB`, `DEFAULT_TENANT_PROJECT`) */
  tenants: TenantPolicy
  projects(): Promise<ThroughputProject[]>
  /** the host over a window (`readWindowFacts`); `baseline` adds the 14-day median per Issue */
  facts(
    window: { from: Date; to: Date },
    options: {
      baseline: boolean
      /** the ranking window's start a later or shorter read is compared with (`readWindowFacts`) */
      comparedFrom?: Date
      peakBudgetMib: ReadonlyMap<string, number>
      /** how each project answers to CI (`ThroughputProject.ci`) */
      ci?: ReadonlyMap<string, NonNullable<ThroughputProject['ci']>>
    },
  ): Promise<WindowFacts>
  /** how the Issues ended and when they shipped (`readIssueFates`) */
  fates(ids: readonly string[]): Promise<ReadonlyMap<string, IssueFate>>
  /** intake's entry for a loop (`intake.api.file` with the finding): the finding's key decides a repeat, never its words */
  file(body: SignalRequest, finding: LoopFinding): Promise<Result<Triaged, IntakeError>>
  review?: ThroughputReviewPorts
}

/** What one call of the review did: whether it asked, what it filed, what the finder gate held and what the workflow's guard dropped. */
export interface ThroughputReviewPass {
  trigger: ReviewTrigger
  asked: boolean
  /** items filed (a repeat of an open Issue included) with the Issue they stand as */
  filed: { project: string; kind: string; kpi: string; subject: string; issue: string | null }[]
  /** findings the finder gate or a held subject kept back, by key */
  held: string[]
  /** items the workflow's guard dropped */
  dropped: number
  failed: { key: string; reason: string }[]
  notes: string[]
}

export interface ThroughputPass {
  /** the review that followed the pass (`throughputRun`); absent when the pass ran alone */
  review?: ThroughputReviewPass | null
  /** rows the ledger moved this pass, by status */
  ledger: { id: string; project: string; kpi: string; status: string; before: number; after: number | null }[]
  /** improvements filed this pass */
  filed: { project: string; kpi: string; subject: string; issue: string | null; costMinutes: number }[]
  /** projects with a finding left for the next pass (an improvement already open, or nothing over its threshold) */
  held: string[]
  failed: { key: string; reason: string }[]
  notes: string[]
}

/** A stored project's budgets and whose it is, as each of the two filters below reads it. */
export type BudgetedProject = ProjectBudgets & {
  /** its project.yaml says `work: true`: its repo is not the factory's token to read */
  work: boolean
  /** intake drops a machine's finding for it (`isWork`): `work: true`, or no project.yaml */
  workToIntake: boolean
  ci?: ThroughputProject['ci']
}

/** The repos the CI ledger reads: not a work one by its file. A project on default settings is read. */
export const ledgerRepos = (projects: readonly BudgetedProject[]): string[] =>
  projects.filter((p) => !p.work).map((p) => p.repo)

/** The projects the throughput packets hold: only those intake takes a finding for. */
export const filableProjects = (projects: readonly BudgetedProject[]): ThroughputProject[] =>
  projects
    .filter((p) => !p.workToIntake)
    .map(({ project, repo, peakMib, ci }) => ({ project, repo, peakMib, ...(ci ? { ci } : {}) }))

/** Every stored project with its budgets (`budgets:` in project.yaml) and the repo text intake files its signals on. */
export async function projectBudgets(uow: UnitOfWork<{ planning: PlanningStore }>): Promise<BudgetedProject[]> {
  const stored = await uow.run(async ({ planning }) => ok(await planning.projects()))
  if (!stored.ok) throw new Error(`projects not read: ${stored.error.kind}`)
  return stored.value.map((p) => ({
    project: p.name,
    repo: repoTextOf(p),
    ...budgetsOf(p.project),
    work: p.project.work,
    workToIntake: isWork(p),
    ci: {
      push: !p.project.ship.some((rule) => rule.via === 'pr'),
      workflow: p.project.ciWorkflow,
      ...(p.project.batch ? { batch: p.project.batch.workflow } : {}),
    },
  }))
}

/** Each project's way to CI, by name, as the facts read takes it. */
const ciOf = (projects: readonly ThroughputProject[]): Map<string, NonNullable<ThroughputProject['ci']>> =>
  new Map(projects.flatMap((p) => (p.ci ? [[p.project, p.ci] as const] : [])))

/** A ranking window the epoch cut shorter than this many days files nothing: a day's cost is not a week's. */
const MIN_RANK_DAYS = 1

const DAY_MS = 86_400_000
const reasonOf = (error: IntakeError): string => ('detail' in error ? `${error.kind}: ${error.detail}` : error.kind)

/**
 * One daily pass of the throughput loop: the ledger first (a finding whose Issue shipped is marked, one shipped three days ago
 * is measured over those days and moved, flat or worse), then the ranking of the last seven days' costs without a model,
 * and one improvement signal per project that has none open, for its largest cost no open or recent finding already holds.
 * A finding whose after did not move is ranked again and filed with the earlier attempt named. The host is read outside any
 * transaction; a row is written only after intake took the signal.
 */
export async function throughputPass(deps: ThroughputDeps): Promise<Result<ThroughputPass, PortError>> {
  const now = deps.clock.now()
  const pass: ThroughputPass = { ledger: [], filed: [], held: [], failed: [], notes: [] }
  const read = async () => deps.uow.run(async ({ loops }) => ok(await loops.throughputFindings()))
  const stored = await read()
  if (!stored.ok) return stored
  let rows = stored.value

  const projects = await deps.projects()
  const peakBudgetMib = new Map(projects.filter((p) => p.peakMib !== null).map((p) => [p.project, p.peakMib as number]))

  // 1. the ledger
  const openIssues = rows.filter((r) => r.status === 'open' && r.issueId !== null).map((r) => r.issueId)
  let fates: ReadonlyMap<string, IssueFate> = new Map()
  try {
    fates = await deps.fates(openIssues)
  } catch (error) {
    pass.notes.push(`issue fates not read: ${error instanceof Error ? error.message : String(error)}`)
  }
  const ci = ciOf(projects)
  const epoch = deps.epoch ?? null
  const changes = await readLedger(
    rows,
    fates,
    now,
    async (row, window) => {
      try {
        // the same steps as the before: the ranking window the finding was filed from decides them
        const comparedFrom = new Date(row.filedAt.getTime() - RANK_DAYS * DAY_MS)
        const after = await deps.facts(window, { baseline: false, comparedFrom, peakBudgetMib, ci })
        // a queue wait filed before waits were counted as held alone has a before of every wait: nothing to compare with
        if (row.kpi === 'queued_minutes' && !(after.waitsCountedSince && row.filedAt >= after.waitsCountedSince))
          return null
        return figureOf(after, row)
      } catch (error) {
        pass.notes.push(`after of ${row.id} not read: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    },
    epoch,
  )
  if (changes.length > 0) {
    const applied = await deps.uow.run(async ({ loops }) => {
      await loops.applyThroughputLedger(changes)
      return ok(undefined)
    })
    if (!applied.ok) return applied
    const again = await read()
    if (!again.ok) return again
    rows = again.value
    for (const change of changes) {
      const row = rows.find((r) => r.id === change.id)
      if (row) {
        pass.ledger.push({
          id: row.id,
          project: row.project,
          kpi: row.kpi,
          status: row.status,
          before: row.before,
          after: row.after,
        })
      }
    }
  }

  // 2. the ranking
  let facts: WindowFacts
  let recent: WindowFacts
  let lastDay: WindowFacts
  try {
    const rankFrom = new Date(now.getTime() - RANK_DAYS * DAY_MS)
    facts = await deps.facts({ from: rankFrom, to: now }, { baseline: true, peakBudgetMib, ci })
    recent = await deps.facts(
      { from: new Date(now.getTime() - RECENT_DAYS * DAY_MS), to: now },
      { baseline: false, comparedFrom: rankFrom, peakBudgetMib, ci },
    )
    lastDay = await deps.facts(
      { from: new Date(now.getTime() - DAY_MS), to: now },
      { baseline: false, comparedFrom: rankFrom, peakBudgetMib },
    )
  } catch (error) {
    pass.notes.push(`costs not read: ${error instanceof Error ? error.message : String(error)}`)
    return ok(pass)
  }
  if (facts.days < MIN_RANK_DAYS) {
    pass.notes.push(
      `ranking waits: counting since ${epoch ? whenWords(epoch) : 'the epoch'}, under ${MIN_RANK_DAYS} day so far`,
    )
    return ok(pass)
  }
  // the one finder gate: a KPI muted, held for the subject, or on probation with an Issue open files nothing
  const gated = await readGate(deps, { loop: 'throughput', now })
  if (!gated.ok) return gated
  const gate = gated.value
  const held = heldSubjects(rows, now)
  const byProject = new Map(projects.map((p) => [p.project, p]))
  // a project with an improvement open is asked for no second one
  pass.held = projects.map((p) => p.project).filter((project) => holdsProject(rows, project))
  const top = new Map<string, Candidate>()
  // a lost cause is its own improvement: it neither waits for the project's open one nor takes its place
  const lost: Candidate[] = []
  let ranked: Candidate[]
  try {
    ;({ ranked } = await withoutFixedRuns(deps, rankCandidates(facts, deps.tenants), rows, now, (from) =>
      deps.facts({ from, to: now }, { baseline: false, peakBudgetMib }),
    ))
  } catch (error) {
    pass.notes.push(`costs since a fix not read: ${error instanceof Error ? error.message : String(error)}`)
    return ok(pass)
  }
  if (!byProject.has(deps.tenants.project) && ranked.some((c) => c.project === deps.tenants.project)) {
    pass.notes.push(`standing memory not filed: ${deps.tenants.project} is not a followed project`)
  }
  for (const candidate of ranked) {
    if (!byProject.has(candidate.project) || held.has(subjectKey(candidate))) continue
    const own = candidate.kpi === 'lost_minutes'
    if (!own && (top.has(candidate.project) || pass.held.includes(candidate.project))) continue
    // a cost the newest days already left behind (fixed, or a burst that ended) is not asked for again
    if (alreadyAtTarget(recent, candidate)) continue
    // kept-home minutes stop the day their cause goes, while the average over days holds them on
    if (candidate.kpi === 'kept_home_minutes' && alreadyAtTarget(lastDay, candidate)) continue
    if (!gate.allows(`${candidate.kpi}:${candidate.subject}`, candidate.project)) continue
    if (own) lost.push(candidate)
    else top.set(candidate.project, candidate)
  }
  const date = now.toISOString().slice(0, 10)
  for (const candidate of rankOrder([...top.values(), ...lost])) {
    const { project } = candidate
    if (pass.filed.length >= MAX_SIGNALS_PER_PASS) break
    const target = byProject.get(project)
    if (!target) continue
    const reopens = reopenedFrom(rows, candidate)
    const id = key('throughput', project, candidate.kpi, candidate.subject, date)
    const filed = await deps.file(
      {
        from: `agent:${project}`,
        kind: 'request',
        title: improvementTitle(candidate).slice(0, 512),
        name: nameFrom(improvementTitle(candidate)),
        text: improvementText(candidate, { date, reopens }),
        repo: target.repo,
        probe: false,
      },
      { loop: 'throughput', class: candidate.kpi, subject: candidate.subject },
    )
    if (!filed.ok) {
      pass.failed.push({ key: id, reason: reasonOf(filed.error).slice(0, 300) })
      continue
    }
    const { outcome, detail } = filed.value
    const stands = outcome === 'filed' || outcome === 'amended' || (outcome === 'dropped' && detail === 'repeat')
    if (!stands) {
      pass.failed.push({ key: id, reason: `${outcome}: ${detail}`.slice(0, 300) })
      continue
    }
    // a repeat of an Issue closed lately has no Issue to carry the row: the ranking meets the subject again after the window
    if (filed.value.issue === null) {
      pass.notes.push(`${id} repeats an Issue closed lately: no row`)
      continue
    }
    const row: FindingRow = {
      id: filed.value.issue,
      project,
      kpi: candidate.kpi,
      subject: candidate.subject,
      before: candidate.value,
      target: candidate.target,
      direction: 'down',
      unit: candidate.unit,
      costMinutes: candidate.costMinutes,
      signalId: filed.value.signal,
      issueId: filed.value.issue,
      filedAt: now,
      shippedAt: null,
      after: null,
      afterAt: null,
      status: 'open',
      reopens: reopens?.issueId ?? null,
    }
    const recorded = await deps.uow.run(async ({ loops }) => {
      await loops.recordThroughputFinding(row)
      return ok(undefined)
    })
    if (!recorded.ok) return recorded
    rows = [...rows, row]
    pass.filed.push({
      project,
      kpi: candidate.kpi,
      subject: candidate.subject,
      issue: filed.value.issue,
      costMinutes: candidate.costMinutes,
    })
  }
  return ok(pass)
}

const errorText = (error: PortError): string => `${error.kind}: ${error.detail}`.slice(0, 300)

/**
 * Runs `use` with every project's checkout open at once (they close when it returns), as a map of project to path. A project whose
 * checkout cannot be made is left out. `use` runs once at most: what it threw is the error returned.
 */
async function withCheckouts<T>(
  checker: Pick<HygieneChecker, 'withCheckout'>,
  projects: readonly ThroughputProject[],
  use: (paths: ReadonlyMap<string, string>) => Promise<T>,
): Promise<Result<T, PortError>> {
  const paths = new Map<string, string>()
  let entered = false
  let outcome: { value: T } | undefined
  let thrown: PortError | undefined
  const open = async (index: number): Promise<void> => {
    const next = projects[index]
    if (!next) {
      entered = true
      outcome = { value: await use(paths) }
      return
    }
    const got = await checker.withCheckout(next.repo, null, async (checkout) => {
      paths.set(next.project, checkout.path)
      await open(index + 1)
    })
    if (got.ok) return
    // this repo has no checkout: go on without it. Once `use` ran, a failure is its own (the innermost, first) or the cleanup's
    if (!entered) await open(index + 1)
    else thrown ??= got.error
  }
  await open(0)
  if (outcome) return ok(outcome.value)
  return err(thrown ?? portError('gone', 'no repo of the packet could be checked out'))
}

/**
 * One call of the Throughput Engineer's review: after each nightly pass, and after a deploy that changed the lead brief, a
 * program or a hook (a rollout, asked once per newest such commit), at most `REVIEW_CALLS_PER_DAY` a day. The packet is built
 * from the ranking, the ledger and the factory's deploys since the last answer; the call is claimed under its subject, so a
 * replayed pass asks nothing twice. Each item of the answer goes through the finder gate and intake like the pass's own
 * improvements, with its figure and direction in the ledger: a revert-ask and a mute-finder file an Issue to the owner of the
 * repo it names, and nothing is reverted or muted. The checkouts and the call run outside any transaction.
 */
export async function throughputReview(
  deps: ThroughputDeps,
  trigger: ReviewTrigger,
): Promise<Result<ThroughputReviewPass, PortError>> {
  const pass: ThroughputReviewPass = { trigger, asked: false, filed: [], held: [], dropped: 0, failed: [], notes: [] }
  const review = deps.review
  if (!review) return ok(pass)
  const now = deps.clock.now()
  const calls = await deps.uow.run(async ({ loops }) => ok(await loops.calls('throughput-review', REVIEW_SCOPE)))
  if (!calls.ok) return calls
  if (reviewsToday(calls.value, now) >= REVIEW_CALLS_PER_DAY) {
    pass.notes.push(`${REVIEW_CALLS_PER_DAY} calls today: none asked`)
    return ok(pass)
  }
  const since = deploysSince(calls.value, now)
  const deployed = await review.deploys(since)
  if (!deployed.ok) pass.notes.push(`deploys not read: ${errorText(deployed.error)}`)
  const deploys = deployed.ok ? deployed.value : []
  const rollout = rolloutOf(deploys)
  if (trigger === 'rollout' && rollout === null) return ok(pass)
  const subject =
    trigger === 'rollout' && rollout !== null
      ? `rollout:${rollout.commit.slice(0, 12)}`
      : `nightly:${now.toISOString().slice(0, 10)}`

  const projects = await deps.projects()
  const byProject = new Map(projects.map((p) => [p.project, p]))
  let content: ReviewContent
  try {
    const stored = await deps.uow.run(async ({ loops }) => ok(await loops.throughputFindings()))
    if (!stored.ok) return stored
    const peakBudgetMib = new Map(
      projects.filter((p) => p.peakMib !== null).map((p) => [p.project, p.peakMib as number]),
    )
    const facts = await deps.facts(
      { from: new Date(now.getTime() - RANK_DAYS * DAY_MS), to: now },
      { baseline: true, peakBudgetMib, ci: ciOf(projects) },
    )
    if (facts.days < MIN_RANK_DAYS) {
      pass.notes.push(
        `not asked: counting since ${deps.epoch ? whenWords(deps.epoch) : 'the epoch'}, under ${MIN_RANK_DAYS} day so far`,
      )
      return ok(pass)
    }
    const { ranked, sinceFix } = await withoutFixedRuns(
      deps,
      rankCandidates(facts, deps.tenants),
      stored.value,
      now,
      (from) => deps.facts({ from, to: now }, { baseline: false, peakBudgetMib }),
    )
    content = reviewContent({
      now,
      facts,
      sinceFix,
      ranked,
      rows: stored.value,
      deploys,
      factory: review.factory,
      followed: new Set(byProject.keys()),
    })
  } catch (error) {
    pass.notes.push(`costs not read: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300))
    return ok(pass)
  }
  const wanted = content.repos.flatMap((repo) => {
    const found = byProject.get(repo)
    return found ? [found] : []
  })
  if (wanted.length === 0) {
    pass.notes.push('nothing to judge: no followed project has a cost, an improvement or a deploy')
    return ok(pass)
  }

  const claimed = await deps.uow.run(async (stores) => {
    const plan = await claimRound(stores, {
      loop: 'throughput-review',
      scope: REVIEW_SCOPE,
      subject,
      now,
      policy: {
        maxRounds: WORKFLOWS.throughputReview.retry.tries,
        retryMs: review.retryMs,
        leaseMs: AGW_CALL_LEASE_MS,
      },
      keyFor: (round) => WORKFLOWS.throughputReview.key(subject, round),
    })
    // kept with the claim: an item names its figure by value, and a retake that joins this send's run has new values
    if (plan.kind === 'claimed') {
      await stores.loops.recordSent(plan.key, { figures: content.figures } satisfies SentFigures)
    }
    return ok(plan)
  })
  if (!claimed.ok) return claimed
  const plan = claimed.value
  if (plan.kind === 'exhausted') pass.notes.push(`${subject}: no answer after ${plan.rounds} rounds`)
  // answered, in flight or backing off: this subject's call is not asked again
  if (plan.kind !== 'claimed') return ok(pass)

  // No call starts after the stop, and at one the pass gives up the wait: the lease lapses and the next boot retakes the call.
  throwIfStopping()
  const asked = await unlessStopped(
    withCheckouts(review.checker, wanted, async (paths) => {
      const packet = packetOf({ content, now, since, checkouts: paths })
      return packet === null ? null : review.agw.run('throughputReview', packet, plan.key, { rejoin: plan.retaken })
    }),
  )
  const answered = asked.ok ? asked.value : asked
  pass.asked = answered !== null && asked.ok
  if (answered === null || !answered.ok) {
    const failure =
      answered === null ? 'nothing to judge in the repos that could be checked out' : errorText(answered.error)
    pass.failed.push({ key: plan.key, reason: failure })
    return deps.uow.run(async ({ loops }) => {
      await loops.finishCall(plan.key, { outcome: 'failed', answer: null, detail: failure, at: deps.clock.now() })
      return ok(pass)
    })
  }

  const answer = answered.value
  pass.dropped = answer.dropped.length
  // Filed before the call is finished: a pass that stops in between is retaken under the same key and files the rest, and
  // intake folds what it filed before into the Issue it opened.
  let figures: SentFigures = content
  if (answered.joined) {
    const sends = await deps.uow.run(async ({ loops }) => ok(await loops.sentWith(plan.key)))
    if (!sends.ok) return sends
    figures = sentFiguresOf(sends.value, answer.items)
  }
  const sent = await fileReviewItems(deps, { figures, answer, trigger, byProject, pass })
  if (!sent.ok) return sent
  return deps.uow.run(async ({ loops }) => {
    await loops.finishCall(plan.key, {
      outcome: 'answered',
      answer,
      detail: answer.reason.slice(0, 500),
      at: deps.clock.now(),
    })
    return ok(pass)
  })
}

async function fileReviewItems(
  deps: ThroughputDeps,
  input: {
    /** the figures of the packet the answer was given on */
    figures: SentFigures
    answer: ReviewAnswer
    trigger: ReviewTrigger
    byProject: ReadonlyMap<string, ThroughputProject>
    pass: ThroughputReviewPass
  },
): Promise<Result<void, PortError>> {
  const { figures, answer, trigger, byProject, pass } = input
  const now = deps.clock.now()
  const stored = await deps.uow.run(async ({ loops }) => ok(await loops.throughputFindings()))
  if (!stored.ok) return stored
  const held = heldSubjects(stored.value, now)
  // the one finder gate: a KPI muted, held for the subject, or on probation with an Issue open files nothing
  const gated = await readGate(deps, { loop: 'throughput', now })
  if (!gated.ok) return gated
  const date = now.toISOString().slice(0, 10)
  const seen = new Set<string>()
  for (const item of answer.items) {
    if (pass.filed.length >= MAX_SIGNALS_PER_PASS) {
      pass.notes.push(`${item.title.slice(0, 120)}: left for a later call, over the pass's signal budget`)
      continue
    }
    const figure = subjectOf(figures, item)
    const target = byProject.get(item.repo)
    if (!figure || !target) {
      pass.notes.push(`${item.title.slice(0, 120)}: not filed, its figure or repo is not in the packet`)
      continue
    }
    const findingKey = `${figure.kpi}:${figure.subject}`
    const once = `${item.kind}|${target.project}|${findingKey}`
    if (seen.has(once)) continue
    seen.add(once)
    // an improvement waits for the one open or just moved on its subject; a question about a change or a finder does not
    const improves = item.kind === 'file' || item.kind === 'next-lever'
    const subjectHeld =
      improves && held.has(subjectKey({ project: target.project, kpi: figure.kpi, subject: figure.subject }))
    if (subjectHeld || !gated.value.allows(findingKey, target.project)) {
      pass.held.push(findingKey)
      continue
    }
    const id = key('throughput-review', target.project, item.kind, findingKey, date)
    const filed = await deps.file(
      {
        from: `agent:${target.project}`,
        kind: 'request',
        title: itemTitle(item),
        name: nameFrom(itemTitle(item)),
        text: scrub(itemText(item, { trigger, date })),
        repo: target.repo,
        probe: false,
      },
      { loop: 'throughput', class: figure.kpi, subject: itemSubject(item, figure.subject) },
    )
    if (!filed.ok) {
      pass.failed.push({ key: id, reason: reasonOf(filed.error).slice(0, 300) })
      continue
    }
    const { outcome, detail, issue, signal } = filed.value
    if (!(outcome === 'filed' || outcome === 'amended' || (outcome === 'dropped' && detail === 'repeat'))) {
      pass.failed.push({ key: id, reason: `${outcome}: ${detail}`.slice(0, 300) })
      continue
    }
    pass.filed.push({ project: target.project, kind: item.kind, kpi: figure.kpi, subject: figure.subject, issue })
    // a repeat of an Issue closed lately has no Issue to carry the row
    if (issue === null) {
      pass.notes.push(`${id} repeats an Issue closed lately: no row`)
      continue
    }
    const row: FindingRow = {
      id: issue,
      project: target.project,
      kpi: figure.kpi,
      subject: figure.subject,
      before: item.figure.before,
      target: item.figure.target,
      direction: item.figure.direction,
      unit: figure.unit,
      costMinutes: figure.costMinutes,
      signalId: signal,
      issueId: issue,
      filedAt: now,
      shippedAt: null,
      after: null,
      afterAt: null,
      status: 'open',
      reopens: null,
    }
    const recorded = await deps.uow.run(async ({ loops }) => {
      await loops.recordThroughputFinding(row)
      return ok(undefined)
    })
    if (!recorded.ok) return recorded
  }
  return ok(undefined)
}

/**
 * The nightly pass, then the review of what it saw. A review that fails is a note on the pass, never the pass's failure: the
 * ledger and the ranking stand without it.
 */
export async function throughputRun(deps: ThroughputDeps): Promise<Result<ThroughputPass, PortError>> {
  const pass = await throughputPass(deps)
  if (!pass.ok || !deps.review) return pass
  const reviewed = await throughputReview(deps, 'nightly')
  if (reviewed.ok) return ok({ ...pass.value, review: reviewed.value })
  return ok({ ...pass.value, review: null, notes: [...pass.value.notes, `review: ${errorText(reviewed.error)}`] })
}

/** The shipped fixes of a step peak the throughput ledger does not hold: the Issues of the peak budget's breaches. */
async function peakBudgetFixes(deps: ThroughputDeps): Promise<ShippedFix[]> {
  const stored = await deps.uow.run(async ({ loops }) => ok(await loops.peakBreachIssues()))
  if (!stored.ok) throw new Error(`peak budget breaches not read: ${stored.error.kind}`)
  const fates = await deps.fates(stored.value.map((breach) => breach.issueId))
  return stored.value.flatMap(({ project, issueId }) => {
    const at = fates.get(issueId)?.shippedAt
    return at ? [{ project, issueId, at, kpi: 'step_peak_mib' as const }] : []
  })
}

/**
 * The ranking with every figure a shipped fix of its project and KPI reaches into read again from the runs since that ship
 * (`countedSince`): the runs before it are covered by the fix. `sinceFix` is that window per fixed figure (`figureKey`).
 */
async function withoutFixedRuns(
  deps: ThroughputDeps,
  ranked: readonly Candidate[],
  rows: readonly FindingRow[],
  now: Date,
  factsSince: (from: Date) => Promise<WindowFacts>,
): Promise<{ ranked: Candidate[]; sinceFix: Map<string, WindowFacts> }> {
  const windowStart = new Date(now.getTime() - RANK_DAYS * DAY_MS)
  const fixes = lastFixes(rows, await peakBudgetFixes(deps), windowStart)
  const read = new Map<number, WindowFacts>()
  const sinceFix = new Map<string, WindowFacts>()
  for (const [figure, fix] of fixes) {
    const since = read.get(fix.at.getTime()) ?? (await factsSince(fix.at))
    read.set(fix.at.getTime(), since)
    sinceFix.set(figure, since)
  }
  const kept = ranked.flatMap((candidate) => {
    const since = sinceFix.get(figureKey(candidate))
    if (!since) return [candidate]
    const again = countedSince(since, candidate, fixes.get(figureKey(candidate)) as FixShip)
    return again ? [again] : []
  })
  return { ranked: rankOrder(kept), sinceFix }
}

const reviewSummary = (review: ThroughputReviewPass): string =>
  [
    `review (${review.trigger}): ${review.asked ? 'asked' : 'not asked'}`,
    review.filed.length > 0
      ? `filed ${review.filed.length} (${review.filed.map((f) => `${f.project} ${f.kind} ${f.kpi}`).join(', ')})`
      : null,
    review.dropped > 0 ? `${review.dropped} dropped by the guard` : null,
    review.held.length > 0 ? `${review.held.length} held` : null,
    review.failed.length > 0 ? `${review.failed.length} failed` : null,
    ...review.notes,
  ]
    .filter(Boolean)
    .join(', ')

export const throughputSummary = (pass: ThroughputPass): string =>
  [
    `ledger moved ${pass.ledger.length}${pass.ledger.length > 0 ? ` (${pass.ledger.map((l) => `${l.project} ${l.kpi} ${l.status}`).join(', ')})` : ''}`,
    `filed ${pass.filed.length}${pass.filed.length > 0 ? ` (${pass.filed.map((f) => `${f.project} ${f.kpi}`).join(', ')})` : ''}`,
    pass.held.length > 0 ? `${pass.held.length} project(s) with an improvement already open` : null,
    pass.failed.length > 0 ? `${pass.failed.length} failed` : null,
    ...pass.notes,
    ...(pass.review ? [reviewSummary(pass.review)] : []),
  ]
    .filter(Boolean)
    .join('; ')

export const filingProblem = (failed: { key: string; reason: string }): Problem => ({
  level: 'error',
  code: 'throughput_filing',
  line: `${failed.key}: ${failed.reason}`,
})

/** The throughput loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const THROUGHPUT_LOOP = declareLoop({
  name: 'throughput',
  fixedMs: 24 * 3_600_000,
})

/**
 * Once a day: the costs of the last 7 days ranked without a model, one improvement signal per project with its measured before,
 * and the ledger reading the after 3 days past a ship (moved, or the finding comes back). Then the Throughput Engineer's review
 * of the same figures (`throughputReview`), which the server also asks once after a rollout at its start.
 */
export const throughputLoop = (wiring: LoopWiring, deps: ThroughputDeps): LoopSpec =>
  passLoop(wiring, {
    loop: THROUGHPUT_LOOP,
    pass: () => throughputRun(deps),
    problems: (pass) => [...pass.notes, ...[...pass.failed, ...(pass.review?.failed ?? [])].map(filingProblem)],
    summary: throughputSummary,
  })
