import { ErrorBody, QueueNextBody, QueueNextList, QueueNextReply } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { NextWritten, QueueNext } from '../app/queue-next.ts'
import type { PlanningError } from '../app/planning-deps.ts'
import type { NextEntry } from '../domains/capacity/queue-next.ts'
import type { PortError } from '../kernel/result.ts'
import { callerOf, collabActorOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import { chatWhy, threadCallOf } from './thread-gate.ts'
import { type QueuePlacesApi, queuePlacesRoutes } from './queue-places.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the queue is not wired in this process', 'unavailable')
const noIssue = (text: string): Response => failure(422, `not an Issue: ${text}`, 'invalid_request')

const refused = (error: PlanningError | PortError): Response => {
  if (error.kind === 'unknown_issue') return failure(404, `no Issue ${error.issue}`, 'not_found')
  if (error.kind === 'wrong_state') return failure(409, error.detail, 'wrong_state')
  return failure(503, 'detail' in error ? error.detail : error.kind, 'unavailable')
}

const view = ({ at, ...entry }: NextEntry) => ({ ...entry, at: at.toISOString() })

const reply = ({ entry, stored, notice }: NextWritten): Response =>
  Response.json(QueueNextReply.parse({ entry: entry && view(entry), stored, notice }))

/**
 * `factory queue next` over HTTP (the CLI's verb is its own, so the routes are hidden from the generator); unbound (the
 * OpenAPI document alone), they answer 503.
 */
export const queueNextRoutes = (next: QueueNext | undefined, places?: QueuePlacesApi) =>
  new Elysia({ prefix: '/v1/queue' })
    // mounted here and typed away: one more `.use` of the app's chain takes `App` past tsc's depth, and no typed client
    // calls these hidden routes
    .use(queuePlacesRoutes(places) as unknown as Elysia)
    .get(
      '/next',
      async () => {
        if (!next) return unwired()
        const listed = await next.list()
        return listed.ok
          ? Response.json(QueueNextList.parse({ entries: listed.value.map(view) }))
          : refused(listed.error)
      },
      {
        response: { 200: QueueNextList, ...errorResponses(503) },
        detail: {
          operationId: 'queue.next-list',
          summary: 'the Issues put before every plan rank, oldest first',
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/next',
      async ({ body, request }) => {
        if (!next) return unwired()
        const issue = issueRef(body.issue)
        if (!issue) return noIssue(body.issue)
        const by = callerOf(request) === 'agent' ? 'agent' : collabActorOf(request)
        const call = threadCallOf(request)
        const done = await next.add({ issue, why: call ? chatWhy(call, body.why) : body.why, by })
        return done.ok ? reply(done.value) : refused(done.error)
      },
      {
        body: QueueNextBody,
        response: { 200: QueueNextReply, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'queue.next-add',
          summary: 'put a queued Issue before every plan rank; a repeated call changes nothing',
          'x-cli': { hidden: true },
        },
      },
    )
    .delete(
      '/next/:issue',
      async ({ params }) => {
        if (!next) return unwired()
        const issue = issueRef(params.issue)
        if (!issue) return noIssue(params.issue)
        const done = await next.undo(issue)
        return done.ok ? reply(done.value) : refused(done.error)
      },
      {
        params: z.object({ issue: z.string().min(1).max(64) }),
        response: { 200: QueueNextReply, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'queue.next-undo',
          summary: 'take an Issue back out of `queue next`',
          'x-cli': { hidden: true },
        },
      },
    )
