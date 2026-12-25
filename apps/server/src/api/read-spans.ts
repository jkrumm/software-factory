import { ErrorBody, IssueSpans } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { readIssueSpans } from '../read/issue-spans.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import type { ReadModelDeps } from './read-models.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/** `GET /v1/issues/:id/spans`: one Issue's time as spans, with where it stands now. */
export const readSpanRoutes = (deps: Pick<ReadModelDeps, 'sql' | 'now' | 'mergeLine'> | undefined) =>
  new Elysia().get(
    '/v1/issues/:id/spans',
    async ({ params }) => {
      if (!deps) return failure(503, 'the read models are not wired in this process', 'unavailable')
      const id = issueRef(params.id)
      if (!id) return failure(400, `${params.id} is not an Issue (issue_12 or 12)`, 'invalid_request')
      const found = await readIssueSpans(deps.sql, id, {
        now: (deps.now ?? (() => new Date()))(),
        mergeLine: deps.mergeLine,
      })
      return found ? Response.json(IssueSpans.parse(found)) : failure(404, `no Issue ${params.id}`, 'not_found')
    },
    {
      params: z.object({ id: z.string() }),
      response: { 200: IssueSpans, ...errorResponses(400, 404, 503) },
      detail: {
        operationId: 'issue.spans',
        summary:
          'the life of one change as spans on a clock, per attempt (waits, turns, reviews, checks, CI, merge line and window, live, watch), with where an open one stands now and the kinds it has no source for',
      },
    },
  )
