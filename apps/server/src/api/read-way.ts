import { ErrorBody, WayModel, WayQuery, type WayWindow } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { sharedRun } from '../kernel/fresh-for.ts'
import { readWay } from '../read/way.ts'
import { errorResponses } from './errors.ts'
import { pollMode, type ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** A ship takes hours: a finished answer is served for two minutes. */
const WAY_FRESH_MS = 120_000
/** How old the stored reading grows before the loop renews it (`kernel/stored-readings.ts`). */
const WAY_STORED_MS = 105_000

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

/** `GET /v1/way`: the read of the Delivery page. */
export const wayRoutes = (deps: Pick<ReadModelDeps, 'sql' | 'now' | 'productsFile' | 'readings'> | undefined) => {
  const read = async (window: string) => {
    if (!deps) return null
    const now = (deps.now ?? (() => new Date()))()
    const productsFile = deps.productsFile ?? DEFAULT_PRODUCTS_FILE
    return WayModel.parse(await readWay(deps.sql, { now, window: window as WayWindow, productsFile }))
  }
  const shared = sharedRun(read, { keepMs: WAY_FRESH_MS })
  const polled =
    deps?.readings?.reading({
      name: 'way',
      everyMs: WAY_STORED_MS,
      keys: ['24h', '7d', '30d'],
      parse: (value) => WayModel.parse(value),
      read,
      other: shared,
    }) ?? shared
  return new Elysia().get(
    '/way',
    async ({ query, request }) => {
      const run = pollMode(request) === 'poll' ? polled : shared
      const model = await run(query.window ?? '24h')
      return model ? Response.json(model) : unavailable
    },
    {
      query: WayQuery,
      response: { 200: WayModel, ...errorResponses(422, 503) },
      detail: {
        operationId: 'read.way',
        summary:
          'delivery: how long a change takes until it is live over 24h (default), 7d or 30d (`from`: since when the records reach), filed to live with what was waited and the minutes of every ship with their quartiles, per product every ship seen live by name and the mean minutes of each part of the way, each part over all ships, and the minutes lost by cause with the repair filed; work repos are one row without names',
      },
    },
  )
}
