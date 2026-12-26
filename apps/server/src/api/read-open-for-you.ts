import { ErrorBody, OpenForYouModel } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { readOpenForYou } from '../read/open-for-you.ts'
import { callerOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import type { ReadModelDeps } from './read-models.ts'
import type { Caller } from './policy.ts'

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/** `GET /v1/open-for-you`: the artifacts addressed to the owner that he has not read, has comments open on, or that changed since he looked. */
export const readOpenForYouRoutes = (
  deps: Pick<ReadModelDeps, 'sql' | 'now'> | undefined,
  caller: (request: Request) => Caller = callerOf,
) =>
  new Elysia().get(
    '/v1/open-for-you',
    async ({ request }) => {
      if (!deps) return unavailable
      return Response.json(
        OpenForYouModel.parse(
          await readOpenForYou(deps.sql, {
            now: (deps.now ?? (() => new Date()))(),
            redact: caller(request) === 'read',
          }),
        ),
      )
    },
    {
      response: { 200: OpenForYouModel, ...errorResponses(503) },
      detail: {
        operationId: 'read.open-for-you',
        summary:
          "the artifacts addressed to the owner that are open for him: Reports no Issue owns that ask for comments or that he commented on, and the collections with a lead page holding one (a lead's evidence, a finished Spec and what waits for his verdict are not), each unread, with his comments not yet answered, or changed since he looked, with a collection's pages read of all, his comments and how many were answered, and the words a list shows; unread first, then comments open, then changed, newest first. The read token gets a work project's words replaced",
      },
    },
  )
