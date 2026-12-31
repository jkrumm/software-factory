import { EndedDaysModel, EndedDaysQuery, EndedModel, ErrorBody } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { dayIn, readEnded, readEndedDays } from '../read/ended.ts'
import { errorResponses } from './errors.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** What the ended read reads from. */
export interface EndedDeps {
  sql: SQL
  /** the products file; unset, `config/products.json` */
  productsFile?: string
  now?: () => Date
}

const unavailable = Response.json(
  ErrorBody.parse({ error: 'the ended read is not wired in this process', code: 'unavailable' }),
  { status: 503 },
)

const invalid = (error: string, code: string) => Response.json(ErrorBody.parse({ error, code }), { status: 422 })

function dayOf(zone: string | undefined): ((at: Date) => string) | null {
  try {
    return dayIn(zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

/**
 * `GET /v1/ended`: the agents that ended in the last 24 hours; `/ended/days`: those of the last 30, a page at a time.
 * Unbound (the OpenAPI document alone), they answer 503.
 */
export const endedRoutes = (deps: EndedDeps | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/ended/days',
      async ({ query }) => {
        if (!deps) return unavailable
        const day = dayOf(query.zone)
        if (!day) return invalid('zone: an IANA time zone', 'invalid_zone')
        const now = (deps.now ?? (() => new Date()))()
        const productsFile = deps.productsFile ?? DEFAULT_PRODUCTS_FILE
        return Response.json(
          EndedDaysModel.parse(await readEndedDays(deps.sql, { now, productsFile, ask: query, day })),
        )
      },
      {
        query: EndedDaysQuery,
        response: { 200: EndedDaysModel, ...errorResponses(422, 503) },
        detail: {
          operationId: 'read.ended-days',
          summary:
            "the agents that ended in the last 30 days, 50 a page, newest first, as `read ended`; `outcome` and `product` filter, `q` keeps changes whose title or name or a sentence their agent said holds every word (a work repo's never matches), `days` counts every match by day in `zone`, `next` is the `cursor` of the older page",
        },
      },
    )
    .get(
      '/ended',
      async () => {
        if (!deps) return unavailable
        const now = (deps.now ?? (() => new Date()))()
        return Response.json(
          EndedModel.parse(
            await readEnded(deps.sql, { now, productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE }),
          ),
        )
      },
      {
        response: { 200: EndedModel, ...errorResponses(503) },
        detail: {
          operationId: 'read.ended',
          summary:
            "the agents that ended: the changes closed in the last 24 hours that had a lead's attempt, newest first, each with its product, the plan or ordering chat, the time its lead's turns were open, when it closed, `shipped` or `dropped` and why it was dropped",
        },
      },
    )
