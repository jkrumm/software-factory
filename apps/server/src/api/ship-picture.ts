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

/** The tag of the bytes: the first 32 hex characters of their SHA-256, in double quotes. */
const tagOf = (bytes: Uint8Array): string =>
  `"${new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 32)}"`

/** Whether an If-None-Match names the tag: each part of the list, trimmed, a leading `W/` dropped; `*` names any. */
const named = (header: string | null, tag: string): boolean =>
  (header ?? '')
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .some((part) => part === tag || part === '*')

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
      const etag = tagOf(picture.bytes)
      // the newest ship's picture: a later ship changes what the address answers, so the browser asks every time
      const headers = { etag, 'cache-control': 'private, no-cache' }
      if (named(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers })
      return new Response(Uint8Array.from(picture.bytes), {
        headers: { ...headers, 'content-type': `image/${picture.type}` },
      })
    },
    {
      params: z.object({ id: z.string() }),
      response: errorResponses(404, 422, 503),
      detail: { 'x-cli': { hidden: true } },
    },
  )
