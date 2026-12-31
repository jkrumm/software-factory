import {
  AnnotateBody,
  AnswerBody,
  ArtifactChanges,
  ArtifactDetail,
  ArtifactList,
  ArtifactReply,
  ArtifactSearch,
  AskBody,
  AskReply,
  type CommentState,
  DecisionChangeBody,
  DecisionChangeReply,
  addressedToOwner,
  DecisionList,
  DecisionReply,
  DecisionView,
  AnnotationReplyBody,
  EditAnnotationBody,
  ErrandApproveReply,
  ErrandBody,
  ErrandCheckReply,
  ErrandApproveBody,
  ErrandDoneBody,
  ErrandList,
  ErrandReply,
  ErrandReturnBody,
  ErrandView,
  ErrandRequestBody,
  ErrandRequestReply,
  ErrandTurnBackBody,
  ErrandJoinBody,
  ErrorBody,
  ISSUE_ID_META,
  MatterLaterBody,
  MatterLaterReply,
  PageList,
  PassReply,
  PermissionList,
  PermissionReply,
  type PermissionView,
  ReviseBody,
  SubmitBody,
  VerdictBody,
  wordsNotice,
  TakeDefaultBody,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { type CheckpointError, type ErrandWritten, type ListedArtifact, PLAN_ANSWER } from '../app/checkpoints.ts'
import { SEARCH_LIMIT } from '../app/artifact-search.ts'
import type { DocumentRef } from '../app/threads.ts'
import type { CheckpointUses } from '../app/checkpoints-uses.ts'
import { PICTURE_NAME, pictureTypeOfName } from '../kernel/picture.ts'
import { ARTIFACT_KINDS, type ArtifactId, commentsAnswer, FORMATS } from '../domains/checkpoints/artifact.ts'
import type { ChangedSinceSeen } from '../domains/checkpoints/seen.ts'
import { defaultAt } from '../domains/checkpoints/decision.ts'
import type { Permission } from '../domains/checkpoints/permission.ts'
import { cardNotice, missingOf } from '../kernel/errand-card.ts'
import {
  type AnnotationRecord,
  type ArtifactRecord,
  type DecisionRecord,
  type PageRecord,
  type RevisionRecord,
  statusOf,
  type VerdictRecord,
} from '../domains/checkpoints/ports.ts'
import type { Place } from '../domains/checkpoints/place.ts'
import { idOf, issueNumber } from '../kernel/ids.ts'
import type { PortError } from '../kernel/result.ts'
import type { SessionFacts } from '../read/artifact-writers.ts'
import type { ArtifactPlans } from '../read/artifact-plans.ts'
import { agentRepoOf } from '../kernel/events.ts'
import { callerOf, collabActorOf, delegateActorOf, ownerActorOf, teamActorOf, threadOf } from './auth.ts'
import { callerFilerOf } from './filer.ts'
import { type ErrorStatus, errorResponses } from './errors.ts'
import { productNamed } from '../read/roadmap.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'
import { issueRef } from './issue-ref.ts'
import { isWorkRepo, type OpenProject } from '../read/work.ts'

/** The projects that are not work, read when a request needs to tell a work repo from another (the read token's by-id reads). */
export type OpenProjects = () => Promise<readonly OpenProject[]>

const iso = (at: Date): string => at.toISOString()

/** Whether the read token may see an artifact: one outside the work repos that is no Decision; any other answers it as an unknown id. */
export function readTokenSees(
  artifact: Pick<ArtifactRecord, 'kind' | 'repo' | 'issueRepo'>,
  open: readonly OpenProject[],
): boolean {
  const repo = artifact.repo ?? artifact.issueRepo ?? null
  return artifact.kind !== 'decision' && repo !== null && !isWorkRepo(repo, open)
}

const judgeOf = (d: DecisionRecord): DecisionView['judge'] => {
  const step = d.steps.find((candidate) => candidate.step === 'judge')
  return step ? { outcome: step.outcome, detail: step.detail, at: step.at ? iso(step.at) : null } : null
}

const permissionView = (p: Permission): PermissionView => ({
  id: p.id,
  kind: p.kind,
  project: p.project,
  class: p.class,
  need: p.need,
  matter: p.matter,
  question: p.question,
  words: p.words,
  sourceId: p.sourceId,
  givenAt: iso(p.givenAt),
  filer: p.filer,
  withdrawnAt: p.withdrawnAt ? iso(p.withdrawnAt) : null,
  withdrawnFiler: p.withdrawnFiler,
})

export const decisionView = (d: DecisionRecord): DecisionView => ({
  id: d.id,
  issueId: d.issueId,
  repo: d.repo,
  attempt: d.attempt,
  class: d.form.class,
  whyYours: d.form.whyYours,
  question: d.form.question,
  recommendation: d.form.recommendation,
  checked: d.form.checked,
  options: d.form.options,
  exhibit: d.form.exhibit,
  spec: d.form.artifact,
  noAnswer: d.form.noAnswer,
  askedAt: iso(d.askedAt),
  defaultAt: defaultAt(d.form, d.askedAt)?.toISOString() ?? null,
  status: statusOf(d),
  answer: d.answer,
  settledBy: d.settledBy,
  source: d.source,
  answeredAt: d.answeredAt ? iso(d.answeredAt) : null,
  withdrawnReason: d.withdrawnReason,
  hold: d.hold,
  changedTo: d.changedTo,
  changedAt: d.changedAt ? iso(d.changedAt) : null,
  changedNote: d.changedNote,
  changedBy: d.changedBy,
  changeIssue: d.changeIssue,
  path: d.steps.map(({ step, outcome, at, detail }) => ({ step, outcome, at: at ? iso(at) : null, detail })),
  judge: judgeOf(d),
})

/** What changed since the owner looked, as the API names it. */
export const changedView = (changed: ChangedSinceSeen) => ({
  seenAt: changed.seenAt ? iso(changed.seenAt) : null,
  changes: changed.changes.map((change) => ({
    kind: change.kind,
    text: change.text,
    at: change.at ? iso(change.at) : null,
  })),
})

export const summaryOf = (
  artifact: ArtifactRecord,
  revisions: readonly RevisionRecord[],
  links: readonly string[],
  changed?: ChangedSinceSeen,
  listed?: Pick<ListedArtifact, 'stats' | 'readRevision'>,
  facts: SessionFacts = new Map(),
) => {
  const writerOf = (revision: RevisionRecord | undefined) => {
    const session = revision?.filer?.session
    return session ? { session, ...facts.get(session) } : null
  }
  const latestRevisionAt = listed?.stats.latestRevisionAt ?? revisions.at(-1)?.createdAt
  return {
    id: artifact.id,
    issueId: artifact.issueId,
    repo: artifact.repo ?? null,
    links: [...links],
    kind: artifact.kind,
    title: artifact.title,
    format: artifact.format,
    author: artifact.author,
    createdAt: iso(artifact.createdAt),
    openedAt: artifact.openedAt ? iso(artifact.openedAt) : null,
    commentsBy: artifact.commentsBy ? iso(artifact.commentsBy) : null,
    retiredAt: artifact.retiredAt ? iso(artifact.retiredAt) : null,
    collectionId: artifact.collectionId ?? null,
    issueClosed: artifact.issueClosed ?? null,
    issueRepo: artifact.issueRepo ?? null,
    changedSinceSeen: changed ? changedView(changed) : null,
    revisionCount: listed?.stats.revisionCount ?? revisions.length,
    latestRevisionAt: latestRevisionAt ? iso(latestRevisionAt) : null,
    openComments: listed?.stats.openComments ?? 0,
    readAt: changed?.seenAt ? iso(changed.seenAt) : null,
    readRevision: listed?.readRevision ?? null,
    forOwner: addressedToOwner({
      issueId: artifact.issueId,
      kind: artifact.kind,
      retiredAt: artifact.retiredAt ?? null,
      asks: (artifact.commentsBy ?? null) !== null || artifact.ownerCommented === true,
    }),
    writer: writerOf(revisions.at(-1)),
    plans: (artifact.plans ?? []).map((p) => ({ plan: p.plan, how: p.how })),
    product: artifact.product ?? null,
    revisions: revisions.map((r) => ({
      writer: writerOf(r),
      n: r.n,
      sha256: r.sha256,
      bytes: r.bytes,
      note: r.note,
      createdAt: iso(r.createdAt),
    })),
  }
}

const verdictView = (v: VerdictRecord) => ({
  revision: v.revision,
  verdict: v.verdict,
  note: v.note,
  at: iso(v.at),
  by: v.by,
  ...(v.relayedBy ? { relayedBy: v.relayedBy } : {}),
})

const annotationView = ({
  annotation: a,
  state,
  now = null,
}: {
  annotation: AnnotationRecord
  state: CommentState | null
  now?: Place | null
}) => ({
  state,
  now,
  was: now && now.quote !== a.quote ? a.quote : null,
  id: a.id,
  revision: a.revision,
  quote: a.quote,
  path: a.path,
  occurrence: a.occurrence,
  prefix: a.prefix,
  suffix: a.suffix,
  image: a.image,
  comment: a.comment,
  author: a.author,
  at: iso(a.at),
  editedAt: a.editedAt ? iso(a.editedAt) : null,
  disposition:
    a.disposition && a.disposedAt
      ? { disposition: a.disposition, note: a.dispositionNote ?? '', at: iso(a.disposedAt) }
      : null,
})

const errandView = (e: ErrandWritten['errand']) => ({
  id: e.id,
  issueId: e.issueId,
  attempt: e.attempt,
  summary: e.summary,
  detail: e.detail,
  raisedAt: iso(e.raisedAt),
  doneAt: e.doneAt ? iso(e.doneAt) : null,
  doneNote: e.doneNote,
  reachedOwner: e.reachedOwnerAt !== null,
  turnedAway: e.turnedAwayAt !== null,
  screenNote: e.screenNote,
  source: e.source,
  command: e.command,
  check: e.checkCommand,
  doneWhen: e.doneWhen,
  host: e.host,
  need: e.need,
  approvedAt: e.approvedAt ? iso(e.approvedAt) : null,
  ...(e.approvalRelayedBy ? { approvalRelayedBy: e.approvalRelayedBy } : {}),
  expiresAt: e.expiresAt ? iso(e.expiresAt) : null,
  requestKey: e.requestKey,
  ...(e.returns ? { returns: e.returns } : {}),
  ...(e.exchange?.length ? { exchange: e.exchange } : {}),
  thing: e.thing,
  closedKind: e.closedKind,
  ...(e.answered ? { answered: true } : {}),
  closedBy: e.closedBy,
  checkNote: e.checkNote,
  card: e.card ?? null,
  missing: missingOf(e.card ?? null),
  lastRun:
    e.runStatus && e.runAt
      ? {
          status: e.runStatus,
          exit: e.runExit,
          at: iso(e.runAt),
          attempts: e.runAttempts,
          head: e.runHead ?? '',
          tail: e.runTail ?? '',
        }
      : null,
})

/** What a new Errand that joined nothing is told: the open ones of the same need, and what it did not say. */
const joinedNothing = (written: { open?: ErrandWritten['errand'][]; unnamed?: boolean }) => ({
  ...(written.open?.length
    ? { open: written.open.map(({ id, summary, thing }) => ({ id, summary, ...(thing ? { thing } : {}) })) }
    : {}),
  ...(written.unnamed
    ? {
        missing:
          'no --about: name the thing in two to six plain words (--about "light switch bedroom battery"), so another Errand about it is joined to one instead of asked twice',
      }
    : {}),
})

const pageView = (p: PageRecord) => ({
  key: p.key,
  kind: p.kind,
  checkpoint: p.checkpoint,
  issueId: p.issueId,
  title: p.title,
  body: p.body,
  link: p.link,
  plannedAt: iso(p.plannedAt),
  attempts: p.attempts,
  sentAt: p.sentAt ? iso(p.sentAt) : null,
  error: p.error,
  status: p.status,
})

const failure = (status: number, error: string, code: string, details?: Record<string, unknown>): Response =>
  Response.json(ErrorBody.parse({ error, code, ...(details ? { details } : {}) }), { status })

/** The error of a use case as the HTTP answer: 404 for what is not there, 409 for what the state refuses, 422 for the lead's form. */
export function failed(error: CheckpointError | PortError): Response {
  switch (error.kind) {
    case 'missing_field':
      return failure(422, error.detail, 'missing_field', { fields: error.fields })
    case 'invalid':
      return failure(422, error.detail, 'invalid_request')
    case 'not_yours':
      return failure(403, error.detail, 'forbidden')
    case 'not_found':
      return failure(404, `no ${error.what} ${error.id}`, 'not_found')
    case 'unknown_issue':
      return failure(404, `no Issue ${error.issueId}`, 'not_found')
    case 'already_answered':
      return failure(409, `answered already by ${error.by}: ${error.answer}`, 'already_answered')
    case 'form_changed':
      return failure(409, `${error.id} was asked again since: answer it in the Console`, 'form_changed')
    case 'machine_refused':
      return failure(409, error.detail, 'refused')
    case 'filing_refused':
      return failure(409, error.detail, 'refused')
    case 'version_conflict':
      return failure(409, `Issue ${error.issueId} moved past version ${error.expected}; try again`, 'version_conflict')
    case 'key_taken':
      return failure(409, `key ${error.key} is ${error.detail}`, 'key_taken')
    default:
      return failure(503, `the database or a port: ${error.detail}`, 'unavailable')
  }
}

/** The success of a route plus every refusal it can answer, all `ErrorBody`: the CLI prints a refused form's fields from them. */
const RESPONSES = (ok: z.ZodType, ...codes: ErrorStatus[]) => ({
  200: ok,
  ...errorResponses(...codes),
})

const Id = z.object({ id: z.string() })
const AnnotationIds = z.object({ id: z.string(), annotationId: z.string() })
const unknownId = (what: string, id: string): Response => failure(404, `no ${what} ${id}`, 'not_found')

/**
 * The checkpoints routes. The lead's verbs (`issue ask`, `artifact submit`, `errand raise`) and the owner's (`decision
 * answer`, `artifact verdict`, `errand done`) share the contract; `policy.ts` says who may call which.
 */
/** The chat a document belongs to; a chat that cannot be read is none, and its reader says so in its log. */
export type ChatOfDocument = (document: DocumentRef) => Promise<{ thread: number; title: string } | null>

export const checkpointRoutes = (
  uses: CheckpointUses,
  openProjects?: OpenProjects,
  sessionFacts: (sessions: readonly string[]) => Promise<SessionFacts> = async () => new Map(),
  artifactPlans: (artifactId: string) => Promise<ArtifactPlans> = async () => ({ plans: [], newer: null }),
  chatOf: ChatOfDocument = async () => null,
) =>
  new Elysia({ prefix: '/v1' })
    // -- Decisions ---------------------------------------------------------------------------------------------------
    .post(
      '/issues/:id/ask',
      async ({ params, body }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownId('Issue', params.id)
        const { attempt, call, hold, ...form } = body
        const result = await uses.ask({ issueId, attempt, form, ...(call ? { call } : {}), ...(hold ? { hold } : {}) })
        if (!result.ok) return failed(result.error)
        const asked = result.value
        return Response.json(
          AskReply.parse(
            asked.decision === null
              ? asked
              : { result: asked.result, decision: decisionView(asked.decision), issue: asked.issue, say: asked.say },
          ),
        )
      },
      {
        params: Id,
        body: AskBody,
        response: RESPONSES(AskReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'issue.ask',
          summary:
            "the lead raises a Decision: one question with its case (a class that says why it is the owner's, one exhibit, two to four options with what each leads to and costs, what was checked, and what happens with no answer). With no class, or one that does not reach him, nothing is raised: the reply says the choice is the lead's",
        },
      },
    )
    .get(
      '/decisions',
      async ({ query }) => {
        const issueId = query.issue ? issueRef(query.issue) : undefined
        if (issueId === null) return unknownId('Issue', query.issue ?? '')
        const result = await uses.decisions({
          ...(issueId ? { issueId } : {}),
          ...(query.status ? { status: query.status } : {}),
          limit: query.limit ?? 50,
        })
        if (!result.ok) return failed(result.error)
        return Response.json(DecisionList.parse({ decisions: result.value.map(decisionView) }))
      },
      {
        query: z.object({
          issue: z.string().meta(ISSUE_ID_META).optional(),
          status: z.enum(['open', 'answered', 'withdrawn']).optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
        response: RESPONSES(DecisionList, 400, 404, 422, 503),
        detail: {
          operationId: 'decision.list',
          summary: 'the ledger: every Decision with its path to the answer',
        },
      },
    )
    .get(
      '/decisions/:id',
      async ({ params }) => {
        const id = idOf('decision', params.id)
        if (!id) return unknownId('Decision', params.id)
        const result = await uses.decision(id)
        if (!result.ok) return failed(result.error)
        return Response.json(DecisionView.parse(decisionView(result.value)))
      },
      {
        params: Id,
        response: RESPONSES(DecisionView, 404, 503),
        detail: { operationId: 'decision.show', summary: 'one Decision with the path to its answer' },
      },
    )
    .post(
      '/decisions/:id/answer',
      async ({ params, body, request }) => {
        const id = idOf('decision', params.id)
        if (!id) return unknownId('Decision', params.id)
        const result = await uses.answer({
          decisionId: id,
          answer: body.answer,
          ...(body.note ? { note: body.note } : {}),
          ...(body.form ? { form: body.form } : {}),
          ...(body.fromNowOn ? { fromNowOn: true } : {}),
          by: ownerActorOf(request),
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          DecisionReply.parse({
            decision: decisionView(result.value.decision),
            issue: result.value.issue,
            permission: result.value.permission,
            notice: result.value.notice,
          }),
        )
      },
      {
        params: Id,
        body: AnswerBody,
        response: RESPONSES(DecisionReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'decision.answer',
          summary: "the owner's answer to a Decision",
          'x-cli': { args: ['answer'] },
        },
      },
    )
    .post(
      '/decisions/:id/change',
      async ({ params, body, request }) => {
        const id = idOf('decision', params.id)
        if (!id) return unknownId('Decision', params.id)
        const result = await uses.change({
          decisionId: id,
          option: body.option,
          ...(body.note ? { note: body.note } : {}),
          by: ownerActorOf(request),
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          DecisionChangeReply.parse({
            decision: decisionView(result.value.decision),
            issue: result.value.issue,
            say: result.value.say,
          }),
        )
      },
      {
        params: Id,
        body: DecisionChangeBody,
        response: RESPONSES(DecisionChangeReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'decision.change',
          summary:
            "the owner puts another option in place of an answered Decision's, his own answers too: an open Issue's lead hears it, a closed Issue's work is undone by an Issue the factory files",
          'x-cli': { args: ['option'] },
        },
      },
    )
    .post(
      '/decisions/:id/take-default',
      async ({ params, body }) => {
        const id = idOf('decision', params.id)
        if (!id) return unknownId('Decision', params.id)
        const result = await uses.takeDefault({ decisionId: id, attempt: body.attempt })
        if (!result.ok) return failed(result.error)
        return Response.json(
          DecisionReply.parse({ decision: decisionView(result.value.decision), issue: result.value.issue }),
        )
      },
      {
        params: Id,
        body: TakeDefaultBody,
        response: RESPONSES(DecisionReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'decision.take-default',
          summary:
            'the lead answers its own open Decision with the default it named, once it built on it: that Decision no longer holds the Issue (it works again unless a review or another Decision still holds it), so ship is taken',
        },
      },
    )
    // -- Standing words ----------------------------------------------------------------------------------------------
    .get(
      '/permissions',
      async ({ query }) => {
        const result = await uses.permissions(query.project)
        if (!result.ok) return failed(result.error)
        return Response.json(PermissionList.parse({ permissions: result.value.map(permissionView) }))
      },
      {
        query: z.object({ project: z.string().max(200).optional() }),
        response: RESPONSES(PermissionList, 422, 503),
        detail: {
          operationId: 'permission.list',
          summary: 'the standing words: what he answered from now on, the taken back ones too',
          'x-cli': { args: ['project'] },
        },
      },
    )
    .post(
      '/permissions/:id/withdraw',
      async ({ params, request }) => {
        const id = idOf('permission', params.id)
        if (!id) return unknownId('Standing word', params.id)
        const result = await uses.withdrawPermission({ id, by: ownerActorOf(request) })
        if (!result.ok) return failed(result.error)
        return Response.json(PermissionReply.parse({ permission: permissionView(result.value) }))
      },
      {
        params: Id,
        response: RESPONSES(PermissionReply, 404, 503),
        detail: {
          operationId: 'permission.withdraw',
          summary: 'take a standing word back: the next ask reaches him again, and what was done stays',
        },
      },
    )
    .post(
      '/permissions/:id/restore',
      async ({ params }) => {
        const id = idOf('permission', params.id)
        if (!id) return unknownId('Standing word', params.id)
        const result = await uses.restorePermission(id)
        if (!result.ok) return failed(result.error)
        return Response.json(PermissionReply.parse({ permission: permissionView(result.value) }))
      },
      {
        params: Id,
        response: RESPONSES(PermissionReply, 404, 409, 422, 503),
        detail: {
          operationId: 'permission.restore',
          summary: 'open a word taken back in the last ten minutes again',
        },
      },
    )
    // -- Artifacts ---------------------------------------------------------------------------------------------------
    .post(
      '/issues/:id/artifacts',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownId('Issue', params.id)
        const { attempt, ...raw } = body
        const result = await uses.submit({ issueId, attempt, raw, filer: callerFilerOf(request) })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue } = result.value
        const next = result.value.plan ? PLAN_ANSWER : commentsAnswer(artifact)
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
            ...(next ? { next } : {}),
          }),
        )
      },
      {
        params: Id,
        body: SubmitBody,
        response: RESPONSES(ArtifactReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'artifact.submit',
          summary:
            "the lead (or the owner, for his own Issue) hands over a Concept (the Issue waits for the verdict), a Spec (the lead's plan: it does not wait, and `next` says so; only an owner gate's, or a Replan that changes a gate's plan row, waits for the owner's verdict) or a Report (it never waits; --comments-within <hours> puts it on Yours until he opens it); a Report no Issue owns is `artifact new`",
        },
      },
    )
    .get(
      '/artifacts',
      async ({ query }) => {
        const issueId = query.issue ? issueRef(query.issue) : undefined
        if (issueId === null) return unknownId('Issue', query.issue ?? '')
        // with no list of projects nothing is known to be open: a chat's read is then empty
        const chat =
          query.thread === undefined
            ? undefined
            : { thread: query.thread, open: openProjects ? await openProjects() : [] }
        const result = await uses.artifacts({
          ...(chat ? { chat } : {}),
          ...(issueId ? { issueId } : {}),
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.contentFormat ? { format: query.contentFormat } : {}),
          ...(query.title ? { title: query.title } : {}),
          ...(query.plan ? { plan: query.plan } : {}),
          ...(query.retired === 'true' ? { retired: true } : {}),
          ...(query.opened === 'true' ? { byOpened: true } : {}),
          ...(query.before ? { before: query.before as ArtifactId } : {}),
          // one plan's or one chat's documents come whole: they are few beside every artifact
          limit: query.limit ?? (query.plan || chat ? 500 : 50),
        })
        if (!result.ok) return failed(result.error)
        // The list shows each artifact without its revisions' detail; `artifact show` has them.
        return Response.json(
          ArtifactList.parse({ artifacts: result.value.map((a) => summaryOf(a.artifact, [], a.links, a.changed, a)) }),
        )
      },
      {
        query: z.object({
          issue: z.string().meta(ISSUE_ID_META).optional(),
          /** `<project>/<plan>`: only the documents of this plan */
          plan: z.string().min(1).max(250).optional(),
          /** the number of a chat: only its documents (filed or revised there, of its plans, or named in a message) */
          thread: z.coerce.number().int().min(1).optional(),
          kind: z.enum(ARTIFACT_KINDS).optional(),
          contentFormat: z.enum(FORMATS).optional(),
          /** the exact title: a lookup of one known artifact must not depend on how many newer ones exist */
          title: z.string().min(1).max(300).optional(),
          /** `true` also lists the retired ones (`artifact retire`); they are hidden by default */
          retired: z.enum(['true', 'false']).optional(),
          /** order by when the owner last opened each; the ones he never opened follow, newest first */
          opened: z.enum(['true']).optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
          /** the id of the last artifact of the page before: what follows it in the list's order */
          before: z.string().max(64).optional(),
        }),
        response: RESPONSES(ArtifactList, 400, 404, 422, 503),
        detail: {
          operationId: 'artifact.list',
          summary:
            'artifacts, newest first (by when the owner last opened them with `opened`), of one plan with `plan`, of one chat with `thread`; a retired one only with `retired=true`',
        },
      },
    )
    .get(
      '/artifacts/search',
      async ({ query }) => {
        const result = await uses.search({
          query: query.q,
          retired: query.retired === 'true',
          limit: query.limit ?? SEARCH_LIMIT,
          product: await productNamed(DEFAULT_PRODUCTS_FILE, query.product, async () => (await openProjects?.()) ?? []),
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ArtifactSearch.parse({
            results: result.value.map((hit) => ({
              ...hit,
              createdAt: iso(hit.createdAt),
              comment: hit.comment && { ...hit.comment, at: iso(hit.comment.at) },
            })),
          }),
        )
      },
      {
        query: z.object({
          /** words, "quoted phrases" and -excluded ones */
          q: z.string().min(1).max(300),
          /** `true` also searches the retired ones */
          retired: z.enum(['true']).optional(),
          limit: z.coerce.number().int().min(1).max(SEARCH_LIMIT).optional(),
          product: z.string().min(1).max(200).optional().describe('only documents of this product, by its key or name'),
        }),
        response: RESPONSES(ArtifactSearch, 400, 422, 503),
        detail: {
          operationId: 'artifact.search',
          summary:
            'documents and comments by their text: title hits first, then by rank, one you have opened counting double',
          'x-cli': { args: ['q'] },
        },
      },
    )
    .get(
      '/artifact-pictures/:name',
      async ({ params }) => {
        const found = PICTURE_NAME.test(params.name) ? await uses.picture(params.name) : null
        if (!found?.ok) return failure(404, 'no picture', 'not_found')
        return new Response(Uint8Array.from(found.value), {
          // the name is the content's hash, so the address never answers anything else
          headers: {
            'content-type': `image/${pictureTypeOfName(params.name)}`,
            'cache-control': 'private, max-age=31536000, immutable',
          },
        })
      },
      {
        params: z.object({ name: z.string() }),
        response: errorResponses(404, 422),
        detail: { 'x-cli': { hidden: true } },
      },
    )
    .get(
      '/artifacts/:id/changes',
      async ({ params, query, request }) => {
        const found = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!found) return unknownId('artifact', params.id)
        const id = found as string as ArtifactId
        const redact = callerOf(request) === 'read'
        // the read token sees what the document route shows it, and nothing of when the owner opened it
        if (redact) {
          const seen = await uses.artifact({ artifactId: id, revision: null })
          // the compare checks no repo, so a visibility read that fails ends the request
          if (!seen.ok)
            return seen.error.kind === 'timeout' || seen.error.kind === 'gone'
              ? failed(seen.error)
              : unknownId('artifact', params.id)
          const open = openProjects ? await openProjects() : []
          if (!readTokenSees(seen.value.artifact, open)) return unknownId('artifact', params.id)
        }
        const result = await uses.changes({
          artifactId: id,
          from: query.from ?? null,
          to: query.to ?? null,
          byOpening: !redact,
        })
        if (!result.ok) return failed(result.error)
        return Response.json(ArtifactChanges.parse(result.value))
      },
      {
        params: Id,
        query: z.object({
          from: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .describe('the older revision; without it, the one he had open'),
          to: z.coerce.number().int().min(1).optional().describe('the newer revision; without it, the newest'),
        }),
        response: RESPONSES(ArtifactChanges, 400, 404, 422, 503),
        detail: {
          operationId: 'artifact.changes',
          summary: 'what is new in a document between two revisions, by default since the owner last had it open',
        },
      },
    )
    .get(
      '/artifacts/:id',
      async ({ params, query, request }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.artifact({
          artifactId: id as string as ArtifactId,
          revision: query.revision ?? null,
          inlined: callerOf(request) === 'console',
        })
        const redact = callerOf(request) === 'read'
        // a failure (a revision it has not got) must not tell the read token that an artifact exists; a database that did
        // not answer says nothing about it, and is a 503 to retry, never a missing artifact
        if (!result.ok) {
          const unanswered = result.error.kind === 'timeout' || result.error.kind === 'gone'
          return redact && !unanswered ? unknownId('artifact', params.id) : failed(result.error)
        }
        const detail = result.value
        // the read token reads an artifact outside the work repos, a Decision aside: a work repo's artifact, a Decision and an artifact
        // with no repo answer as an unknown id does, and the owner's own words (annotations, verdicts) are blanked
        if (redact) {
          const open = openProjects ? await openProjects() : []
          if (!readTokenSees(detail.artifact, open)) return unknownId('artifact', params.id)
        }
        const facts = redact
          ? new Map()
          : await sessionFacts([...new Set(detail.revisions.flatMap((r) => r.filer?.session ?? []))])
        // the read token is told neither who wrote it, its plans nor when the owner opened it
        const shown = redact
          ? summaryOf(
              { ...detail.artifact, plans: [], openedAt: null },
              detail.revisions.map((revision) => ({ ...revision, filer: null })),
              detail.links,
            )
          : summaryOf(detail.artifact, detail.revisions, detail.links, undefined, undefined, facts)
        // the Console reads a document's plans on their own route (`/plans`), so the document never waits for the roadmap
        const plans = redact || callerOf(request) === 'console' ? { plans: [], newer: null } : await artifactPlans(id)
        const { artifact } = detail
        const chat = redact
          ? null
          : await chatOf({
              id: artifact.id,
              title: artifact.title,
              repo: artifact.repo ?? artifact.issueRepo ?? null,
              plans: (artifact.plans ?? []).map((plan) => plan.plan),
            })
        return Response.json(
          ArtifactDetail.parse({
            ...plans,
            chat,
            artifact: shown,
            revision: detail.revision,
            content: detail.content,
            imageHosts: detail.imageHosts,
            pictures: detail.pictures,
            annotations: redact ? [] : detail.annotations.filter((a) => a.anchor === 'anchored').map(annotationView),
            unanchored: redact ? [] : detail.annotations.filter((a) => a.anchor === 'unanchored').map(annotationView),
            verdicts: redact ? [] : detail.verdicts.map(verdictView),
          }),
        )
      },
      {
        params: Id,
        query: z.object({ revision: z.coerce.number().int().min(1).optional() }),
        response: RESPONSES(ArtifactDetail, 400, 404, 422, 503),
        detail: {
          operationId: 'artifact.show',
          summary:
            'an artifact with one revision, its annotations (and the Unanchored ones) and verdicts; the read token gets the content of an artifact outside the work repos, with those three empty, and 404 for any other or a Decision',
        },
      },
    )
    .post(
      '/artifacts/:id/revisions',
      async ({ params, body, request }) => {
        const id = idOf('artifact', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.revise({
          filer: callerFilerOf(request),
          artifactId: id,
          attempt: body.attempt ?? null,
          content: body.content,
          note: body.note ?? null,
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
            ...(result.value.plan ? { next: PLAN_ANSWER } : {}),
          }),
        )
      },
      {
        params: Id,
        body: ReviseBody,
        response: RESPONSES(ArtifactReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'artifact.revise',
          summary:
            'a revision of an artifact: the lead after a verdict of Changes, or, with no attempt, whoever filed a Report, one handed over with an Issue (`issue new --spec`) included',
        },
      },
    )
    .post(
      '/artifacts/:id/annotations',
      async ({ params, body, request }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.annotate({
          artifactId: id as string as ArtifactId,
          revision: body.revision ?? null,
          author: body.author,
          his: callerOf(request) === 'console',
          raw: {
            quote: body.quote,
            path: body.path,
            occurrence: body.occurrence,
            prefix: body.prefix,
            suffix: body.suffix,
            image: body.image,
            comment: body.comment,
          },
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
          }),
        )
      },
      {
        params: Id,
        body: AnnotateBody,
        response: RESPONSES(ArtifactReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'artifact.annotate',
          summary:
            'a comment anchored by a quote and a path, or by an image anchor (a picture, and optionally a spot on it); the owner token only, a lead or the orchestrator gets 403 whatever --author says (a lead answers a comment with annotation-reply)',
        },
      },
    )
    .patch(
      '/artifacts/:id/annotations/:annotationId',
      async ({ params, body, request }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.editAnnotation({
          artifactId: id as string as ArtifactId,
          annotationId: params.annotationId,
          his: callerOf(request) === 'console',
          raw: body,
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
          }),
        )
      },
      {
        params: AnnotationIds,
        body: EditAnnotationBody,
        response: RESPONSES(ArtifactReply, 400, 404, 422, 503),
        detail: {
          operationId: 'artifact.annotation-edit',
          summary: "the owner changes an annotation's comment",
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/artifacts/:id/annotations/:annotationId/reply',
      async ({ params, body }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.replyAnnotation({
          artifactId: id as string as ArtifactId,
          annotationId: params.annotationId,
          attempt: body.attempt ?? null,
          raw: { disposition: body.disposition, note: body.note, now: body.now },
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue, notice } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
            ...(notice ? { notice } : {}),
          }),
        )
      },
      {
        params: AnnotationIds,
        body: AnnotationReplyBody,
        response: RESPONSES(ArtifactReply, 400, 404, 422, 503),
        detail: {
          operationId: 'artifact.annotation-reply',
          summary:
            "the lead answers one of the owner's annotations: applied, deferred or declined, with a note (a standalone artifact has no attempt: whoever filed it answers)",
        },
      },
    )
    .delete(
      '/artifacts/:id/annotations/:annotationId',
      async ({ params }) => {
        const id = idOf('artifact', params.id) ?? idOf('decision', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.deleteAnnotation({
          artifactId: id as string as ArtifactId,
          annotationId: params.annotationId,
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: null,
            issue,
          }),
        )
      },
      {
        params: AnnotationIds,
        response: RESPONSES(ArtifactReply, 400, 404, 503),
        detail: {
          operationId: 'artifact.annotation-delete',
          summary: 'the owner deletes an annotation',
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/artifacts/:id/verdict',
      async ({ params, body, request }) => {
        const id = idOf('artifact', params.id)
        if (!id) return unknownId('artifact', params.id)
        const result = await uses.verdict({
          artifactId: id,
          verdict: body.verdict,
          note: body.note ?? null,
          revision: body.revision ?? null,
          by: delegateActorOf(request),
          his: callerOf(request) === 'console',
        })
        if (!result.ok) return failed(result.error)
        const { artifact, revisions, issue, verdict } = result.value
        return Response.json(
          ArtifactReply.parse({
            result: result.value.result,
            artifact: summaryOf(artifact, revisions, result.value.links),
            verdict: verdictView(verdict),
            issue,
          }),
        )
      },
      {
        params: Id,
        body: VerdictBody,
        response: RESPONSES(ArtifactReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'artifact.verdict',
          summary:
            "the owner's verdict: looks_good, with_notes, changes or no_longer_applies; it reaches the lead as its next turn. The orchestrator gives its own on a Spec that is no owner gate (recorded as its own); on an owner gate, a Concept or a Report it records the owner's, relayed on his word. His own verdict on the same revision replaces either",
        },
      },
    )
    // -- Errands -----------------------------------------------------------------------------------------------------
    .post(
      '/issues/:id/errands',
      async ({ params, body }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownId('Issue', params.id)
        const { attempt, call, ...raw } = body
        const result = await uses.raiseErrand({ issueId, attempt, raw, ...(call ? { call } : {}) })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            issue: result.value.issue,
            ...joinedNothing(result.value),
            ...(result.value.notice ? { notice: result.value.notice } : {}),
            wordsNotice: wordsNotice({ act: raw.summary, ifLeft: raw.ifLeft }),
            // a raise that stored a new Errand, once: a replay or a join says nothing
            ...(result.value.result === 'applied' ? { cardNotice: cardNotice(result.value.errand.card ?? null) } : {}),
            ...(result.value.open?.length
              ? { join: `factory errand raise ${issueNumber(issueId)} <your flags> --join <errand>` }
              : {}),
            ...(result.value.check ? { check: result.value.check } : {}),
          }),
        )
      },
      {
        params: Id,
        body: ErrandBody,
        response: RESPONSES(ErrandReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.raise',
          summary: "the lead needs the owner's hands: a portal step, a device run, a prompt",
        },
      },
    )
    .get(
      '/errands',
      async ({ query }) => {
        const issueId = query.issue ? issueRef(query.issue) : undefined
        if (issueId === null) return unknownId('Issue', query.issue ?? '')
        const result = await uses.errands({
          ...(issueId ? { issueId } : {}),
          ...(query.open ? { open: query.open === 'yes' } : {}),
          limit: query.limit ?? 50,
        })
        if (!result.ok) return failed(result.error)
        return Response.json(ErrandList.parse({ errands: result.value.map(errandView) }))
      },
      {
        query: z.object({
          issue: z.string().meta(ISSUE_ID_META).optional(),
          open: z.enum(['yes', 'no']).optional(),
          limit: z.coerce.number().int().min(1).max(500).optional(),
        }),
        response: RESPONSES(ErrandList, 400, 404, 422, 503),
        detail: { operationId: 'errand.list', summary: 'Errands, newest first' },
      },
    )
    .get(
      '/errands/:id',
      async ({ params }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const result = await uses.errand(id)
        if (!result.ok) return failed(result.error)
        return Response.json(ErrandView.parse(errandView(result.value)))
      },
      {
        params: Id,
        response: RESPONSES(ErrandView, 404, 503),
        detail: { operationId: 'errand.show', summary: 'one Errand' },
      },
    )
    .post(
      '/errands/:id/done',
      async ({ params, body, request }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        // a lead (the agent token) closes for the Issue it names, as the lead's close; a member closes on evidence, as itself
        const lead = callerOf(request) === 'agent'
        const leadIssue = lead && body.issue ? issueRef(body.issue) : undefined
        if (lead && body.issue && !leadIssue) return unknownId('Issue', body.issue)
        const result = await uses.finishErrand({
          errandId: id,
          note: body.note ?? null,
          by: lead ? 'lead' : collabActorOf(request),
          ...(leadIssue ? { issue: leadIssue } : {}),
          ...(body.confirmedBy ? { confirmedBy: body.confirmedBy } : {}),
          ...(body.outcome ? { outcome: body.outcome } : {}),
          ...(body.run ? { run: body.run } : {}),
          // a delegate's or a lead's done has its own rule for the check
          ...(body.look ? { look: true } : {}),
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            issue: result.value.issue,
            ...(result.value.check ? { check: result.value.check } : {}),
          }),
        )
      },
      {
        params: Id,
        body: ErrandDoneBody,
        response: RESPONSES(ErrandReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.done',
          summary:
            "the owner did it, found it not needed, or answers it with `note` (`outcome`); the orchestrator may close one its operator confirmed, with `confirmedBy` (recorded as the orchestrator's), or relay the owner's answer; a lead closes an Errand its own Issue raised or joined, as `not_needed` and with a note (recorded as the lead's): the lead hears it as its next turn",
        },
      },
    )
    .post(
      '/errands/:id/join',
      async ({ params, body, request }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const into = idOf('errand', body.into)
        if (!into) return unknownId('Errand', body.into)
        const result = await uses.joinErrands({ errandId: id, into, by: teamActorOf(request) })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            issue: result.value.issue,
          }),
        )
      },
      {
        params: Id,
        body: ErrandJoinBody,
        response: RESPONSES(ErrandReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.join',
          summary:
            'two open Errands ask one thing: close this one as superseded and let its Issue, and all that joined it, wait on the other (refused where the other has another command)',
          'x-cli': { args: ['into'] },
        },
      },
    )
    .post(
      '/errands/:id/turn-back',
      async ({ params, body, request }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const result = await uses.turnBackErrand({
          errandId: id,
          note: body.note,
          by: collabActorOf(request),
          ...(body.self ? { self: true } : {}),
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            issue: result.value.issue,
            ...(result.value.notice ? { notice: result.value.notice } : {}),
            ...(result.value.permission ? { permission: result.value.permission } : {}),
          }),
        )
      },
      {
        params: Id,
        body: ErrandTurnBackBody,
        response: RESPONSES(ErrandReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.turn-back',
          summary:
            'turns an Errand back, not done (the owner, the orchestrator, a member or the agent of a chat): the note says what to do instead, and the lead hears it as its next turn',
        },
      },
    )
    .post(
      '/errands/:id/return',
      async ({ params, body, request }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const { tried, say, issue, key: requestKey, summary, detail, cmd, host, doneWhen, need } = body
        // the Console door takes his words alone: a command or a check is shell text the server runs, and it asks no token
        if (callerOf(request) === 'console' && Object.keys(body).some((key) => key !== 'say'))
          return failure(403, `Errand ${id}: from the Console a return carries --say alone`, 'forbidden')
        // a lead (the agent token) returns for the Issue it names, an asker by its request's key; a person as themself
        const agent = callerOf(request) === 'agent'
        const leadIssue = agent && issue ? issueRef(issue) : undefined
        if (agent && issue && !leadIssue) return unknownId('Issue', issue)
        if (agent && !leadIssue && !requestKey)
          return failed({
            kind: 'not_yours',
            detail: `Errand ${id}: an agent returns it as the lead of its Issue (--issue) or as its asker (--key)`,
          })
        const result = await uses.returnErrand({
          errandId: id,
          returner: leadIssue
            ? { kind: 'lead', issueId: leadIssue }
            : agent
              ? { kind: 'asker', key: requestKey ?? '' }
              : { kind: 'actor', by: teamActorOf(request) },
          tried,
          say,
          change: { summary, detail, command: cmd, host, doneWhen, need },
        })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            issue: result.value.issue,
          }),
        )
      },
      {
        params: Id,
        body: ErrandReturnBody,
        response: RESPONSES(ErrandReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.return',
          summary:
            'send a handed-back or answered Errand to him again as the same matter, with --tried "<ran and said>" or --say "<words>": its raising or joining lead, its asker (--key), a member, the orchestrator, or he himself (any closed one)',
        },
      },
    )
    .post(
      '/matters/:id/later',
      async ({ params, body, request }) => {
        const chosen = [body.until !== undefined, body.sign !== undefined, body.now === true].filter(Boolean).length
        if (chosen !== 1) return failure(422, 'give exactly one of --until, --sign or --now', 'invalid_request')
        const by = ownerActorOf(request) === 'orchestrator' ? ('orchestrator' as const) : ('owner' as const)
        const result = await uses.matterLater({
          id: params.id,
          until: body.until === undefined ? undefined : new Date(body.until),
          sign: body.sign,
          now: body.now,
          words: body.words,
          by,
        })
        if (!result.ok) {
          const { error } = result
          if (error.kind === 'unknown_matter') return failure(404, `nothing of yours is ${error.id}`, 'not_found')
          if (error.kind === 'past') return failure(422, '--until is not a time to come', 'invalid_request')
          return failure(503, 'detail' in error ? error.detail : error.kind, 'unavailable')
        }
        return Response.json(
          MatterLaterReply.parse({ ...result.value, until: result.value.until?.toISOString() ?? null }),
        )
      },
      {
        params: Id,
        body: MatterLaterBody,
        response: RESPONSES(MatterLaterReply, 400, 404, 422, 503),
        detail: {
          operationId: 'matter.later',
          summary:
            '"not now": the matter (any id of `read yours`) leaves his list until a time or the MacBook in use, and the lead of its Issue hears it once; `--now` ends it',
        },
      },
    )
    .post(
      '/errands/:id/approve',
      async ({ params, body, request }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const relayedBy = delegateActorOf(request) === 'orchestrator' ? ('orchestrator' as const) : undefined
        const result = await uses.approveErrand({ errandId: id, relayedBy, words: body?.note })
        if (!result.ok) return failed(result.error)
        // answers at once: the command runs on and records what it came to
        void result.value.done
        return Response.json(ErrandApproveReply.parse({ errand: errandView(result.value.errand), started: true }))
      },
      {
        params: Id,
        body: ErrandApproveBody,
        response: RESPONSES(ErrandApproveReply, 400, 404, 409, 422, 503),
        detail: {
          operationId: 'errand.approve',
          summary:
            "the owner's yes on an `approval` Errand: its command runs on the mini (server-side, secrets left out) and what it came to is recorded; the orchestrator gives it on his word (recorded as relayed by it), an agent's token is refused. Answers at once; the Errand closes by its check when the command exits 0",
        },
      },
    )
    .post(
      '/errands/:id/check',
      async ({ params }) => {
        const id = idOf('errand', params.id)
        if (!id) return unknownId('Errand', params.id)
        const result = await uses.checkErrand({ errandId: id })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandCheckReply.parse({
            outcome: result.value.outcome,
            note: result.value.note,
            errand: errandView(result.value.errand),
          }),
        )
      },
      {
        params: Id,
        response: RESPONSES(ErrandCheckReply, 400, 404, 422, 503),
        detail: {
          operationId: 'errand.check',
          summary:
            "run the Errand's doneWhen or check now instead of at the desk pass: a doneWhen closes it on exit 0; a check keeps it on exit 0 and closes it on exit 1..125 once it has exited 0 before (a reachability probe: passing closes it)",
        },
      },
    )
    .post(
      '/errands/requests',
      async ({ body, request }) => {
        // a lead (the agent token) names its Issue: the request it raises joins that Issue, which may close it as not_needed
        const lead = callerOf(request) === 'agent'
        const leadIssue = lead && body.issue ? issueRef(body.issue) : undefined
        if (lead && body.issue && !leadIssue) return unknownId('Issue', body.issue)
        // the agent of a chat asks as an agent of a repo and says which product it asks about: its gate checked both
        const thread = threadOf(request)
        if (thread !== null && ((!body.repo && !body.plan) || !agentRepoOf(body.source ?? '')))
          return failed({
            kind: 'invalid',
            detail:
              'name who asks and the product: --source agent:<repo> with --repo <project> or --plan <project>/<plan>',
          })
        // a chat's key replaces only its own older request, never one somebody else filed under the same words
        const raw = thread !== null && body.key ? { ...body, key: `thread:${thread}:${body.key}` } : body
        const result = await uses.requestErrand({ raw, ...(leadIssue ? { issue: leadIssue } : {}) })
        if (!result.ok) return failed(result.error)
        return Response.json(
          ErrandRequestReply.parse({
            result: result.value.result,
            errand: errandView(result.value.errand),
            superseded: result.value.superseded,
            ...joinedNothing(result.value),
            ...(result.value.result === 'applied' ? { cardNotice: cardNotice(result.value.errand.card ?? null) } : {}),
            notice: result.value.notice,
            wordsNotice: wordsNotice({ act: body.text?.split('\n')[0], ifLeft: body.ifLeft }),
          }),
        )
      },
      {
        body: ErrandRequestBody,
        response: RESPONSES(ErrandRequestReply, 400, 422, 503),
        detail: {
          operationId: 'errand.request',
          summary:
            "a request for the owner's hands that no Issue raised (`ask-human.sh`): a command, a doneWhen that exits 0 once it is done (or the older check, exit 0 while needed), an expiry, a key that replaces an older request; repo or plan says which product it is about",
        },
      },
    )
    // -- The owner's line and the pass -------------------------------------------------------------------------------
    .get(
      '/pages',
      async ({ query }) => {
        const result = await uses.pages(query.limit ?? 50)
        if (!result.ok) return failed(result.error)
        return Response.json(PageList.parse({ pages: result.value.map(pageView) }))
      },
      {
        query: z.object({ limit: z.coerce.number().int().min(1).max(500).optional() }),
        response: RESPONSES(PageList, 400, 422, 503),
        detail: {
          operationId: 'page.list',
          summary: "what is on the owner's line: checkpoints only, with whether each was sent",
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/checkpoints/pass',
      async () => {
        const result = await uses.pass()
        if (!result.ok) return failed(result.error)
        return Response.json(PassReply.parse(result.value))
      },
      {
        response: RESPONSES(PassReply, 503),
        detail: {
          operationId: 'checkpoint.pass',
          summary: 'one pass now: answer the open Decisions (default, owner), then send the pages that planned',
          'x-cli': { hidden: true },
        },
      },
    )

/** Use cases that answer nothing: for the OpenAPI document alone (the CLI generator, the contract tests). */
export const documentOnlyUses: CheckpointUses = new Proxy({} as CheckpointUses, {
  get: () => () => Promise.reject(new Error('the checkpoints use cases are not wired in this app')),
})
