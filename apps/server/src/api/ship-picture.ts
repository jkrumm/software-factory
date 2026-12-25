import { ErrorBody } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import { isWorkRepo } from '../read/work.ts'
import { callerOf } from './auth.ts'
import type { OpenProjects } from './checkpoints.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'
import type { QualityWrites } from './quality.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/**
 * `GET /v1/issues/:id/picture`: the picture of the Issue's newest ship that carries one. The read token gets 404 for a
 * work repo's Issue. Hidden from the CLI, whose answers are JSON.
 */
export const shipPictureRoutes = (quality: Pick<QualityWrites, 'picture'>, openProjects?: OpenProjects) =>
  new Elysia({ prefix: '/v1' }).get(
    '/issues/:id/picture',
    async ({ params, request }) => {
      const none = () => failure(404, 'no picture', 'not_found')
      const issueId = issueRef(params.id)
      if (!issueId) return none()
      const found = await quality.picture(issueId)
      if (!found.ok) return found.error.kind === 'unknown_issue' ? none() : failure(503, 'no answer', 'unavailable')
      const { repo, picture } = found.value
      // no list of open projects is every repo a work repo's
      if (callerOf(request) === 'read' && isWorkRepo(repo, openProjects ? await openProjects() : [])) return none()
      if (!picture) return none()
      return new Response(Uint8Array.from(picture.bytes), {
        // the newest ship's picture: a later ship changes what the address answers
        headers: { 'content-type': `image/${picture.type}`, 'cache-control': 'private, no-cache' },
      })
    },
    {
      params: z.object({ id: z.string() }),
      response: errorResponses(404, 422, 503),
      detail: { 'x-cli': { hidden: true } },
    },
  )
