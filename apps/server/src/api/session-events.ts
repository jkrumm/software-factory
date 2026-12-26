import { ErrorBody, SessionStory } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { SessionEvents } from '../app/session-events.ts'
import { errorResponses } from './errors.ts'

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })

/** The story of a session (`app/session-events.ts`): asking for it is what makes its file be read by the second. */
export const sessionEventRoutes = (story: SessionEvents['story'] | undefined) =>
  new Elysia().get(
    '/v1/sessions/:id/story',
    async ({ params, query, status }) => {
      if (!story) return status(503, failure('the stories are not wired into this server', 'unavailable'))
      const read = await story(params.id, query.after ?? null)
      if (!read.ok) return status(503, failure(read.error.detail, 'unavailable'))
      if (!read.value) return status(404, failure(`no session ${params.id}`, 'not_found'))
      return status(200, SessionStory.parse(read.value))
    },
    {
      params: z.object({ id: z.string() }),
      query: z.object({
        after: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .meta({ description: 'only entries behind this `n`; left out, the newest' }),
      }),
      response: { 200: SessionStory, ...errorResponses(400, 404, 503) },
      detail: {
        operationId: 'lead.story',
        summary: 'what an agent said and did, a lead (lead-<n>-<attempt>) or a chat (thread-<n>)',
      },
    },
  )
