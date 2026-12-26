import {
  awayLookDue,
  defaultDue,
  type DecisionForm,
  type DecisionId,
  type Answerer,
  NOT_HIS_CHOICE,
} from '../domains/checkpoints/decision.ts'
import { answerLink, decisionPage, deepLink } from '../domains/checkpoints/page.ts'
import { type DecisionRecord, type DecisionStatus, statusOf } from '../domains/checkpoints/ports.ts'
import { type MacbookVerbPort } from '../domains/errands/ports.ts'
import type { AgwPort } from '../kernel/agw.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import {
  type CheckpointDeps,
  type CheckpointError,
  type CheckpointStores,
  answerIn,
  formDigest,
  issueOf,
  waitingOn,
} from './checkpoints.ts'
import { kindAttrs, reportLine } from '../kernel/telemetry.ts'
import { activeAway, AWAY_SOURCE_PREFIX } from './checkpoints-away.ts'
import type { ChangeDeps } from './checkpoints-change.ts'

export interface CheckpointLoopDeps extends ChangeDeps {
  /** the Errand screen and the other loops' workflows go through this one port */
  agw: AgwPort
  /** the MacBook's fixed verbs, which run a report or a pull for an Errand with no dialog; absent: every such Errand reaches the owner as before */
  macbook?: MacbookVerbPort
  /** the product of a project, for a document no plan takes; absent: the plan rules run at the filing only */
  productOf?: () => Promise<(repo: string) => string>
  /** a checkpoint at the owner this long is looked at once more (`FACTORY_CHECKPOINT_RECHECK_MS`); 0 is off */
  recheckAfterMs: number
}

/** The Decisions one pass looks at. */
export const PASS_LIMIT = 20

export interface DecisionOutcome {
  decision: DecisionId
  status: DecisionStatus
  settledBy: Answerer | null
}

const outcomeOf = (decision: DecisionRecord): DecisionOutcome => ({
  decision: decision.id,
  status: statusOf(decision),
  settledBy: decision.settledBy,
})

type Step<T> = Promise<Result<T, CheckpointError | PortError>>

/** A race lost is not a failure: another pass or the owner answered first. */
const lostRace = (error: CheckpointError | PortError): boolean => error.kind === 'already_answered'

/**
 * Answers one Decision as far as it can go now: the default when its wait has run out and its option is reversible, else
 * the owner. Each step records who answered it, and every effect has a deterministic key, so a replayed pass answers
 * nothing twice. No model is asked. A Decision with a default that is not due yet is listed for the owner and pages no
 * one; one without a default reaches him now, and only then is he paged.
 */
export async function tryAnswer(deps: CheckpointLoopDeps, id: DecisionId): Step<DecisionOutcome> {
  const first = await deps.uow.run(async ({ work, checkpoints }) => {
    const decision = await checkpoints.decision(id)
    if (!decision) return err({ kind: 'not_found', what: 'Decision', id } as const)
    if (statusOf(decision) !== 'open') return ok({ decision, waiting: false })
    const issue = await issueOf(work, decision.issueId)
    // The Issue stopped waiting for it (closed, cancelled): nothing to answer.
    if (!issue || !waitingOn(issue, 'decision', decision.id)) {
      const at = deps.clock.now()
      await checkpoints.withdrawDecision(decision.id, 'the Issue no longer waits for it', at)
      await checkpoints.cancelPages(decision.id, at)
      return ok({ decision: (await checkpoints.decision(decision.id)) ?? decision, waiting: false })
    }
    return ok({ decision, waiting: true })
  })
  if (!first.ok) return first
  if (!first.value.waiting) return ok(outcomeOf(first.value.decision))

  const defaulted = await defaultStep(deps, first.value.decision)
  if (!defaulted.ok) return lostRace(defaulted.error) ? current(deps, id) : defaulted
  // The Decision changed under the step: leave it as it is, the next pass takes it up.
  if (defaulted.value === BUSY) return current(deps, id)
  if (defaulted.value) return ok(outcomeOf(defaulted.value))
  const taken = await awayStep(deps, first.value.decision)
  if (!taken.ok) return lostRace(taken.error) ? current(deps, id) : taken
  if (taken.value === BUSY) return current(deps, id)
  if (taken.value) return ok(outcomeOf(taken.value))
  const owner = await ownerStep(deps, first.value.decision)
  if (!owner.ok) return owner
  return current(deps, id)
}

async function current(deps: CheckpointDeps, id: DecisionId): Step<DecisionOutcome> {
  return deps.uow.run(async ({ checkpoints }) => {
    const decision = await checkpoints.decision(id)
    return decision ? ok(outcomeOf(decision)) : err({ kind: 'not_found', what: 'Decision', id } as const)
  })
}

/** What the default came to: it answered the Decision, there is none due (null), or the Decision changed under it (`busy`). */
const BUSY = 'busy' as const
type Stepped = DecisionRecord | typeof BUSY | null
type StepResult = Step<Stepped>

/**
 * The Decision under its lock, when it is still open and still the form it was read with. An amend since then clears the
 * steps and changes the form: a late step must answer nothing.
 */
async function unchanged(
  checkpoints: CheckpointStores['checkpoints'],
  id: DecisionId,
  form: DecisionForm,
): Promise<DecisionRecord | null> {
  const fresh = await checkpoints.lockDecision(id)
  if (!fresh || statusOf(fresh) !== 'open') return null
  return formDigest(fresh.form) === formDigest(form) ? fresh : null
}

const answered = (outcome: Awaited<ReturnType<typeof answerIn>>): Result<DecisionRecord, CheckpointError> =>
  outcome.ok ? ok(outcome.value.decision) : outcome

/** The default: a reversible option the lead named, taken once its wait has run out with no answer. */
async function defaultStep(deps: CheckpointLoopDeps, decision: DecisionRecord): StepResult {
  return deps.uow.run<Stepped, CheckpointError>(async (stores) => {
    const at = deps.clock.now()
    const label = defaultDue(decision.form, decision.askedAt, at)
    if (label === null) return ok(null)
    if (!(await unchanged(stores.checkpoints, decision.id, decision.form))) return ok(BUSY)
    const option = decision.form.options.find((candidate) => candidate.label === label)
    if (!option?.reversible) return ok(null)
    await stores.checkpoints.recordStep(decision.id, 'default', { outcome: 'answered', detail: label, at })
    const minutes = decision.form.noAnswer.waitMinutes
    const outcome = await answerIn(stores, deps, {
      decision,
      text: label,
      by: 'default',
      source: `no answer within ${minutes} minutes: the default`,
      note: `No one answered within ${minutes} minutes, so the default was taken: ${label} (a reversible option). ${NOT_HIS_CHOICE} The owner can change it. A default is no ruling on a question that comes back: where the work files its own next round, ask again with no default.`,
    })
    return outcome.ok && outcome.value.status === 'answered' ? answered(outcome) : outcome.ok ? ok(null) : outcome
  })
}

/**
 * While the owner is away: a look Decision with no default of its own that nobody answered for 24 hours takes its
 * recommendation (`awayLookDue`). The note names the command that overrules it. Every other Decision is left as it is and
 * parks for him; `awayParked` lists it.
 */
async function awayStep(deps: CheckpointLoopDeps, decision: DecisionRecord): StepResult {
  if (awayLookDue(decision.form, decision.askedAt, deps.clock.now()) === null) return ok(null)
  if ((await activeAway(deps)) === null) return ok(null)
  return deps.uow.run<Stepped, CheckpointError>(async (stores) => {
    const at = deps.clock.now()
    const label = awayLookDue(decision.form, decision.askedAt, at)
    if (label === null) return ok(null)
    if (!(await unchanged(stores.checkpoints, decision.id, decision.form))) return ok(BUSY)
    await stores.checkpoints.recordStep(decision.id, 'default', { outcome: 'answered', detail: label, at })
    const outcome = await answerIn(stores, deps, {
      decision,
      text: label,
      by: 'default',
      source: `${AWAY_SOURCE_PREFIX} no answer within 24 hours, the recommendation taken`,
      note: `No one answered within 24 hours while the owner is away, so the recommendation was taken: ${label} (a reversible option). ${NOT_HIS_CHOICE} He can change it when he is back: factory decision change ${decision.id} "<option>". A default is no ruling on a question that comes back: where the work files its own next round, ask again with no default.`,
    })
    return outcome.ok && outcome.value.status === 'answered' ? answered(outcome) : outcome.ok ? ok(null) : outcome
  })
}

/**
 * The owner: reached when nothing before him answered it and no default is still running down its wait. Recorded once
 * (the step), and he is paged once (the page's key), in the same transaction.
 */
async function ownerStep(deps: CheckpointLoopDeps, decision: DecisionRecord): Step<null> {
  if (decision.form.noAnswer.default !== null) return ok(null)
  return deps.uow.run(async ({ work, checkpoints }: CheckpointStores) => {
    const at = deps.clock.now()
    // The owner may have answered it since it was read, or the Issue stopped waiting. Read it again under its lock, so no
    // page is planned for a Decision that is answered.
    const fresh = await checkpoints.lockDecision(decision.id)
    if (!fresh || statusOf(fresh) !== 'open') return ok(null)
    // Amended since it was read: its steps are cleared. The next pass answers it afresh.
    if (formDigest(fresh.form) !== formDigest(decision.form)) return ok(null)
    const issue = await issueOf(work, fresh.issueId)
    if (!issue || !waitingOn(issue, 'decision', fresh.id)) {
      await checkpoints.withdrawDecision(fresh.id, 'the Issue no longer waits for it', at)
      await checkpoints.cancelPages(fresh.id, at)
      return ok(null)
    }
    const first = await checkpoints.recordStep(decision.id, 'owner', { outcome: 'open', detail: null, at })
    if (!first) return ok(null)
    await checkpoints.planPage(
      decisionPage({
        issue: { id: decision.issueId, repo: decision.repo },
        link: deepLink(deps.consoleUrl, decision.id),
        decision: decision.id,
        question: fresh.form.question,
        options: fresh.form.options,
        default: fresh.form.noAnswer.default,
        answerUrl: answerLink(deps.consoleUrl, decision.id),
        form: formDigest(fresh.form),
      }),
      at,
    )
    return ok(null)
  })
}

/** One pass over the open Decisions, oldest first. The loops' tick (package 7) calls it; so does `POST /v1/checkpoints/pass`. */
export async function tryAnswerOpen(deps: CheckpointLoopDeps, limit = PASS_LIMIT): Step<DecisionOutcome[]> {
  const open = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.openDecisions(limit)))
  if (!open.ok) return open
  const outcomes: DecisionOutcome[] = []
  for (const decision of open.value) {
    const result = await tryAnswer(deps, decision.id)
    if (result.ok) outcomes.push(result.value)
    else
      reportLine(
        'error',
        `checkpoints: ${decision.id} could not be answered: ${JSON.stringify(result.error)}`,
        'checkpoints.answer_failed',
        { ref: decision.id, ...kindAttrs(result.error) },
      )
  }
  return ok(outcomes)
}
