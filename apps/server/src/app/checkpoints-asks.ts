import {
  decisionQuestion,
  gateQuestion,
  outcomeLine,
  readAnswer,
  reviewQuestion,
  type PictureLink,
  type Question,
  withPictures,
} from '../domains/checkpoints/ask.ts'
import type { Verdict } from '../domains/checkpoints/artifact.ts'
import { deepLink, isQuiet, type Page } from '../domains/checkpoints/page.ts'
import { type AskRecord, type IrisAsk, type QuestionPort, statusOf } from '../domains/checkpoints/ports.ts'
import { gateNumber, gateRef } from '../domains/planning/gates.ts'
import type { PlanningGate } from '../domains/planning/plan-tables.ts'
import { type IssueId, idOf, issueNumber } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import {
  type CheckpointDeps,
  type CheckpointError,
  answerDecision,
  formDigest,
  giveVerdict,
  issueOf,
  waitingOn,
} from './checkpoints.ts'
import { activeAway } from './checkpoints-away.ts'
import { recordIn } from './issues.ts'
import { restingIds } from './matters-later.ts'
import { answerGate, gateDigest } from './planning-gates.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** What the phone's side needs besides the checkpoints' own stores: Iris, and the planning stores an owner gate lives in. */
export interface AskDeps {
  iris: QuestionPort
  planning: PlanningDeps
}

export type AskingDeps = CheckpointDeps & { asks: AskDeps }

/** How long Iris may stay silent before a page goes by ntfy as it always did. */
/** The most Decisions one pass looks at again for an amended form. */
const OPEN_LIMIT = 200
const IRIS_PATIENCE_MS = 120_000
/** How long one pass holds the line open for an answer: the long poll. */
const LONG_POLL_SECONDS = 20

export type PageAsked = { outcome: 'placed' } | { outcome: 'ntfy' } | { outcome: 'hold'; error: PortError }

const failed = (error: CheckpointError | PortError): PortError =>
  portError('refused', 'kind' in error && 'detail' in error ? `${error.kind}: ${error.detail}` : JSON.stringify(error))

/** The question a claimed page stands for, read as it is now; null when the checkpoint is no longer open (the page goes as before). */
async function questionOfPage(
  deps: AskingDeps,
  page: Page,
): Promise<Result<Question | null, CheckpointError | PortError>> {
  const now = deps.clock.now()
  return deps.uow.run(async ({ work, checkpoints }) => {
    if (page.kind === 'decision') {
      const id = idOf('decision', page.checkpoint)
      const decision = id ? await checkpoints.decision(id) : null
      if (!decision || statusOf(decision) !== 'open') return ok(null)
      return ok(
        decisionQuestion({
          issue: { id: decision.issueId, repo: decision.repo },
          decision: decision.id,
          form: decision.form,
          digest: formDigest(decision.form),
          askedAt: decision.askedAt,
          now,
          link: page.link,
        }),
      )
    }
    const id = idOf('artifact', page.checkpoint)
    const artifact = id ? await checkpoints.artifact(id) : null
    if (!artifact || (artifact.kind !== 'concept' && artifact.kind !== 'spec') || !artifact.issueId) return ok(null)
    const latest = (await checkpoints.revisions(artifact.id)).at(-1)?.n
    if (latest === undefined) return ok(null)
    if ((await checkpoints.verdicts(artifact.id)).some((verdict) => verdict.revision === latest)) return ok(null)
    const issue = await issueOf(work, artifact.issueId)
    if (!issue) return ok(null)
    return ok(
      reviewQuestion({
        issue: { id: issue.id, repo: issue.repo },
        artifact: artifact.id,
        revision: latest,
        kind: artifact.kind,
        title: artifact.title,
        link: page.link,
      }),
    )
  })
}

/**
 * Each picture of a Decision uploaded to Iris, in the order given. One that Iris or its link will not take is left out and
 * logged: the ask still goes, a Decision is never refused for a picture.
 */
async function showPictures(
  iris: QuestionPort,
  checkpoint: string,
  pictures: readonly PictureLink[],
): Promise<{ label: string; ref: string | null }[]> {
  return Promise.all(
    pictures.map(async (picture) => {
      const uploaded = await iris.upload(picture.link)
      if (uploaded.ok) return { label: picture.label, ref: uploaded.value.ref }
      reportLine('warn', `iris took no picture of ${checkpoint}: ${uploaded.error.detail}`, 'iris.picture_left_out', {
        ref: checkpoint,
      })
      return { label: picture.label, ref: null }
    }),
  )
}

/**
 * Puts one question to Iris and stores the ask, no transaction open across the call. Idempotent by its key: an ask stored
 * already is not put again, and Iris answers a repeat of the same key with the stored one (a crash between the call and
 * the record puts nothing twice). A question Iris refuses is stored as refused, so the line is ntfy's at once.
 */
async function place(
  deps: AskingDeps,
  question: Question,
  since: Date,
): Promise<Result<PageAsked, CheckpointError | PortError>> {
  const known = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.asksOf(question.checkpoint)))
  if (!known.ok) return known
  const stored = known.value.find((ask) => ask.key === question.key)
  if (stored) return ok({ outcome: stored.state === 'refused' ? 'ntfy' : 'placed' })

  const shown = await showPictures(deps.asks.iris, question.checkpoint, question.pictures)
  const placed = await deps.asks.iris.place(withPictures(question, shown))
  const at = deps.clock.now()
  const row = {
    key: question.key,
    kind: question.kind,
    checkpoint: question.checkpoint,
    form: question.form,
    issueId: question.issueId,
    readings: question.readings,
    placedAt: at,
  }
  if (placed.ok) {
    const inserted = await deps.uow.run(async ({ checkpoints }) =>
      ok(await checkpoints.insertAsk({ ...row, state: 'open', irisId: placed.value.id })),
    )
    return inserted.ok ? ok({ outcome: 'placed' }) : inserted
  }
  if (placed.error.kind === 'refused') {
    // the reason is kept nowhere else: the row says refused, this line says why
    reportLine('warn', `iris refused the question of ${question.checkpoint}: ${placed.error.detail}`, 'iris.refused', {
      ref: question.checkpoint,
    })
    // the Issue's timeline names it too, in the transaction that stores the refusal: once per ask, by its key (a review
    // ask goes by ntfy, so its Issue has nothing to say)
    const inserted = await deps.uow.run(async ({ work, checkpoints }) => {
      await checkpoints.insertAsk({ ...row, state: 'refused', irisId: null })
      if (question.kind === 'review') return ok(null)
      const recorded = await recordIn(work, deps, {
        issueId: question.issueId as IssueId,
        key: key('ask_refused', question.key),
        event: {
          kind: 'ask_refused',
          payload: {
            checkpoint: question.checkpoint,
            kind: question.kind,
            reason: placed.error.detail.slice(0, 500) || 'no reason given',
          },
          actor: 'factory',
        },
      })
      return recorded.ok ? ok(null) : recorded
    })
    return inserted.ok ? ok({ outcome: 'ntfy' }) : inserted
  }
  // Iris did not answer: it has this long, then the page goes by ntfy as it always did
  return ok(
    at.getTime() - since.getTime() >= IRIS_PATIENCE_MS ? { outcome: 'ntfy' } : { outcome: 'hold', error: placed.error },
  )
}

/**
 * A claimed page of a Decision or a Concept or Spec for review, put to the owner as a question instead. Placed: no ntfy
 * page goes. Refused, or Iris silent for two minutes: ntfy takes it as before. Held: Iris did not answer yet, so the page
 * waits for its next try.
 */
export async function askPage(deps: AskingDeps, page: Page & { plannedAt: Date }): Promise<PageAsked> {
  if (page.kind !== 'decision' && page.kind !== 'review') return { outcome: 'ntfy' }
  const question = await questionOfPage(deps, page)
  if (!question.ok) return { outcome: 'hold', error: failed(question.error) }
  if (question.value === null) return { outcome: 'ntfy' }
  const placed = await place(deps, question.value, page.plannedAt)
  return placed.ok ? placed.value : { outcome: 'hold', error: failed(placed.error) }
}

/** Whether the owner's line is held now for this Issue: the quiet hours and the away record let only an incident through. */
async function lineHeld(deps: AskingDeps, issueId: IssueId): Promise<boolean> {
  const held = isQuiet(deps.clock.now()) || (await activeAway(deps)) !== null
  if (!held) return false
  const issue = await deps.uow.run(async ({ work }) => ok(await issueOf(work, issueId)))
  return !issue.ok || issue.value?.kind !== 'incident'
}

export interface AsksReconciled {
  withdrawn: number
  placed: number
  /** a question Iris would not take, once each */
  problems: string[]
}

/**
 * Keeps Iris's open asks as the factory's open checkpoints are: a Decision answered, defaulted, withdrawn or amended, a
 * revision given a verdict or a newer one, a gate answered, takes its ask back; an amended Decision is asked again in its new
 * form; an owner gate with no ask gets one (a gate had no page before). The quiet hours and the away record hold a new ask as
 * they hold a page.
 */
async function reconcileAsks(deps: AskingDeps): Promise<Result<AsksReconciled, CheckpointError | PortError>> {
  const report: AsksReconciled = { withdrawn: 0, placed: 0, problems: [] }
  const now = deps.clock.now()
  const open = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.openAsks()))
  if (!open.ok) return open
  const gates = await deps.asks.planning.uow.run(async ({ planning }) => ok(await planning.gates()))
  if (!gates.ok) return gates
  const openGates = gates.value.filter((gate) => gate.kind === 'owner' && !gate.outcome && !gate.answeredAt)

  // a database error on one ask is a problem of the pass: the asks behind it go on, and his answers still come in
  for (const ask of open.value) {
    const current = await currentQuestion(deps, ask, openGates, now)
    if (!current.ok) {
      report.problems.push(unread(ask.checkpoint, current.error))
      continue
    }
    if (current.value?.key === ask.key) continue
    if (ask.irisId !== null) {
      const taken = await deps.asks.iris.withdraw(ask.irisId)
      // Iris did not answer: this ask stays open, the next pass takes it back. Answered before we could: it stays open
      // too, and this pass reads the answer
      if (!taken.ok || taken.value.answered) continue
    }
    const closed = await deps.uow.run(async ({ checkpoints }) =>
      ok(await checkpoints.updateAsk(ask.key, { from: 'open', state: 'withdrawn', closedAt: now })),
    )
    if (!closed.ok) {
      report.problems.push(unwritten(ask, closed.error))
      continue
    }
    if (closed.value) report.withdrawn += 1
  }

  // a matter he put off gets no new question
  const resting = await deps.uow.run(async ({ errands, later }) => ok(await restingIds({ errands, later }, now)))
  if (!resting.ok) return resting

  // an amended Decision that was asked before is asked again in its new form: no new page is planned for it
  const decisions = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.openDecisions(OPEN_LIMIT)))
  if (!decisions.ok) return decisions
  for (const decision of decisions.value) {
    const known = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.asksOf(decision.id)))
    if (!known.ok) {
      report.problems.push(unread(decision.id, known.error))
      continue
    }
    // a Decision with a default pages no one (`ownerStep`), so it has no ask: nothing to follow
    if (known.value.length === 0) continue
    const current = await currentQuestion(
      deps,
      { kind: 'decision', checkpoint: decision.id, issueId: decision.issueId },
      openGates,
      now,
    )
    if (!current.ok) {
      report.problems.push(unread(decision.id, current.error))
      continue
    }
    const standing = known.value.find((ask) => ask.key === current.value?.key)
    // Iris refused the question it is asked now (or every one it was ever asked): said every pass while that stands, so
    // the line is never silent about a question the owner does not have on his phone; a refused Decision is not asked again
    if (standing?.state === 'refused' || known.value.every((ask) => ask.state === 'refused')) {
      report.problems.push(`iris refused the question of ${decision.id}`)
      continue
    }
    if (current.value === null || standing) continue
    if (resting.value.has(decision.id) || (await lineHeld(deps, decision.issueId))) continue
    const placed = await place(deps, current.value, now)
    if (!placed.ok) report.problems.push(unplaced(decision.id, placed.error))
    if (placed.ok && placed.value.outcome === 'placed') report.placed += 1
    // an amended form Iris would not take, or did not answer, has no ntfy page behind it: said, and tried again next pass
    if (placed.ok && placed.value.outcome === 'ntfy')
      report.problems.push(`iris refused the amended question of ${decision.id}`)
    if (placed.ok && placed.value.outcome === 'hold')
      report.problems.push(`iris did not take the amended question of ${decision.id}: ${placed.value.error.detail}`)
  }

  for (const gate of openGates) {
    const issueId = gate.issue as IssueId
    const issue = await deps.uow.run(async ({ work }) => ok(await issueOf(work, issueId)))
    if (!issue.ok) {
      report.problems.push(unread(gateRef(gate.id), issue.error))
      continue
    }
    if (!issue.value || issue.value.state === 'closed') continue
    const question = gateQuestion({
      issue: { id: issueId, repo: issue.value.repo },
      gate: gateRef(gate.id),
      ref: gate.ref,
      answers: gate.answers ?? [],
      defaultAnswer: gate.defaultAnswer,
      due: gate.due,
      now,
      digest: gateDigest(gate),
      link: deepLink(deps.consoleUrl, gateRef(gate.id)),
    })
    const known = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.asksOf(question.checkpoint)))
    if (!known.ok) {
      report.problems.push(unread(question.checkpoint, known.error))
      continue
    }
    const stored = known.value.find((ask) => ask.key === question.key)
    if (stored) {
      if (stored.state === 'refused') report.problems.push(`iris refused the question of ${question.checkpoint}`)
      continue
    }
    if (resting.value.has(question.checkpoint) || (await lineHeld(deps, issueId))) continue
    const placed = await place(deps, question, now)
    if (!placed.ok) report.problems.push(unplaced(question.checkpoint, placed.error))
    if (placed.ok && placed.value.outcome === 'placed') report.placed += 1
    // a refused gate question has no ntfy page behind it: the owner would never hear of it
    if (placed.ok && placed.value.outcome === 'ntfy')
      report.problems.push(`iris refused the question of ${question.checkpoint}`)
    if (placed.ok && placed.value.outcome === 'hold')
      report.problems.push(`iris did not take the question of ${question.checkpoint}: ${placed.value.error.detail}`)
  }
  return ok(report)
}

/** What the checkpoint behind an open ask asks now: null when it no longer waits for the owner. */
async function currentQuestion(
  deps: AskingDeps,
  ask: Pick<AskRecord, 'kind' | 'checkpoint' | 'issueId'>,
  openGates: readonly PlanningGate[],
  now: Date,
): Promise<Result<Question | null, CheckpointError | PortError>> {
  if (ask.kind === 'gate') {
    const gate = openGates.find((candidate) => gateRef(candidate.id) === ask.checkpoint)
    if (!gate) return ok(null)
    const issue = await deps.uow.run(async ({ work }) => ok(await issueOf(work, gate.issue as IssueId)))
    if (!issue.ok) return issue
    if (!issue.value || issue.value.state === 'closed') return ok(null)
    return ok(
      gateQuestion({
        issue: { id: issue.value.id, repo: issue.value.repo },
        gate: ask.checkpoint,
        ref: gate.ref,
        answers: gate.answers ?? [],
        defaultAnswer: gate.defaultAnswer,
        due: gate.due,
        now,
        digest: gateDigest(gate),
        link: deepLink(deps.consoleUrl, ask.checkpoint),
      }),
    )
  }
  const page = {
    kind: ask.kind === 'decision' ? 'decision' : 'review',
    checkpoint: ask.checkpoint,
    link: deepLink(deps.consoleUrl, ask.checkpoint),
  } as Page
  const current = await questionOfPage(deps, page)
  if (!current.ok) return current
  if (current.value === null || ask.kind !== 'decision') return ok(current.value)
  // a Decision the Issue no longer waits for is withdrawn by the next pass of the checkpoints loop: its ask goes with it
  const waits = await deps.uow.run(async ({ work }) => {
    const issue = await issueOf(work, ask.issueId as IssueId)
    return ok(issue !== null && waitingOn(issue, 'decision', ask.checkpoint))
  })
  if (!waits.ok) return waits
  return ok(waits.value ? current.value : null)
}

const unread = (checkpoint: string, error: { kind: string }): string =>
  `the ask of ${checkpoint} could not be read: ${error.kind}`

const unplaced = (checkpoint: string, error: { kind: string }): string =>
  `the question of ${checkpoint} could not be stored: ${error.kind}`

const head = (issueId: string): string => `Issue ${issueNumber(issueId as IssueId)}`

type Applied = { text: string; tone: 'success' | 'warning' }

const VERDICT_WORDS: Record<Verdict, string> = {
  looks_good: 'looks good',
  with_notes: 'looks good',
  changes: 'needs changes',
  no_longer_applies: 'no longer applies',
}

const refusal = (error: { kind: string; detail?: unknown }): Applied => {
  const why =
    error.kind === 'form_changed'
      ? 'the question was asked again since'
      : error.kind === 'already_answered'
        ? 'it was answered in the Console first'
        : 'detail' in error && typeof error.detail === 'string'
          ? error.detail
          : error.kind
  return { text: outcomeLine.refused(why), tone: 'warning' }
}

/**
 * A database that did not answer, or another event of the Issue committed in the same moment, says nothing about his
 * answer: an error here, so the next pass records it.
 */
const notRecorded = (error: { kind: string; detail?: unknown }): Result<Applied, PortError> => {
  if (error.kind === 'timeout' || error.kind === 'gone') return err(portError(error.kind, String(error.detail)))
  if (error.kind === 'version_conflict')
    return err(portError('gone', 'another event of the Issue was recorded at the same time'))
  return ok(refusal(error))
}

/** His answer, recorded through the code the Console's answer runs, as the owner's, with the form it was written for. */
async function applyAnswer(deps: AskingDeps, ask: AskRecord): Promise<Result<Applied, PortError>> {
  const reading = readAnswer(ask.readings, ask.answer ?? { option: null, text: null })
  if (reading.kind === 'unknown') return ok({ text: outcomeLine.refused('no option was chosen'), tone: 'warning' })

  if (ask.kind === 'decision') {
    if (reading.kind !== 'option') return ok({ text: outcomeLine.refused('no option was chosen'), tone: 'warning' })
    const id = idOf('decision', ask.checkpoint)
    if (!id) return ok(refusal({ kind: 'not_found' }))
    const answered = await answerDecision(deps, {
      decisionId: id,
      answer: reading.value,
      form: ask.form,
      by: 'owner',
      ...(reading.note !== null && { note: reading.note }),
    })
    // a crash after his answer was recorded and before the row said so: the replay finds his own answer standing
    if (
      !answered.ok &&
      answered.error.kind === 'already_answered' &&
      answered.error.by === 'owner' &&
      answered.error.answer === reading.value
    ) {
      return ok({ text: outcomeLine.recorded(head(ask.issueId), reading.value), tone: 'success' })
    }
    if (!answered.ok) return notRecorded(answered.error)
    if (answered.value.issue === null)
      return ok({ text: outcomeLine.refused('the Issue no longer waits for it'), tone: 'warning' })
    return ok({ text: outcomeLine.recorded(head(ask.issueId), reading.value), tone: 'success' })
  }

  if (ask.kind === 'review') {
    const id = idOf('artifact', ask.checkpoint)
    if (!id) return ok(refusal({ kind: 'not_found' }))
    // a typed note with no option is a request for changes
    const verdict = reading.kind === 'option' ? reading.value : 'changes'
    const note = reading.kind === 'option' ? reading.note : reading.text
    const revision = Number(ask.form.slice(1))
    const given = await giveVerdict(deps, { artifactId: id, verdict, note, revision, by: 'owner' })
    if (!given.ok) return notRecorded(given.error)
    // the first verdict on a revision stands: a replay is "recorded" only when the one standing says what he said
    const standing = given.value.verdict
    const said = note?.trim() ?? ''
    if (standing.by !== 'owner' || standing.verdict !== verdict || !(standing.note ?? '').includes(said)) {
      const by = standing.by === 'owner' ? 'you' : `the ${standing.by}`
      return ok({
        text: outcomeLine.stands(head(ask.issueId), `the verdict "${VERDICT_WORDS[standing.verdict]}" by ${by}`),
        tone: 'warning',
      })
    }
    return ok({ text: outcomeLine.recorded(head(ask.issueId), VERDICT_WORDS[verdict]), tone: 'success' })
  }

  const gate = gateNumber(ask.checkpoint)
  if (gate === null) return ok(refusal({ kind: 'not_found' }))
  const answer = reading.kind === 'option' ? reading.value : reading.text
  const answered = await answerGate(deps.asks.planning, { gate, answer, actor: 'owner', form: ask.form })
  if (!answered.ok) return notRecorded(answered.error)
  return ok({ text: outcomeLine.recorded(head(ask.issueId), answer), tone: 'success' })
}

export interface AnswersRead {
  /** asks Iris closed with his answer this pass */
  answered: number
  /** asks Iris closed without one (lapsed, withdrawn) */
  closed: number
  /** answers recorded in the factory this pass */
  applied: number
  /** sentences reported back to Iris this pass */
  reported: number
  /** what Iris did not answer, once each */
  problems: string[]
}

/**
 * Reads what Iris says of every open ask (held up to 20 seconds each, side by side: the long poll), stores his answer, then
 * records every stored answer in the factory and reports the outcome back. The answer is stored first, recorded second,
 * reported third, each its own step in the row, and every step idempotent: a restart between two finds the row where it
 * stopped and neither loses nor doubles an answer.
 */
export async function readAnswers(deps: AskingDeps): Promise<Result<AnswersRead, CheckpointError | PortError>> {
  const report: AnswersRead = { answered: 0, closed: 0, applied: 0, reported: 0, problems: [] }
  const open = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.openAsks()))
  if (!open.ok) return open

  const reads = await Promise.all(
    open.value.map(async (ask) => ({
      ask,
      read: ask.irisId === null ? null : await deps.asks.iris.read(ask.irisId, LONG_POLL_SECONDS),
    })),
  )
  for (const { ask, read } of reads) {
    if (read === null) continue
    if (!read.ok) {
      report.problems.push(`iris: ${read.error.kind}: ${read.error.detail}`)
      continue
    }
    const stored = await storeReading(deps, ask, read.value)
    if (!stored.ok) {
      report.problems.push(unwritten(ask, stored.error))
      continue
    }
    if (stored.value === 'answered') report.answered += 1
    else if (stored.value === 'closed') report.closed += 1
  }

  const unsettled = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.unsettledAsks()))
  if (!unsettled.ok) return unsettled
  for (const ask of unsettled.value) {
    let applied = ask.applied
    if (ask.appliedAt === null) {
      const done = await applyAnswer(deps, ask)
      if (!done.ok) {
        report.problems.push(
          `the answer to ${ask.checkpoint} is not recorded yet: ${done.error.kind}: ${done.error.detail}`,
        )
        continue
      }
      const at = deps.clock.now()
      const recorded = await deps.uow.run(async ({ checkpoints }) =>
        ok(await checkpoints.updateAsk(ask.key, { from: 'answered', appliedAt: at, applied: done.value.text })),
      )
      if (!recorded.ok) {
        report.problems.push(unwritten(ask, recorded.error))
        continue
      }
      applied = done.value.text
      report.applied += 1
    }
    if (ask.reportedAt === null && ask.irisId !== null && applied !== null) {
      const told = await deps.asks.iris.report(ask.irisId, {
        text: applied,
        tone: applied.startsWith('Recorded') ? 'success' : 'warning',
      })
      if (!told.ok) {
        report.problems.push(`iris: ${told.error.kind}: ${told.error.detail}`)
        continue
      }
      const at = deps.clock.now()
      const marked = await deps.uow.run(async ({ checkpoints }) =>
        ok(await checkpoints.updateAsk(ask.key, { from: 'answered', reportedAt: at })),
      )
      if (!marked.ok) {
        report.problems.push(unwritten(ask, marked.error))
        continue
      }
      report.reported += 1
    }
  }
  return ok(report)
}

/** An ask whose row could not be written is a problem of the pass; the asks behind it go on. */
const unwritten = (ask: AskRecord, error: { kind: string }): string =>
  `the ask of ${ask.checkpoint} could not be written: ${error.kind}`

async function storeReading(
  deps: AskingDeps,
  ask: AskRecord,
  read: IrisAsk,
): Promise<Result<'answered' | 'closed' | 'open', CheckpointError | PortError>> {
  if (read.state === 'open') return ok('open')
  const at = deps.clock.now()
  const answered = read.state === 'answered'
  const stored = await deps.uow.run(async ({ checkpoints }) =>
    ok(
      await checkpoints.updateAsk(ask.key, {
        from: 'open',
        state: answered ? 'answered' : read.state,
        closedAt: at,
        ...(answered && { answer: read.answer ?? { option: null, text: null } }),
      }),
    ),
  )
  if (!stored.ok) return stored
  if (!stored.value) return ok('open')
  return ok(answered ? 'answered' : 'closed')
}

/** One pass of the asks loop: the asks follow the checkpoints, then his answers come in. */
export type AsksPassed = AsksReconciled & AnswersRead

/** What a pass did with Iris not set. */
export const NO_ASKS: AsksPassed = {
  withdrawn: 0,
  placed: 0,
  answered: 0,
  closed: 0,
  applied: 0,
  reported: 0,
  problems: [],
}

export async function asksPass(deps: AskingDeps): Promise<Result<AsksPassed, CheckpointError | PortError>> {
  const reconciled = await reconcileAsks(deps)
  if (!reconciled.ok) return reconciled
  const read = await readAnswers(deps)
  if (!read.ok) return read
  return ok({ ...reconciled.value, ...read.value, problems: [...reconciled.value.problems, ...read.value.problems] })
}
