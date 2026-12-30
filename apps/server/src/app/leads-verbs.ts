import {
  type BlockBody,
  type CloseBody,
  DATED_DEFER_CUT_NOTICE,
  DATED_WORK_NOTICE,
  DEFER_DATED_MAX_DAYS,
  DEFER_MAX_HOURS,
  type DeferBody,
  type ToMiniBody,
} from '@software-factory/contract'
import { type AnyIssueEvent, causeOf, type IssueEvent } from '../domains/work/events.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { LeadStore } from '../domains/leads/ports.ts'
import type { QualityStore } from '../domains/quality/store.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { IssueWriteError, Recorded, WriteDeps } from './issues.ts'
import { recordIn } from './issues.ts'
import type { MeasureReads } from './measured.ts'
import { handBack } from './landing-handover.ts'
import { moveUpIfDue } from './move-up.ts'
import { type DeferStores, recordDeferral } from './planning-chain.ts'
import { type AlertFiled, annotationsOwed, marksOwed, recordNotices } from './quality-ship.ts'
import type { UnitOfWork } from './unit-of-work.ts'

type CloseDeps = WriteDeps & { uow: UnitOfWork<{ work: WorkStore; quality: QualityStore }> }
type ClosingDeps = WriteDeps & {
  uow: UnitOfWork<{ work: WorkStore; quality: QualityStore; planning: MeasureReads; intake: AlertFiled }>
}
type Written = Result<Recorded, IssueWriteError | PortError>

/**
 * The lead's own verbs: each is an event the Issue's machine decides, with the lead as its actor and the attempt it
 * speaks for. The call id (or one made now) is in the key, so a repeated call is one event; a verb of an earlier
 * attempt is refused by the machine. Ship and the evidence belong to quality, Decisions and Errands to checkpoints.
 */

/**
 * The lead ends its work without a watch: done (nothing to deploy) or dropped. A close as done is held to what a ship
 * is: while the owner's annotations on the Issue's Spec or Concept, or his marks on the Issue, have no disposition it is
 * refused, each one named; dropped stays open. A call already recorded is replayed, never refused afterwards.
 */
export function closeIssue(
  deps: ClosingDeps,
  issueId: IssueId,
  body: CloseBody,
): Promise<Result<Recorded & { notice?: string }, IssueWriteError | PortError>> {
  const event: AnyIssueEvent = {
    kind: 'closed',
    payload: {
      attempt: body.attempt,
      outcome: body.outcome,
      reason: body.reason,
      ...(body.measured?.length ? { measured: body.measured } : {}),
      ...causeOf(body),
    },
    actor: 'lead',
  }
  const eventKey = key(issueId, body.attempt, 'close', body.call ?? deps.ids.next('call'))
  return deps.uow.run(async ({ work, quality, planning, intake }) => {
    if (body.outcome === 'done' && !(await work.eventByKey(eventKey))) {
      const owed = await quality.undisposedAnnotations(issueId)
      if (owed.length > 0) return err({ kind: 'filing_refused', detail: annotationsOwed(owed, 'close') })
      const marks = await quality.undisposedMarks(issueId)
      if (marks.length > 0) return err({ kind: 'filing_refused', detail: marksOwed(marks, 'close') })
    }
    const recorded = await recordIn(work, deps, { issueId, key: eventKey, event })
    // A repeat of a refused close answers `replayed`: the stored event says whether the Issue closed.
    if (!recorded.ok || recorded.value.event.result !== 'applied') return recorded
    // The stored event answers, so a repeat of the call says what stands.
    const said = await recordNotices(
      { work, planning, intake },
      { issueId, payload: recorded.value.event.payload, measures: body.outcome === 'done' },
    )
    return ok({ ...recorded.value, ...said })
  })
}

/**
 * The lead waits until a time, on a review, or until other Issues close and the gates it names pass (`recordDeferral`). A time more than `DEFER_MAX_HOURS` ahead is taken as that many
 * hours (longer waits are dated work, a plan row's), and the answer says so; nothing is refused. `dated` (with a `reason` that names the event) lifts the cap to `DEFER_DATED_MAX_DAYS`: an Issue that is filed and waits on a dated event keeps its place in its chain, and a plan row stays open.
 */
export async function deferIssue(
  deps: WriteDeps & { uow: UnitOfWork<DeferStores> },
  issueId: IssueId,
  body: DeferBody,
): Promise<Result<Recorded & { notice?: string }, IssueWriteError | PortError>> {
  const latest = deps.clock.now().getTime() + (body.dated ? DEFER_DATED_MAX_DAYS * 24 : DEFER_MAX_HOURS) * 3_600_000
  const cut = body.until !== undefined && Date.parse(body.until) > latest
  const why = body.reason === undefined ? {} : { reason: body.reason }
  const event: IssueEvent<'deferred'> = {
    kind: 'deferred',
    payload: body.until
      ? {
          attempt: body.attempt,
          ...(cut ? { until: new Date(latest).toISOString(), asked: body.until } : { until: body.until }),
          ...(body.dated ? { dated: true as const } : {}),
          ...why,
        }
      : body.review
        ? { attempt: body.attempt, review: body.review, ...why }
        : {
            attempt: body.attempt,
            after: (body.after ?? []) as IssueId[],
            ...(body.gate ? { gates: body.gate } : {}),
            ...why,
          },
    actor: 'lead',
  }
  const eventKey = key(issueId, body.attempt, 'defer', body.call ?? deps.ids.next('call'))
  const written = await deps.uow.run((stores) => recordDeferral(stores, deps, { issueId, key: eventKey, event }))
  if (!cut || !written.ok || written.value.result === 'refused') return written
  return ok({ ...written.value, notice: body.dated ? DATED_DEFER_CUT_NOTICE : DATED_WORK_NOTICE })
}

/**
 * The lead cannot go on and nobody can answer: a stall the steward re-checks. A light lead's second stall, or one that
 * says it is out of its depth, moves it up in the same transaction (`move-up.ts`): the answer is still the block's.
 */
export function blockIssue(deps: CloseDeps, issueId: IssueId, body: BlockBody): Promise<Written> {
  // A light session that cannot land gives the Issue back; the machine refuses it from any other lead.
  if (body.handBack) {
    return deps.uow.run(({ work }) => handBack(work, deps, { issueId, attempt: body.attempt, handover: body.reason }))
  }
  const event: AnyIssueEvent = {
    kind: 'stalled',
    payload: {
      attempt: body.attempt,
      cause: 'blocked',
      detail: body.reason,
      ...(body.outOfDepth ? { depth: true as const } : {}),
    },
    actor: 'lead',
  }
  const eventKey = key(issueId, body.attempt, 'block', body.call ?? deps.ids.next('call'))
  return deps.uow.run(async ({ work, quality }) => {
    const recorded = await recordIn(work, deps, { issueId, key: eventKey, event })
    if (!recorded.ok || recorded.value.result !== 'applied') return recorded
    const moved = await moveUpIfDue({ work, quality }, deps, { issueId })
    return moved.ok ? recorded : moved
  })
}

type ToMiniDeps = WriteDeps & { uow: UnitOfWork<{ work: WorkStore; leads: Pick<LeadStore, 'attempt'> }> }

/**
 * A lead on a lead host needs what only the mini has (docker, a browser, a private repo): its attempt ends, the Issue is
 * pinned to the mini and the next lead goes on from its saved work. A lead on the mini has nowhere to move.
 */
export function toMiniIssue(deps: ToMiniDeps, issueId: IssueId, body: ToMiniBody): Promise<Written> {
  const eventKey = key(issueId, body.attempt, 'to-mini', body.call ?? deps.ids.next('call'))
  return deps.uow.run(async ({ work, leads }) => {
    const row = await leads.attempt(issueId, body.attempt)
    if (row?.host === null && !(await work.eventByKey(eventKey))) {
      return err({ kind: 'filing_refused', detail: 'its lead already runs on the mini: nothing to move' })
    }
    return recordIn(work, deps, {
      issueId,
      key: eventKey,
      event: {
        kind: 'moved_host',
        payload: { attempt: body.attempt, why: 'to_mini', detail: body.reason },
        actor: 'lead',
      },
    })
  })
}
