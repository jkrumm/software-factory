import { ErrorBody, ProductPlacesModel } from '@software-factory/contract'
import { Elysia } from 'elysia'
import { readProductPlaces } from '../read/product-places.ts'
import { errorResponses } from './errors.ts'
import type { ReadModelDeps } from './read-models.ts'
import { DEFAULT_PRODUCTS_FILE } from './read-roadmap.ts'

/** `GET /v1/places/repos`: how many places each product has, uses and lends. */
export const productPlacesRoutes = (deps: Pick<ReadModelDeps, 'sql' | 'now' | 'productsFile'> | undefined) =>
  new Elysia().get(
    '/places/repos',
    async () => {
      if (!deps)
        return Response.json(
          ErrorBody.parse({ error: 'the read models are not wired in this process', code: 'unavailable' }),
          { status: 503 },
        )
      const now = (deps.now ?? (() => new Date()))()
      const model = await readProductPlaces(deps.sql, now, deps.productsFile ?? DEFAULT_PRODUCTS_FILE)
      return Response.json(ProductPlacesModel.parse(model))
    },
    {
      response: { 200: ProductPlacesModel, ...errorResponses(503) },
      detail: {
        operationId: 'read.product-places',
        summary:
          'places per product: each repo has how many, how many agents work there, lent and kept places, who set the figure until when, and how long it held work back in 24 hours. Work repos are one row without names',
      },
    },
  )
