import { AT_ONCE_SOURCE } from '../kernel/at-once.ts'
import { placeFiled } from './document-plans.ts'
import { carryRest, type LaterStore } from './matters-later.ts'
import { type CommentState, DECISION_CLASSES, type DecisionClass, type Filer } from '@software-factory/contract'
import {
  type Anchor,
  type AnnotationInput,
  type ArtifactId,
  type ArtifactKind,
  type Format,
  readAnnotation,
  readComment,
  readDisposition,
  type DispositionInput,
  readSubmission,
  viewRefusals,
  renderDecisionForm,
  type Verdict,
  VERDICTS,
  waitsForReview,
  commentsByOf,
} from '../domains/checkpoints/artifact.ts'
import {
  notFitting,
  OFFER_SAY,
  type Permission,
  type PermissionId,
  type PermissionStore,
  refuseUnder,
  saidOn,
  underSource,
} from '../domains/checkpoints/permission.ts'
import {
  mattersOf,
  refuseStanding,
  refuseUnderWord,
  takesStandingWord,
  UNDER_NEEDS_TRIED,
} from '../domains/errands/standing.ts'
import {
  type DecisionForm,
  type DecisionId,
  readDecisionForm,
  yoursSay,
  refuseNoOpDefault,
  type Answerer,
  NOT_HIS_CHOICE,
  settlesAtOnce,
} from '../domains/checkpoints/decision.ts'
import { type Place, placeComment } from '../domains/checkpoints/place.ts'
import { type PlaceAnswer, answeredPlace, readDocs, revisionsFor } from './checkpoints-places.ts'
import type { Away } from '../domains/capacity/away.ts'
import { picturesRefusal } from '../domains/checkpoints/pictures.ts'
import { inlinedHtml, keepPictures, picturesOf } from './picture-copies.ts'
import { type ChangedSinceSeen, changedSince } from '../domains/checkpoints/seen.ts'
import { specFormRefusal } from '../domains/checkpoints/spec-form.ts'
import { PLAN_REASON, readReplanBlock, specPathOf, specSourceOf } from '../domains/checkpoints/spec-path.ts'
import {
  type ErrandId,
  type ErrandRaised,
  type QueuedAsk,
  readErrand,
  raiseRefusal,
  asWordsOnly,
  refuseQueuedAsk,
} from '../domains/errands/errand.ts'
import {
  aboutKeyOf,
  alertThingOf,
  differentThings,
  thingNamesOneStep,
  thingNotice,
  anyRepoKeyOf,
  differentCommands,
  matchKeyOf,
  needKeyOf,
  type NeedFacts,
  normalizeCommand,
  RECENT_DONE_MS,
  refuseRecentlyDone,
  sameNeed,
  stepUrlsOf,
} from '../domains/errands/match.ts'
import { failedTwiceNote, MAX_RUN_TRIES, miniPart, type Need, needOf } from '../domains/errands/need.ts'
import { DECLINE_HOLD_MS, refuseDeclined } from '../domains/errands/triage.ts'
import { type Returner, returnRefusal } from '../domains/errands/return.ts'
import { requestRefusal } from '../domains/errands/request-refusal.ts'
import {
  brokenLine,
  CHECK_BROKEN_NOTE,
  type CheckRun,
  errandVerdict,
  isReachabilityProbe,
  probeOf,
  readRequest,
  type RequestInput,
  SCREENED_SOURCES,
} from '../domains/errands/request.ts'
import {
  exitedNote,
  firstErrorLine,
  headTail,
  type RunSuccess,
  runFailureOf,
  runSuccessOf,
  STILL_NEEDED_NOTE,
} from '../kernel/run.ts'
import { scrub } from '../kernel/scrub.ts'
import { pageJoined, planErrandPage } from './errand-pages.ts'
import { issueOf, waitingOn } from './issue-reads.ts'

export { issueOf, waitingOn }
import { deepLink, reviewPage } from '../domains/checkpoints/page.ts'
import type {
  AnnotationRecord,
  ArtifactRecord,
  ArtifactStats,
  BlobStore,
  PictureCopies,
  CheckpointStore,
  DecisionFilter,
  DecisionRecord,
  RevisionRecord,
  VerdictRecord,
} from '../domains/checkpoints/ports.ts'
import { holdingOf, notHisChoiceYet, statusOf } from '../domains/checkpoints/ports.ts'
import type { CheckRunner, ErrandJoin, ErrandRecord, ErrandStore } from '../domains/errands/ports.ts'
import type { IssueEvent } from '../domains/work/events.ts'
import type { Issue } from '../domains/work/issue.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import { isMemberActor, isThreadActor, type MemberActor, type OwnerActor, type ThreadActor } from '../kernel/events.ts'
import { idOf, type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import type { MissingFields } from '../kernel/missing-fields.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import * as z from 'zod'
import { type IssueWriteError, recordIn, type Recorded, type WriteDeps } from './issues.ts'
import { runCheck } from './loops/errands.ts'
import {
  changeComment,
  commentId,
  commentState,
  commentText,
  pageText,
  replyToComment,
  verdictMessageId,
  withdrawComment,
} from './document-messages.ts'
import type { DocumentChats, DocumentRef, DocumentStores, HisMessage, PostToChat } from './threads.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export type CheckpointStores = {
  work: WorkStore
  checkpoints: CheckpointStore
  errands: ErrandStore
} & Partial<// the chats a comment is sent to; the composition's unit of work has them, a narrower one sends nothing
DocumentStores>
/** a pass also reads which matters rest (`app/matters-later.ts`); the steps inside a transaction take no more than these */
export type CheckpointUow = UnitOfWork<CheckpointStores & { later: LaterStore }>

export interface CheckpointDeps extends WriteDeps {
  uow: CheckpointUow
  blobs: BlobStore
  /** the base of a checkpoint's deep link; a placeholder setting until the Console exists */
  consoleUrl: string
  /**
   * the hosts the Console loads Markdown pictures from (`FACTORY_CONSOLE_IMAGE_HOSTS`); a hand-over whose pictures
   * would show as alt text is refused. Absent, pictures are not checked.
   */
  imageHosts?: readonly string[]
  /** copies the pictures a hand-over links from those hosts; absent, none is copied */
  copies?: PictureCopies
  /** runs an Errand's `doneWhen` or `check` (outside any transaction) */
  checks: CheckRunner
  /** sends a comment of his on a document to the agent of a chat; absent, no comment reaches one */
  chats?: DocumentChats
  /** how long a raise waits for that first answer; default `FIRST_CHECK_ANSWER_MS` */
  checkAnswerMs?: number
  /** runs the command of an Errand the owner approved, on this host (outside any transaction); absent, Approve is refused */
  commands?: CheckRunner
  /** the requests a lead queued with `ask-human.sh` and nobody answered, by Issue number; absent, none is looked for */
  queuedAsks?: (issue: number) => Promise<QueuedAsk[]>
  /** the subjects of the alerts an Issue was filed with or joined by (intake's); absent, no raise takes an alert's thing */
  alertSubjects?: (issueId: IssueId) => Promise<Result<string[], PortError>>
  /** the MacBook's ssh alias, which refuses an Errand for a command the mini runs there itself; absent, none is refused */
  macbookSsh?: string | null
  /** the owner's away record, whatever its state (`app/checkpoints-away.ts` reads it against the clock); absent, he is never away */
  awayRead?: () => Promise<Away | null>
}

export type CheckpointError =
  | IssueWriteError
  | MissingFields
  /** the Issue's machine refused the event: the reason is the machine's own */
  | { kind: 'machine_refused'; detail: string }
  | { kind: 'invalid'; detail: string }
  /** a lead asks for what is not its Issue's: the Errand is another Issue's */
  | { kind: 'not_yours'; detail: string }
  | { kind: 'not_found'; what: string; id: string }
  | { kind: 'already_answered'; by: Answerer; answer: string }
  /** the answer was written for a form the lead has since amended */
  | { kind: 'form_changed'; id: DecisionId }

export type CheckpointResult<T> = Result<T, CheckpointError | PortError>

/** Where the Issue stands after a write, and the effects the write planned (a `note_lead` among them). */
export interface IssueMove {
  state: string
  waitReason: string | null
  version: number
  effects: { kind: string; key: string }[]
}

export const moveOf = (issue: Issue, effects: Recorded['effects'] = []): IssueMove => ({
  state: issue.state,
  waitReason: issue.wait?.reason ?? null,
  version: issue.version,
  effects: effects.map((effect) => ({ kind: effect.kind, key: effect.key })),
})

/** A short stable digest of text, for the part of a key that the text decides. */
export const digest = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16)

/**
 * The Issues that joined an Errand (their command or check was the same as the open one's) and still wait for it, each with
 * what `each` does to it: the Errand's end is written to every one of them, in the transaction that closes it.
 */
export async function eachJoined(
  stores: CheckpointStores,
  errand: Pick<ErrandRecord, 'id'>,
  each: (issueId: IssueId, join: ErrandJoin) => Promise<Result<unknown, CheckpointError>>,
): Promise<Result<null, CheckpointError>> {
  for (const join of await stores.errands.joinsOf(errand.id)) {
    const issue = await issueOf(stores.work, join.issueId)
    if (!issue || !waitingOn(issue, 'errand', errand.id)) continue
    const done = await each(join.issueId, join)
    if (!done.ok) return done
  }
  return ok(null)
}

/**
 * An Errand ends by a path that has no owner's hands in it (its Issue stopped waiting, a newer request replaced it, the
 * recheck withdrew it): every Issue that joined it still waiting hears `errand_done` with why, so none waits on a closed
 * Errand. `payload` carries `resolved` (it is no longer needed) or `turnedAway` (it ended and the lead should raise it again).
 */
export function endJoined(
  stores: CheckpointStores,
  deps: CheckpointDeps,
  errand: Pick<ErrandRecord, 'id'>,
  payload: { resolved: string } | { turnedAway: string },
): Promise<Result<null, CheckpointError>> {
  return eachJoined(stores, errand, async (issueId) =>
    applied(
      await recordIn(stores.work, deps, {
        issueId,
        key: key('errand_done', errand.id, issueId),
        event: { kind: 'errand_done', payload: { errand: errand.id, ...payload }, actor: 'factory' },
      }),
      'errand_done',
    ),
  )
}

/** An event the machine must apply: anything else (refused, ignored, replayed) is the caller's error, and rolls back. */
export function applied(recorded: Result<Recorded, IssueWriteError>, what: string): Result<Recorded, CheckpointError> {
  if (!recorded.ok) return recorded
  if (recorded.value.result === 'applied') return recorded
  return err({ kind: 'machine_refused', detail: recorded.value.event.detail ?? `${what} was ${recorded.value.result}` })
}

const notFound = (what: string, id: string): CheckpointError => ({ kind: 'not_found', what, id })

const documentOf = (artifact: ArtifactRecord, issue: Issue | null): DocumentRef => ({
  id: artifact.id,
  title: artifact.title,
  repo: artifact.repo ?? artifact.issueRepo ?? issue?.repo ?? null,
  plans: (artifact.plans ?? []).map((plan) => plan.plan),
})

/** A Decision's artifact has the Decision's id: one record to link to. */
const artifactOfDecision = (id: DecisionId): ArtifactId => id as string as ArtifactId

// ---------------------------------------------------------------------------------------------------------------------
// Decisions

/** A short digest of a form, whatever order its stored keys come back in: two forms are the same exactly when it is. */
export const formDigest = (form: DecisionForm): string =>
  digest(
    JSON.stringify([
      form.class,
      form.whyYours,
      form.question,
      form.recommendation,
      form.checked,
      form.options.map((o) => [o.label, o.leadsTo, o.reversible, o.cost]),
      form.exhibit,
      form.artifact,
      [form.noAnswer.consequence, form.noAnswer.default, form.noAnswer.waitMinutes],
    ]),
  )

/**
 * The Spec a Decision names (`artifact`): it must be a Spec of this Issue, and the pictures of an exhibit must be ones its
 * latest revision holds, so a question never shows a picture the Spec does not.
 */
async function checkSpec(deps: CheckpointDeps, issueId: IssueId, form: DecisionForm): Promise<CheckpointResult<null>> {
  if (form.artifact === null) return ok(null)
  const id = idOf('artifact', form.artifact)
  if (!id) return err({ kind: 'not_found', what: 'artifact', id: form.artifact })
  const found = await deps.uow.run(async ({ checkpoints }) => {
    const artifact = await checkpoints.artifact(id)
    const revisions = artifact ? await checkpoints.revisions(id) : []
    return ok({ artifact, latest: revisions.toSorted((a, b) => b.n - a.n)[0] ?? null })
  })
  if (!found.ok) return found
  const { artifact, latest } = found.value
  if (!artifact) return err({ kind: 'not_found', what: 'artifact', id: form.artifact })
  if (artifact.kind !== 'spec' || artifact.issueId !== issueId) {
    return err({
      kind: 'invalid',
      detail: `artifact ${form.artifact} is not a Spec of this Issue: name the Spec this question belongs to. Nothing was raised.`,
    })
  }
  if (form.exhibit?.kind !== 'pictures') return ok(null)
  const content = latest ? await deps.blobs.get(latest.blob) : null
  if (!content?.ok)
    return err({
      kind: 'invalid',
      detail: `the Spec ${form.artifact} could not be read for its pictures. Nothing was raised.`,
    })
  const absent = form.exhibit.pictures.filter((picture) => !content.value.includes(picture.image))
  if (absent.length === 0) return ok(null)
  return err({
    kind: 'invalid',
    detail: `exhibit.pictures: ${absent.map((picture) => `the picture of "${picture.option}"`).join(', ')} is not in the latest revision of ${form.artifact}: use the image links exactly as the Spec has them. Nothing was raised.`,
  })
}

export interface Raised {
  result: 'applied' | 'replayed' | 'amended'
  decision: DecisionRecord
  issue: IssueMove
  /** with `--under none`: the standing words that do not cover it; on a Decision answered at once: go on */
  say?: string
}

/** The words of an ask's reply for a Decision that was answered at once; absent for any other. */
const atOnceSay = (decision: DecisionRecord): { say?: string } => {
  if (decision.source !== AT_ONCE_SOURCE || decision.answer === null) return {}
  return {
    say: notHisChoiceYet(decision)
      ? `Go on with ${decision.answer}. He sees it and can change it; you hear if he does. ${NOT_HIS_CHOICE}`
      : `Go on with ${holdingOf(decision)}: he chose it.`,
  }
}

/** Where an ask that needs no wait may be taken: the lead of this attempt at work, or in a wait that stays as it is. */
const takesAtOnce = (issue: Issue, attempt: number): boolean =>
  issue.attempt === attempt &&
  (issue.state === 'working' ||
    (issue.state === 'waiting' && (issue.wait?.reason === 'review' || issue.wait?.reason === 'timer')))

/** An ask in none of the owner's classes: nothing is stored and nothing waits; `say` is what the lead does instead. */
export interface Yours {
  decision: null
  yours: true
  say: string
}

/** An ask of a class he answered "from now on": nothing is stored; the lead asks again with `--under`. */
export interface Offered {
  decision: null
  permissions: { id: string; words: string; question: string; given: string }[]
  say: string
}

export type Asked = Raised | Yours | Offered

/** `--under` as the ask's body carries it: a standing word's id, `none`, or null when it was not given. */
const underOf = (form: unknown): string | null => {
  const under = typeof form === 'object' && form !== null ? (form as { under?: unknown }).under : null
  return typeof under === 'string' && under.trim() !== '' ? under.trim() : null
}

/** The answer to an ask that is the lead's. It writes nothing, so a Decision the attempt still waits on is named: it stays. */
function answerYours(
  deps: CheckpointDeps,
  input: { issueId: IssueId; attempt: number },
  say: string,
): Promise<CheckpointResult<Asked>> {
  return deps.uow.run(async ({ work, checkpoints }) => {
    const issue = await issueOf(work, input.issueId)
    const open = issue ? await openAskOf(checkpoints, issue, input.attempt) : undefined
    const stays = open
      ? ` Your Decision ${open.id} is still open and still holds the Issue: this ask neither amended nor closed it (ask again with its class to amend it).`
      : ''
    return ok({ decision: null, yours: true, say: `${say}${stays}` })
  })
}

const HE_DECIDED_OTHERWISE = 'he answered this question otherwise before'

/**
 * Whether he answered or changed this question of the Issue to something other than what is recommended now, in any
 * attempt: asked again, it waits for him, so his word is never replaced by a recommendation taken at once.
 */
async function decidedOtherwise(
  checkpoints: CheckpointStores['checkpoints'],
  issueId: IssueId,
  form: DecisionForm,
): Promise<boolean> {
  const answered = await checkpoints.decisions({ issueId, status: 'answered', limit: 100 })
  return answered.some(
    (earlier) =>
      earlier.form.question === form.question &&
      // a default or a standing word put a recommendation there, not him
      (earlier.changedAt !== null || (earlier.settledBy !== 'default' && earlier.settledBy !== 'permission')) &&
      holdingOf(earlier)?.toLowerCase() !== form.recommendation.toLowerCase(),
  )
}

/** What the reply says beside the Decision: the words that do not cover it, then that it was answered at once. */
function sayOf(said: { say?: string }, decision: DecisionRecord): { say?: string } {
  const say = [said.say, atOnceSay(decision).say].filter(Boolean).join(' ')
  return say ? { say } : {}
}

/** The lead's open Decision of this attempt that its Issue waits on: the one a second ask amends. */
async function openAskOf(
  checkpoints: CheckpointStores['checkpoints'],
  issue: Issue,
  attempt: number,
): Promise<DecisionRecord | undefined> {
  const open = await checkpoints.decisions({ issueId: issue.id, status: 'open', limit: 50 })
  return open.find(
    (candidate) =>
      candidate.askedBy === 'lead' && candidate.attempt === attempt && waitingOn(issue, 'decision', candidate.id),
  )
}

/**
 * `factory issue ask`: the lead raises a Decision. A form with a missing field is refused with the field named and
 * nothing is stored. The form is rendered as the Decision artifact's revision 1 (blob first, outside the transaction),
 * then one transaction records `asked`, which makes the Issue wait, and the Decision. The same ask again is the same
 * Decision. A different form from the same asker while the Issue still waits on its open Decision amends that one
 * instead of raising another: the form is replaced, the new rendering is the artifact's next revision, and the steps and
 * unsent pages are cleared so the amended form is answered afresh. Answering it (the default, the owner) is the pass's,
 * not this call's. An ask in none of the owner's classes (`yoursSay`) stores nothing: it is the lead's to decide.
 */
export async function askDecision(
  deps: CheckpointDeps,
  input: { issueId: IssueId; attempt: number; form: unknown; call?: string; hold?: string },
): Promise<CheckpointResult<Asked>> {
  const hold = input.hold?.trim() || null
  const say = yoursSay(input.form)
  if (say !== null) return answerYours(deps, input, say)
  const read = readDecisionForm(input.form)
  if (!read.ok) return read
  let form = read.value
  const linked = await checkSpec(deps, input.issueId, form)
  if (!linked.ok) return linked
  const noChoice = refuseNoOpDefault(form)
  if (noChoice) return err({ kind: 'invalid', detail: noChoice })
  const under = underOf(input.form)
  const decisionClass = form.class as DecisionClass
  // his standing words of this project and class, read first: an ask that says none fits is rendered with them
  const seen = await deps.uow.run(async ({ work, checkpoints }) => {
    const issue = await issueOf(work, input.issueId)
    if (!issue) return err({ kind: 'unknown_issue' as const, issueId: input.issueId })
    const { name } = await checkpoints.permissions.projectOf(issue.repo)
    return ok({
      project: name,
      words: await checkpoints.permissions.openAnswers(name, decisionClass),
      otherwise: await decidedOtherwise(checkpoints, input.issueId, form),
    })
  })
  if (!seen.ok) return seen
  // what waits for him takes no default either, or a timer would put the recommendation over his word
  if (seen.value.otherwise) form = { ...form, noAnswer: { ...form.noAnswer, default: null, waitMinutes: null } }
  const unfit = under === 'none' && seen.value.words.length > 0 ? notFitting(seen.value.words) : null
  const rendered = renderDecisionForm(form)
  const blob = await deps.blobs.put(unfit === null ? rendered : `${rendered}\n\n${unfit}`)
  if (!blob.ok) return blob
  const said = unfit === null ? {} : { say: unfit }
  // The same ask again is the same Decision. A `call` names the call: the same one again is, whatever its words.
  const hash = digest(input.call ? `call:${input.call}` : form.question)

  return deps.uow.run<Asked, CheckpointError>(async (stores) => {
    const { work, checkpoints } = stores
    const held = seen.value.otherwise ? HE_DECIDED_OTHERWISE : hold
    let asked = [hash]
    let askKey = key('ask', input.issueId, input.attempt, ...asked)
    let existing = await checkpoints.decisionByKey(askKey)
    // An answered Decision cannot be amended: the same question with another case is a new one beside it.
    // `--call` names the call: the same one again is the same Decision, whatever its words.
    // compared as sent too: the stored one kept a default that this call may have dropped
    const known = existing ? formDigest(existing.form) : null
    if (
      !input.call &&
      existing?.source === AT_ONCE_SOURCE &&
      known !== formDigest(form) &&
      known !== formDigest(read.value)
    ) {
      asked = [hash, formDigest(form)]
      askKey = key('ask', input.issueId, input.attempt, ...asked)
      existing = await checkpoints.decisionByKey(askKey)
    }
    const issue = await issueOf(work, input.issueId)
    if (!issue) return err({ kind: 'unknown_issue', issueId: input.issueId })

    const open = await openAskOf(checkpoints, issue, input.attempt)
    if (open) {
      if (under !== null && under !== 'none')
        return err({
          kind: 'invalid',
          detail: `your Decision ${open.id} is open and holds the Issue: --under settles a new ask only. Take its default or wait for him. Nothing was raised.`,
        })
      if (formDigest(open.form) === formDigest(form))
        return ok<Raised>({ result: 'replayed', decision: open, issue: moveOf(issue) })
      const kept = held ?? open.hold
      const at = deps.clock.now()
      const artifact = artifactOfDecision(open.id)
      const revisions = await checkpoints.revisions(artifact)
      const n = Math.max(0, ...revisions.map((revision) => revision.n)) + 1
      if (!(await checkpoints.amendDecision(open.id, form, kept))) {
        return err({ kind: 'version_conflict', issueId: input.issueId, expected: issue.version })
      }
      await checkpoints.insertRevision({
        artifactId: artifact,
        n,
        key: key('revision', artifact, n),
        blob: blob.value.path,
        sha256: blob.value.sha256,
        bytes: blob.value.bytes,
        note: 'amended',
        createdAt: at,
      })
      await checkpoints.cancelPages(open.id, at)
      const amended = await checkpoints.decision(open.id)
      if (!amended) throw new Error(`decision ${open.id} vanished inside its own transaction`)
      // Amended into a choice that can be taken back: nobody waits for it any more.
      // a hold stays on the question he was paged for, amended without one or not
      const label = settlesAtOnce(form, kept)
      if (label === null) return ok<Raised>({ result: 'amended', decision: amended, issue: moveOf(issue), ...said })
      const outcome = await answerIn(stores, deps, {
        decision: amended,
        text: label,
        by: 'default',
        source: AT_ONCE_SOURCE,
        note: `Your amended question was answered at once with ${label}, because it can be taken back. ${NOT_HIS_CHOICE} He can change it.`,
      })
      if (!outcome.ok) return outcome
      if (outcome.value.status === 'withdrawn') {
        return ok<Raised>({ result: 'amended', decision: outcome.value.decision, issue: moveOf(issue) })
      }
      const { decision: settled, recorded } = outcome.value
      return ok<Raised>({
        result: 'amended',
        decision: settled,
        issue: moveOf(recorded.issue, recorded.effects),
        ...sayOf(said, settled),
      })
    }
    if (existing) {
      return ok<Raised>({ result: 'replayed', decision: existing, issue: moveOf(issue), ...atOnceSay(existing) })
    }

    let word: Permission | null = null
    if (under !== null && under !== 'none') {
      word = await checkpoints.permissions.get(under)
      const refused = refuseUnder(under, word, { project: seen.value.project, class: decisionClass })
      if (refused) return err({ kind: 'invalid', detail: refused })
      if (issue.state === 'closed' || issue.attempt !== input.attempt)
        return err({
          kind: 'invalid',
          detail: `${input.issueId} has no open attempt ${input.attempt}. Nothing was raised.`,
        })
    } else if (under === null) {
      const words = await checkpoints.permissions.openAnswers(seen.value.project, decisionClass)
      if (words.length > 0)
        return ok<Offered>({
          decision: null,
          permissions: words.map((w) => ({
            id: w.id,
            words: w.words,
            question: w.question,
            given: w.givenAt.toISOString(),
          })),
          say: OFFER_SAY,
        })
    }

    const id = deps.ids.next('decision')
    // A Decision raised while the Issue waits for a review is about the artifact under review.
    const underReview =
      issue.state === 'waiting' && issue.wait?.reason === 'review' ? (issue.wait.holds.id as ArtifactId) : null
    // under his word it is settled by that word, not at once
    const settle = !word && takesAtOnce(issue, input.attempt) ? settlesAtOnce(form, held) : null
    let move: IssueMove = moveOf(issue)
    // One answered at once records no `asked`: the Issue never waits, so the lead keeps its place.
    // under his word, too, the Issue never waits
    if (!word && settle === null) {
      const event: IssueEvent<'asked'> = {
        kind: 'asked',
        payload: { attempt: input.attempt, decision: { id, summary: form.question.slice(0, 200) } },
        actor: 'lead',
      }
      const recorded = applied(
        await recordIn(work, deps, {
          issueId: input.issueId,
          key: key('asked', input.issueId, input.attempt, ...asked),
          event,
        }),
        'asked',
      )
      if (!recorded.ok) return recorded
      move = moveOf(recorded.value.issue, recorded.value.effects)
    }
    const at = deps.clock.now()
    const stored = await checkpoints.insertDecision({
      id,
      key: askKey,
      issueId: input.issueId,
      repo: issue.repo,
      attempt: input.attempt,
      form,
      askedAt: at,
      askedBy: 'lead',
      artifactId: underReview,
      hold: held,
    })
    if (!stored) return err({ kind: 'version_conflict', issueId: input.issueId, expected: issue.version })
    const artifact = artifactOfDecision(id)
    await checkpoints.insertArtifact({
      id: artifact,
      key: key('artifact', askKey),
      issueId: input.issueId,
      kind: 'decision',
      title: form.question.slice(0, 200),
      format: 'markdown',
      author: 'factory',
      createdAt: at,
    })
    await checkpoints.insertRevision({
      artifactId: artifact,
      n: 1,
      key: key('revision', artifact, 1),
      blob: blob.value.path,
      sha256: blob.value.sha256,
      bytes: blob.value.bytes,
      note: null,
      createdAt: at,
    })
    // the store's own answer, not `answerIn`, which withdraws what no Issue waits for
    if (word)
      await checkpoints.answerDecision(id, {
        text: form.recommendation,
        by: 'permission',
        source: underSource(word),
        at,
      })
    if (settle !== null) {
      await checkpoints.answerDecision(id, { text: settle, by: 'default', source: AT_ONCE_SOURCE, at })
      await checkpoints.recordStep(id, 'default', { outcome: 'answered', detail: settle, at })
    }
    const decision = await checkpoints.decision(id)
    if (!decision) throw new Error(`decision ${id} vanished inside its own transaction`)
    return ok<Raised>({ result: 'applied', decision, issue: move, ...sayOf(said, decision) })
  })
}

export interface Answering {
  decision: DecisionRecord
  text: string
  by: Answerer
  /** what backs the answer */
  source: string
  /** what the lead is told beside the answer (the factory's own sentence); null for the owner's */
  note: string | null
}

export type AnswerOutcome =
  | { status: 'answered'; decision: DecisionRecord; recorded: Recorded }
  | { status: 'withdrawn'; decision: DecisionRecord }

/**
 * Answers a Decision inside a transaction the caller holds: the Issue must still wait for it, else the Decision is
 * withdrawn (the Issue closed or was cancelled) and nothing reaches a lead. Otherwise the answer is recorded as an
 * `answered` event by its answerer, with the factory's own note before it when there is one, so the one `note_lead` that
 * ends the wait carries both. One answer per Decision: the first to commit wins, the others see `already_answered`.
 */
export async function answerIn(
  { work, checkpoints }: CheckpointStores,
  deps: WriteDeps,
  answering: Answering,
): Promise<Result<AnswerOutcome, CheckpointError>> {
  const at = deps.clock.now()
  const fresh = await checkpoints.lockDecision(answering.decision.id)
  if (!fresh) return err(notFound('Decision', answering.decision.id))
  if (fresh.answeredAt && fresh.settledBy && fresh.answer !== null) {
    return err({ kind: 'already_answered', by: fresh.settledBy, answer: fresh.changedTo ?? fresh.answer })
  }
  const issue = await issueOf(work, fresh.issueId)
  if (!issue) return err({ kind: 'unknown_issue', issueId: fresh.issueId })
  if (fresh.withdrawnAt || !waitingOn(issue, 'decision', fresh.id)) {
    if (!fresh.withdrawnAt) await checkpoints.withdrawDecision(fresh.id, 'the Issue no longer waits for it', at)
    await checkpoints.cancelPages(fresh.id, at)
    const withdrawn = await checkpoints.decision(fresh.id)
    return ok({ status: 'withdrawn', decision: withdrawn ?? fresh })
  }

  const actor =
    answering.by === 'owner' || answering.by === 'orchestrator' || answering.by === 'owner:hermes'
      ? answering.by
      : 'factory'
  if (answering.note) {
    const noted = applied(
      await recordIn(work, deps, {
        issueId: fresh.issueId,
        key: key('noted', 'answer', fresh.id),
        event: { kind: 'noted', payload: { text: answering.note }, actor },
      }),
      'noted',
    )
    if (!noted.ok) return noted
  }
  const recorded = applied(
    await recordIn(work, deps, {
      issueId: fresh.issueId,
      key: key('answered', fresh.id),
      event: {
        kind: 'answered',
        payload: { decision: fresh.id, answer: answering.text },
        actor,
      },
    }),
    'answered',
  )
  if (!recorded.ok) return recorded
  const stored = await checkpoints.answerDecision(fresh.id, {
    text: answering.text,
    by: answering.by,
    source: answering.source,
    at,
  })
  if (!stored) throw new Error(`decision ${fresh.id} was answered under its own transaction`)
  await checkpoints.cancelPages(fresh.id, at)
  const decision = await checkpoints.decision(fresh.id)
  return ok({ status: 'answered', decision: decision ?? fresh, recorded: recorded.value })
}

export interface Answered {
  decision: DecisionRecord
  /** null when the Decision was withdrawn: the Issue no longer waited for it */
  issue: IssueMove | null
  /** the standing word the answer stored (`--from-now-on`) */
  permission?: PermissionId
  /** why none was stored */
  notice?: string
}

/** `--from-now-on`: his answer and note, word for word, for this project and class. */
async function giveAnswerWord(
  { checkpoints }: CheckpointStores,
  deps: CheckpointDeps,
  decision: DecisionRecord,
  given: { text: string; note: string | null; by: string },
): Promise<Pick<Answered, 'permission' | 'notice'>> {
  const project = await checkpoints.permissions.projectOf(decision.repo)
  if (project.work)
    return {
      notice: `work project ${project.name} takes no standing word: --from-now-on is refused there, the answer alone was taken`,
    }
  const decisionClass = DECISION_CLASSES.find((name) => name === decision.form.class)
  if (!decisionClass)
    return { notice: `${decision.id} has no class that still reaches you: the answer alone was taken` }
  const id = deps.ids.next('permission')
  await checkpoints.permissions.insert({
    id,
    kind: 'answer',
    project: project.name,
    class: decisionClass,
    need: null,
    matter: null,
    question: decision.form.question,
    words: given.note === null ? given.text : `${given.text}\n${given.note}`,
    sourceId: decision.id,
    givenAt: deps.clock.now(),
    filer: given.by,
  })
  return { permission: id }
}

/**
 * The owner answers a Decision (the last step of answering, or an early answer to one still open); the orchestrator may
 * answer for him, recorded as its own (`settled_by` and the event's actor).
 */
export function answerDecision(
  deps: CheckpointDeps,
  input: {
    decisionId: DecisionId
    answer: unknown
    note?: string
    form?: string
    by?: OwnerActor
    fromNowOn?: boolean
  },
): Promise<CheckpointResult<Answered>> {
  const text = typeof input.answer === 'string' ? input.answer.trim() : ''
  const note = input.note?.trim() || null
  if (text === '') {
    return Promise.resolve(err({ kind: 'missing_field', fields: ['answer'], detail: 'an answer needs: answer' }))
  }
  return deps.uow.run(async (stores) => {
    // under its lock, so an amend cannot pass between the form check and the answer
    const decision = await stores.checkpoints.lockDecision(input.decisionId)
    if (!decision) return err(notFound('Decision', input.decisionId))
    if (input.form !== undefined && statusOf(decision) === 'open' && formDigest(decision.form) !== input.form) {
      return err({ kind: 'form_changed', id: decision.id })
    }
    const by = input.by ?? 'owner'
    const outcome = await answerIn(stores, deps, { decision, text, by, source: `the ${by}`, note })
    if (!outcome.ok) return outcome
    if (outcome.value.status === 'withdrawn') return ok<Answered>({ decision: outcome.value.decision, issue: null })
    const { recorded } = outcome.value
    const word = input.fromNowOn ? await giveAnswerWord(stores, deps, outcome.value.decision, { text, note, by }) : {}
    return ok<Answered>({
      decision: outcome.value.decision,
      issue: moveOf(recorded.issue, recorded.effects),
      ...word,
    })
  })
}

/** `--from-now-on` beside an answer that was taken as a change: the word is what holds now. */
export function giveWordOn(
  deps: CheckpointDeps,
  decision: DecisionRecord,
  given: { note: string | null; by: string },
): Promise<CheckpointResult<Pick<Answered, 'permission' | 'notice'>>> {
  return deps.uow.run(async (stores) =>
    ok(await giveAnswerWord(stores, deps, decision, { text: holdingOf(decision) ?? '', ...given })),
  )
}

/**
 * `factory decision take-default`: the lead answers its own open Decision with the default it named, because it went on
 * with that option and a ship is refused while the Issue waits. Recorded as the `default` answerer, the source saying the lead
 * took it. Only the lead's own Decision of the attempt there is, and only one that names a default (a reversible option,
 * which the form guarantees); an answered one is `already_answered`, a Decision the Issue no longer waits for is withdrawn.
 */
export function takeDefault(
  deps: CheckpointDeps,
  input: { decisionId: DecisionId; attempt: number },
): Promise<CheckpointResult<Answered>> {
  return deps.uow.run(async (stores) => {
    const decision = await stores.checkpoints.decision(input.decisionId)
    if (!decision) return err(notFound('Decision', input.decisionId))
    if (decision.askedBy !== 'lead') {
      return err({
        kind: 'invalid',
        detail: 'only the lead takes the default, and only of a Decision it raised itself',
      })
    }
    if (decision.attempt !== input.attempt) {
      return err({
        kind: 'invalid',
        detail: `${decision.id} was raised in attempt ${decision.attempt}; this is attempt ${input.attempt}`,
      })
    }
    const label = decision.form.noAnswer.default
    if (label === null) {
      return err({
        kind: 'invalid',
        detail: `${decision.id} names no default, so there is none to take: it waits for an answer (or ask again with a default)`,
      })
    }
    const outcome = await answerIn(stores, deps, {
      decision,
      text: label,
      by: 'default',
      source: 'the lead took the default and went on with it',
      note: `You took the default of ${decision.id} (${label}) and went on with it; the Decision is closed and no longer holds the Issue. ${NOT_HIS_CHOICE} The owner can still change it. A default is no ruling on a question that comes back: where the work files its own next round, ask again with no default.`,
    })
    if (!outcome.ok) return outcome
    if (outcome.value.status === 'withdrawn') return ok<Answered>({ decision: outcome.value.decision, issue: null })
    const { recorded } = outcome.value
    await stores.checkpoints.recordStep(decision.id, 'default', {
      outcome: 'answered',
      detail: `${label} (taken by the lead)`,
      at: deps.clock.now(),
    })
    return ok<Answered>({ decision: outcome.value.decision, issue: moveOf(recorded.issue, recorded.effects) })
  })
}

export function showDecision(deps: CheckpointDeps, id: DecisionId): Promise<CheckpointResult<DecisionRecord>> {
  return deps.uow.run(async ({ checkpoints }) => {
    const decision = await checkpoints.decision(id)
    return decision ? ok(decision) : err(notFound('Decision', id))
  })
}

/** The ledger: every Decision with its path to the answer, newest first. */
export function ledger(deps: CheckpointDeps, filter: DecisionFilter): Promise<CheckpointResult<DecisionRecord[]>> {
  return deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.decisions(filter)))
}

// ---------------------------------------------------------------------------------------------------------------------
// Artifacts

export interface ArtifactWritten {
  result: 'applied' | 'replayed'
  artifact: ArtifactRecord
  revisions: RevisionRecord[]
  /** the Issues it is linked to besides its owner */
  links: IssueId[]
  /** null when no event touched the Issue (a Report, an annotation) */
  issue: IssueMove | null
  /** a Spec recorded as the lead's plan: it does not wait and paged no one (set by `artifact submit` and `revise` only) */
  plan?: boolean
}

const labelOf: Record<Verdict, string> = {
  looks_good: 'Looks good',
  with_notes: 'Looks good',
  changes: 'Changes',
  no_longer_applies: 'No longer applies',
}

/** How many open comments a Looks good note quotes; the rest wait in the artifact. */
const OPEN_COMMENTS_INLINE = 6
/** How much of the owner's own note a lead note quotes; the artifact holds it in full. */
const NOTE_INLINE = 1500
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

async function written(
  checkpoints: CheckpointStore,
  id: ArtifactId,
  result: ArtifactWritten['result'],
  issue: IssueMove | null,
): Promise<ArtifactWritten> {
  const artifact = await checkpoints.artifact(id)
  if (!artifact) throw new Error(`artifact ${id} vanished inside its own transaction`)
  const links = (await checkpoints.artifactLinks([id])).get(id) ?? []
  return { result, artifact, revisions: await checkpoints.revisions(id), links, issue }
}

/** What `artifact submit` and `artifact revise` tell the lead about a Spec that does not wait. */
export const PLAN_ANSWER =
  "Recorded as your plan: the Issue keeps working and nobody is paged, so build now. The owner may comment on it at any time; a comment reaches you as a note, and you apply it. Raise what in it is the owner's as a Decision (`factory issue ask`)."

/**
 * Why the machine would refuse a lead's `submitted` here, or null: a plan records no event, so its hand-over holds the same
 * rule itself (the lead of the current attempt, while the Issue works or waits on its own timer).
 */
function planRefused(issue: Issue, attempt: number, verb: 'artifact submit' | 'artifact revise'): string | null {
  const show = `\`factory issue show ${issue.id}\``
  if (attempt !== issue.attempt) {
    return `${verb} was filed for attempt ${attempt}; the Issue is on attempt ${issue.attempt}: read what is current with ${show}`
  }
  if (issue.state === 'working' || (issue.state === 'waiting' && issue.wait?.reason === 'timer')) return null
  return `a lead hands over its plan while the Issue works, and it is ${issue.state}${issue.wait ? ` on a ${issue.wait.reason}` : ''}: ${show} says where it stands`
}

/**
 * Why a Replan's Spec revision just stored is refused, or null: its rule reads the fenced `replan` block (`specPathOf`),
 * so one that does not parse is turned back with the parse error, and the transaction rolls back.
 */
async function replanRefusal(
  checkpoints: CheckpointStore,
  input: { artifactId: ArtifactId; revision: number; content: string },
): Promise<string | null> {
  const spec = await checkpoints.lockSpecRevision(input.artifactId, input.revision)
  if (!spec?.origin.replan) return null
  const { error } = readReplanBlock(input.content)
  return error && `a Replan's Spec states its changes in a replan block (the Replan playbook, step 4), and ${error}`
}

/**
 * Whether a Spec revision just stored is the lead's plan (Issue 2732), decided by rule (`specPathOf`) inside the transaction
 * that stored it. A plan records its path row at once, settled by rule with its reason, so the path pass and Needs you
 * skip it: nothing waits, nobody is paged. Anything else (and a revision of a Spec its Issue still waits on) is left to
 * `submitted` and the path pass, as before. A plan from a lead the machine would not hear is refused, and rolls back.
 */
async function recordedAsPlan(
  checkpoints: CheckpointStore,
  deps: CheckpointDeps,
  input: { issue: Issue; attempt: number; artifactId: ArtifactId; revision: number; content: string },
): Promise<Result<boolean, CheckpointError>> {
  const spec = await checkpoints.lockSpecRevision(input.artifactId, input.revision)
  if (!spec) return ok(false)
  const { path, reason } = specPathOf({ origin: spec.origin, content: input.content })
  if (path !== 'plan') return ok(false)
  // a submit stores revision 1, a revise every later one
  const refused = planRefused(input.issue, input.attempt, input.revision === 1 ? 'artifact submit' : 'artifact revise')
  if (refused) return err({ kind: 'machine_refused', detail: refused })
  return ok(
    await checkpoints.recordSpecPath({
      artifactId: input.artifactId,
      revision: input.revision,
      outcome: 'settled',
      by: 'rule',
      source: specSourceOf(spec.origin),
      note: reason,
      tries: 0,
      retryAt: null,
      at: deps.clock.now(),
    }),
  )
}

/**
 * `factory artifact submit`: the lead hands over a Concept, a Spec or a Report. A Concept records `submitted`, which makes
 * the Issue wait for the owner's verdict, and pages him once; a Report never waits and pages no one. A Spec is the lead's
 * plan and does not wait either (Issue 2732), unless it is an owner gate's or a Replan's (`specPathOf`); then it waits like
 * a Concept, and the path pass pages the owner or settles it. The same hand-over again is the same artifact.
 */
export async function submitArtifact(
  deps: CheckpointDeps,
  input: { issueId: IssueId; attempt: number; raw: unknown; filer?: Filer | undefined },
): Promise<CheckpointResult<ArtifactWritten>> {
  const read = readSubmission(input.raw)
  if (!read.ok) return read
  const submission = read.value
  const unfit = submission.kind === 'spec' ? specFormRefusal(submission.content, submission.format) : null
  if (unfit) return err({ kind: 'invalid', detail: unfit })
  const held = await keepPictures(deps.copies, submission.content)
  const unloaded = deps.imageHosts
    ? picturesRefusal(submission.content, submission.format, deps.imageHosts, deps.clock.now(), held)
    : null
  if (unloaded) return err({ kind: 'invalid', detail: unloaded })
  const blob = await deps.blobs.put(submission.content)
  if (!blob.ok) return blob
  const submitKey = key(
    'submit',
    input.issueId,
    input.attempt,
    // a hand-over that asks for comments is not the one that did not: filing it again with the ask is not a replay
    digest(
      `${submission.kind}\n${submission.title}\n${blob.value.sha256}${submission.commentsWithin === null ? '' : `\n${submission.commentsWithin}`}`,
    ),
  )

  return deps.uow.run(async ({ work, checkpoints }) => {
    const issue = await issueOf(work, input.issueId)
    if (!issue) return err({ kind: 'unknown_issue', issueId: input.issueId })
    const existing = await checkpoints.artifactByKey(submitKey)
    if (existing) {
      const plan = existing.kind === 'spec' && (await checkpoints.specPath(existing.id, 1))?.note === PLAN_REASON
      return ok({ ...(await written(checkpoints, existing.id, 'replayed', moveOf(issue))), plan })
    }

    const id = deps.ids.next('artifact')
    const at = deps.clock.now()
    const stored = await checkpoints.insertArtifact({
      id,
      key: submitKey,
      issueId: input.issueId,
      kind: submission.kind,
      title: submission.title,
      format: submission.format,
      author: 'lead',
      createdAt: at,
      commentsBy: commentsByOf(submission, at),
    })
    if (!stored) return err({ kind: 'version_conflict', issueId: input.issueId, expected: issue.version })
    await checkpoints.insertRevision({
      artifactId: id,
      n: 1,
      key: key('revision', id, 1),
      blob: blob.value.path,
      sha256: blob.value.sha256,
      bytes: blob.value.bytes,
      note: null,
      createdAt: at,
      filer: input.filer ?? null,
    })
    const unread =
      submission.kind === 'spec'
        ? await replanRefusal(checkpoints, { artifactId: id, revision: 1, content: submission.content })
        : null
    if (unread) return err({ kind: 'invalid', detail: unread })
    const recorded =
      submission.kind === 'spec'
        ? await recordedAsPlan(checkpoints, deps, {
            issue,
            attempt: input.attempt,
            artifactId: id,
            revision: 1,
            content: submission.content,
          })
        : ok(false)
    if (!recorded.ok) return recorded
    const plan = recorded.value
    let move: IssueMove | null = null
    if (waitsForReview(submission.kind) && !plan) {
      const recorded = applied(
        await recordIn(work, deps, {
          issueId: input.issueId,
          key: key('submitted', id, 1),
          event: {
            kind: 'submitted',
            payload: { attempt: input.attempt, artifact: { id, summary: submission.title } },
            actor: 'lead',
          },
        }),
        'submitted',
      )
      if (!recorded.ok) return recorded
      move = moveOf(recorded.value.issue, recorded.value.effects)
    }
    // A Spec is paged by its path pass once it goes to the owner (`checkpoints-specs.ts`); a Concept at once.
    if (submission.kind === 'concept') {
      await checkpoints.planPage(
        reviewPage({
          issue: { id: issue.id, repo: issue.repo },
          link: deepLink(deps.consoleUrl, id),
          artifact: id,
          revision: 1,
          kind: submission.kind,
          title: submission.title,
        }),
        at,
      )
    }
    await placeFiled(checkpoints, id, at)
    return ok({ ...(await written(checkpoints, id, 'applied', move)), plan })
  })
}

/**
 * `factory artifact revise`: a new revision after a verdict of Changes. A Concept or Spec is submitted again (the Issue
 * waits again, the owner is paged for this revision); a Report just gains a revision.
 */
export async function reviseArtifact(
  deps: CheckpointDeps,
  input: {
    artifactId: ArtifactId
    attempt: number | null
    content: unknown
    note: string | null
    filer?: Filer | undefined
  },
): Promise<CheckpointResult<ArtifactWritten>> {
  const content = typeof input.content === 'string' ? input.content : ''
  if (content.trim() === '') {
    return err({ kind: 'missing_field', fields: ['content'], detail: 'a revision needs: content' })
  }
  const blob = await deps.blobs.put(content)
  if (!blob.ok) return blob
  const held = await keepPictures(deps.copies, content)
  return deps.uow.run(async ({ work, checkpoints, later }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const issue = artifact.issueId ? await issueOf(work, artifact.issueId) : null
    if (artifact.issueId && !issue) return err({ kind: 'unknown_issue', issueId: artifact.issueId })
    if (artifact.kind === 'decision') return err({ kind: 'invalid', detail: 'a Decision is not revised: ask again' })
    const unfit = artifact.kind === 'spec' ? specFormRefusal(content, artifact.format) : null
    if (unfit) return err({ kind: 'invalid', detail: unfit })
    const unviewable = viewRefusals(content, artifact.format)
    if (unviewable.length > 0) return err({ kind: 'invalid', detail: unviewable.join('\n') })
    const unloaded = deps.imageHosts
      ? picturesRefusal(content, artifact.format, deps.imageHosts, deps.clock.now(), held)
      : null
    if (unloaded) return err({ kind: 'invalid', detail: unloaded })
    const revisions = await checkpoints.revisions(artifact.id)
    // The same content as the latest revision is the lead sending it again; going back to an older one is a new revision.
    if (revisions.at(-1)?.sha256 === blob.value.sha256) {
      return ok(await written(checkpoints, artifact.id, 'replayed', issue ? moveOf(issue) : null))
    }
    const n = (revisions.at(-1)?.n ?? 0) + 1
    const reviewed = waitsForReview(artifact.kind) && issue !== null
    if (reviewed && input.attempt === null) {
      return err({
        kind: 'missing_field',
        fields: ['attempt'],
        detail: 'a revision of a Concept or Spec needs: attempt (its number is in the brief)',
      })
    }
    const at = deps.clock.now()
    // a revision after his verdict asks him anew: what he put off was the answered one
    const answered = (await checkpoints.verdicts(artifact.id)).some((one) => one.revision === n - 1)
    if (answered) await later.end([artifact.id], at)
    const stored = await checkpoints.insertRevision({
      artifactId: artifact.id,
      n,
      key: key('revise', artifact.id, n),
      blob: blob.value.path,
      sha256: blob.value.sha256,
      bytes: blob.value.bytes,
      note: input.note?.trim() || null,
      createdAt: at,
      filer: input.filer ?? null,
    })
    if (!stored) {
      return issue
        ? err({ kind: 'version_conflict', issueId: issue.id, expected: issue.version })
        : err({ kind: 'invalid', detail: `revision ${n} of ${artifact.id} was written by a concurrent request` })
    }
    const unread =
      artifact.kind === 'spec'
        ? await replanRefusal(checkpoints, { artifactId: artifact.id, revision: n, content })
        : null
    if (unread) return err({ kind: 'invalid', detail: unread })
    // A revision of the lead's plan does not wait either, one that answers the owner's Changes included; one of a Spec its
    // Issue still waits on keeps the wait, and the path pass settles or passes it.
    const recorded =
      reviewed &&
      artifact.kind === 'spec' &&
      issue &&
      input.attempt !== null &&
      !waitingOn(issue, 'review', artifact.id)
        ? await recordedAsPlan(checkpoints, deps, {
            issue,
            attempt: input.attempt,
            artifactId: artifact.id,
            revision: n,
            content,
          })
        : ok(false)
    if (!recorded.ok) return recorded
    const plan = recorded.value
    let move: IssueMove | null = null
    if (reviewed && issue && input.attempt !== null && !plan) {
      const recorded = applied(
        await recordIn(work, deps, {
          issueId: issue.id,
          key: key('submitted', artifact.id, n),
          event: {
            kind: 'submitted',
            payload: { attempt: input.attempt, artifact: { id: artifact.id, summary: artifact.title } },
            actor: 'lead',
          },
        }),
        'submitted',
      )
      if (!recorded.ok) return recorded
      move = moveOf(recorded.value.issue, recorded.value.effects)
    }
    // A Spec revision is paged by its path pass once it goes to the owner (`checkpoints-specs.ts`); a Concept at once.
    if (artifact.kind === 'concept' && issue) {
      await checkpoints.planPage(
        reviewPage({
          issue: { id: issue.id, repo: issue.repo },
          link: deepLink(deps.consoleUrl, artifact.id),
          artifact: artifact.id,
          revision: n,
          kind: artifact.kind,
          title: artifact.title,
        }),
        at,
      )
    }
    return ok({ ...(await written(checkpoints, artifact.id, 'applied', move)), plan })
  })
}

/**
 * Anyone with the artifact open may annotate: the owner, or a lead answering a note. The owner's comment on a Spec its open
 * Issue does not wait on (the lead's plan, Issue 2732) reaches the lead at once as a note; on a Spec under review it comes
 * with his verdict. On a document no open Issue owns it is a message to the agent of its chat (`chatOfDocument`); `his`
 * says it came from the Console, else the message is not his word.
 */
export async function annotateArtifact(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; revision: number | null; author: 'owner' | 'lead'; raw: unknown; his?: boolean },
): Promise<CheckpointResult<ArtifactWritten>> {
  const read = readAnnotation(input.raw)
  if (!read.ok) return read
  const annotation: AnnotationInput = read.value
  const post = input.author === 'owner' ? await deps.chats?.prepare() : null
  let posted = false
  const done = await deps.uow.run<ArtifactWritten, CheckpointError>(async (stores) => {
    const { work, checkpoints } = stores
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const revisions = await checkpoints.revisions(artifact.id)
    const revision = input.revision ?? revisions.at(-1)?.n ?? 0
    if (!revisions.some((candidate) => candidate.n === revision)) {
      return err({ kind: 'invalid', detail: `${artifact.id} has no revision ${revision}` })
    }
    const annotateKey = key(
      'annotate',
      artifact.id,
      revision,
      input.author,
      // the same words on another occurrence (or picture, or spot) are another comment; one made without an occurrence keeps its old key
      digest(
        annotation.image
          ? `image\n${annotation.image.srcHash}\n${annotation.image.occurrence}\n${annotation.image.x ?? ''}\n${annotation.image.y ?? ''}\n${annotation.comment}`
          : annotation.occurrence === null
            ? `${annotation.quote}\n${annotation.comment}`
            : `${annotation.quote}\n${annotation.comment}\n${annotation.occurrence}`,
      ),
    )
    if (await checkpoints.annotationByKey(annotateKey)) {
      return ok(await written(checkpoints, artifact.id, 'replayed', null))
    }
    const annotationId = deps.ids.next('annotation')
    await checkpoints.insertAnnotation({
      id: annotationId,
      key: annotateKey,
      artifactId: artifact.id,
      revision,
      quote: annotation.quote,
      path: annotation.path,
      occurrence: annotation.occurrence,
      prefix: annotation.prefix,
      suffix: annotation.suffix,
      image: annotation.image,
      comment: annotation.comment,
      author: input.author,
      at: deps.clock.now(),
      editedAt: null,
      disposition: null,
      dispositionNote: null,
      disposedAt: null,
      place: null,
    })
    const issue = artifact.issueId ? await issueOf(work, artifact.issueId) : null
    const open = issue !== null && issue.state !== 'closed'
    if (post && !open && artifact.kind !== 'decision' && stores.threads && stores.planning) {
      posted = await post({ threads: stores.threads, planning: stores.planning }, documentOf(artifact, issue), {
        id: commentId(annotationId),
        text: commentText(annotation.comment, {
          artifact: artifact.id,
          title: artifact.title,
          revision,
          annotation: annotationId,
          quote: annotation.quote,
          path: annotation.path,
        }),
        his: input.his ?? false,
        at: deps.clock.now(),
      })
    }
    if (input.author === 'owner' && artifact.kind === 'spec' && open && !waitingOn(issue, 'review', artifact.id)) {
      const comment = annotation.comment.length > 600 ? `${annotation.comment.slice(0, 600)}…` : annotation.comment
      const noted = applied(
        await recordIn(work, deps, {
          issueId: issue.id,
          key: key('noted', 'annotation', annotationId),
          event: {
            kind: 'noted',
            payload: {
              text: `The owner commented on "${artifact.title}" (revision ${revision}): ${comment}. Apply it, then answer it with: factory artifact annotation-reply ${artifact.id} ${annotationId} --disposition applied|deferred|declined --note "..."`,
            },
            actor: 'owner',
          },
        }),
        'noted',
      )
      if (!noted.ok) return noted
    }
    return ok(await written(checkpoints, artifact.id, 'applied', null))
  })
  if (done.ok && posted) deps.chats?.kick()
  return done
}

/** The owner changes the comment of an annotation (not its quote, path or revision). The same comment again is a replay. */
export async function editAnnotation(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; annotationId: string; raw: unknown; his?: boolean },
): Promise<CheckpointResult<ArtifactWritten>> {
  const read = readComment(input.raw)
  if (!read.ok) return read
  let added = false
  const done = await deps.uow.run<ArtifactWritten, CheckpointError>(async ({ checkpoints, threads }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const annotation = await checkpoints.annotation(input.annotationId)
    if (!annotation || annotation.artifactId !== artifact.id) return err(notFound('annotation', input.annotationId))
    if (annotation.author !== 'owner') return err({ kind: 'invalid', detail: 'only the owner edits their own comment' })
    // The replay key follows the words, so the old text can be commented again as a new annotation.
    const editKey = key('annotate-edit', annotation.id, digest(read.value))
    const at = deps.clock.now()
    const changed = await checkpoints.editAnnotation(annotation.id, read.value, editKey, at)
    if (changed && threads) {
      const on = {
        artifact: artifact.id,
        title: artifact.title,
        revision: annotation.revision,
        annotation: annotation.id,
        quote: annotation.quote,
        path: annotation.path,
      }
      added = await changeComment(threads, on, { words: read.value, his: input.his ?? false, at })
    }
    return ok(await written(checkpoints, artifact.id, changed ? 'applied' : 'replayed', null))
  })
  if (done.ok && added) deps.chats?.kick()
  return done
}

/**
 * The lead's answer to one of the owner's annotations: applied, deferred (the note names what it filed) or declined (the
 * note says why). While the Issue is open the lead of its current attempt only, and its ship waits until every
 * annotation has one; on any other document whoever may call the verb. A later reply replaces an earlier one and the
 * same reply again is a replay. It closes the message the comment was sent to a chat as.
 */
export async function replyAnnotation(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; annotationId: string; attempt: number | null; raw: unknown },
): Promise<CheckpointResult<ArtifactWritten & { notice: string | null }>> {
  const read = readDisposition(input.raw)
  if (!read.ok) return read
  const answered = await lookForPlace(deps, input, read.value)
  if (!answered.ok) return answered
  return deps.uow.run(async ({ work, checkpoints, threads }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const annotation = await checkpoints.annotation(input.annotationId)
    if (!annotation || annotation.artifactId !== artifact.id) return err(notFound('annotation', input.annotationId))
    if (annotation.author !== 'owner')
      return err({ kind: 'invalid', detail: "only the owner's annotations are answered" })
    // A standalone artifact, or one of a closed Issue, has no lead and no attempt: whoever may call the verb answers.
    const issue = artifact.issueId ? await issueOf(work, artifact.issueId) : null
    if (artifact.issueId && !issue) return err({ kind: 'unknown_issue', issueId: artifact.issueId })
    const led = issue !== null && issue.state !== 'closed'
    if (led && input.attempt === null) {
      return err({ kind: 'missing_field', fields: ['attempt'], detail: 'an annotation reply needs: attempt' })
    }
    if (led && issue.attempt !== input.attempt) {
      return err({
        kind: 'invalid',
        detail: `attempt ${input.attempt} is not the Issue's current attempt (${issue.attempt}): only its own lead answers`,
      })
    }
    const at = deps.clock.now()
    const changed = await checkpoints.disposeAnnotation(annotation.id, read.value.disposition, read.value.note, at)
    if (threads) await replyToComment(threads, annotation.id, { note: read.value.note || read.value.disposition, at })
    const { revision, place, notice } = answered.value ?? { revision: 0, place: null, notice: null }
    const moved = place ? await checkpoints.placeAnnotation(annotation.id, revision, place) : false
    return ok({ ...(await written(checkpoints, artifact.id, changed || moved ? 'applied' : 'replayed', null)), notice })
  })
}

/** Reads the revisions outside any transaction and looks where the answered comment stands; null when there is nothing to look for. */
async function lookForPlace(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; annotationId: string },
  answer: DispositionInput,
): Promise<CheckpointResult<PlaceAnswer | null>> {
  if (answer.disposition !== 'applied' && answer.now === null) return ok(null)
  const rows = await deps.uow.run(async ({ checkpoints }) =>
    ok({
      artifact: await checkpoints.artifact(input.artifactId),
      annotation: await checkpoints.annotation(input.annotationId),
      revisions: await checkpoints.revisions(input.artifactId),
    }),
  )
  if (!rows.ok) return rows
  const { artifact, annotation, revisions } = rows.value
  const newest = revisions.at(-1)?.n
  // the refusals are the write's: here there is just nothing to look for
  if (!artifact || !annotation || annotation.artifactId !== artifact.id || newest === undefined) return ok(null)
  const docs = await readDocs(deps, artifact.format, revisionsFor(revisions, [annotation], newest))
  return docs.ok ? ok(answeredPlace(annotation, docs.value, newest, answer)) : docs
}

/** The owner removes an annotation. One that is already gone is a replay; one that belongs to another artifact is not found. */
export function deleteAnnotation(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; annotationId: string },
): Promise<CheckpointResult<ArtifactWritten>> {
  return deps.uow.run(async ({ checkpoints, threads }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const annotation = await checkpoints.annotation(input.annotationId)
    if (annotation && annotation.artifactId !== artifact.id) return err(notFound('annotation', input.annotationId))
    const removed = annotation ? await checkpoints.deleteAnnotation(annotation.id) : false
    if (removed && threads) await withdrawComment(threads, input.annotationId, deps.clock.now())
    return ok(await written(checkpoints, artifact.id, removed ? 'applied' : 'replayed', null))
  })
}

/**
 * The owner's verdict on the latest revision of an artifact. On a Concept or Spec the Issue is waiting for it: the
 * verdict is stored and `verdict_given` ends the wait, so the verdict reaches the lead as its next turn in one
 * `note_lead`, once. A note goes to the lead with it as the owner's own words. The first verdict on a revision stands; a
 * repeat is a replay. A Report may carry a verdict (a spike's) and wakes no one.
 *
 * His delegate, the orchestrator (`by: 'orchestrator'`), gives it on a Spec that is no owner gate as its own judgment,
 * recorded as its own. On anything that was his alone (an owner gate's Spec, a Concept, a Report) it relays his word:
 * recorded as the owner's, `relayedBy: 'orchestrator'`. Neither stands against the owner: his own verdict on the same
 * revision replaces it (he reopens it) and the lead hears so.
 */
export async function giveVerdict(
  deps: CheckpointDeps,
  input: {
    /** it came from the Console: a note sent on to a chat is then his word */
    his?: boolean
    artifactId: ArtifactId
    verdict: unknown
    note: string | null
    revision: number | null
    /** `factory`: the verdict a wait that ran out stands for (a flagged Issue's Spec, an artifact its Issue moved past); default the owner */
    by?: VerdictBy
  },
): Promise<CheckpointResult<ArtifactWritten & { verdict: VerdictRecord }>> {
  const verdict = VERDICTS.find((candidate) => candidate === input.verdict)
  if (!verdict) {
    const field = `verdict (${VERDICTS.join(', ')})`
    return err({ kind: 'missing_field', fields: [field], detail: `a verdict needs: ${field}` })
  }
  const post = input.note?.trim() && input.by !== 'factory' ? await deps.chats?.prepare() : null
  let posted = false
  const done = await deps.uow.run<ArtifactWritten & { verdict: VerdictRecord }, CheckpointError | PortError>((stores) =>
    verdictIn(stores, deps, {
      artifactId: input.artifactId,
      verdict,
      note: input.note,
      revision: input.revision,
      by: input.by ?? 'owner',
      ...(post ? { chat: { post, his: input.his ?? false, posted: () => (posted = true) } } : {}),
    }),
  )
  if (done.ok && posted) deps.chats?.kick()
  return done
}

export type VerdictBy = VerdictRecord['by']

const verdictWho = (by: VerdictBy, reopens: boolean, relayed: boolean): string => {
  if (reopens) return "The owner reopened his delegate's verdict with his own"
  if (relayed) return "The owner's verdict, relayed by the orchestrator"
  if (by === 'factory') return 'No verdict from the owner'
  if (by === 'orchestrator')
    return "The owner's delegate (the orchestrator) gave this verdict on his behalf; he can reopen it with his own"
  return "The owner's verdict"
}

/** Whether a verdict of the orchestrator relays the owner's word: anything but a Spec that is no owner gate is his alone. */
async function relaysOwner(
  checkpoints: CheckpointStores['checkpoints'],
  artifact: { id: ArtifactId; kind: string },
  revision: number,
): Promise<boolean> {
  if (artifact.kind !== 'spec') return true
  const spec = await checkpoints.lockSpecRevision(artifact.id, revision, { lock: false })
  return spec?.origin.gate ?? false
}

/** A verdict inside a transaction the caller holds: the path pass gives its looks_good with its own record in one. */
export async function verdictIn(
  { work, checkpoints, threads, planning }: CheckpointStores,
  deps: CheckpointDeps,
  input: {
    /** sends his note on a document no open Issue owns to the agent of its chat */
    chat?: { post: PostToChat; his: boolean; posted: () => void }
    artifactId: ArtifactId
    verdict: Verdict
    note: string | null
    revision: number | null
    by: VerdictBy
  },
): Promise<CheckpointResult<ArtifactWritten & { verdict: VerdictRecord }>> {
  // With notes is retired as a word: the API and the CLI still accept it, and it is stored as Looks good.
  const verdict: Verdict = input.verdict === 'with_notes' ? 'looks_good' : input.verdict
  {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    if (artifact.kind === 'decision') {
      return err({ kind: 'invalid', detail: 'a Decision is answered, not given a verdict' })
    }
    const revisions = await checkpoints.revisions(artifact.id)
    const latest = revisions.at(-1)?.n ?? 0
    const revision = input.revision ?? latest
    if (revision !== latest) {
      return err({
        kind: 'invalid',
        detail: `revision ${revision} is not the latest (${latest}): give the verdict on the latest`,
      })
    }
    const verdictKey = key('verdict', artifact.id, revision)
    const existing = await checkpoints.verdictByKey(verdictKey)
    const issue = artifact.issueId ? await issueOf(work, artifact.issueId) : null
    if (artifact.issueId && !issue) return err({ kind: 'unknown_issue', issueId: artifact.issueId })
    const relayed = input.by === 'orchestrator' && (await relaysOwner(checkpoints, artifact, revision))
    const by: VerdictBy = relayed ? 'owner' : input.by
    const relayedBy = relayed ? ('orchestrator' as const) : null
    const reopens =
      input.by === 'owner' && existing !== null && (existing.by === 'orchestrator' || Boolean(existing.relayedBy))
    if (existing && !reopens) {
      return ok({
        ...(await written(checkpoints, artifact.id, 'replayed', issue ? moveOf(issue) : null)),
        verdict: existing,
      })
    }

    const at = deps.clock.now()
    const note = input.note?.trim() || null
    const record: VerdictRecord = { artifactId: artifact.id, revision, verdict, note, at, by, relayedBy }
    if (reopens) {
      const replaced = await checkpoints.replaceDelegatedVerdict(record)
      if (!replaced)
        return err({ kind: 'invalid', detail: `the verdict of ${artifact.id} revision ${revision} changed meanwhile` })
    } else await checkpoints.insertVerdict({ ...record, key: verdictKey })
    const unowned = !issue || issue.state === 'closed'
    if (input.chat && note && by === 'owner' && unowned && threads && planning) {
      const sent = await input.chat.post({ threads, planning }, documentOf(artifact, issue), {
        id: verdictMessageId(artifact.id, revision, reopens),
        text: pageText(note, [
          `document: ${artifact.title}`,
          `artifact: ${artifact.id}, revision ${revision}`,
          `verdict: ${labelOf[verdict]}`,
        ]),
        his: input.chat.his && relayedBy === null,
        at,
      })
      if (sent) input.chat.posted()
    }
    let move: IssueMove | null = null
    const verdictNote = async (): Promise<Result<unknown, CheckpointError | PortError>> => {
      if (!artifact.issueId) return ok(null)
      const open = (await checkpoints.annotations(artifact.id)).filter(
        (a) => a.author === 'owner' && a.disposition === null,
      )
      if (!reopens && by !== 'orchestrator' && !note && verdict !== 'changes' && open.length === 0) return ok(null)
      const comments =
        verdict === 'looks_good' && open.length > 0
          ? ` Apply ${open.length === 1 ? 'his open comment' : `his ${open.length} open comments`} as you build and answer each with factory artifact annotation-reply (${Math.min(open.length, OPEN_COMMENTS_INLINE)} quoted here, the rest are in the artifact):${open
              .slice(0, OPEN_COMMENTS_INLINE)
              .map((a) => ` on "${clip(a.quote, 60)}": ${clip(a.comment, 200)}`)
              .join(';')}.`
          : ''
      // A lead note is cut at 4000 characters. The pointer comes first (it carries everything in full), his note is clipped to
      // NOTE_INLINE, and six comments of at most 60 + 200 characters follow: the budget always holds all three.
      const text = `${verdictWho(by, reopens, relayed)} on "${artifact.title}" (revision ${revision}): ${labelOf[verdict]}. Read it with: factory artifact show ${artifact.id}.${note ? ` ${clip(note, NOTE_INLINE)}.` : ''}${comments}`

      return applied(
        await recordIn(work, deps, {
          issueId: artifact.issueId,
          key: reopens
            ? key('noted', 'verdict', artifact.id, revision, 'reopened')
            : key('noted', 'verdict', artifact.id, revision),
          event: { kind: 'noted', payload: { text }, actor: by },
        }),
        'noted',
      )
    }
    if (reopens) {
      // his delegate's verdict already ended the wait: a lead still on the Issue only hears that he took it back, and a closed Issue has none
      const noted = issue?.state === 'closed' ? ok(null) : await verdictNote()
      if (!noted.ok) return noted
    } else if (issue && artifact.issueId && waitsForReview(artifact.kind) && waitingOn(issue, 'review', artifact.id)) {
      const noted = await verdictNote()
      if (!noted.ok) return noted
      const recorded = applied(
        await recordIn(work, deps, {
          issueId: artifact.issueId,
          key: key('verdict_given', artifact.id, revision),
          event: {
            kind: 'verdict_given',
            payload: { artifact: artifact.id, verdict, ...(relayedBy ? { relayedBy } : {}) },
            actor: by,
          },
        }),
        'verdict_given',
      )
      if (!recorded.ok) return recorded
      move = moveOf(recorded.value.issue, recorded.value.effects)
    } else if (issue && artifact.kind === 'spec' && issue.state !== 'closed' && by !== 'factory') {
      // the lead's plan (Issue 2732): no wait to end, but his (or his delegate's) verdict reaches the lead as a note all the
      // same; the factory's own withdrawal of a wait the Issue moved past tells a working lead nothing
      const noted = await verdictNote()
      if (!noted.ok) return noted
    }
    await checkpoints.cancelPages(artifact.id, at)
    return ok({ ...(await written(checkpoints, artifact.id, 'applied', move)), verdict: record })
  }
}

export interface ArtifactDetail {
  artifact: ArtifactRecord
  revisions: RevisionRecord[]
  /** the revision shown, and its content */
  revision: number
  content: string
  /** the hosts the Console loads Markdown pictures from */
  imageHosts: readonly string[]
  /** the pictures the revision links from those hosts, and where each copy is served */
  pictures: { hash: string; path: string | null }[]
  /** every annotation, placed (`now`) or not in the revision shown; an unanchored one is the "Unanchored" group */
  annotations: { annotation: AnnotationRecord; anchor: Anchor; now: Place | null; state: CommentState | null }[]
  verdicts: VerdictRecord[]
  links: IssueId[]
}

/** An artifact with one revision's content and its annotations sorted into anchored and "Unanchored" by that content. */
export async function showArtifact(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; revision: number | null; inlined?: boolean },
): Promise<CheckpointResult<ArtifactDetail>> {
  const rows = await deps.uow.run(async ({ checkpoints, threads }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err(notFound('artifact', input.artifactId))
    const revisions = await checkpoints.revisions(artifact.id)
    const shown = input.revision ?? revisions.at(-1)?.n ?? 0
    return ok({
      artifact,
      revisions,
      shown,
      annotations: await Promise.all(
        (await checkpoints.annotations(artifact.id)).map(async (annotation) => ({
          annotation,
          state: threads ? await commentState(threads, annotation.id) : null,
        })),
      ),
      verdicts: await checkpoints.verdicts(artifact.id),
      links: (await checkpoints.artifactLinks([artifact.id])).get(artifact.id) ?? [],
    })
  })
  if (!rows.ok) return rows
  const { artifact, revisions, annotations, verdicts, links, shown } = rows.value
  const revision = revisions.find((candidate) => candidate.n === shown)
  if (!revision) return err({ kind: 'invalid', detail: `${artifact.id} has no revision ${shown}` })
  const content = await deps.blobs.get(revision.blob)
  if (!content.ok) return content
  const docs = await readDocs(
    deps,
    artifact.format,
    revisionsFor(
      revisions,
      annotations.map((a) => a.annotation),
      revision.n,
    ),
    {
      n: revision.n,
      content: content.value,
    },
  )
  if (!docs.ok) return docs
  return ok({
    artifact,
    revisions,
    revision: revision.n,
    // the Console's frame loads `data:` pictures only, so it asks for an HTML artifact with the copies inlined
    content:
      input.inlined && artifact.format === 'html' ? await inlinedHtml(deps.copies, content.value) : content.value,
    imageHosts: deps.imageHosts ?? [],
    pictures: await picturesOf(deps.copies, content.value),
    annotations: annotations.map(({ annotation, state }) => {
      const { anchored, now } = placeComment(annotation, annotation.place, docs.value, revision.n)
      return { annotation, state, anchor: anchored ? ('anchored' as const) : ('unanchored' as const), now }
    }),
    verdicts,
    links,
  })
}

/** The bytes of a held picture copy by its stored name. */
export async function showPicture(deps: CheckpointDeps, name: string): Promise<CheckpointResult<Uint8Array>> {
  if (!deps.copies) return err(notFound('picture', name))
  return deps.copies.read(name)
}

/** One entry of the artifact list: the artifact and what the list says about it. */
export interface ListedArtifact {
  artifact: ArtifactRecord
  links: IssueId[]
  changed: ChangedSinceSeen
  /** the revision the owner had seen at his mark; null while he has not looked */
  readRevision: number | null
  stats: ArtifactStats
}

/**
 * Artifacts newest first, each with the Issues it is linked to, what changed since the owner last looked, its revisions and the comments waiting;
 * `issueId` matches the owner and the links.
 */
export function listArtifacts(
  deps: CheckpointDeps,
  filter: {
    issueId?: IssueId
    kind?: ArtifactKind
    format?: Format
    title?: string
    plan?: string
    chat?: { thread: number; open: readonly { name: string; repo: string }[] }
    retired?: boolean
    byOpened?: boolean
    before?: ArtifactId
    limit: number
  },
): Promise<CheckpointResult<ListedArtifact[]>> {
  return deps.uow.run(async ({ checkpoints }) => {
    // an unknown cursor would read as the end of the list
    if (filter.before && !(await checkpoints.artifact(filter.before))) return err(notFound('artifact', filter.before))
    const artifacts = await checkpoints.artifacts(filter)
    const ids = artifacts.map((artifact) => artifact.id)
    const links = await checkpoints.artifactLinks(ids)
    const marks = await checkpoints.seenMarks(ids)
    const facts = await checkpoints.artifactChanges([...marks.keys()])
    const stats = await checkpoints.artifactStats(ids)
    return ok(
      artifacts.map((artifact) => ({
        artifact,
        links: links.get(artifact.id) ?? [],
        changed: changedSince(marks.get(artifact.id) ?? null, facts.get(artifact.id) ?? []),
        readRevision: marks.get(artifact.id)?.revision ?? null,
        stats: stats.get(artifact.id) ?? { revisionCount: 0, latestRevisionAt: null, openComments: 0 },
      })),
    )
  })
}

// ---------------------------------------------------------------------------------------------------------------------
// Errands

/** The rule behind each refusal of an Errand's raise or request, kept beside the error so its shape stays the one every caller reads. */
const refusedBy = new WeakMap<object, { rule: string; word: string | null }>()

/**
 * A refusal made by a rule of an Errand's shape: the same `invalid` error, and the rule's name for the count. `word` is the
 * standing word that answered it, so its uses are counted.
 */
function refusal(rule: string, detail: string, word: string | null = null) {
  const error = { kind: 'invalid' as const, detail }
  refusedBy.set(error, { rule, word })
  return err(error)
}

/**
 * Counts an Errand a rule refused when it was raised or requested, after its transaction ended (a refusal inside it rolls
 * back with it): the share the rules turn away is a part of the Errand KPI (`errands_refused_by_rule_share`). The answer is unchanged.
 */
async function countRefusal<T>(
  deps: CheckpointDeps,
  result: CheckpointResult<T>,
  source: string | null,
): Promise<CheckpointResult<T>> {
  if (result.ok) return result
  const refused = refusedBy.get(result.error)
  if (refused === undefined) return result
  // the count is a figure, not the answer: a database error here must not hide the refusal from the one asked
  await deps.uow
    .run(async ({ errands }) => {
      await errands.insertErrandRefusal({ at: deps.clock.now(), rule: refused.rule, source, word: refused.word })
      return ok(null)
    })
    .catch(() => null)
  return result
}

/** The refusal of a need the owner turned back within the hold, or null. */
/** Whether this caller may `errand return` that Errand: a refusal names the command only then. */
async function mayReturn(
  errands: Pick<ErrandStore, 'errand' | 'joinsOf'>,
  id: ErrandId,
  returner: Returner,
): Promise<boolean> {
  const errand = await errands.errand(id)
  if (!errand) return false
  const mine =
    returner.kind === 'lead' &&
    (errand.issueId === returner.issueId ||
      (await errands.joinsOf(id)).some((join) => join.issueId === returner.issueId))
  return returnRefusal(errand, returner, mine) === null
}

async function declinedRefusal(
  errands: Pick<ErrandStore, 'declinedMatch' | 'errand' | 'joinsOf'>,
  permissions: Pick<PermissionStore, 'endedWord'>,
  matchKey: string | null,
  now: Date,
  thing: string | null,
  returner: Returner | null,
  joinerRepo: string | null,
): Promise<string | null> {
  if (matchKey === null) return null
  const declined = await errands.declinedMatch(matchKey, new Date(now.getTime() - DECLINE_HOLD_MS), thing, joinerRepo)
  if (declined === null) return null
  // that turn-back gave a standing word which has ended or was taken back: nothing of it holds the next ask
  if (declined.id && (await permissions.endedWord(declined.id))) return null
  // a joiner that may not read that Errand is held the same, without its note or its id
  if (!declined.readable) return refuseDeclined({ at: declined.at, note: '' }, now)
  const named = returner && declined.id && (await mayReturn(errands, declined.id, returner))
  return refuseDeclined({ ...declined, id: named ? declined.id : undefined }, now)
}

/**
 * The refusal of a need whose Errand the owner answered lately: the same command, need key or whole ask. A request key the
 * answered one did not carry says it is another need (a request's match key holds no key of its own).
 */
async function answeredRefusal(
  errands: Pick<ErrandStore, 'answeredMatch' | 'errand' | 'joinsOf'>,
  matchKey: string | null,
  now: Date,
  joinerRepo: string | null,
  requestKey: string | null,
  thing: string | null,
  returner: Returner | null,
): Promise<string | null> {
  if (matchKey === null) return null
  const since = new Date(now.getTime() - RECENT_DONE_MS)
  const answered = await errands.answeredMatch({ matchKey, since, joinerRepo, thing })
  if (!answered || (requestKey !== null && answered.requestKey !== requestKey)) return null
  if (!returner || !(await mayReturn(errands, answered.id, returner))) return recentlyDoneRefusal(answered)
  return `${recentlyDoneRefusal(answered)} If you tried and it cannot be done: \`factory errand return ${answered.id} --tried "<what you ran and what it said>"\`.`
}

const factsOf = (errand: ErrandRecord): NeedFacts => ({
  summary: errand.summary,
  detail: errand.detail,
  command: errand.command,
  // the words of either, for the references they share
  check: errand.doneWhen ?? errand.checkCommand,
  need: errand.need,
  key: errand.requestKey ?? needKeyOf(errand.matchKey),
})

/**
 * The Errand a new one is the same need as although no command, check, need key or ask is equal (they name the same
 * paths, refs and quoted checks, `sameNeed`): an open one, which the new one folds into, and the newest one marked done
 * within `RECENT_DONE_MS`, which turns it back (unless the new one runs the same command, that is a new run, or states
 * a need key or request key). By words and fields only.
 */
async function similarNeed(
  errands: Pick<ErrandStore, 'similarNeeds'>,
  facts: NeedFacts,
  thing: string | null,
  joinerRepo: string | null,
  now: Date,
): Promise<{ open: ErrandRecord | null; done: ErrandRecord | null }> {
  const found = await errands.similarNeeds({ joinerRepo, since: new Date(now.getTime() - RECENT_DONE_MS) })
  const same = found.filter((errand) => !differentThings(errand.thing, thing) && sameNeed(factsOf(errand), facts))
  // the same command run again is a new run, not the one that was done
  const reRun = (errand: ErrandRecord): boolean =>
    facts.command !== null &&
    errand.command !== null &&
    normalizeCommand(errand.command) === normalizeCommand(facts.command)
  // a key of its own says the lead means another need than the one that was done; `sameNeed` has already left the done
  // ones that carry a key out, this leaves out the ones without
  const done = same.find((errand) => errand.doneAt !== null && !reRun(errand))
  return {
    open: same.findLast((errand) => errand.doneAt === null) ?? null,
    done: facts.key === null ? (done ?? null) : null,
  }
}

/** How many open Errands of the same need a raise that joined nothing is shown. */
const OPEN_SHOWN = 5

/** The open Errands the joiner may read (the visibility of `openMatching`), newest first. */
export async function openFor(
  errands: Pick<ErrandStore, 'similarNeeds'>,
  joinerRepo: string | null,
  now: Date,
): Promise<ErrandRecord[]> {
  const found = await errands.similarNeeds({ joinerRepo, since: now })
  return found.filter((errand) => errand.doneAt === null)
}

/**
 * The oldest open Errand for the same `--thing`, where the kind has one step, else the oldest with the same `--about`
 * words that names no other thing; never one that would have his hands run another command.
 */
function sameMatter(
  open: readonly ErrandRecord[],
  matter: { thing: string | null; about: string | null; command: string | null },
): ErrandRecord | null {
  const { thing, about, command } = matter
  const joinable = open.filter((errand) => !differentCommands(errand.command, command))
  const byThing = thingNamesOneStep(thing) ? joinable.findLast((errand) => errand.thing === thing) : undefined
  if (byThing) return byThing
  if (about === null) return null
  return joinable.findLast((errand) => errand.about === about && !differentThings(errand.thing, thing)) ?? null
}

const ofNeed = (open: readonly ErrandRecord[], need: Need | null): ErrandRecord[] =>
  need === null ? [] : open.filter((errand) => errand.need === need)

const recentlyDoneRefusal = (done: ErrandRecord): string =>
  refuseRecentlyDone({
    id: done.id,
    doneAt: done.doneAt ?? done.raisedAt,
    closedBy: done.closedBy,
    doneNote: done.doneNote,
    answered: done.answered ?? false,
  })

export interface ErrandWritten {
  /** `joined`: an open Errand is the same need (command, check, need key, ask or step URL), and the Issue waits on it instead of raising its own */
  result: 'applied' | 'replayed' | 'joined'
  errand: ErrandRecord
  issue: IssueMove | null
  /** a raise whose check did not exit 0 on its first run, with what the lead does about it */
  check?: FirstCheck
  /** a raise that joined nothing: the open Errands with the same need it could join instead, at most five */
  open?: ErrandRecord[]
  /** a raise that joined nothing and named no thing with `--about` */
  unnamed?: boolean
  /** a `--thing` of a kind the factory does not know: it is stored as given */
  notice?: string
  /** the standing word a turn-back with `self` left */
  permission?: PermissionId
}

/** The first run of a new Errand's check that did not say "still needed". */
export interface FirstCheck {
  exit: number | null
  output: string
  next: string
}

/** The answer for a bare reachability probe that passes at the raise: the desk pass closes it and tells its Issue, so the lead does nothing. */
const PROBE_PASSES_NEXT =
  'The check passes, so this Errand closes on the desk pass, which tells its Issue. Nothing to do.'

/** How long a raise or a request waits for its check's first run before it answers: under the callers' timeouts (the CLI's 10 s). */
const FIRST_CHECK_ANSWER_MS = 8_000

/** What a raise or a request hears when its `doneWhen` already exits 0. */
const DONE_ALREADY =
  'this is done already, go on: its --done-when exited 0, so no Errand was raised and nothing waits for one'

/**
 * Asks `doneWhen` before anything is stored, outside any transaction. `run` is null when there is none or it did not
 * answer within the time a raise waits; the raise then goes on as usual.
 */
async function askDone(
  deps: CheckpointDeps,
  doneWhen: string | null,
): Promise<{ done: boolean; run: CheckRun | null }> {
  if (doneWhen === null) return { done: false, run: null }
  let timer: ReturnType<typeof setTimeout> | undefined
  const run = await Promise.race([
    deps.checks.run(doneWhen),
    new Promise<null>((late) => (timer = setTimeout(late, deps.checkAnswerMs ?? FIRST_CHECK_ANSWER_MS, null))),
  ])
  clearTimeout(timer)
  const done =
    run !== null && errandVerdict(run, { doneWhen, checkCommand: null, checkNeededAt: null }) === 'not_needed'
  return { done, run }
}

/** What a lead does about an Errand whose check proves nothing. */
const checkNext = (id: ErrandId): string =>
  `If the check is wrong or the step is not needed, close this Errand (\`factory errand done ${id} --outcome not_needed --note "<why>"\`) and raise it again with a working --done-when (exit 0 means done) under a new --call (without one the same summary answers with the closed Errand).`

/**
 * The Errand's check cannot answer (a command in it is not found, or it exits non-zero having never exited 0): the lead whose
 * Issue waits on it, and every Issue that joined it, get it once as a note on their record (a waiting lead reads it at its
 * next turn; it does not wake it), so the check is fixed or the Errand raised again. The owner reads the same words as the
 * Errand's check note on Yours. A request has no lead; its note is its asker's.
 */
export async function tellCheckBroken(
  deps: CheckpointDeps,
  errand: ErrandRecord,
  line: string,
): Promise<CheckpointResult<null>> {
  return deps.uow.run<null, CheckpointError>(async (stores) => {
    const said = `The check of your Errand "${errand.summary}" is broken (${line}): it cannot say whether the Errand is still needed, so it stays open until the owner marks it done. ${checkNext(errand.id)}`
    const tell = async (issueId: IssueId): Promise<Result<unknown, CheckpointError>> => {
      const noted = await recordIn(stores.work, deps, {
        issueId,
        key: key('noted', 'check_broken', errand.id, issueId),
        event: { kind: 'noted', payload: { text: said }, actor: 'factory' },
      })
      // told already is not a failure
      return noted.ok && noted.value.result === 'replayed' ? noted : applied(noted, 'noted')
    }
    if (errand.issueId) {
      const issue = await issueOf(stores.work, errand.issueId)
      if (issue && waitingOn(issue, 'errand', errand.id)) {
        const told = await tell(errand.issueId)
        if (!told.ok) return told
      }
    }
    const joined = await eachJoined(stores, errand, tell)
    return joined.ok ? ok(null) : joined
  })
}

/**
 * Runs a newly stored Errand's check once, outside any transaction: exit 0 is what lets it close the Errand later. Whatever
 * it answers, the Errand stands. A check slower than `FIRST_CHECK_ANSWER_MS` goes on and is recorded without the answer.
 * An Errand with a `doneWhen` is not run again: `asked` is the answer it gave before the Errand was stored, or null when it
 * gave none in time, and `check` is not run beside it.
 */
async function firstCheck(
  deps: CheckpointDeps,
  stored: ErrandRecord,
  asked: CheckRun | null,
): Promise<{ errand: ErrandRecord; check: FirstCheck | null }> {
  const command = probeOf(stored)
  if (command === null || (stored.doneWhen !== null && asked === null)) return { errand: stored, check: null }
  let ran: CheckRun | null = null
  const running = runCheck(
    {
      uow: deps.uow,
      clock: deps.clock,
      checks: { run: async (line) => (ran = asked ?? (await deps.checks.run(line))) },
      // a probe that answers at the raise ends nothing here: closing also has to tell the Issue, which the desk pass does
      ...(stored.issueId ? { resolve: async () => false } : {}),
      broken: async (errand, line) => {
        await tellCheckBroken(deps, errand, line)
      },
    },
    stored,
    { kept: 0, checkedOut: 0, unrunnable: 0, problems: [] },
  ).catch((cause: unknown) => {
    reportLine(
      'error',
      `errands: the first check of ${stored.id} failed: ${String(cause)}`,
      'checkpoints.first_check_failed',
      {
        ref: stored.id,
      },
    )
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([running, new Promise<void>((done) => (timer = setTimeout(done, FIRST_CHECK_ANSWER_MS)))])
  clearTimeout(timer)
  const after = await deps.uow.run(async ({ errands }) => ok(await errands.errand(stored.id)))
  const errand = (after.ok ? after.value : null) ?? stored
  // read through a call: the assignment happens inside the runner, which the compiler does not follow
  const run = ((): CheckRun | null => ran)()
  if (run === null) return { errand, check: null }
  const verdict = errandVerdict(run, stored)
  if (verdict === 'needed') return { errand, check: null }
  // a bare probe that passes is not a check to close and raise again: the desk pass closes its Errand and tells the Issue
  const next = isReachabilityProbe(command) && verdict === 'not_needed' ? PROBE_PASSES_NEXT : checkNext(stored.id)
  return { errand, check: { exit: run.exit, output: run.output, next } }
}

export interface ErrandRaising {
  issueId: IssueId
  attempt: number
  raw: unknown
  call?: string
  /** the steward raises one for a stall only a person's hands can end: the version it saw, checked again in the transaction */
  stall?: { version: number }
}

/**
 * `factory errand raise`: the lead needs the owner's hands, or the steward does for a stall. The Issue waits; the screen
 * (`checkpoints-errands.ts`) decides whether it reaches the owner.
 */
export async function raiseErrand(
  deps: CheckpointDeps,
  input: ErrandRaising,
): Promise<CheckpointResult<ErrandWritten>> {
  const admitted = await countRefusal(deps, admitRaise(deps, input), null)
  if (!admitted.ok) return admitted
  // a repeat of a raise that is stored is a replay, whatever its `doneWhen` says by now
  const errandKey = raiseKey(input, admitted.value.summary)
  const stored = await deps.uow.run(async ({ errands }) =>
    ok((await errands.joinedErrand(errandKey)) ?? (await errands.errandByKey(errandKey))),
  )
  if (!stored.ok) return stored
  // a steward's Errand runs nothing (`asWordsOnly`)
  const asked = await askDone(deps, input.stall || stored.value ? null : admitted.value.doneWhen)
  if (asked.done) return countRefusal(deps, refusal('already_done', DONE_ALREADY), null)
  const raised = await countRefusal(deps, await raiseChecked(deps, input, admitted.value), null)
  if (!raised.ok || raised.value.result !== 'applied') return raised
  const { errand, check } = await firstCheck(deps, raised.value.errand, asked.run)
  const notice = thingNotice(errand.thing)
  return ok({ ...raised.value, errand, ...(check ? { check } : {}), ...(notice ? { notice } : {}) })
}

/** The raise as read, or why its shape refuses it, before anything runs or is stored. */
function admitRaise(deps: CheckpointDeps, input: ErrandRaising): CheckpointResult<ErrandRaised> {
  const read = readErrand(input.raw)
  if (!read.ok) return read
  // `tried` is the gate's, never stored: the rule screen reads the stored detail as the ask, and what was run first is not.
  // the host's own work and an empty place are refused before an Issue waits (`domains/errands/errand.ts`)
  const refused = raiseRefusal(read.value, deps.macbookSsh ?? null)
  return refused ? refusal(refused.rule, refused.detail) : read
}

/** A command for the mini reaches him only with the attempt quoted: he reads it with the Errand. */
function attemptOf(
  asked: { command: string | null; tried?: string | null },
  who: string,
  at: Date,
): Pick<ErrandRecord, 'exchange'> {
  if (asked.command === null || miniPart(asked.command) === null || !asked.tried) return {}
  return { exchange: [{ who, at: at.toISOString(), words: `I tried: ${scrub(asked.tried)}` }] }
}

async function raiseChecked(
  deps: CheckpointDeps,
  input: ErrandRaising,
  asked: ErrandRaised,
): Promise<CheckpointResult<ErrandWritten>> {
  if (asked.command === null && deps.queuedAsks) {
    const queued = await deps.queuedAsks(issueNumber(input.issueId))
    if (queued.length > 0) return refusal('queued_ask', refuseQueuedAsk(queued))
  }
  // here, where every steward raise passes, and not at its caller: from this line on there is nothing to run
  const read = input.stall ? asWordsOnly(asked) : asked
  const { summary, detail } = read
  let { thing } = read
  // an Issue one alert filed is about that alert; with several, none of them is the thing
  if (thing === null && deps.alertSubjects) {
    const subjects = await deps.alertSubjects(input.issueId)
    if (!subjects.ok) return subjects
    const [subject, ...others] = subjects.value
    if (subject !== undefined && others.length === 0) thing = alertThingOf(subject)
  }
  return deps.uow.run(async ({ work, checkpoints, errands }) => {
    const issue = await issueOf(work, input.issueId)
    if (!issue) return err({ kind: 'unknown_issue', issueId: input.issueId })
    const errandKey = raiseKey(input, summary)
    // before the matching and the replays, which would answer the caller's own Errand as a repeat
    if (read.join !== null && !input.stall) {
      return joinNamed({ work, checkpoints, errands }, deps, {
        issue,
        raising: input,
        errandKey,
        named: read.join,
        command: read.command,
      })
    }
    // a repeat of a raise that joined: the same Errand again
    const earlier = await errands.joinedErrand(errandKey)
    if (earlier) return ok<ErrandWritten>({ result: 'replayed', errand: earlier, issue: moveOf(issue) })
    const existing = await errands.errandByKey(errandKey)
    if (existing) return ok<ErrandWritten>({ result: 'replayed', errand: existing, issue: moveOf(issue) })
    if (input.stall && issue.version !== input.stall.version) {
      return err({ kind: 'version_conflict', issueId: input.issueId, expected: input.stall.version })
    }
    const actor = input.stall ? 'steward' : 'lead'

    // the same command, check, need key, ask or step URL as an open Errand: the Issue waits on that one, and the owner is paged once
    const matchKey = matchKeyOf({ repo: issue.repo, needKey: read.needKey, command: read.command, summary })
    const exact = await errands.openMatching({
      command: read.command,
      check: read.check,
      doneWhen: read.doneWhen,
      matchKey,
      anyRepoKey: anyRepoKeyOf(matchKey),
      joinerRepo: issue.repo,
      urls: read.command === null ? stepUrlsOf(detail) : [],
      thing,
    })
    // else the same thing by `--thing` or `--about`
    const need = needOf(read, read.need)
    const about = aboutKeyOf(read.about)
    const visible = ofNeed(await openFor(errands, issue.repo, deps.clock.now()), need)
    const matched = exact ?? sameMatter(visible, { thing, about, command: read.command })
    // else the same words under other keys, from another source: an open Errand is joined, one marked done lately turns it back
    const like = matched
      ? { open: null, done: null }
      : await similarNeed(
          errands,
          {
            summary,
            detail,
            command: read.command,
            check: read.doneWhen ?? read.check,
            need: read.need,
            key: read.needKey,
          },
          thing,
          issue.repo,
          deps.clock.now(),
        )
    let same = matched ?? like.open
    // the Errand before the Issue, the order of every close; one closed since it was read is no match any more
    // an open return with no wait is waited for here too, so its close is serialised the same way
    if (same && (same.issueId !== input.issueId || same.unwaited) && (await errands.lockErrand(same.id))?.doneAt)
      same = null
    if (same) {
      if (same.issueId === input.issueId) {
        // a return that records no wait is open beside the Issue: its lead raising the same need waits on it now
        if (!same.unwaited || issue.state !== 'working' || input.stall)
          return ok<ErrandWritten>({ result: 'replayed', errand: same, issue: moveOf(issue) })
        const waited = applied(
          await recordIn(work, deps, {
            issueId: input.issueId,
            key: key('errand_raised', same.id, input.issueId, input.attempt),
            event: {
              kind: 'errand_raised',
              payload: { attempt: input.attempt, errand: { id: same.id, summary: same.summary } },
              actor,
            },
          }),
          'errand_raised',
        )
        if (!waited.ok) return waited
        await errands.recordExchange(same.id, same.exchange ?? [], false)
        await pageJoined({ work, checkpoints, errands }, deps.consoleUrl, same.id, deps.clock.now())
        return ok<ErrandWritten>({
          result: 'joined',
          errand: { ...same, unwaited: undefined },
          issue: moveOf(waited.value.issue, waited.value.effects),
        })
      }
      const at = deps.clock.now()
      const joined = applied(
        await recordIn(work, deps, {
          issueId: input.issueId,
          key: key('errand_raised', same.id, input.issueId, input.attempt),
          event: {
            kind: 'errand_raised',
            payload: { attempt: input.attempt, errand: { id: same.id, summary: same.summary } },
            actor,
          },
        }),
        'errand_raised',
      )
      if (!joined.ok) return joined
      await errands.joinErrand({
        errandId: same.id,
        issueId: input.issueId,
        attempt: input.attempt,
        joinedAt: at,
        key: errandKey,
      })
      await pageJoined({ work, checkpoints, errands }, deps.consoleUrl, same.id, at)
      return ok<ErrandWritten>({
        result: 'joined',
        errand: same,
        issue: moveOf(joined.value.issue, joined.value.effects),
      })
    }

    // his standing "do it yourself" for this need and matter, before the hold of one turn-back: one answer, not two
    const under = input.stall ? null : (read.under ?? null)
    const words =
      input.stall || !takesStandingWord(need)
        ? []
        : await checkpoints.permissions.openHands(need, mattersOf({ thing, about, matchKey }), issue.repo)
    const standing = standingRefusal(words, under, read.tried)
    if (standing) return refusal('standing_word', standing, under === null ? (words[0]?.id ?? null) : null)
    const word = words.find((candidate) => candidate.id === under)

    // the owner turned this need back not long ago: his note is the answer, nothing is raised
    if (!word) {
      const asking: Returner = { kind: 'lead', issueId: input.issueId }
      const held = await declinedRefusal(
        errands,
        checkpoints.permissions,
        matchKey,
        deps.clock.now(),
        thing,
        asking,
        issue.repo,
      )
      if (held) return refusal('declined', held)
      const answer = await answeredRefusal(errands, matchKey, deps.clock.now(), issue.repo, null, thing, asking)
      if (answer) return refusal('recently_done', answer)
    }
    if (like.done) return refusal('recently_done', recentlyDoneRefusal(like.done))

    const id = deps.ids.next('errand')
    const recorded = applied(
      await recordIn(work, deps, {
        issueId: input.issueId,
        key: key('errand_raised', id),
        event: {
          kind: 'errand_raised',
          payload: { attempt: input.attempt, errand: { id, summary } },
          actor,
        },
      }),
      'errand_raised',
    )
    if (!recorded.ok) return recorded
    const at = deps.clock.now()
    const stored = await errands.insertErrand({
      id,
      key: errandKey,
      issueId: input.issueId,
      attempt: input.attempt,
      summary,
      detail,
      raisedAt: at,
      doneAt: null,
      doneNote: null,
      // under his word, with the try shown, it reaches him: no screen stands between
      reachedOwnerAt: word ? at : null,
      screenTries: 0,
      screenRetryAt: null,
      screenBy: null,
      screenNote: null,
      turnedAwayAt: null,
      source: null,
      command: read.command,
      checkCommand: read.check,
      doneWhen: read.doneWhen,
      host: read.host,
      expiresAt: null,
      requestKey: null,
      closedKind: null,
      closedBy: null,
      checkAt: null,
      checkNote: null,
      checkFails: 0,
      checkNeededAt: null,
      runAttempts: 0,
      runStatus: null,
      runExit: null,
      runAt: null,
      runHead: null,
      runTail: null,
      pushedAt: null,
      screenWait: null,
      // what the lead stated it needs, the rules' word first (an `approval` stays one whatever it states): the screen is told it
      need,
      approvedAt: null,
      matchKey,
      about,
      thing,
      card: read.card,
      ...(word ? underWord(word, `lead of ${input.issueId}`, at, read.tried) : attemptOf(asked, actor, at)),
    })
    if (!stored) return err({ kind: 'version_conflict', issueId: input.issueId, expected: issue.version })
    const errand = await errands.errand(id)
    if (!errand) throw new Error(`errand ${id} vanished inside its own transaction`)
    return ok<ErrandWritten>({
      result: 'applied',
      errand,
      issue: moveOf(recorded.value.issue, recorded.value.effects),
      open: visible
        .filter((other) => other.issueId !== input.issueId && !differentCommands(other.command, read.command))
        .slice(0, OPEN_SHOWN),
      unnamed: about === null,
    })
  })
}

/**
 * `errand raise --join`: the lead waits on the named open Errand instead of raising its own. Its own open Errands of this
 * attempt that have not reached the owner close as superseded; one that has stays, and the join is refused.
 */
async function joinNamed(
  stores: CheckpointStores,
  deps: CheckpointDeps,
  input: { issue: Issue; raising: ErrandRaising; errandKey: Key; named: string; command: string | null },
): Promise<CheckpointResult<ErrandWritten>> {
  const { work, checkpoints, errands } = stores
  const { issue, raising, errandKey } = input
  const at = deps.clock.now()
  const id = idOf('errand', input.named)
  // one answer for an id that does not exist, one that is closed and one this repo's lead may not read
  const missing = notFound('open Errand', input.named)
  if (!id) return err(missing)
  if (waitingOn(issue, 'errand', id)) {
    const waited = await errands.errand(id)
    if (waited) return ok<ErrandWritten>({ result: 'replayed', errand: waited, issue: moveOf(issue) })
  }
  if (!(await openFor(errands, issue.repo, at)).some((errand) => errand.id === id)) return err(missing)

  const raised = await errands.errands({ issueId: raising.issueId, open: true, limit: 50 })
  const mine = raised.filter((errand) => errand.attempt === raising.attempt && errand.id !== id)
  // locked in one order, and before the Issue, the order of every close; the screen may have passed one since it was read
  const locked = new Map<ErrandId, ErrandRecord | null>()
  for (const each of [id, ...mine.map((errand) => errand.id)].toSorted())
    locked.set(each, await errands.lockErrand(each))
  const target = locked.get(id)
  if (!target || target.doneAt) return err(missing)
  const own = mine.flatMap((errand) => {
    const now = locked.get(errand.id)
    return now && !now.doneAt ? [now] : []
  })
  const reached = own.find((errand) => errand.reachedOwnerAt !== null)
  if (reached) {
    return err({
      kind: 'invalid',
      detail: `your Errand ${reached.id} has reached the owner, so it stays and ${id} is not joined: wait on it, or close it first (\`factory errand done ${reached.id} --outcome not_needed --note "<why>"\`)`,
    })
  }
  // an Errand raised by this Issue is its own: nothing to join
  if (target.issueId === raising.issueId)
    return ok<ErrandWritten>({ result: 'replayed', errand: target, issue: moveOf(issue) })
  if ([input.command, ...own.map((errand) => errand.command)].some((mine) => differentCommands(target.command, mine))) {
    return err({
      kind: 'invalid',
      detail: `${id} has another command than yours and is not joined: his hands would run only its command. Wait on your own Errand.`,
    })
  }

  const from = own.find((errand) => waitingOn(issue, 'errand', errand.id))?.id
  const joined = applied(
    await recordIn(work, deps, {
      issueId: raising.issueId,
      key: key('errand_raised', id, raising.issueId, raising.attempt, ...(from ? [from] : [])),
      event: {
        kind: 'errand_raised',
        payload: { attempt: raising.attempt, errand: { id, summary: target.summary }, ...(from ? { from } : {}) },
        actor: 'lead',
      },
    }),
    'errand_raised',
  )
  if (!joined.ok) return joined
  await errands.joinErrand({
    errandId: id,
    issueId: raising.issueId,
    attempt: raising.attempt,
    joinedAt: at,
    // the raise's own key, unless this same call joined another Errand before
    key: (await errands.joinedErrand(errandKey)) ? key(errandKey, id) : errandKey,
  })
  await pageJoined({ work, checkpoints, errands }, deps.consoleUrl, id, at)
  for (const gone of own) {
    await errands.finishErrand(gone.id, at, `Superseded: its lead joined ${id}`, { kind: 'superseded', by: 'lead' })
    await checkpoints.cancelPages(gone.id, at)
    const ended = await endJoined(stores, deps, gone, {
      turnedAway: `its lead joined ${id} instead: raise it again if it still applies`,
    })
    if (!ended.ok) return ended
  }
  return ok<ErrandWritten>({
    result: 'joined',
    errand: target,
    issue: moveOf(joined.value.issue, joined.value.effects),
  })
}

/** How the owner closes an Errand: his hands did it, he found it needless, or he answers it (the step is not done). */
export type ErrandOutcome = 'done' | 'not_needed' | 'answered'

/** What a pushed run reports when it comes back: see `ErrandDoneBody.run`. */
export interface ErrandRun {
  status: 'done' | 'failed' | 'timeout' | 'running'
  exit?: number | null | undefined
  output?: string | undefined
}

/** Who closes an Errand by a verb: the owner, his delegate, a member or a chat's agent (as itself) or a lead. */
export type ErrandCloser = OwnerActor | 'lead' | MemberActor | ThreadActor

/** The orchestrator, a member and a chat's agent close only on evidence, as `done`, recorded as themselves. */
const isDelegate = (by: ErrandCloser | undefined): boolean =>
  by === 'orchestrator' || (by !== undefined && (isMemberActor(by) || isThreadActor(by)))

/** The chat message a `confirmedBy` names ("message 12", "#12" or "12", a colon and more words after it), or null. */
export const namedMessage = (confirmedBy: string | undefined): number | null => {
  const found = /^(?:message |#)?([1-9][0-9]{0,14})(?=:|$)/.exec(confirmedBy?.trim() ?? '')
  return found ? Number(found[1]) : null
}

/** How much of his message a close on it keeps. */
const HIS_WORDS_MAX = 300

/** The one way a chat's agent closes an Errand as `not_needed`, as its refusals say it. */
const ON_HIS_WORD =
  'a message of his in this chat that is younger than the Errand: --outcome not_needed --confirmed-by "message <n>"'

/** A closer as a sentence names it. */
const closerWords = (by: ErrandCloser): string =>
  by === 'orchestrator' ? 'the orchestrator' : isThreadActor(by) ? 'the agent of a chat' : by

/**
 * Marks an Errand done, unless it is not: a run that came back unsuccessful (a non-zero exit, a timeout, still running)
 * leaves it open with the run recorded, and so does a check that still says it is needed, when what says done is a
 * command's report or a delegate. The owner's own done closes it and notes the disagreement.
 *
 * The check runs outside any transaction; each outcome is written in a transaction of its own that finds the Errand open
 * or answers as a replay.
 */
export async function finishErrand(
  deps: CheckpointDeps,
  given: {
    errandId: ErrandId
    note: string | null
    outcome?: ErrandOutcome
    run?: ErrandRun
    /** he asked the server to look: a check that still says needed keeps it open */
    look?: boolean
    /** who closes it: the owner (default), his delegate or a member, which must say who confirmed the work, or a lead, for its own Issue's Errand */
    by?: ErrandCloser
    confirmedBy?: string
    /** the lead's Issue: with `by: 'lead'` the Errand must be one it raised or joined */
    issue?: IssueId
    /** for a chat's agent: the owner's message in its chat that `confirmedBy` names, as the chat gate found it */
    his?: HisMessage | null
  },
): Promise<CheckpointResult<ErrandWritten>> {
  // a done can quote what a command printed (`b2 account authorize` prints the master key's token): none of it is kept as it came
  const input = {
    ...given,
    note: given.note === null ? null : scrub(given.note),
    ...(given.run?.output === undefined ? {} : { run: { ...given.run, output: scrub(given.run.output) } }),
  }
  const outcome = input.outcome ?? 'done'
  const delegate = isDelegate(input.by)
  const who = input.by === undefined ? '' : closerWords(input.by)
  if (input.by === 'lead') {
    if (outcome !== 'not_needed')
      return err({
        kind: 'invalid',
        detail:
          "a lead closes an Errand as not_needed only (--outcome not_needed): a done is the owner's hands and an answer his words; turn it back or wait for him",
      })
    if (!input.note?.trim())
      return err({
        kind: 'invalid',
        detail: 'a lead closes an Errand with a note that says why it is not needed (--note)',
      })
    if (!input.issue)
      return err({
        kind: 'invalid',
        detail: 'a lead names its Issue to close its Errand: --issue <id> (the CLI fills it in a lead session)',
      })
  }
  if (outcome === 'answered' && !input.note?.trim())
    return err({ kind: 'invalid', detail: "an answer is the owner's words: pass them as the note (--note)" })
  // the orchestrator relays the owner's answer: his words are the evidence, and an answer approves and runs nothing
  const relayed = outcome === 'answered' && input.by === 'orchestrator'
  // a chat's agent drops an Errand on his word alone: the gate found the message, and its age is held below
  const chat = input.by !== undefined && isThreadActor(input.by)
  const dropped = chat && outcome === 'not_needed'
  const his = dropped && input.his?.n === namedMessage(input.confirmedBy) ? (input.his ?? null) : null
  if (delegate && !relayed) {
    if (outcome !== 'done' && !his)
      return err({
        kind: 'invalid',
        detail: chat
          ? `${who} closes an Errand as done, or as not_needed only on ${ON_HIS_WORD}. Without one it is the owner's call (or turn it back with a note)`
          : `${who} closes an Errand as done only: a not_needed is the owner's call (or turn it back with a note)`,
      })
    if (!input.confirmedBy?.trim())
      return err({
        kind: 'invalid',
        detail: `${who} closes an Errand with evidence: pass confirmedBy, who confirmed the work and how (the operator's report, what was looked at)`,
      })
  }
  if (delegate && !relayed) {
    // an `approval` Errand is the owner's yes (Approve): his delegate does not give it
    const held = await deps.uow.run(async ({ errands }) => ok(await errands.errand(input.errandId)))
    if (!held.ok) return held
    if (held.value && !held.value.doneAt && (held.value.need ?? needOf(held.value)) === 'approval')
      return err({
        kind: 'invalid',
        detail:
          "this Errand needs the owner's yes (approval): it is closed by his Approve, in the Console or with `factory errand approve` on his word",
      })
    // what he said before it was raised was not said about it
    if (his && held.value && !held.value.doneAt && his.at.getTime() <= held.value.raisedAt.getTime())
      return err({
        kind: 'invalid',
        detail: `message ${his.n} is older than this Errand, so it says nothing about it: it is closed on ${ON_HIS_WORD}`,
      })
  }
  if (outcome === 'not_needed' || outcome === 'answered') return closeErrand(deps, { ...input, outcome })

  const failure = runFailureOf({ run: input.run, note: input.note?.trim() || null })
  if (failure) return keepOpen(deps, input.errandId, { kind: 'run', failure })

  const found = await deps.uow.run(async ({ errands }) => ok(await errands.errand(input.errandId)))
  if (!found.ok) return found
  const held = found.value
  const command = held && !held.doneAt ? probeOf(held) : null
  if (!held || command === null) return closeErrand(deps, { ...input, outcome })

  const run = await deps.checks.run(command)
  const verdict = errandVerdict(run, held)
  // a report of what a command did is not his word: the check decides that one
  const report = input.run !== undefined || runSuccessOf({ note: input.note?.trim() || null }) !== null
  if (verdict === 'needed' && (delegate || report || input.look)) {
    const kept = await keepOpen(deps, input.errandId, {
      kind: 'still_needed',
      ran: runSuccessOf({ run: input.run, note: input.note?.trim() || null }),
    })
    if (!kept.ok || !input.look) return kept
    const next = 'do the step, or close it anyway with a done that does not look'
    return ok({ ...kept.value, check: { exit: run.exit, output: run.output, next } })
  }
  const said = input.note?.trim() ?? ''
  // his own done closes it whatever the check says, and the note says where they disagree (or that it could not answer)
  const checked =
    verdict === 'needed'
      ? `its check still says the step is needed: ${exitedNote(run.exit, run.output)}`
      : verdict === 'not_needed'
        ? checkedNote(run)
        : verdict === 'broken'
          ? `${CHECK_BROKEN_NOTE}, so his done stands: ${brokenLine(run)}`
          : ''
  return closeErrand(deps, {
    ...input,
    outcome,
    note: [said, checked].filter((part) => part !== '').join(' · ') || null,
  })
}

/** What the owner's done adds to its note when the check agreed: the check's exit and its output. */
const checkedNote = (run: CheckRun): string => exitedNote(run.exit, run.output)

/**
 * An Errand whose command came back unsuccessful `MAX_RUN_TRIES` times ends: the factory does not offer the same command a
 * third time. The Issue that raised it, and every Issue that joined it, hear `errand_done` with why (`turnedAway`) and raise
 * it again with a corrected command; a request is closed `turned_back` with the same words, which its asker reads.
 */
export async function retireFailed(
  stores: CheckpointStores,
  deps: CheckpointDeps,
  errand: ErrandRecord,
): Promise<Result<null, CheckpointError>> {
  return turnBackErrandWith(stores, deps, errand, failedTwiceNote(firstErrorLine(errand.runHead ?? '')))
}

/**
 * An Errand the factory ends by itself, with the words its lead or asker reads (`turnedAway`): the Issue that raised it, and
 * every Issue that joined it, hear `errand_done`; a request is closed `turned_back` with the same words.
 */
export async function turnBackErrandWith(
  stores: CheckpointStores,
  deps: CheckpointDeps,
  errand: ErrandRecord,
  why: string,
): Promise<Result<null, CheckpointError>> {
  const at = deps.clock.now()
  const end = async (issueId: IssueId): Promise<Result<unknown, CheckpointError>> =>
    applied(
      await recordIn(stores.work, deps, {
        issueId,
        key: key('errand_done', errand.id, ...(issueId === errand.issueId ? [] : [issueId])),
        event: { kind: 'errand_done', payload: { errand: errand.id, turnedAway: why }, actor: 'factory' },
      }),
      'errand_done',
    )
  const issue = errand.issueId ? await issueOf(stores.work, errand.issueId) : null
  if (errand.issueId && issue && waitingOn(issue, 'errand', errand.id)) {
    const ended = await end(errand.issueId)
    if (!ended.ok) return ended
  }
  const joined = await eachJoined(stores, errand, end)
  if (!joined.ok) return joined
  await stores.errands.finishErrand(errand.id, at, why, { kind: 'turned_back', by: 'loop' })
  await stores.checkpoints.cancelPages(errand.id, at)
  return ok(null)
}

type KeptOpen =
  | { kind: 'run'; failure: NonNullable<ReturnType<typeof runFailureOf>> }
  /** `ran`: the command it came back from exited 0, so the Errand keeps that run and is not pushed again */
  | { kind: 'still_needed'; ran: RunSuccess | null }

/** The Errand stays open and says why: the run that failed, or the check that overruled the done. A replay when it is done already. */
function keepOpen(deps: CheckpointDeps, errandId: ErrandId, why: KeptOpen): Promise<CheckpointResult<ErrandWritten>> {
  return deps.uow.run(async ({ work, checkpoints, errands }) => {
    const errand = await errands.lockErrand(errandId)
    if (!errand) return err(notFound('Errand', errandId))
    if (errand.doneAt) {
      const issue = errand.issueId ? await issueOf(work, errand.issueId) : null
      return ok<ErrandWritten>({ result: 'replayed', errand, issue: issue ? moveOf(issue) : null })
    }
    const at = deps.clock.now()
    // what came back now is newer than a push that waits for the MacBook's screen
    await errands.recordScreenWait(errand.id, null)
    if (why.kind === 'run') {
      const { head, tail } = headTail(why.failure.output)
      await errands.recordRun(errand.id, { at, status: why.failure.status, exit: why.failure.exit, head, tail })
      const after = await errands.errand(errand.id)
      // the same command that came back unsuccessful twice is not offered a third time: the lead or the asker is told
      if (after && why.failure.status !== 'running' && after.runAttempts >= MAX_RUN_TRIES) {
        const retired = await retireFailed({ work, checkpoints, errands }, deps, after)
        if (!retired.ok) return retired
      }
    } else {
      if (why.ran) {
        const { head, tail } = headTail(why.ran.output)
        await errands.recordRun(errand.id, { at, status: 'done', exit: why.ran.exit, head, tail })
      }
      await errands.recordCheck(errand.id, { at, note: STILL_NEEDED_NOTE, fails: 0, needed: true })
    }
    const kept = await errands.errand(errand.id)
    if (!kept) throw new Error(`errand ${errand.id} vanished inside its own transaction`)
    return ok<ErrandWritten>({ result: 'applied', errand: kept, issue: null })
  })
}

/**
 * The owner's hands did it, he says it is not needed, or he answers it: `errand_done` ends the Issue's wait and the lead
 * hears it as its next turn (a "not needed" says so in the note, an answer in the event itself). A standalone Errand has no Issue to tell.
 */
function closeErrand(
  deps: CheckpointDeps,
  input: {
    errandId: ErrandId
    note: string | null
    outcome: ErrandOutcome | 'turned_back'
    /** who closes it: the owner, his delegate or a member (a turn-back, or a done with evidence), or a lead (a not_needed for its own Issue's Errand) */
    by?: ErrandCloser
    /** the delegate's evidence for a done */
    confirmedBy?: string | undefined
    /** his message a chat's not_needed follows */
    his?: HisMessage | null | undefined
    /** the lead's Issue */
    issue?: IssueId | undefined
    /** a turn-back that holds from now on */
    self?: boolean | undefined
  },
): Promise<CheckpointResult<ErrandWritten>> {
  const { outcome } = input
  const by = input.by ?? 'owner'
  return deps.uow.run(async ({ work, checkpoints, errands }) => {
    // the Errand first, then the Issue (as `endRequest`): a second close waits here and then finds it done
    const errand = await errands.lockErrand(input.errandId)
    if (!errand) return err(notFound('Errand', input.errandId))
    const issue = errand.issueId ? await issueOf(work, errand.issueId) : null
    if (errand.issueId && !issue) return err({ kind: 'unknown_issue', issueId: errand.issueId })
    if (by === 'lead') {
      // a lead closes only what its own Issue raised or joined, replay or not
      const mine =
        errand.issueId === input.issue ||
        (await errands.joinsOf(errand.id)).some((join) => join.issueId === input.issue)
      if (!mine)
        return err({
          kind: 'not_yours',
          detail: `Errand ${errand.id} is not ${input.issue}'s: a lead closes only an Errand its own Issue raised or joined`,
        })
    }
    if (errand.doneAt) {
      // `--self` after the close: an Errand he turned back takes the word still, and any other says that none is stored
      const late: HandsWord | null =
        outcome === 'turned_back' && input.self
          ? errand.closedKind === 'turned_back'
            ? await giveHandsWord({ checkpoints }, deps, errand, { note: input.note?.trim() ?? '', by })
            : { notice: `${errand.id} was closed already (${errand.closedKind}): no standing word stored` }
          : null
      return ok<ErrandWritten>({
        result: 'replayed',
        errand,
        issue: issue ? moveOf(issue) : null,
        ...late,
      })
    }

    const at = deps.clock.now()
    const said0 = input.note?.trim() || null
    const evidence = input.confirmedBy?.trim() || null
    // a chat's not_needed is on his message: the server words it, with what he wrote
    const his = outcome === 'not_needed' && isThreadActor(by) ? input.his : null
    const words = his ? scrub(his.text).replace(/\s+/g, ' ').trim().slice(0, HIS_WORDS_MAX) : ''
    // the delegate's evidence is part of the stored note, so the Errand shows who confirmed it
    const note = his
      ? `confirmed by message ${his.n}: "${words}"${said0 ? ` · ${said0}` : ''}`
      : isDelegate(by) && evidence
        ? `confirmed by ${evidence}${said0 ? ` · ${said0}` : ''}`
        : said0
    let move: IssueMove | null = null
    // an answer goes in `errand_done` itself, so the lead never reads that the Errand is done
    const answer =
      outcome === 'answered'
        ? `The owner answers the Errand "${errand.summary}"${by === 'orchestrator' ? ' (relayed by the orchestrator)' : ''}: ${note}${/[.!?]$/.test(note ?? '') ? '' : '.'} The step itself was not done.`
        : undefined
    // a turn-back carries its note in `errand_turned_back` itself, which the lead reads as one item
    const said =
      outcome === 'turned_back' || outcome === 'answered'
        ? null
        : his
          ? `The agent of a chat closed the Errand "${errand.summary}" as not needed, ${note}. Go on without it.`
          : outcome === 'not_needed'
            ? `${by === 'lead' ? `The lead of ${input.issue} says` : 'The owner says'} the Errand "${errand.summary}" is not needed${note ? `: ${note}` : ''}. Go on without it.`
            : isDelegate(by)
              ? `${by === 'orchestrator' ? "The owner's delegate (the orchestrator)" : isThreadActor(by) ? 'The agent of a chat' : `The team member ${by}`} closed the Errand "${errand.summary}" on ${evidence ?? 'evidence'}${said0 ? `: ${said0}` : ''}.`
              : note
                ? `The owner did the Errand "${errand.summary}": ${note}`
                : null
    // a lead's close is the factory's event on the Issue (the machine takes no `errand_done` from a lead); the Errand keeps `closed_by: lead`
    const actor = by === 'lead' ? 'factory' : by
    // the Issue that raised it, and every Issue that joined it, hear the end the same way
    const endFor = async (issueId: IssueId): Promise<Result<IssueMove | null, CheckpointError>> => {
      if (said) {
        const noted = applied(
          await recordIn(work, deps, {
            issueId,
            key: key('noted', 'errand', errand.id, ...(issueId === errand.issueId ? [] : [issueId])),
            event: { kind: 'noted', payload: { text: said }, actor },
          }),
          'noted',
        )
        if (!noted.ok) return noted
      }
      const recorded = applied(
        await recordIn(work, deps, {
          issueId,
          key: key('errand_done', errand.id, ...(issueId === errand.issueId ? [] : [issueId])),
          event:
            outcome === 'turned_back'
              ? { kind: 'errand_turned_back', payload: { errand: errand.id, note: note ?? '' }, actor }
              : { kind: 'errand_done', payload: { errand: errand.id, ...(answer ? { answered: answer } : {}) }, actor },
        }),
        outcome === 'turned_back' ? 'errand_turned_back' : 'errand_done',
      )
      return recorded.ok ? ok(moveOf(recorded.value.issue, recorded.value.effects)) : recorded
    }
    if (errand.issueId && issue && waitingOn(issue, 'errand', errand.id)) {
      const ended = await endFor(errand.issueId)
      if (!ended.ok) return ended
      move = ended.value
    }
    const joined = await eachJoined({ work, checkpoints, errands }, errand, endFor)
    if (!joined.ok) return joined
    await errands.finishErrand(
      errand.id,
      at,
      note,
      outcome === 'answered' ? { kind: 'not_needed', by, answered: true } : { kind: outcome, by },
    )
    await checkpoints.cancelPages(errand.id, at)
    const word =
      outcome === 'turned_back' && input.self
        ? await giveHandsWord({ checkpoints }, deps, errand, { note: note ?? '', by })
        : null
    // he did it himself: his hands were needed, and the word of this matter ends
    if (outcome === 'done' && (by === 'owner' || by === 'owner:hermes'))
      await endHandsWords({ checkpoints }, errand, { at, by })
    const done = await errands.errand(errand.id)
    if (!done) throw new Error(`errand ${errand.id} vanished inside its own transaction`)
    return ok<ErrandWritten>({ result: 'applied', errand: done, issue: move, ...word })
  })
}

/**
 * The owner, the orchestrator or a member turns an Errand back: it is not done, and the lead hears the note as its next turn
 * ("do this yourself"). The Errand closes `turned_back`; a request no Issue raised closes the same way with no one to tell.
 */
export function turnBackErrand(
  deps: CheckpointDeps,
  input: { errandId: ErrandId; note: string; by: OwnerActor | MemberActor | ThreadActor; self?: boolean },
): Promise<CheckpointResult<ErrandWritten>> {
  // "from now on" is his alone: a member's or an agent's turn-back holds for its one Errand
  if (input.self && (isMemberActor(input.by) || isThreadActor(input.by)))
    return Promise.resolve(
      err({
        kind: 'invalid',
        detail: `--self is the owner's: ${closerWords(input.by)} turns back this one Errand, without it`,
      }),
    )
  if (isThreadActor(input.by)) return turnBackByAgent(deps, { ...input, by: input.by })
  return closeErrand(deps, {
    errandId: input.errandId,
    note: input.note,
    outcome: 'turned_back',
    by: input.by,
    self: input.self,
  })
}

/** The needs only he meets: an agent turns neither back, as neither it nor a lead can do them. */
const HIS_NEEDS: ReadonlySet<Need> = new Set(['approval', 'secret'])

/** The agent of a chat turns back only what a lead or it can do itself; the note says the way. */
async function turnBackByAgent(
  deps: CheckpointDeps,
  input: { errandId: ErrandId; note: string; by: ThreadActor },
): Promise<CheckpointResult<ErrandWritten>> {
  const held = await deps.uow.run(async ({ errands }) => ok(await errands.errand(input.errandId)))
  if (!held.ok) return held
  const need = held.value && !held.value.doneAt ? (held.value.need ?? needOf(held.value)) : null
  if (need !== null && HIS_NEEDS.has(need))
    return err({
      kind: 'invalid',
      detail: `this Errand needs his ${need === 'approval' ? 'yes (approval)' : 'secret'}: no lead and no agent can do it, so it stays with him${need === 'secret' ? `. If he said to drop it, close it on ${ON_HIS_WORD}` : ''}`,
    })
  return closeErrand(deps, { ...input, outcome: 'turned_back' })
}

/** What "do it yourself, from now on" came to: the word's id where one stands, and the line that says so. */
type HandsWord = Pick<ErrandWritten, 'permission' | 'notice'>

/** "Do it yourself", from now on: stored for the Errand's need and matter, or the reason why none is. */
async function giveHandsWord(
  { checkpoints }: Pick<CheckpointStores, 'checkpoints'>,
  deps: CheckpointDeps,
  errand: ErrandRecord,
  given: { note: string; by: string },
): Promise<HandsWord> {
  const once = 'turned back this once, no standing word stored'
  const need = errand.need ?? needOf(errand)
  if (!takesStandingWord(need)) return { notice: `need ${need} takes no standing word: ${once}` }
  const repo = await checkpoints.permissions.errandRepo(errand.id)
  if (repo === null) return { notice: `it names no project: ${once}` }
  const project = await checkpoints.permissions.projectOf(repo)
  if (project.work) return { notice: `work project ${project.name} takes no standing word: ${once}` }
  const [matter] = mattersOf(errand)
  if (matter === undefined) return { notice: `it names no matter: ${once}` }
  // the Errands of one matter are turned back one after another: they leave one word, not one each
  const standing = (await checkpoints.permissions.openHands(need, [matter], repo)).find(
    (word) => word.sourceId !== errand.id && word.project === project.name && word.words === given.note,
  )
  const said = (id: PermissionId): HandsWord => ({
    permission: id,
    notice: `stands from now on as ${id} (${matter}): \`factory permission withdraw ${id}\` takes it back`,
  })
  // `permission` is only the word this turn-back created: its Undo may not take back an older one it joined
  if (standing) {
    await checkpoints.permissions.fold(standing.id, errand.id)
    return { notice: said(standing.id).notice }
  }
  const id = deps.ids.next('permission')
  const stored = await checkpoints.permissions.insert({
    id,
    kind: 'hands',
    project: project.name,
    class: null,
    need,
    matter,
    question: errand.summary,
    words: given.note,
    sourceId: errand.id,
    givenAt: deps.clock.now(),
    filer: given.by,
  })
  if (!stored) return { notice: 'it gave a standing word already: `factory permission list` shows it' }
  return said(id)
}

async function endHandsWords(
  { checkpoints }: Pick<CheckpointStores, 'checkpoints'>,
  errand: ErrandRecord,
  close: { at: Date; by: string },
): Promise<void> {
  const need = errand.need ?? needOf(errand)
  if (!takesStandingWord(need)) return
  const repo = await checkpoints.permissions.errandRepo(errand.id)
  const words = await checkpoints.permissions.openHands(need, mattersOf(errand), repo)
  for (const word of words) await checkpoints.permissions.withdraw(word.id, close.at, close.by)
}

/** Why a raise or request is answered with a standing word of his, or refused under one; null lets it through. */
function standingRefusal(words: readonly Permission[], under: string | null, tried: string | undefined): string | null {
  const [first] = words
  if (under === null)
    return first ? refuseStanding({ id: first.id, on: saidOn(first.givenAt), words: first.words }) : null
  if (!words.some((word) => word.id === under)) return refuseUnderWord(under)
  return tried ? null : UNDER_NEEDS_TRIED
}

/** An Errand raised under his word, after a try, reaches him: its exchange begins with what he said and what was tried. */
const underWord = (word: Permission, who: string, at: Date, tried: string): Pick<ErrandRecord, 'exchange'> => ({
  exchange: [
    { who: word.filer, at: word.givenAt.toISOString(), words: word.words },
    { who, at: at.toISOString(), words: `I tried: ${scrub(tried)}` },
  ],
})

export interface ErrandRequested {
  /** `joined`: an open Errand is the same need (command, check or ask); this request is that Errand, and nobody is paged again */
  result: 'applied' | 'replayed' | 'joined'
  errand: ErrandRecord
  /** the open requests this one replaced (same key) */
  superseded: ErrandId[]
  /** a lead's or an agent's request that joined nothing: the open Errands with the same need, at most five */
  open?: ErrandRecord[]
  /** a request that joined nothing and named no thing with `--about` */
  unnamed?: boolean
  /** what the asker should know about the product the ask belongs to; absent when there is nothing to say */
  notice?: string
}

/**
 * `factory errand request`: a request for the owner's hands that no Issue raised (`ask-human.sh`). It reaches the owner at
 * once, except from a screened source (`SCREENED_SOURCES`: `ask-human`), which waits for the Errand screen: there is no
 * lead to tell, and the asker has already decided it needs a person. A request with a key that an
 * open one holds replaces it; the same request again (same key and text) is a replay and changes nothing. A lead's request
 * (`input.issue`) joins its Issue to the Errand it raises or matches, so that Issue may close it as not_needed; no wait is recorded.
 */
export async function requestErrand(
  deps: CheckpointDeps,
  input: { raw: unknown; issue?: IssueId },
): Promise<CheckpointResult<ErrandRequested>> {
  const source = (input.raw as { source?: unknown } | null)?.source
  const count = <T>(result: CheckpointResult<T>) =>
    countRefusal(deps, result, typeof source === 'string' ? source : null)
  const at = deps.clock.now()
  const admitted = await count(admitRequest(deps, input.raw, at))
  if (!admitted.ok) return admitted
  const sameKey = requestKeyOf(admitted.value)
  const stored = await deps.uow.run(async ({ errands }) => ok(await errands.errandByKey(sameKey)))
  if (!stored.ok) return stored
  // the same request while it is open is a replay, whatever its `doneWhen` says by now
  const first = await askDone(deps, stored.value && !stored.value.doneAt ? null : admitted.value.doneWhen)
  if (first.done) return count(refusal('already_done', DONE_ALREADY))
  const asked = await count(await requestedErrand(deps, input, admitted.value, at))
  if (!asked.ok || asked.value.result !== 'applied') return asked
  const { errand } = await firstCheck(deps, asked.value.errand, first.run)
  return ok({ ...asked.value, errand })
}

/** A lead's raise is the same one by its `--call`, else by its one line. */
const raiseKey = (input: ErrandRaising, summary: string): Key =>
  key('errand', input.issueId, input.attempt, digest(input.call ? `call:${input.call}` : summary))

/** A request is the same one by what it says; the expiry is relative to now, so it is not part of it. */
function requestKeyOf(request: RequestInput): Key {
  const said = [request.summary, request.detail, request.command, request.check, request.host, request.key]
  // only when given, so a request from before the field keeps its key
  if (request.doneWhen !== null) said.push(request.doneWhen)
  if (request.thing !== null) said.push(request.thing)
  return key('errand_request', request.source, request.key ?? 'unkeyed', digest(JSON.stringify(said)))
}

/** The request as read, or why its shape refuses it, before anything runs or is stored. */
function admitRequest(deps: CheckpointDeps, raw: unknown, at: Date): CheckpointResult<RequestInput> {
  const read = readRequest(raw, at)
  if (!read.ok) return read
  const request = read.value
  // a bot check, the host's own work and a request that says nothing about its need are refused before anything is stored
  const refused = requestRefusal(request, deps.macbookSsh ?? null)
  return refused ? refusal(refused.rule, refused.detail) : read
}

function requestedErrand(
  deps: CheckpointDeps,
  input: { raw: unknown; issue?: IssueId },
  request: RequestInput,
  at: Date,
): Promise<CheckpointResult<ErrandRequested>> {
  const named = askedNames(input.raw)
  return deps.uow.run(async ({ work, checkpoints, errands, later }) => {
    // a lead's request names its Issue, which must exist: that Issue joins the Errand it raises or matches, and may close it as not_needed
    const raiser = input.issue ? await issueOf(work, input.issue) : null
    if (input.issue && !raiser) return err({ kind: 'unknown_issue', issueId: input.issue })
    /** Whether a match still stands: one a close ended since it was read does not, and the lead must not join it. */
    const standsForJoin = async (errandId: ErrandId): Promise<boolean> =>
      // the Errand before the join, the order of every close: errand, then Issue
      !(await errands.lockErrand(errandId))?.doneAt
    const joinLead = async (errandId: ErrandId): Promise<void> => {
      if (!raiser || !input.issue) return
      await errands.joinErrand({
        errandId,
        issueId: input.issue,
        attempt: raiser.attempt,
        joinedAt: at,
        key: key('errand_request_join', errandId, input.issue),
      })
    }
    const sameKey = requestKeyOf(request)
    /** the answer for the Errand this request became or matched, with its product stored and what is off about it said */
    const answer = async (
      result: ErrandRequested['result'],
      errand: ErrandRecord,
      superseded: ErrandId[] = [],
      seen: Pick<ErrandRequested, 'open' | 'unnamed'> = {},
    ): Promise<CheckpointResult<ErrandRequested>> => {
      const notice = [namesNotice(named, await errands.attributeErrand(errand.id, named)), thingNotice(request.thing)]
        .filter((line) => line !== null)
        .join('; ')
      return ok({ result, errand, superseded, ...seen, ...(notice ? { notice } : {}) })
    }
    const existing = await errands.errandByKey(sameKey)
    if (existing && !existing.doneAt && (await standsForJoin(existing.id))) {
      await joinLead(existing.id)
      return answer('replayed', existing)
    }
    // the same command, check or ask as an open Errand, an Issue's or a request: it is that Errand. The one exception is a
    // newer request under the same key that is not the same request (another command, or with no command another detail or
    // check): that is the corrected one, and replaces the older below.
    const matchKey = matchKeyOf({
      repo: request.source,
      needKey: null,
      command: request.command,
      summary: request.summary,
    })
    // whose eyes: the lead's repo, or the repo a `agent:<repo>` source names; null only with no asker (the owner's scripts)
    const asker = raiser?.repo ?? /^agent:(.+)$/.exec(request.source)?.[1] ?? null
    const open = await errands.openMatching({
      command: request.command,
      check: request.check,
      doneWhen: request.doneWhen,
      matchKey,
      anyRepoKey: anyRepoKeyOf(matchKey),
      joinerRepo: asker,
      thing: request.thing,
    })
    // else the same thing by `--thing` or `--about`
    const about = aboutKeyOf(request.about)
    const need =
      SCREENED_SOURCES.includes(request.source) && request.need === null
        ? null
        : needOf(
            { summary: request.summary, detail: request.detail, command: request.command, host: request.host },
            request.need,
          )
    const visible = ofNeed(await openFor(errands, asker, at), need)
    const matched = open ?? sameMatter(visible, { thing: request.thing, about, command: request.command })
    const corrected =
      matched !== null &&
      request.key !== null &&
      matched.requestKey === request.key &&
      (matched.command !== request.command ||
        (request.command === null &&
          (matched.detail !== request.detail ||
            matched.checkCommand !== request.check ||
            matched.doneWhen !== request.doneWhen)))
    // else the same words under other keys, from another source (`similarNeed`)
    const like = matched
      ? { open: null, done: null }
      : await similarNeed(
          errands,
          {
            summary: request.summary,
            detail: request.detail,
            command: request.command,
            check: request.doneWhen ?? request.check,
            need: request.need,
            key: request.key,
          },
          request.thing,
          asker,
          at,
        )
    const folded = matched ?? like.open
    if (folded && !corrected && (await standsForJoin(folded.id))) {
      await joinLead(folded.id)
      return answer('joined', folded)
    }
    const words = takesStandingWord(need)
      ? await checkpoints.permissions.openHands(need, mattersOf({ thing: request.thing, about, matchKey }), asker)
      : []
    const standing = standingRefusal(words, request.under ?? null, request.tried)
    if (standing) return refusal('standing_word', standing, request.under ? null : (words[0]?.id ?? null))
    const word = words.find((candidate) => candidate.id === request.under)
    if (!word) {
      const asking: Returner | null = request.key === null ? null : { kind: 'asker', key: request.key }
      const held = await declinedRefusal(errands, checkpoints.permissions, matchKey, at, request.thing, asking, asker)
      if (held) return refusal('declined', held)
      const answeredAlready = await answeredRefusal(errands, matchKey, at, asker, request.key, request.thing, asking)
      if (answeredAlready) return refusal('recently_done', answeredAlready)
    }
    if (like.done) return refusal('recently_done', recentlyDoneRefusal(like.done))
    const id = deps.ids.next('errand')
    // asked again after the first was closed: a new Errand, under a key of its own
    const errandKey = existing ? key('errand_request', id) : sameKey
    const superseded = request.key ? await errands.supersedeRequests(request.key, id, at) : []
    await carryRest(later, superseded, id, at)
    for (const gone of superseded) {
      const ended = await endJoined(
        { work, checkpoints, errands },
        deps,
        { id: gone },
        {
          turnedAway: `a newer request replaced it (${id}): raise it again if it still applies`,
        },
      )
      if (!ended.ok) return ended
    }
    const stored = await errands.insertErrand({
      id,
      key: errandKey,
      issueId: null,
      attempt: null,
      summary: request.summary,
      detail: request.detail,
      raisedAt: at,
      doneAt: null,
      doneNote: null,
      // a request from a source the screen reads waits for it (`checkpoints-errands.ts`); the rest reach the owner at once
      reachedOwnerAt: word || !SCREENED_SOURCES.includes(request.source) ? at : null,
      screenTries: 0,
      screenRetryAt: null,
      screenBy: null,
      screenNote: null,
      turnedAwayAt: null,
      source: request.source,
      command: request.command,
      checkCommand: request.check,
      doneWhen: request.doneWhen,
      host: request.host,
      expiresAt: request.expiresAt,
      requestKey: request.key,
      closedKind: null,
      closedBy: null,
      checkAt: null,
      checkNote: null,
      checkFails: 0,
      checkNeededAt: null,
      runAttempts: 0,
      runStatus: null,
      runExit: null,
      runAt: null,
      runHead: null,
      runTail: null,
      pushedAt: null,
      screenWait: null,
      // a request the screen reads keeps the need its asker stated until it reaches the owner; the rest reach him now
      need,
      approvedAt: null,
      matchKey,
      about,
      thing: request.thing,
      card: request.card,
      ...(word ? underWord(word, request.source, at, request.tried ?? '') : attemptOf(request, request.source, at)),
    })
    if (!stored) return err({ kind: 'invalid', detail: `the request ${errandKey} is stored already` })
    await joinLead(id)
    const errand = await errands.errand(id)
    if (!errand) throw new Error(`errand ${id} vanished inside its own transaction`)
    // nothing screens it, so its page is decided here
    if (errand.reachedOwnerAt) await planErrandPage({ work, checkpoints, errands }, deps.consoleUrl, errand, at)
    return answer('applied', errand, superseded, {
      open:
        asker === null
          ? []
          : visible
              .filter((other) => !superseded.includes(other.id) && !differentCommands(other.command, request.command))
              .slice(0, OPEN_SHOWN),
      unnamed: about === null,
    })
  })
}

const AskedNames = z.object({ repo: z.string().optional(), plan: z.string().optional() })

/** What a request names beside its words. */
function askedNames(raw: unknown): { repo: string | null; plan: string | null } {
  const { repo, plan } = AskedNames.catch({}).parse(raw)
  return { repo: repo || null, plan: plan ?? null }
}

/** A missing or unknown product never refuses an ask; the answer says it. */
function namesNotice(
  named: { repo: string | null; plan: string | null },
  found: { repo: string | null; attributed: boolean; knownRepo: boolean; knownPlan: boolean },
): string | null {
  if (!found.attributed) return 'this ask belongs to no product: name --repo <project> or --plan <project>/<plan>'
  const unknown = [
    found.repo !== null && !found.knownRepo ? `no project is named "${found.repo}"` : null,
    named.plan !== null && !found.knownPlan ? `no plan is "${named.plan}"` : null,
  ].filter((line) => line !== null)
  return unknown.length === 0 ? null : `${unknown.join(' and ')}: the ask is taken all the same`
}

export function listErrands(
  deps: CheckpointDeps,
  filter: { issueId?: IssueId; open?: boolean; limit: number },
): Promise<CheckpointResult<ErrandRecord[]>> {
  return deps.uow.run(async ({ errands }) => ok(await errands.errands(filter)))
}

export function showErrand(deps: CheckpointDeps, id: ErrandId): Promise<CheckpointResult<ErrandRecord>> {
  return deps.uow.run(async ({ errands }) => {
    const errand = await errands.errand(id)
    return errand ? ok(errand) : err(notFound('Errand', id))
  })
}

/** The Issues an Errand is for: the one that raised it, and each that joined it. */
export function errandIssues(deps: CheckpointDeps, id: ErrandId): Promise<CheckpointResult<IssueId[]>> {
  return deps.uow.run(async ({ errands }) => {
    const errand = await errands.errand(id)
    if (!errand) return err(notFound('Errand', id))
    const joined = (await errands.joinsOf(id)).map((join) => join.issueId)
    return ok(errand.issueId ? [errand.issueId, ...joined] : joined)
  })
}
