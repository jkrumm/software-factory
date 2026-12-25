import { AtWork, ErrorBody } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { sharedRun } from '../kernel/fresh-for.ts'
import { readAtWork } from '../read/at-work.ts'
import { errorResponses } from './errors.ts'
import type { ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** How long one answer is kept: the page polls it, and each look asks the host for the merge line. */
const AT_WORK_FRESH_MS = 10_000

const unavailable = (): Response =>
  Response.json(ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }), {
    status: 503,
  })

/** `GET /v1/at-work`: every agent at work with its station and since when. */
export const readAtWorkRoutes = (
  deps: Pick<ReadModelDeps, 'sql' | 'now' | 'seatTable' | 'productsFile' | 'epoch' | 'mergeStandings'> | undefined,
) => {
  const run = sharedRun(
    async (_key: 'at-work') => {
      if (!deps) return null
      return AtWork.parse(
        await readAtWork(deps.sql, {
          now: (deps.now ?? (() => new Date()))(),
          productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE,
          seatTable: deps.seatTable,
          epoch: deps.epoch,
          mergeLine: deps.mergeStandings,
        }),
      )
    },
    { keepMs: AT_WORK_FRESH_MS },
  )
  return new Elysia({ prefix: '/v1' }).get(
    '/at-work',
    async () => {
      const model = await run('at-work')
      return model ? Response.json(model) : unavailable()
    },
    {
      response: { 200: AtWork, ...errorResponses(400, 503) },
      detail: {
        operationId: 'read.at-work',
        summary:
          'every agent at work with its station (building, checking, reviewing, landing, going_live, unknown) and since when, what that station usually takes and whether it is stuck there; the changes in their Watch (proving) and those that wait (aside). A work repo change carries no words',
      },
    },
  )
}
