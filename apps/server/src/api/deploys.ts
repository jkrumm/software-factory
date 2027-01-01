import { DeployNowAnswer, ErrorBody } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { DeployNow } from '../app/deploy-now.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/** `factory deploy now`; unbound (the OpenAPI document alone), it answers 503. */
export const deployRoutes = (deploys: DeployNow | undefined) =>
  new Elysia({ prefix: '/v1/deploys' }).post(
    '/:project/now',
    async ({ params, request }) => {
      if (!deploys) return failure(503, 'the releases are not wired in this process', 'unavailable')
      const done = await deploys.ask({ project: params.project, by: callerOf(request) ?? 'unknown' })
      if (done.ok) return Response.json(DeployNowAnswer.parse(done.value))
      if (done.error.kind === 'unknown_project') return failure(404, done.error.detail, 'not_found')
      if (done.error.kind === 'no_cadence') return failure(409, done.error.detail, 'wrong_state')
      return failure(503, done.error.detail, 'unavailable')
    },
    {
      params: z.object({ project: z.string().min(1).max(100) }),
      response: { 200: DeployNowAnswer, ...errorResponses(400, 404, 409, 422, 503) },
      detail: {
        operationId: 'deploy.now',
        summary: 'release a project on a cadence now: its newest commit that passed a full test run',
      },
    },
  )
