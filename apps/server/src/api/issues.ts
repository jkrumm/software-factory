import {
  AmendBody,
  NameBody,
  ArtifactReply,
  ReadBody,
  CancelBody,
  type Filer,
  PauseBody,
  DecisionReply,
  filingAdvice,
  GOOD_ISSUE_LINE,
  textFacts,
  IssueAnswerBody,
  LeadVerbAnswer,
  LinkArtifactBody,
  NewArtifactBody,
  NewIssueAnswer,
  NewIssueBody,
  NoteAnswer,
  NoteBody,
  RefileAnswer,
  RefileBody,
  SeatBody,
  SessionNoteBody,
  WithdrawBody,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { Collection } from '../app/artifact-collections.ts'
import type { StandaloneArtifact, StandaloneArtifactError } from '../app/artifact-new.ts'
import type { Answered } from '../app/checkpoints.ts'
import type { IssueAnswerError } from '../app/issue-answer.ts'
import type { AmendInput, AmendRefused, NameInput } from '../app/issue-amend.ts'
import type { NewIssueError, NewIssueInput, NewIssued } from '../app/issue-new.ts'
import type { RefileError, Refiled, RefileInput } from '../app/issue-refile.ts'
import {
  type NoteInput,
  type NoteOutcome,
  type Seated,
  type SeatIssueError,
  type SessionNoteError,
  type StopAnswer,
  took,
} from '../app/issue-owner.ts'
import type { IssueWriteError, Recorded } from '../app/issues.ts'
import type { Written } from './written.ts'
import { err, portError, type PortError, type Result } from '../kernel/result.ts'
import {
  type CollabActor,
  memberActor,
  type MemberActor,
  type OwnerActor,
  threadActor,
  type ThreadActor,
} from '../kernel/events.ts'
import type { HisMessage } from '../app/threads.ts'
import { idOf, type IssueId, issueNumber } from '../kernel/ids.ts'
import { type ArtifactId, type CollectionId, commentsAnswer } from '../domains/checkpoints/artifact.ts'
import type { CollectionRecord, CollectionStats } from '../domains/checkpoints/ports.ts'
import type { Cascade, SupersedeRefused } from '../app/planning-chain.ts'
import { callerOf, collabActorOf, delegateActorOf, memberOf, ownerActorOf, threadOf } from './auth.ts'
import { threadCallOf } from './thread-gate.ts'
import { failureOf as planningFailure } from './planning.ts'
import { callerFilerOf } from './filer.ts'
import { decisionView, failed as checkpointFailure, summaryOf } from './checkpoints.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import { failure, issueMove, verbResponse, writeFailure } from './written.ts'

/** The owner's Issue verbs and the session note, bound in `main.ts`. */
export interface IssueApi {
  file(input: NewIssueInput): Promise<Result<NewIssued, NewIssueError | PortError>>
  refile(input: RefileInput): Promise<Result<Refiled, RefileError | PortError>>
  /** the cost line of a seat's tier (`read/seat-cost.ts`), or null when the usage schema cannot be read or answers late: filing never fails on it */
  seatCost(tier: string): Promise<string | null>
  /** a Report no Issue owns, linked to the Issues it concerns */
  newArtifact(input: {
    repo: string
    raw: unknown
    issues: IssueId[]
    key?: string | undefined
    plans?: readonly string[] | undefined
    filer?: Filer | undefined
  }): Promise<Result<StandaloneArtifact, StandaloneArtifactError | PortError>>
  linkArtifact(input: {
    artifactId: ArtifactId
    issueId: IssueId | null
    plans?: readonly string[] | undefined
  }): Promise<Result<StandaloneArtifact, StandaloneArtifactError | PortError>>
  /** the owner's look at an artifact: the revision he saw */
  readArtifact(input: {
    artifactId: ArtifactId
    revision?: number | undefined
    /** the orchestrator marks it on his word */
    relayedBy?: 'orchestrator' | undefined
    /** its page was opened */
    opened?: boolean | undefined
  }): Promise<Result<StandaloneArtifact, StandaloneArtifactError | PortError>>
  unreadArtifact(input: {
    artifactId: ArtifactId
    unread: boolean
  }): Promise<Result<StandaloneArtifact, StandaloneArtifactError | PortError>>
  /** hide a Report from the artifact list, or bring it back */
  retireArtifact(input: {
    artifactId: ArtifactId
    retired: boolean
  }): Promise<Result<StandaloneArtifact, StandaloneArtifactError | PortError>>
  /** the collections of artifacts, pinned first (`artifact collection`) */
  listCollections(): Promise<Result<{ collection: CollectionRecord; stats: CollectionStats }[], PortError>>
  readCollection(input: { id: CollectionId }): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  unreadCollection(input: {
    id: CollectionId
    unread: boolean
  }): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  showCollection(id: CollectionId): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  newCollection(input: {
    title: string
    repo?: string | undefined
    lead?: string | undefined
    add: readonly string[]
    key?: string | undefined
  }): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  editCollection(input: {
    id: CollectionId
    title?: string | undefined
    lead?: string | undefined
    add: readonly string[]
    remove: readonly string[]
  }): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  pinCollection(input: {
    id: CollectionId
    pinned: boolean
  }): Promise<Result<Collection, StandaloneArtifactError | PortError>>
  cancel(input: {
    issueId: IssueId
    reason: string
    actor: CollabActor
    shippedElsewhere?: boolean | undefined
    by?: IssueId | undefined
    cascade?: boolean | undefined
    call?: string | undefined
    filer?: Filer | undefined
  }): Promise<Result<Recorded & { cascade?: Cascade }, IssueWriteError | SupersedeRefused | PortError>>
  amend(input: AmendInput): Promise<Result<Recorded, AmendRefused | IssueWriteError | PortError>>
  name(input: NameInput): Promise<Result<Recorded & { notice?: string }, AmendRefused | IssueWriteError | PortError>>
  pause(input: {
    issueId: IssueId
    reason: string
    until?: string | undefined
    now?: boolean | undefined
    actor: OwnerActor | ThreadActor
    call?: string | undefined
    his?: HisMessage | null | undefined
  }): Promise<Result<Recorded & { stop?: StopAnswer }, IssueWriteError | PortError>>
  withdraw(input: {
    issueId: IssueId
    from: string
    reason: string
    call?: string | undefined
    filer?: Filer | undefined
  }): Promise<Written>
  note(input: NoteInput): Promise<Result<NoteOutcome, NoteError>>
  seat(input: {
    issueId: IssueId
    seat: unknown
    actor: CollabActor
    call?: string | undefined
  }): Promise<Result<Seated, SeatIssueError | PortError>>
  answer(input: {
    issueId: IssueId
    answer: string
    by: OwnerActor
    decision?: string | undefined
  }): Promise<Result<Answered, IssueAnswerError | PortError>>
  sessionNote(input: {
    session: string
    text: string
    actor: OwnerActor | MemberActor | ThreadActor | 'factory'
    call?: string | undefined
    via?: 'orchestrator' | undefined
    filer?: Filer | undefined
    his?: HisMessage | null | undefined
  }): Promise<Result<NoteOutcome, SessionNoteError | PortError>>
}

type NoteError = Parameters<typeof writeFailure>[0]

const gone = async () => err(portError('gone', 'the Issue verbs are not wired into this server'))
const unwired: IssueApi = {
  file: gone,
  refile: gone,
  seatCost: async () => null,
  newArtifact: gone,
  linkArtifact: gone,
  retireArtifact: gone,
  readArtifact: gone,
  readCollection: gone,
  unreadArtifact: gone,
  unreadCollection: gone,
  listCollections: gone,
  showCollection: gone,
  newCollection: gone,
  editCollection: gone,
  pinCollection: gone,
  cancel: gone,
  amend: gone,
  name: gone,
  pause: gone,
  withdraw: gone,
  note: gone,
  seat: gone,
  answer: gone,
  sessionNote: gone,
}

const unknownIssue = (text: string): Response =>
  Response.json(failure(`no Issue ${text}`, 'not_found'), { status: 404 })

/** A 422 of `issue new`: the reason, then what a good Issue carries. */
const refusedFiling = (error: string, code: string): Response =>
  Response.json(failure(`${error}\n${GOOD_ISSUE_LINE}`, code), { status: 422 })

/** The error of a filing as the HTTP answer: 422 for what the request names wrongly, 409 for what the state refuses. */
function fileFailure(error: NewIssueError | PortError): Response {
  switch (error.kind) {
    case 'repo_outside_roots':
      return refusedFiling(error.detail, 'repo_outside_roots')
    case 'seat_refused':
      return refusedFiling(`${error.field}: ${error.detail}`, 'seat_refused')
    case 'unknown_plan':
      return Response.json(failure(error.detail, 'unknown_plan'), { status: 404 })
    case 'plan_not_open':
      return Response.json(failure(error.detail, 'plan_not_open'), { status: 409 })
    case 'unknown_issue': {
      const named = 'issue' in error ? error.issue : error.issueId
      return refusedFiling(`after: no Issue ${named}`, 'unknown_after')
    }
    case 'issue_closed':
      return refusedFiling(`after: ${error.issue} is closed: nothing can wait for it`, 'after_closed')
    case 'cycle':
    case 'unknown_edge':
    case 'wrong_state':
    case 'unknown_project':
    case 'unknown_gate':
    case 'not_a_replan':
    case 'not_approved':
    case 'outside_project':
    case 'refused':
    case 'version_conflict':
    case 'key_taken':
    case 'filing_refused': {
      const out = 'detail' in error ? error.detail : error.kind
      return Response.json(failure(out, error.kind === 'version_conflict' ? 'version_conflict' : 'refused'), {
        status: 409,
      })
    }
    default:
      return Response.json(failure(`the database: ${error.detail}`, 'unavailable'), { status: 503 })
  }
}

function noteResponse(result: Result<NoteOutcome, NoteError | PortError>): Response {
  if (!result.ok) {
    const out = writeFailure(result.error)
    return Response.json(out.body, { status: out.status })
  }
  const { noted, woken } = result.value
  if (noted.result === 'refused') {
    return Response.json(failure(noted.event.detail ?? 'the Issue refused the note', 'refused'), { status: 409 })
  }
  const wokenDetail = woken && !took(woken) ? (woken.event.detail ?? 'the Issue did not wake') : null
  return Response.json(
    NoteAnswer.parse({
      noted: took(noted),
      woken: woken !== null && took(woken),
      detail: took(noted) ? wokenDetail : (noted.event.detail ?? 'the Issue ignored the note'),
      issue: issueMove(woken ?? noted),
    }),
  )
}

function answerFailure(error: IssueAnswerError | PortError): Response {
  switch (error.kind) {
    case 'no_open_decision':
      return Response.json(failure(`${error.issueId} has no open Decision`, 'no_open_decision'), { status: 409 })
    case 'ambiguous':
      return Response.json(
        failure(`${error.issueId} has ${error.decisions.length} open Decisions: name one with decision`, 'ambiguous', {
          decisions: error.decisions,
        }),
        { status: 409 },
      )
    default:
      return checkpointFailure(error)
  }
}

const Params = z.object({ id: z.string() })

/** A standalone artifact write as the HTTP answer: the artifact with the Issues it is linked to, no Issue moved. */
function standaloneResponse(
  result: Result<StandaloneArtifact, StandaloneArtifactError | PortError>,
  /** the filing's answer: it says what the author of a Report that asks for comments does next */
  options: { asks?: boolean } = {},
): Response {
  if (!result.ok) {
    return result.error.kind === 'repo_outside_roots'
      ? Response.json(failure(result.error.detail, 'repo_outside_roots'), { status: 422 })
      : checkpointFailure(result.error)
  }
  const { artifact, revisions, links } = result.value
  const next = options.asks ? commentsAnswer(artifact) : null
  const unknown = result.value.unknownPlans.join(', ')
  return Response.json(
    ArtifactReply.parse({
      result: result.value.result,
      artifact: summaryOf(artifact, revisions, links),
      verdict: null,
      issue: null,
      ...(next ? { next } : {}),
      ...(unknown ? { notice: `no plan ${unknown} is known to the server: stored all the same` } : {}),
    }),
  )
}

/**
 * `issue new|cancel|note|answer` (the owner's) and `session note` (a lead's session, typed by the owner or an agent).
 * The owner's verbs take an Issue as `issue_12` or `12`.
 */
export const issueRoutes = (wired: IssueApi | undefined) => {
  const api = wired ?? unwired
  return new Elysia()
    .post(
      '/issues',
      async ({ body, request }) => {
        if (body.alone && (body.after?.length ?? 0) > 0) {
          return refusedFiling('alone and after contradict each other: give one', 'refused')
        }
        if (body.specTitle !== undefined && body.spec === undefined) {
          return refusedFiling('specTitle titles a Spec: give spec too', 'refused')
        }
        // a cure can go before every plan rank: who may not say it with `issue cures` may not say it while filing
        const caller = callerOf(request)
        if (body.cures !== undefined && (caller === 'hermes' || caller === 'thread')) {
          return Response.json(
            failure(`${caller} may not say what an Issue cures: file it without cures`, 'forbidden'),
            {
              status: 403,
            },
          )
        }
        const after: IssueId[] = []
        for (const text of body.after ?? []) {
          const id = issueRef(text)
          if (!id) return refusedFiling(`after: no Issue ${text}`, 'unknown_after')
          after.push(id)
        }
        const filed = await api.file({
          repo: body.repo,
          title: body.title,
          name: body.name,
          facts: body.facts,
          seat: body.seat,
          lane: body.lane,
          checkpoint: body.checkpoint,
          spec: body.spec,
          specTitle: body.specTitle,
          text: body.text,
          key: body.key,
          source: body.source ?? 'request',
          after,
          alone: body.alone,
          notBefore: body.notBefore,
          plan: body.plan,
          cures: body.cures,
          actor: collabActorOf(request),
          his: threadCallOf(request)?.his,
          filer: callerFilerOf(request),
        })
        if (!filed.ok) return fileFailure(filed.error)
        // a seat filed by hand says what it costs; never a reason to refuse
        const seatCost =
          filed.value.filed && filed.value.issue.seat ? await api.seatCost(filed.value.issue.seat.tier) : null
        // keys written into the text count too: the lead reads text and facts as one note
        const advice = filingAdvice({ ...textFacts(body.text ?? ''), ...body.facts })
        return Response.json(
          NewIssueAnswer.parse({
            issue: filed.value.issue.id,
            id: filed.value.issue.id,
            state: filed.value.issue.state,
            filed: filed.value.filed,
            ...(filed.value.issue.seat ? { seat: filed.value.issue.seat } : {}),
            ...(filed.value.seatNotice ? { seatNotice: filed.value.seatNotice } : {}),
            ...(seatCost ? { seatCost } : {}),
            ...(filed.value.notice ? { notice: filed.value.notice } : {}),
            ...(advice.length > 0 ? { advice } : {}),
            ...(filed.value.issue.plan
              ? { plan: { id: filed.value.issue.plan, rank: filed.value.planRank ?? null } }
              : {}),
          }),
        )
      },
      {
        body: NewIssueBody,
        response: { 200: NewIssueAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.new',
          summary:
            'the owner files an Issue: a repo, a title, optional text, facts, a lead seat and Issues it waits for',
        },
      },
    )
    .post(
      '/v1/artifacts',
      async ({ body, request }) => {
        const issues: IssueId[] = []
        for (const text of body.issue ?? []) {
          const id = issueRef(text)
          if (!id) return Response.json(failure(`issue: no Issue ${text}`, 'not_found'), { status: 404 })
          issues.push(id)
        }
        const { repo, issue: _issues, key, plan: plans, ...raw } = body
        const filer = callerFilerOf(request)
        const filed = await api.newArtifact({ repo: repo ?? '', raw, issues, key, plans, filer })
        return standaloneResponse(filed, { asks: true })
      },
      {
        body: NewArtifactBody,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'artifact.new',
          summary:
            'a Report no Issue owns, shown to the owner for comments and linked to the Issues it concerns (it never waits and pages no one; --comments-within <hours> puts it on Needs you until he opens it)',
        },
      },
    )
    .post(
      '/v1/artifacts/:id/links',
      async ({ params, body }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        const issueId = body.issue ? issueRef(body.issue) : null
        if (body.issue ? !issueId : !body.plan?.length) {
          return Response.json(failure(`issue: no Issue ${body.issue ?? ''}`.trim(), 'not_found'), { status: 404 })
        }
        return standaloneResponse(await api.linkArtifact({ artifactId, issueId, plans: body.plan }))
      },
      {
        params: Params,
        body: LinkArtifactBody,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'artifact.link',
          summary:
            'the artifact also concerns this Issue: it shows on the Issue, and its lead can read it (--issue); or these are its plans, in place of the ones it has (--plan)',
        },
      },
    )
    .post(
      '/v1/artifacts/:id/read',
      async ({ params, body, request }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        const relayedBy = delegateActorOf(request) === 'orchestrator' ? ('orchestrator' as const) : undefined
        return standaloneResponse(
          await api.readArtifact({ artifactId, revision: body.revision, relayedBy, opened: body.opened }),
        )
      },
      {
        params: Params,
        body: ReadBody,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'artifact.read',
          summary:
            "the owner's read mark on an artifact (opening it in the Console makes one): the revision he saw; the list then says what changed since. The orchestrator marks it on his word (recorded as relayed by it)",
        },
      },
    )
    .post(
      '/v1/artifacts/:id/unread',
      async ({ params }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        return standaloneResponse(await api.unreadArtifact({ artifactId, unread: true }))
      },
      {
        params: Params,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'artifact.unread',
          'x-cli': { hidden: true },
          summary: 'the owner marks an artifact as new again; DELETE takes it back',
        },
      },
    )
    .delete(
      '/v1/artifacts/:id/unread',
      async ({ params }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        return standaloneResponse(await api.unreadArtifact({ artifactId, unread: false }))
      },
      {
        params: Params,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'artifact.unread-undo',
          'x-cli': { hidden: true },
          summary: 'Undo of "mark as new": the read mark he had stands again',
        },
      },
    )
    .post(
      '/v1/artifacts/:id/retire',
      async ({ params }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        return standaloneResponse(await api.retireArtifact({ artifactId, retired: true }))
      },
      {
        params: Params,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'artifact.retire',
          summary:
            'a Report leaves the artifact list (`GET /v1/artifacts?retired=true` still has it); its address and revisions keep working',
        },
      },
    )
    .post(
      '/v1/artifacts/:id/restore',
      async ({ params }) => {
        const artifactId = idOf('artifact', params.id)
        if (!artifactId) return Response.json(failure(`no artifact ${params.id}`, 'not_found'), { status: 404 })
        return standaloneResponse(await api.retireArtifact({ artifactId, retired: false }))
      },
      {
        params: Params,
        response: { 200: ArtifactReply, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'artifact.restore',
          summary: 'a retired Report is listed again',
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/v1/issues/:id/amend',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const amended = await api.amend({
          issueId,
          ...body,
          actor: collabActorOf(request),
          filer: callerFilerOf(request),
        })
        if (!amended.ok && amended.error.kind === 'amend_refused') {
          return Response.json(failure(amended.error.detail, 'refused'), { status: 422 })
        }
        return verbResponse(amended as Written)
      },
      {
        params: Params,
        body: AmendBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.amend',
          summary:
            'the owner changes what an Issue was filed with (the facts, single keys or the free text): a brief built afterwards quotes the latest, a working lead hears each changed key as a note; a closed Issue answers 409',
        },
      },
    )
    .post(
      '/v1/issues/:id/name',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const named = await api.name({
          issueId,
          ...body,
          actor: collabActorOf(request),
          filer: callerFilerOf(request),
        })
        if (!named.ok && named.error.kind === 'amend_refused') {
          return Response.json(failure(named.error.detail, 'refused'), { status: 422 })
        }
        return verbResponse(named as Written, named.ok ? { notice: named.value.notice } : {})
      },
      {
        params: Params,
        body: NameBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.name',
          'x-cli': { args: ['name'] },
          summary:
            'set the short name pages show for an Issue: at most 60 characters, a thing or an effect; a longer one is cut and the notice says so; a closed Issue answers 409',
        },
      },
    )
    .post(
      '/issues/:id/cancel',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const by = body.by === undefined ? undefined : issueRef(body.by)
        if (by === null) return unknownIssue(body.by ?? '')
        // cancelling a chain cancels unshipped plan rows, which the server withholds from members
        const member = memberOf(request)
        const held = member ? `the member token (${member})` : threadOf(request) === null ? null : 'the agent of a chat'
        if (body.cascade && held) {
          return Response.json(failure(`${held} may not cancel a chain: cascade is the owner's`, 'forbidden'), {
            status: 403,
          })
        }
        const cancelled = await api.cancel({
          issueId,
          // the contract lets `reason` be absent only with `by` or `cascade`
          reason:
            body.reason ??
            (by ? `a duplicate: Issue ${issueNumber(by)} keeps the work` : 'cancelled with everything that needs it'),
          cascade: body.cascade,
          actor: collabActorOf(request),
          shippedElsewhere: body.shippedElsewhere,
          by,
          call: body.call,
          filer: callerFilerOf(request),
        })
        if (!cancelled.ok && cancelled.error.kind === 'supersede_refused') {
          const out = planningFailure(cancelled.error.error)
          return Response.json(out.body, { status: out.status })
        }
        return verbResponse(cancelled as Written, { cascade: cancelled.ok ? cancelled.value.cascade : undefined })
      },
      {
        params: Params,
        body: CancelBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.cancel',
          summary:
            'the owner ends an Issue; its lead, worktree and claim are finalized; shippedElsewhere says the work shipped outside the factory, so a plan row that needs it shipped is released; by names the Issue that keeps the work of an open duplicate, and its dependents move there; cascade (owner only) also cancels everything that needs it that no lead has started',
        },
      },
    )
    .post(
      '/issues/:id/refile',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const refiled = await api.refile({
          issueId,
          ...body,
          actor: collabActorOf(request),
          filer: callerFilerOf(request),
        })
        if (!refiled.ok) {
          if (refiled.error.kind === 'unknown_issue') return unknownIssue(params.id)
          return fileFailure(refiled.error)
        }
        const { issue, filed, moved, seatNotice, notice } = refiled.value
        return Response.json(
          RefileAnswer.parse({
            issue: issue.id,
            id: issue.id,
            from: issueId,
            state: issue.state,
            filed,
            moved,
            ...(issue.seat ? { seat: issue.seat } : {}),
            ...(seatNotice ? { seatNotice } : {}),
            ...(notice ? { notice } : {}),
          }),
        )
      },
      {
        params: Params,
        body: RefileBody,
        response: { 200: RefileAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.refile',
          summary:
            'file an Issue closed dropped or cancelled again: its facts, kind, edges, seat and plan row, and what needed it needs the new one; an open or shipped Issue answers 409',
        },
      },
    )
    .post(
      '/issues/:id/pause',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const thread = threadOf(request)
        const paused = await api.pause({
          issueId,
          reason: body.reason,
          until: body.until,
          now: body.now,
          actor: thread === null ? ownerActorOf(request) : threadActor(thread),
          his: threadCallOf(request)?.his,
          call: body.call,
        })
        return verbResponse(paused, { stop: paused.ok ? paused.value.stop : undefined })
      },
      {
        params: Params,
        body: PauseBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.pause',
          summary:
            'the owner pauses a started Issue: it waits until his word (`issue note --wake`) or the time given, and the steward and the lead leave it alone; with now the stop key of its terminal is pressed too; refused for an Issue no lead has started',
        },
      },
    )
    .post(
      '/issues/:id/withdraw',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const filer = callerFilerOf(request)
        return verbResponse(
          await api.withdraw({ issueId, from: body.from, reason: body.reason, call: body.call, filer }),
        )
      },
      {
        params: Params,
        body: WithdrawBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.withdraw',
          summary:
            'the filer of a signal takes back the Issue it made, while no lead has it (409 once one does, or when another source also filed it)',
        },
      },
    )
    .post(
      '/issues/:id/note',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        // An agent's note is the factory's, fenced as data for the lead; it cannot wake a wait the owner ends.
        if (callerOf(request) === 'agent') {
          if (body.wake) {
            return Response.json(failure('an agent note cannot wake a wait: only the owner ends one', 'forbidden'), {
              status: 403,
            })
          }
          const filer = callerFilerOf(request)
          return noteResponse(await api.note({ issueId, text: body.text, actor: 'factory', call: body.call, filer }))
        }
        // A member's note is its own, fenced as data like an agent's; the wake of a lead is withheld from members.
        const member = memberOf(request)
        if (member) {
          if (body.wake) {
            return Response.json(
              failure(`the member token (${member}) may not wake a wait: a member's note never wakes`, 'forbidden'),
              { status: 403 },
            )
          }
          const filer = callerFilerOf(request)
          return noteResponse(
            await api.note({ issueId, text: body.text, actor: memberActor(member), call: body.call, filer }),
          )
        }
        const thread = threadOf(request)
        if (thread !== null) {
          const filer = callerFilerOf(request)
          const his = threadCallOf(request)?.his
          const note = { issueId, text: body.text, actor: threadActor(thread), wake: body.wake, call: body.call }
          return noteResponse(await api.note({ ...note, his, filer }))
        }
        return noteResponse(
          await api.note({
            issueId,
            text: body.text,
            actor: ownerActorOf(request),
            wake: body.wake,
            call: body.call,
            via: body.via,
            filer: callerFilerOf(request),
          }),
        )
      },
      {
        params: Params,
        body: NoteBody,
        response: { 200: NoteAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.note',
          summary:
            "a note on the Issue for its lead, which hears it as a note (an agent's reaches it fenced as data, on any open Issue, and cannot wake; a closed Issue answers 409); with wake, a wait the owner may end is ended too; the owner's note alone ends a review wait, since no reviewer need come",
          'x-cli': { args: ['text'] },
        },
      },
    )
    .post(
      '/issues/:id/seat',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const { call, ...named } = body
        const seated = await api.seat({
          issueId,
          seat: Object.fromEntries(Object.entries(named).filter(([, value]) => value !== undefined)),
          actor: collabActorOf(request),
          call,
        })
        if (!seated.ok && seated.error.kind === 'seat_refused') {
          const { field, detail } = seated.error
          return Response.json(failure(`${field}: ${detail}`, 'seat_refused'), { status: 422 })
        }
        const seatedWritten = seated as Written
        const seatCost =
          seatedWritten.ok && seatedWritten.value.result === 'applied' && seatedWritten.value.issue.seat
            ? await api.seatCost(seatedWritten.value.issue.seat.tier)
            : null
        return verbResponse(seatedWritten, {
          seat: seatedWritten.ok ? seatedWritten.value.issue.seat : undefined,
          seatNotice: seated.ok ? seated.value.seatNotice : undefined,
          seatCost,
        })
      },
      {
        params: Params,
        body: SeatBody,
        response: { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.seat',
          summary:
            'the owner sets the lead seat (tier and effort, or a role) of an Issue no lead has started; refused once one has',
        },
      },
    )
    .post(
      '/issues/:id/answer',
      async ({ params, body, request }) => {
        const issueId = issueRef(params.id)
        if (!issueId) return unknownIssue(params.id)
        const answered = await api.answer({
          issueId,
          answer: body.answer,
          by: ownerActorOf(request),
          decision: body.decision,
        })
        if (!answered.ok) return answerFailure(answered.error)
        return Response.json(
          DecisionReply.parse({ decision: decisionView(answered.value.decision), issue: answered.value.issue }),
        )
      },
      {
        params: Params,
        body: IssueAnswerBody,
        response: { 200: DecisionReply, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.answer',
          summary: "the owner answers the Issue's open Decision (name it with decision when several are open)",
          'x-cli': { args: ['answer'] },
        },
      },
    )
    .post(
      '/v1/sessions/:session/note',
      async ({ params, body, request }) => {
        const sent = await api.sessionNote({
          session: params.session,
          text: body.text,
          actor: callerOf(request) === 'agent' ? 'factory' : collabActorOf(request),
          call: body.call ?? body.id,
          via: body.via,
          filer: callerFilerOf(request),
          his: threadCallOf(request)?.his,
        })
        if (!sent.ok && sent.error.kind === 'no_session') {
          return Response.json(failure(`no session ${params.session}`, 'not_found'), { status: 404 })
        }
        return noteResponse(sent as Result<NoteOutcome, NoteError | PortError>)
      },
      {
        params: z.object({ session: z.string() }),
        body: SessionNoteBody,
        response: { 200: NoteAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'session.note',
          summary: "a note typed to a lead's current session; an agent's note reaches the lead fenced as data",
          'x-cli': { args: ['text'] },
        },
      },
    )
}
