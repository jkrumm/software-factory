import { ErrorBody, InsightReply, InsightUsefulReply } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { InsightVerbs } from '../app/insights.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/** "Not useful" over HTTP; unbound (the OpenAPI document alone), it answers 503. */
export const insightRoutes = (insights: InsightVerbs | undefined) =>
  new Elysia()
    .delete(
      '/insights/:id/not-useful',
      async ({ params }) => {
        if (!insights) return failure(503, 'the insights are not wired in this process', 'unavailable')
        const id = Number(params.id)
        const done = await insights.useful(id)
        if (!done.ok) return failure(503, done.error.detail, 'unavailable')
        if (done.value === null) return failure(404, `insight ${id} was not called not useful`, 'not_found')
        return done.value === 'newer'
          ? failure(
              409,
              `a newer insight of the same rule stands for that product: insight ${id} stays ended`,
              'refused',
            )
          : Response.json(InsightUsefulReply.parse({ id }))
      },
      {
        params: z.object({ id: z.string().regex(/^[1-9][0-9]{0,8}$/, 'an insight number') }),
        response: { 200: InsightUsefulReply, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'insight.useful',
          'x-cli': { hidden: true },
          summary: 'Undo of "not useful": the insight is open again',
        },
      },
    )
    .post(
      '/insights/:id/not-useful',
      async ({ params }) => {
        if (!insights) return failure(503, 'the insights are not wired in this process', 'unavailable')
        const id = Number(params.id)
        const done = await insights.notUseful(id)
        if (!done.ok) return failure(503, done.error.detail, 'unavailable')
        return done.value === null
          ? failure(404, `no open insight ${id}: factory read insights lists them`, 'not_found')
          : Response.json(InsightReply.parse({ id, ended: 'not useful' }))
      },
      {
        params: z.object({ id: z.string().regex(/^[1-9][0-9]{0,8}$/, 'an insight number') }),
        response: { 200: InsightReply, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'insight.not-useful',
          summary:
            'end an insight as not useful: its rule stays quiet for that product until the figure is half as bad again',
        },
      },
    )
