import {
  LimitCorrectBody,
  LimitHourKey,
  LimitReply,
  LimitsQuery,
  LimitsView,
  ErrorBody,
  hourOfKey,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { LimitHours } from '../app/limit-hours.ts'
import type { InsightVerbs } from '../app/insights.ts'
import { callerOf, collabActorOf } from './auth.ts'
import { insightRoutes } from './insights.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the limits of the hours are not wired in this process', 'unavailable')

/** The limit of each hour over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
export const limitRoutes = (limits: LimitHours | undefined, insights: InsightVerbs | undefined) =>
  new Elysia({ prefix: '/v1' })
    // here and not in `app.ts`: its chain is at the depth TypeScript can still type
    .use(insightRoutes(insights))
    .get(
      '/limits',
      async ({ query }) => {
        if (!limits) return unwired()
        return Response.json(LimitsView.parse(await limits.list(query.hours)))
      },
      {
        query: LimitsQuery,
        response: { 200: LimitsView, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.limits',
          summary:
            'what held the factory back in each of the last hours (default 24), newest first, with the figure it was judged by; an hour is judged 90 minutes after its end',
        },
      },
    )
    .delete(
      '/limits/:hour/correct',
      async ({ params }) => {
        if (!limits) return unwired()
        const done = await limits.uncorrect(hourOfKey(params.hour))
        if (done.ok) return Response.json(LimitReply.parse({ limit: done.value }))
        return done.error.kind === 'hour_not_over'
          ? failure(422, 'that hour has not ended yet', 'invalid_request')
          : failure(503, done.error.detail, 'unavailable')
      },
      {
        params: z.object({ hour: LimitHourKey }),
        response: { 200: LimitReply, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'limit.correct-undo',
          'x-cli': { hidden: true },
          summary: "take a correction of an hour (UTC) off; the rule's verdict stands again",
        },
      },
    )
    .post(
      '/limits/:hour/correct',
      async ({ params, body, request }) => {
        if (!limits) return unwired()
        const by = callerOf(request) === 'agent' ? 'agent' : collabActorOf(request)
        const done = await limits.correct(hourOfKey(params.hour), body, by)
        if (done.ok) return Response.json(LimitReply.parse({ limit: done.value }))
        return done.error.kind === 'hour_not_over'
          ? failure(422, 'that hour has not ended yet', 'invalid_request')
          : failure(503, done.error.detail, 'unavailable')
      },
      {
        params: z.object({ hour: LimitHourKey }),
        body: LimitCorrectBody,
        response: { 200: LimitReply, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'limit.correct',
          summary: "say what held the factory in an hour (UTC); the rule's verdict stays beside it",
        },
      },
    )
