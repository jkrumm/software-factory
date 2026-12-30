import { ErrorBody, HostDrainAnswer, HostDrainBody, HostReturnAnswer } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { HostDrainApi, HostRefusal } from '../app/host-drain.ts'
import type { PortError } from '../kernel/result.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the hosts are not wired in this process', 'unavailable')

const refused = (error: HostRefusal | PortError): Response => {
  if (error.kind === 'unknown_host') return failure(404, error.detail, 'not_found')
  if (error.kind === 'mini') return failure(409, error.detail, 'wrong_state')
  return failure(503, error.detail, 'unavailable')
}

const params = z.object({ host: z.string().min(1).max(64) })

/** `factory host drain` and `return`; unbound (the OpenAPI document alone), they answer 503. */
export const hostRoutes = (hosts: HostDrainApi | undefined) =>
  new Elysia({ prefix: '/v1/hosts' })
    .post(
      '/:host/drain',
      async ({ params, body }) => {
        if (!hosts) return unwired()
        const done = await hosts.drain({ host: params.host, ...body })
        if (!done.ok) return refused(done.error)
        const { since, interruptAt, ...rest } = done.value
        return Response.json(
          HostDrainAnswer.parse({
            ...rest,
            since: since.toISOString(),
            interruptAt: interruptAt?.toISOString() ?? null,
          }),
        )
      },
      {
        params,
        body: HostDrainBody,
        response: { 200: HostDrainAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'host.drain',
          summary: 'empty a step host of leads and steps: no new ones, and each lead moves at its turn end',
        },
      },
    )
    .post(
      '/:host/return',
      async ({ params }) => {
        if (!hosts) return unwired()
        const done = await hosts.back(params.host)
        return done.ok ? Response.json(HostReturnAnswer.parse(done.value)) : refused(done.error)
      },
      {
        params,
        response: { 200: HostReturnAnswer, ...errorResponses(400, 404, 409, 422, 503) },
        detail: { operationId: 'host.return', summary: 'give a drained step host its leads and steps back' },
      },
    )
