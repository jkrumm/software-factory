import {
  ChangeAddBody,
  ChangeJudgeBody,
  ChangeReply,
  ChangesQuery,
  ChangesView,
  ErrorBody,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { ChangeError, MachineChanges } from '../app/machine-changes.ts'
import type { PortError } from '../kernel/result.ts'
import { callerOf, collabActorOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the machine changes are not wired in this process', 'unavailable')

const refused = (error: ChangeError | PortError): Response => {
  if (error.kind === 'unknown_change')
    return failure(404, `no change ${error.id}: factory read changes lists them`, 'not_found')
  if (error.kind === 'ahead_of_read')
    return failure(
      422,
      `a change is not dated after the read: it reads ${error.readAt}, the time given is ${error.at}; give an earlier time or none`,
      'invalid_request',
    )
  return failure(503, error.detail, 'unavailable')
}

/** The changes to the machine over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
export const changeRoutes = (changes: MachineChanges | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/changes',
      async ({ query }) => {
        if (!changes) return unwired()
        return Response.json(ChangesView.parse(await changes.list(query.days, query.kind)))
      },
      {
        query: ChangesQuery,
        response: { 200: ChangesView, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.changes',
          summary:
            "changes to the machine over the last days (default 30), newest first: the acts written by `change add` and the throughput loop's findings, each worked, no effect, worse, taken back, waiting or never measured; --kind order gives the orders (a queue place, the MacBook's mode), which have no figure and are left out without it",
        },
      },
    )
    .post(
      '/changes',
      async ({ body, request }) => {
        if (!changes) return unwired()
        const issue = body.issue === undefined ? undefined : issueRef(body.issue)
        if (body.issue !== undefined && !issue) return failure(422, `not an Issue: ${body.issue}`, 'invalid_request')
        const by = callerOf(request) === 'agent' ? 'agent' : collabActorOf(request)
        const done = await changes.add({ ...body, ...(issue ? { issue } : {}) }, by)
        return done.ok ? Response.json(ChangeReply.parse(done.value)) : refused(done.error)
      },
      {
        body: ChangeAddBody,
        response: { 200: ChangeReply, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'change.add',
          summary: 'record an act on the machine (a pace, a limit, a setting); the same --key again changes nothing',
        },
      },
    )
    .post(
      '/changes/:id/judge',
      async ({ params, body }) => {
        if (!changes) return unwired()
        const done = await changes.judge(params.id, body)
        return done.ok ? Response.json(ChangeReply.parse(done.value)) : refused(done.error)
      },
      {
        params: z.object({ id: z.coerce.number().int().min(1) }),
        body: ChangeJudgeBody,
        response: { 200: ChangeReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'change.judge',
          summary: 'say what a recorded act did to its figure; a later judgment replaces it',
        },
      },
    )
