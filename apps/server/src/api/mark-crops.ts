import { ErrorBody, MarkRef } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { MarksVerbs } from '../app/marks-verbs.ts'
import { CROP_SIDES, cropFile } from '../domains/marks/mark.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

/**
 * `GET /v1/marks/:id/crops/before|after`: the PNG of a mark's element (`app/loops/mark-crops.ts`). A crop never changes
 * once written, so it is cached for good. Hidden from the CLI, whose answers are JSON: `mark show` names the file.
 */
export const markCropRoutes = (marks: Pick<MarksVerbs, 'show'> | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/marks/:id/crops/:which',
    async ({ params }) => {
      if (!marks) return failure(503, 'the marks are not wired in this process', 'unavailable')
      const n = MarkRef.safeParse(params.id)
      const none = () => failure(404, 'no crop', 'not_found')
      if (!n.success || !Number.isSafeInteger(n.data)) return none()
      const found = await marks.show(n.data)
      if (!found.ok) return found.error.kind === 'unknown_mark' ? none() : failure(503, 'no answer', 'unavailable')
      const path = cropFile(found.value, params.which)
      const file = path === null ? null : Bun.file(path)
      if (!file || !(await file.exists())) return none()
      return new Response(file, {
        headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' },
      })
    },
    {
      params: z.object({ id: z.string(), which: z.enum(CROP_SIDES) }),
      response: errorResponses(404, 422, 503),
      detail: { 'x-cli': { hidden: true } },
    },
  )
