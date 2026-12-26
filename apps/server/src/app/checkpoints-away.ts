import { holdingOf } from '../domains/checkpoints/ports.ts'
import { type Away, awayStateAt } from '../domains/capacity/away.ts'
import { restingIds } from './matters-later.ts'
import { normalizeCommand } from '../domains/errands/match.ts'
import { needOf } from '../domains/errands/need.ts'
import type { StoredDecisionClass } from '@software-factory/contract'
import { issueNumber } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { CheckpointDeps, CheckpointError } from './checkpoints.ts'
import { approveErrand, type ErrandApproved } from './checkpoints-approve.ts'

/** What the owner's away record is, whatever its state; null when none was set or this process reads none. */
export const awayRecord = async (deps: Pick<CheckpointDeps, 'awayRead'>): Promise<Away | null> =>
  deps.awayRead ? deps.awayRead() : null

/** The record while it is active now: between its `from` and its `until` and not ended. Null at every other time. */
export async function activeAway(deps: Pick<CheckpointDeps, 'awayRead' | 'clock'>): Promise<Away | null> {
  const record = await awayRecord(deps)
  return record !== null && awayStateAt(record, deps.clock.now()) === 'active' ? record : null
}

/** When the window ended: its `until`, or the end mark when that came first. */
export const awayEndedAt = (away: Away): Date =>
  away.endedAt !== null && away.endedAt.getTime() < away.until.getTime() ? away.endedAt : away.until

/**
 * The Errands the owner signed for while he is away: open, reached him, need his yes alone, never approved, and whose
 * command is exactly (after `normalizeCommand`) one he signed in `factory away set --sign`. Each runs as the Approve button
 * runs it, marked as run by away, and never again: an Errand that was approved once is left to its own end. The caller never
 * waits on `done` (a release takes minutes); a test awaits it.
 */
export async function runSignedErrands(
  deps: CheckpointDeps,
): Promise<Result<ErrandApproved[], CheckpointError | PortError>> {
  const away = await activeAway(deps)
  if (away === null || away.signed.length === 0) return ok([])
  const signed = new Set(away.signed.map(normalizeCommand))
  const open = await deps.uow.run(async ({ errands }) => ok(await errands.openErrands(500)))
  if (!open.ok) return open
  const started: ErrandApproved[] = []
  for (const errand of open.value) {
    if (
      errand.doneAt !== null ||
      errand.reachedOwnerAt === null ||
      errand.approvedAt !== null ||
      errand.runStatus !== null ||
      errand.command === null ||
      // a newline is a second command: never matched to a signed one, whose whitespace `normalizeCommand` collapses
      /[\r\n]/.test(errand.command) ||
      (errand.need ?? needOf(errand)) !== 'approval' ||
      !signed.has(normalizeCommand(errand.command))
    )
      continue
    const approved = await approveErrand(deps, { errandId: errand.id, relayedBy: 'away' })
    // a refusal is a race lost (it closed, or another pass or the owner began it under the call): nothing to run
    if (approved.ok) started.push(approved.value)
  }
  return ok(started)
}

const minutesSince = (at: Date, now: Date): number => Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000))

/** What waits for him while he is away, each with its age in minutes at `at`, and the defaults the factory took for him. */
export interface AwayParked {
  at: Date
  /** open Decisions: the ones that park (every class but look) and the look ones not yet due */
  decisions: {
    decision: string
    issue: number
    repo: string
    class: StoredDecisionClass | null
    question: string
    askedAt: Date
    ageMinutes: number
  }[]
  /** Concepts and Specs handed over and not yet looked at or ruled on */
  gates: {
    artifact: string
    issue: number
    kind: 'concept' | 'spec'
    title: string
    revision: number
    since: Date
    ageMinutes: number
  }[]
  /** open Errands; `signed` is one whose command he signed (it runs, or ran, by itself) */
  errands: {
    errand: string
    issue: number | null
    summary: string
    need: string | null
    signed: boolean
    raisedAt: Date
    ageMinutes: number
  }[]
  /** the look Decisions the factory answered by their recommendation since the away began, for him to overrule */
  defaultsTaken: {
    decision: string
    issue: number
    repo: string
    question: string
    answer: string
    answeredAt: Date
    ageMinutes: number
  }[]
}

const LIST_LIMIT = 200

/**
 * The query the letter reads: the Decisions, Concepts and Specs and Errands that wait for the owner, oldest first with their
 * age, and the defaults taken for him since the away record's `from`. Reads the record whatever its state, so a letter cut
 * after he returns still lists what was taken. With no record there are no defaults. A matter he put off does not wait for
 * him, so it is not listed.
 */
export async function awayParked(deps: CheckpointDeps): Promise<Result<AwayParked, PortError | CheckpointError>> {
  const at = deps.clock.now()
  const away = await awayRecord(deps)
  const signed = new Set((away?.signed ?? []).map(normalizeCommand))
  return deps.uow.run(async ({ checkpoints, errands, later }) => {
    const resting = await restingIds({ errands, later }, at)
    const open = (await checkpoints.openDecisions(LIST_LIMIT)).filter((d) => !resting.has(d.id))
    const reviews = (await checkpoints.staleReviews({ before: at, limit: LIST_LIMIT })).filter(
      (r) => !resting.has(r.artifact),
    )
    const openErrands = (await errands.openErrands(LIST_LIMIT)).filter((e) => !resting.has(e.id))
    const taken =
      away === null
        ? []
        : await checkpoints.decisions({
            status: 'answered',
            defaultsSince: { at: away.from, sourcePrefix: AWAY_SOURCE_PREFIX },
            limit: LIST_LIMIT,
          })
    return ok({
      at,
      decisions: open.map((d) => ({
        decision: d.id,
        issue: issueNumber(d.issueId),
        repo: d.repo,
        class: d.form.class,
        question: d.form.question,
        askedAt: d.askedAt,
        ageMinutes: minutesSince(d.askedAt, at),
      })),
      gates: reviews.map((r) => ({
        artifact: r.artifact,
        issue: issueNumber(r.issueId),
        kind: r.kind,
        title: r.title,
        revision: r.revision,
        since: r.at,
        ageMinutes: minutesSince(r.at, at),
      })),
      errands: openErrands
        .filter((e) => e.doneAt === null && e.turnedAwayAt === null)
        .map((e) => ({
          errand: e.id,
          issue: e.issueId === null ? null : issueNumber(e.issueId),
          summary: e.summary,
          need: e.need,
          signed: e.command !== null && signed.has(normalizeCommand(e.command)),
          raisedAt: e.raisedAt,
          ageMinutes: minutesSince(e.raisedAt, at),
        })),
      defaultsTaken: taken
        .filter((d) => d.answeredAt !== null)
        .map((d) => ({
          decision: d.id,
          issue: issueNumber(d.issueId),
          repo: d.repo,
          question: d.form.question,
          answer: holdingOf(d) ?? '',
          answeredAt: d.answeredAt as Date,
          ageMinutes: minutesSince(d.answeredAt as Date, at),
        })),
    })
  })
}

/** What an away answer's source starts with, so the query finds the defaults the away took. */
export const AWAY_SOURCE_PREFIX = 'away:'
