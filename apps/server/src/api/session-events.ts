import { ErrorBody, SessionStory } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { SessionEvents } from '../app/session-events.ts'
import { encodeStoryFrame, followStory } from '../read/story-follow.ts'
import { streamResponse } from '../read/stream.ts'
import { errorResponses } from './errors.ts'

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })

/** The story of a session (`app/session-events.ts`): asking for it is what makes its file be read by the second. */
export const sessionEventRoutes = (story: SessionEvents['story'] | undefined, draining?: AbortSignal) => {
  const routes = new Elysia().get(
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
  // server-sent events, not an answer the CLI generator can parse: hidden from the document
  return routes.get(
    '/v1/sessions/:id/story/stream',
    async ({ params, query, request, status }) => {
      if (!story) return status(503, failure('the stories are not wired into this server', 'unavailable'))
      const first = await story(params.id, query.after ?? null)
      if (!first.ok) return status(503, failure(first.error.detail, 'unavailable'))
      if (!first.value) return status(404, failure(`no session ${params.id}`, 'not_found'))
      const abort = new AbortController()
      request.signal.addEventListener('abort', () => abort.abort())
      const events = followStory({
        read: async (after) => {
          const read = await story(params.id, after)
          return read.ok && read.value ? SessionStory.parse(read.value) : null
        },
        after: query.after ?? null,
        // the stream also ends at the server's stop: it would never answer by itself
        signal: draining ? AbortSignal.any([abort.signal, draining]) : abort.signal,
      })
      return streamResponse(events, abort, encodeStoryFrame)
    },
    {
      params: z.object({ id: z.string() }),
      query: z.object({ after: z.coerce.number().int().min(0).optional() }),
      detail: { hide: true },
    },
  )
}
