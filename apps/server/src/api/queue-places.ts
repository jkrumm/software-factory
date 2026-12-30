import { ErrorBody, QueueLendBody, QueueLendReply, QueuePlacesBody, QueuePlacesReply } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { LendWritten, PlacesWritten } from '../app/queue-places.ts'
import type { OwnerActor } from '../kernel/events.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { ownerActorOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { chatWhy, threadCallOf } from './thread-gate.ts'

type Refused = PortError | { kind: 'unknown_project'; detail: string }

/** The use cases the routes call, bound in `compose-planning.ts`; `project` is a name or a path inside a source root. */
export interface QueuePlacesApi {
  set(input: {
    project: string
    places: number
    until: string | null
    why: string | null
    by: OwnerActor
  }): Promise<Result<PlacesWritten, Refused>>
  clear(input: { project: string }): Promise<Result<PlacesWritten, Refused>>
  lend(input: {
    project: string | null
    on: boolean
    why: string | null
    by: OwnerActor
  }): Promise<Result<LendWritten, Refused>>
}

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the queue is not wired in this process', 'unavailable')
const refused = (error: Refused): Response => {
  if (error.kind === 'unknown_project') return failure(404, error.detail, 'unknown_project')
  if (error.kind === 'refused') return failure(422, error.detail, 'invalid_places')
  return failure(503, error.detail, 'unavailable')
}

const placesReply = ({ override, ...rest }: PlacesWritten): Response =>
  Response.json(
    QueuePlacesReply.parse({
      ...rest,
      override: override && { ...override, until: override.until.toISOString(), at: override.at.toISOString() },
    }),
  )

const project = z.object({ project: z.string().min(1).max(200) })

/**
 * `factory queue places` and `factory queue lend` over HTTP (the CLI's verbs are its own, so the routes are hidden from the
 * generator); unbound (the OpenAPI document alone), they answer 503.
 */
export const queuePlacesRoutes = (api: QueuePlacesApi | undefined) =>
  new Elysia()
    .put(
      '/places/:project',
      async ({ params, body, request }) => {
        if (!api) return unwired()
        // a chat's agent sets places only on a message of his (`thread-gate.ts`), so the order is his
        const call = threadCallOf(request)
        const done = await api.set({
          ...body,
          project: params.project,
          ...(call ? { by: 'owner', why: chatWhy(call, body.why) } : { by: ownerActorOf(request) }),
        })
        return done.ok ? placesReply(done.value) : refused(done.error)
      },
      {
        params: project,
        body: QueuePlacesBody,
        response: { 200: QueuePlacesReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'queue.places-set',
          summary: "set a project's places until a time, in place of its leads and places count",
          'x-cli': { hidden: true },
        },
      },
    )
    .delete(
      '/places/:project',
      async ({ params }) => {
        if (!api) return unwired()
        const done = await api.clear({ project: params.project })
        return done.ok ? placesReply(done.value) : refused(done.error)
      },
      {
        params: project,
        response: { 200: QueuePlacesReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'queue.places-clear',
          summary: "take a project's places override back",
          'x-cli': { hidden: true },
        },
      },
    )
    .put(
      '/lend',
      async ({ body, request }) => {
        if (!api) return unwired()
        const done = await api.lend({ ...body, by: ownerActorOf(request) })
        if (!done.ok) return refused(done.error)
        return Response.json(QueueLendReply.parse({ ...done.value, at: done.value.at.toISOString() }))
      },
      {
        body: QueueLendBody,
        response: { 200: QueueLendReply, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'queue.lend',
          summary: 'turn lending a place while nobody else could start on or off',
          'x-cli': { hidden: true },
        },
      },
    )
