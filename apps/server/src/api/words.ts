import { ErrorBody, WordList, WordListQuery, WordMemoView, WORD_LIST_LIMIT } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { Words } from '../app/words.ts'
import { isCorrection } from '../domains/words/sentences.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the words are not wired in this process', 'unavailable')

/** `GET /v1/words` and `GET /v1/words/:memo` (`factory word list|show`). */
export const wordRoutes = (words: Words | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/words',
      async ({ query }) => {
        if (!words) return unwired()
        const writes = await words.list(query.limit ?? WORD_LIST_LIMIT)
        return Response.json(
          WordList.parse({
            writes: writes.map(({ at, route, target, word }) => ({
              at: at.toISOString(),
              route,
              target,
              word,
            })),
          }),
        )
      },
      {
        query: WordListQuery,
        response: { 200: WordList, ...errorResponses(400, 422, 503) },
        detail: { operationId: 'word.list', summary: "Hermes' writes, each with the owner's sentences or none" },
      },
    )
    .get(
      '/words/:memo',
      async ({ params }) => {
        if (!words) return unwired()
        const read = await words.read(params.memo)
        if (read.kind !== 'read') {
          if (read.kind === 'unknown') return failure(404, `no memo ${params.memo}`, 'not_found')
          const why = read.kind === 'unset' ? 'Iris is not set up: no memo can be read' : 'Iris did not answer'
          return failure(503, why, 'unavailable')
        }
        return Response.json(
          WordMemoView.parse({
            memo: params.memo,
            at: read.memo.createdAt,
            device: read.memo.device,
            notCounted: read.refusal,
            sentences: read.sentences.map((sentence) => ({
              ...sentence,
              correction: !sentence.quoted && isCorrection(sentence.text),
            })),
          }),
        )
      },
      {
        params: z.object({ memo: z.string() }),
        response: { 200: WordMemoView, ...errorResponses(404, 503) },
        detail: {
          operationId: 'word.show',
          summary: "a spoken memo's sentences, numbered as a write's --sentences counts them",
        },
      },
    )
