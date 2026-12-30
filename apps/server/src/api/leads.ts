import {
  BlockBody,
  CheckRoomAnswer,
  ToMiniBody,
  CloseBody,
  DeferBody,
  ErrorBody,
  HandOverAnswer,
  LeadChanges,
  HandOverBody,
  LeadLive,
  LeadSession,
  LeadVerbAnswer,
  RelayAnswer,
  RelayBody,
  type LeadSession as LeadSessionType,
  SessionScreen,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { IssueWriteError, Recorded } from '../app/issues.ts'
import type { ChangesRead } from '../app/lead-changes.ts'
import type { LeadRequests } from '../app/lead-requests.ts'
import type { LiveRead, ScreenRead } from '../app/lead-live.ts'
import type { RelayReply } from '../app/relay.ts'
import type { IssueId } from '../kernel/ids.ts'
import { err, portError, type PortError, type Result } from '../kernel/result.ts'
import { isWorkRepo } from '../read/work.ts'
import type { OpenProjects } from './checkpoints.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import { type RemoteLead, remoteLeadOf } from './remote-lead.ts'

type Written = Result<Recorded & { notice?: string }, IssueWriteError | PortError>

/** The use cases the lead routes call, bound in `main.ts`. */
export interface LeadRoutes {
  close(issue: IssueId, body: CloseBody): Promise<Written>
  defer(issue: IssueId, body: DeferBody): Promise<Written>
  block(issue: IssueId, body: BlockBody): Promise<Written>
  toMini(issue: IssueId, body: ToMiniBody): Promise<Written>
  handOver(issue: IssueId, body: HandOverBody): Promise<Result<HandOverAnswer, IssueWriteError | PortError>>
  session(issue: IssueId): Promise<Result<LeadSessionType | null, PortError>>
  live(session: string): Promise<Result<LiveRead, PortError>>
  screen(session: string): Promise<Result<ScreenRead, PortError>>
  changes(session: string): Promise<Result<ChangesRead, PortError>>
  /** `factory lead check-room` (`app/check-room.ts`) */
  checkRoom(host: string): Promise<Result<CheckRoomAnswer, PortError>>
  /** the land and deploy requests of leads on other machines (`lead-requests.ts`) */
  requests?: LeadRequests
  relay(lead: Pick<RemoteLead, 'issue' | 'attempt'>, body: RelayBody): Promise<Result<RelayReply, PortError>>
}

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })

const issueOf = issueRef

const answerOf = (
  { issue, event, notice }: Recorded & { notice?: string },
  result: Recorded['result'],
): LeadVerbAnswer =>
  LeadVerbAnswer.parse({
    result,
    ...(notice ? { notice } : {}),
    detail: event.detail,
    issue: {
      id: issue.id,
      state: issue.state,
      waitReason: issue.wait?.reason ?? null,
      outcome: issue.outcome,
      version: issue.version,
    },
    event: { id: event.id, key: event.key, version: event.version },
  })

const VERB_RESPONSES = { 200: LeadVerbAnswer, ...errorResponses(400, 404, 409, 422, 503) }

type Answer = { status: 200; body: LeadVerbAnswer } | { status: 404 | 409 | 503; body: ErrorBody }

/** A refused verb is a conflict with the Issue's state (exit 5); an ignored or replayed one changed nothing and says so. */
function answer(written: Written): Answer {
  if (written.ok) {
    const { result, event } = written.value
    if (result === 'refused') return { status: 409, body: failure(event.detail ?? 'refused', 'refused') }
    return { status: 200, body: answerOf(written.value, result) }
  }
  const e = written.error
  switch (e.kind) {
    case 'unknown_issue':
      return { status: 404, body: failure(`no Issue ${e.issueId}`, 'not_found') }
    case 'version_conflict':
      return {
        status: 409,
        body: failure(`Issue ${e.issueId} moved past version ${e.expected}; try again`, 'version_conflict'),
      }
    case 'key_taken':
      return { status: 409, body: failure(`key ${e.key} is ${e.detail}`, 'key_taken') }
    case 'filing_refused':
      return { status: 409, body: failure(e.detail, 'refused') }
    default:
      return { status: 503, body: failure(`the database: ${e.detail}`, 'unavailable') }
  }
}

/** A hand-over's refusals read as every verb's: an unknown Issue 404, a lost write 409, the rest 503. */
function handOverAnswer(error: IssueWriteError | PortError): { status: 404 | 409 | 503; body: ErrorBody } {
  const out = answer(err(error))
  return out.status === 200 ? { status: 503, body: failure('unavailable', 'unavailable') } : out
}

/** A server built without the leads (the generator, a test of another route) still has the routes in its document. */
const unwired: LeadRoutes = {
  close: async () => err(portError('gone', 'the leads are not wired into this server')),
  defer: async () => err(portError('gone', 'the leads are not wired into this server')),
  block: async () => err(portError('gone', 'the leads are not wired into this server')),
  handOver: async () => err(portError('gone', 'the leads are not wired into this server')),
  toMini: async () => err(portError('gone', 'the leads are not wired into this server')),
  session: async () => err(portError('gone', 'the leads are not wired into this server')),
  live: async () => err(portError('gone', 'the leads are not wired into this server')),
  screen: async () => err(portError('gone', 'the leads are not wired into this server')),
  changes: async () => err(portError('gone', 'the leads are not wired into this server')),
  relay: async () => err(portError('gone', 'the leads are not wired into this server')),
  checkRoom: async () => err(portError('gone', 'the leads are not wired into this server')),
}

/**
 * The lead's verbs (`factory issue close|defer|block`) and the read of its session (`factory lead get`).
 */
export const leadRoutes = (wired: LeadRoutes | undefined, openProjects?: OpenProjects) => {
  const routes = wired ?? unwired
  return new Elysia()
    .post(
      '/v1/relay',
      async ({ body, request, status }) => {
        // the Issue and attempt are the socket's, never the body's
        const lead = remoteLeadOf(request)
        if (!lead) return status(403, failure('only a lead on another machine relays, over its socket', 'forbidden'))
        const out = await routes.relay(lead, body)
        if (out.ok && out.value instanceof ReadableStream)
          // a Response passes the schema of the buffered answer by, which the handler's type does not say
          return new Response(out.value, { headers: { 'content-type': 'application/x-ndjson' } }) as never
        if (out.ok) return status(200, out.value as RelayAnswer)
        return out.error.kind === 'refused'
          ? status(409, failure(out.error.detail, 'refused'))
          : status(503, failure(out.error.detail, 'unavailable'))
      },
      {
        body: RelayBody,
        response: { 200: RelayAnswer, ...errorResponses(400, 409, 503) },
        detail: { operationId: 'relay.run', 'x-cli': { hidden: true } },
      },
    )
    .post(
      '/v1/lead-hosts/:name/check',
      async ({ params, request, server, status }) => {
        // a container start, an install and every probe: minutes, past any idle limit
        server?.timeout(request, 0)
        const out = await routes.checkRoom(params.name)
        if (out.ok) return status(200, out.value)
        return out.error.kind === 'refused'
          ? status(409, failure(out.error.detail, 'refused'))
          : status(503, failure(out.error.detail, 'unavailable'))
      },
      {
        params: z.object({ name: z.string() }),
        response: { 200: CheckRoomAnswer, ...errorResponses(400, 409, 503) },
        detail: { operationId: 'lead.check-room', 'x-cli': { hidden: true } },
      },
    )
    .post(
      '/v1/issues/:id/close',
      async ({ params, body, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const out = answer(await routes.close(issue, body))
        switch (out.status) {
          case 200:
            return status(200, out.body)
          case 404:
            return status(404, out.body)
          case 409:
            return status(409, out.body)
          default:
            return status(503, out.body)
        }
      },
      {
        params: z.object({ id: z.string() }),
        body: CloseBody,
        response: VERB_RESPONSES,
        detail: { operationId: 'issue.close', summary: 'the lead ends its work without a watch: done or dropped' },
      },
    )
    .post(
      '/v1/issues/:id/defer',
      async ({ params, body, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const after = body.after?.map(issueRef)
        if (after?.some((id) => id === null)) return status(404, failure('an after is not an Issue', 'not_found'))
        const out = answer(
          await routes.defer(
            issue,
            after ? { ...body, after: after.filter((id): id is IssueId => id !== null) } : body,
          ),
        )
        switch (out.status) {
          case 200:
            return status(200, out.body)
          case 404:
            return status(404, out.body)
          case 409:
            return status(409, out.body)
          default:
            return status(503, out.body)
        }
      },
      {
        params: z.object({ id: z.string() }),
        body: DeferBody,
        response: VERB_RESPONSES,
        detail: {
          operationId: 'issue.defer',
          summary: 'the lead waits until a time, until other Issues close, or until a release or pull request',
        },
      },
    )
    .post(
      '/v1/issues/:id/hand-over',
      async ({ params, body, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const written = await routes.handOver(issue, body)
        if (written.ok) return status(200, written.value)
        const out = handOverAnswer(written.error)
        switch (out.status) {
          case 404:
            return status(404, out.body)
          case 409:
            return status(409, out.body)
          default:
            return status(503, out.body)
        }
      },
      {
        params: z.object({ id: z.string() }),
        body: HandOverBody,
        response: { 200: HandOverAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'issue.hand-over',
          summary: 'factory land reached the merge window: a light session takes the landing, or the caller lands',
        },
      },
    )
    .post(
      '/v1/issues/:id/block',
      async ({ params, body, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const out = answer(await routes.block(issue, body))
        switch (out.status) {
          case 200:
            return status(200, out.body)
          case 404:
            return status(404, out.body)
          case 409:
            return status(409, out.body)
          default:
            return status(503, out.body)
        }
      },
      {
        params: z.object({ id: z.string() }),
        body: BlockBody,
        response: VERB_RESPONSES,
        detail: { operationId: 'issue.block', summary: 'the lead cannot go on and nobody can answer: a stall' },
      },
    )
    .post(
      '/v1/issues/:id/to-mini',
      async ({ params, body, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const out = answer(await routes.toMini(issue, body))
        switch (out.status) {
          case 200:
            return status(200, out.body)
          case 404:
            return status(404, out.body)
          case 409:
            return status(409, out.body)
          default:
            return status(503, out.body)
        }
      },
      {
        params: z.object({ id: z.string() }),
        body: ToMiniBody,
        response: VERB_RESPONSES,
        detail: {
          operationId: 'lead.to-mini',
          summary:
            'a lead on a lead host asks for the mini: its attempt ends and a new one there goes on from its work',
        },
      },
    )
    .get(
      '/v1/issues/:id/lead',
      async ({ params, status }) => {
        const issue = issueOf(params.id)
        if (!issue) return status(404, failure(`no Issue ${params.id}`, 'not_found'))
        const session = await routes.session(issue)
        if (!session.ok) return status(503, failure(`the database: ${session.error.detail}`, 'unavailable'))
        if (!session.value) return status(404, failure(`Issue ${issue} has no lead yet`, 'not_found'))
        return status(200, LeadSession.parse(session.value))
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: LeadSession, ...errorResponses(404, 503) },
        detail: { operationId: 'lead.get', summary: "the current attempt's lead and its session state" },
      },
    )
    .get(
      '/v1/sessions/:id/live',
      async ({ params, status }) => {
        const read = await routes.live(params.id)
        if (!read.ok) return status(503, failure(read.error.detail, 'unavailable'))
        const none = () => status(404, failure(`no lead ${params.id}`, 'not_found'))
        if (read.value.kind === 'unknown') return none()
        // a work repo's lead is shown to nobody; a list of open projects nobody gave makes every repo one
        if (isWorkRepo(read.value.repo, openProjects ? await openProjects() : [])) return none()
        if (read.value.kind === 'ended') return status(404, failure('ended', 'not_found'))
        const { issue, view } = read.value
        return status(200, LeadLive.parse({ session: params.id, issue, ...view }))
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: LeadLive, ...errorResponses(404, 503) },
        detail: { operationId: 'lead.live', summary: 'what a lead said and did last' },
      },
    )
    .get(
      '/v1/sessions/:id/changes',
      async ({ params, status }) => {
        const read = await routes.changes(params.id)
        if (!read.ok) return status(503, failure(read.error.detail, 'unavailable'))
        const none = () => status(404, failure(`no session ${params.id}`, 'not_found'))
        const value = read.value
        if (value.kind === 'unknown') return none()
        if (value.repo !== null && isWorkRepo(value.repo, openProjects ? await openProjects() : [])) return none()
        if (value.kind === 'ended') return status(404, failure('ended', 'not_found'))
        const { files, more, at } = value
        return status(200, LeadChanges.parse({ session: params.id, files, more, at: at.toISOString() }))
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: LeadChanges, ...errorResponses(404, 503) },
        detail: {
          operationId: 'lead.changes',
          summary: "what a lead's worktree has changed since its branch left the default branch, texts too",
        },
      },
    )
    .get(
      '/v1/sessions/:id/screen',
      async ({ params, status }) => {
        const read = await routes.screen(params.id)
        if (!read.ok) return status(503, failure(read.error.detail, 'unavailable'))
        const none = () => status(404, failure(`no session ${params.id}`, 'not_found'))
        const value = read.value
        if (value.kind === 'unknown') return none()
        if (value.repo !== null && isWorkRepo(value.repo, openProjects ? await openProjects() : [])) return none()
        if (value.kind === 'ended') return status(404, failure('ended', 'not_found'))
        return status(200, SessionScreen.parse({ session: params.id, text: value.text, at: value.at.toISOString() }))
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: SessionScreen, ...errorResponses(404, 503) },
        detail: {
          operationId: 'lead.screen',
          summary: "what the terminal of a lead (lead-<n>-<attempt>) or a chat's agent (thread-<n>) shows now",
        },
      },
    )
}
