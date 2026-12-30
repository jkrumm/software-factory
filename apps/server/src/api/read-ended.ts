import { EndedModel, ErrorBody } from '@software-factory/contract'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { readEnded } from '../read/ended.ts'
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

/** `GET /v1/ended`: the agents that ended in the last 24 hours. Unbound (the OpenAPI document alone), it answers 503. */
export const endedRoutes = (deps: EndedDeps | undefined) =>
  new Elysia({ prefix: '/v1' }).get(
    '/ended',
    async () => {
      if (!deps) return unavailable
      const now = (deps.now ?? (() => new Date()))()
      return Response.json(
        EndedModel.parse(await readEnded(deps.sql, { now, productsFile: deps.productsFile ?? DEFAULT_PRODUCTS_FILE })),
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
